// Actions for 近所のオトク情報 (place + radius are configurable).
//
// Data model: one settings row (center place, radius km, tutorial done)
// and the latest daily edition gathered for a stated condition. The
// morning refresh spawns an agent task that researches deals within the
// saved condition and writes back through `replaceEdition`, which
// validates the condition and every item's source link before replacing
// the stored edition. A failed refresh keeps the previous edition.

import {
defineAction,
finishBackgroundRefresh,
refreshStatus,
refreshStatusSchema,
startBackgroundRefresh,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { and, asc, desc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import { INITIAL_EDITION } from "./initialEdition";
import { logoForStore } from "./storeLogos";
import { CANDIDATE_CENTER, CANDIDATE_COORDS } from "./candidateCoords";
import {
TENANT_SWEEP_ADDITIONS,
TENANT_SWEEP_CONDITION,
TENANT_SWEEP_SEARCH_LOG,
} from "./tenantSweep";
import {
WATCHLIST_REBUILD_ADDITIONS,
WATCHLIST_REBUILD_CONDITION,
WATCHLIST_REBUILD_SEARCH_LOG,
} from "./watchlistRebuild";
import { imageContracts } from "@space/privileged";

const REFRESH_KEY = "deals";
const DEFAULT_PLACE = "磐田駅";
const DEFAULT_RADIUS_KM = 5;

const SEARCH_GENRES = [
"大型商業施設", "ショッピングモール", "百貨店",
"スーパー", "食品スーパー", "ディスカウントスーパー", "ドラッグストア", "薬局",
"コンビニ", "衣料品店", "生活用品店", "雑貨店", "100円ショップ", "家電量販店",
"ホームセンター", "家具店", "スポーツ用品店", "ゴルフ用品店", "書店", "文具店",
"玩具店", "ベビー用品店", "靴店", "眼鏡店", "コンタクトレンズ店", "化粧品店",
"酒屋", "自転車店", "楽器店", "リユースショップ", "買取店", "ペットショップ",
"飲食店", "ファミリーレストラン", "ファストフード", "ハンバーガー店", "回転寿司",
"寿司店", "焼肉店", "ラーメン店", "うどん店", "そば店", "中華料理店",
"和食レストラン", "洋食店", "イタリアンレストラン", "カフェ", "喫茶店",
"ベーカリー", "スイーツ店", "居酒屋", "定食店", "牛丼店", "カレー店",
"とんかつ店", "ピザ店", "弁当店",
"美容室", "理容室", "エステ", "リラクゼーション", "マッサージ", "整体",
"接骨院", "鍼灸院", "フィットネスジム", "スポーツクラブ", "ヨガスタジオ",
"ピラティススタジオ", "温泉", "日帰り入浴", "スーパー銭湯",
"映画館", "カラオケ", "ボウリング", "ゲームセンター", "ゴルフ練習場",
"テニススクール", "スイミングスクール", "学習塾", "英会話教室", "音楽教室",
"ダンススクール", "料理教室",
"クリーニング", "写真館", "レンタルショップ", "家事代行", "ハウスクリーニング",
"スマホ修理", "靴修理", "合鍵", "トリミングサロン", "ペットホテル",
"ガソリンスタンド", "洗車", "車検", "自動車整備", "カー用品店", "タイヤ店",
"レンタカー",
] as const;

const searchLogSchema = z
.array(
z.object({
keyword: z.string().trim().min(1).max(200),
checkedCount: z.number().int().min(0).max(100000),
}),
)
.max(500);

type SearchLogEntry = z.infer<typeof searchLogSchema>[number];

function parseSearchLog(raw: string | null | undefined): SearchLogEntry[] {
if (!raw) return [];
try {
const parsed: unknown = JSON.parse(raw);
const result = searchLogSchema.safeParse(parsed);
return result.success ? result.data : [];
} catch {
return [];
}
}

const categorySchema = z.enum(["sale", "event", "new_store"]);

const itemInputSchema = z.object({
category: categorySchema,
isPreview: z.boolean().optional().default(false),
store: z.string().trim().min(1).max(200),
title: z.string().trim().max(300).default(""),
detail: z.string().trim().min(1).max(500),
url: z
.string()
.trim()
.max(2000)
.refine((v) => /^https?:\/\/\S+$/.test(v), {
message: "根拠リンク（http/httpsのURL）が必要です",
}),
couponCode: z
.string()
.trim()
.min(1)
.max(100)
.nullable()
.optional()
.default(null),
imageUrl: z
.string()
.trim()
.max(2000)
.refine((v) => /^https?:\/\/\S+$/.test(v), {
message: "画像URLはhttp/httpsのURLで指定してください",
})
.nullable()
.optional()
.default(null),
});

const settingsSchema = z.object({
place: z.string(),
radiusKm: z.number().int(),
tutorialDone: z.boolean(),
});

const editionSchema = z.object({
dateLabel: z.string(),
dateIso: z.string(),
place: z.string(),
radiusKm: z.number().int(),
items: z.array(
z.object({
id: z.number().int(),
category: categorySchema,
isPreview: z.boolean(),
isNew: z.boolean(),
couponCode: z.string().nullable(),
store: z.string(),
title: z.string(),
detail: z.string(),
url: z.string(),
imageUrl: z.string().nullable(),
}),
),
});

type Settings = z.infer<typeof settingsSchema>;

async function loadSettings(ctx: Ctx): Promise<Settings> {
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.settings)
.where(eq(schema.settings.id, 1))
.limit(1);
const row = rows[0];
if (!row) {
return {
place: DEFAULT_PLACE,
radiusKm: DEFAULT_RADIUS_KM,
tutorialDone: false,
};
}
return {
place: row.place,
radiusKm: row.radiusKm,
tutorialDone: row.tutorialDone === 1,
};
}

async function saveSettings(
ctx: Ctx,
next: { place: string; radiusKm: number; tutorialDone: boolean},
): Promise<Settings> {
const db = ctx.db<typeof schema>();
const values = {
id: 1,
place: next.place,
radiusKm: next.radiusKm,
tutorialDone: next.tutorialDone? 1: 0,
};
await db
.insert(schema.settings)
.values(values)
.onConflictDoUpdate({ target: schema.settings.id, set: values});
return next;
}

async function loadExcludedStores(ctx: Ctx): Promise<string[]> {
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.excludedStores)
.orderBy(asc(schema.excludedStores.id));
return rows.map((row) => row.store);
}

const pinnedItemSchema = z.object({
category: z.enum(["sale", "event", "new_store", "map"]),
store: z.string(),
title: z.string(),
});

/**
 * Items pinned to the top of their tab （ピン留め）, keyed by
 * category + store + title so pins survive the edition being
 * replaced by the morning refresh. Map-tab pins use category "map"
 * and an empty title.
 */
async function loadPinnedItems(ctx: Ctx) {
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.pinnedItems)
.orderBy(asc(schema.pinnedItems.id));
return rows.map((row) => ({
category: row.category,
store: row.store,
title: row.title,
}));
}

const hiddenSaleSchema = z.object({
store: z.string(),
title: z.string(),
detail: z.string(),
});

/**
 * Sale items hidden with このセールを非表示, keyed by store + title.
 * Only that sale is hidden; the store stays on the watch list and its
 * other sales still show. The item itself stays in the edition, so
 * restoring from the sale tab's footer brings it back at once, and the
 * same sale stays hidden across the morning refresh.
 */
async function loadHiddenSales(ctx: Ctx) {
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.hiddenSales)
.orderBy(asc(schema.hiddenSales.id));
return rows.map((row) => ({
store: row.store,
title: row.title,
detail: row.detail,
}));
}

function isHiddenSale(
item: { category: string; store: string; title: string },
hidden: Array<{ store: string; title: string }>,
): boolean {
return (
item.category === "sale" &&
hidden.some((row) => row.store === item.store && row.title === item.title)
);
}

/**
 * An item is excluded when its store matches a store removed with
 * リストから外す exactly, or
 * starts with it followed by a separator (a chain name without a branch,
 * e.g. 「セブン-イレブン」, also covers 「セブン-イレブン ○○店」).
 * A branch-level exclusion does not cover the bare chain name.
 */
function isExcludedStore(store: string, excluded: string[]): boolean {
return excluded.some(
(name) =>
store === name ||
store.startsWith(`${name} `) ||
store.startsWith(`${name}　`) ||
store.startsWith(`${name}（`) ||
store.startsWith(`${name}/`) ||
store.startsWith(`${name}／`),
);
}

async function loadCandidateMeta(ctx: Ctx) {
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.candidateMeta)
.where(eq(schema.candidateMeta.id, 1))
.limit(1);
return rows[0] ?? null;
}

async function loadCandidateRows(ctx: Ctx) {
const db = ctx.db<typeof schema>();
return db
.select()
.from(schema.candidateStores)
.orderBy(asc(schema.candidateStores.sortOrder));
}

/**
 * Regenerates the stored static map image (center, radius circle, and a
 * pin for every mapped candidate not removed with リストから外す）
 * shown when the
 * interactive map cannot run. The image bytes are fetched once here and
 * kept in ctx.blobs; the page never loads the static endpoint directly.
 * On any failure the stored image is cleared rather than left stale, so
 * an excluded store never stays visible in the fallback.
 */
/**
 * Drops the stored static fallback image without regenerating it.
 * Cheap (one row update), so actions the user taps （リストから外す /
 * 戻す / 半径変更） call this and return at once; the client then asks
 * regenerateMapFallback to rebuild the image in the background.
 * Clearing first guarantees a removed store (or the old radius) never
 * stays visible in the fallback while the rebuild runs.
 */
async function clearMapFallback(ctx: Ctx): Promise<void> {
const db = ctx.db<typeof schema>();
const meta = await loadCandidateMeta(ctx);
if (meta?.fallbackImageBlobKey) {
await db
.update(schema.candidateMeta)
.set({ fallbackImageBlobKey: null })
.where(eq(schema.candidateMeta.id, 1));
}
}

async function refreshMapFallback(ctx: Ctx): Promise<boolean> {
const db = ctx.db<typeof schema>();
const meta = await loadCandidateMeta(ctx);
const clear = async () => {
await clearMapFallback(ctx);
return false;
};
if (!meta || meta.centerLat === null || meta.centerLng === null) {
return clear();
}
const settings = await loadSettings(ctx);
const radiusKm = settings.radiusKm;
const excluded = await loadExcludedStores(ctx);
const rows = await loadCandidateRows(ctx);
const pinned = rows.filter(
(row) =>
row.lat !== null &&
row.lng !== null &&
!isExcludedStore(row.store, excluded),
);
const centerLat = meta.centerLat;
const centerLng = meta.centerLng;
// Zoom so the radius circle fits the 800x600 frame with margin.
const metersPerPixelAtZoom0 = 156543.03392 * Math.cos((centerLat * Math.PI) / 180);
const zoom = Math.max(
3,
Math.min(
16,
Math.floor(
Math.log2((metersPerPixelAtZoom0 * 520) / (radiusKm * 2 * 1000)),
),
),
);
const params = new URLSearchParams({
v: "2067",
ccb: "4-4",
center: `${centerLat},${centerLng}`,
zoom: String(zoom),
size: "800x600",
scale: "2",
language: "ja",
show_attribution: "1",
_nc_client_caller: "Muse_Artifact",
_nc_client_id: "artifact_static",
});
// One marker per coordinate group: mall tenants share the facility
// coordinates, and hundreds of identical markers only hide each
// other (and bloat the request). The list beside the image names
// every store. Center marker last: markers draw in order, so the
// center point stays on top of the store pins instead of hiding
// under them.
const markerCoords = [
...new Set(pinned.map((row) => `${row.lat},${row.lng}`)),
];
const markers = [...markerCoords, `scale:2|${centerLat},${centerLng}`];
params.set("markers", markers.join("|"));
params.set(
"circles",
`color:0xe0311eff|fillcolor:0xe0311e22|weight:3|${centerLat},${centerLng}|${radiusKm}k`,
);
try {
const response = await fetch(
`https://external.xx.fbcdn.net/static_map.php?${params.toString()}`,
{ signal: AbortSignal.timeout(20000) },
);
if (!response.ok) return clear();
const contentType = (response.headers.get("content-type") ?? "")
.split(";")[0]
?.trim()
.toLowerCase();
if (contentType !== "image/png") return clear();
const bytes = await response.arrayBuffer();
if (bytes.byteLength === 0 || bytes.byteLength > 8_000_000) return clear();
const key = "map-fallback/v1.png";
await ctx.blobs.put(key, bytes, { contentType: "image/png" });
await db
.update(schema.candidateMeta)
.set({ fallbackImageBlobKey: key })
.where(eq(schema.candidateMeta.id, 1));
return true;
} catch {
return clear();
}
}

async function loadEdition(ctx: Ctx) {
const db = ctx.db<typeof schema>();
const editions = await db
.select()
.from(schema.editions)
.orderBy(desc(schema.editions.id))
.limit(1);
const edition = editions[0];
if (!edition) return null;
const allItems = await db
.select()
.from(schema.dealItems)
.where(eq(schema.dealItems.editionId, edition.id))
.orderBy(asc(schema.dealItems.sortOrder));
const excluded = await loadExcludedStores(ctx);
const hidden = await loadHiddenSales(ctx);
const items = allItems.filter(
(item) => !isExcludedStore(item.store, excluded) && !isHiddenSale(item, hidden),
);
const blobUrls = new Map<string, string>(
await Promise.all(
[...new Set(items.map((item) => item.imageBlobKey).filter((key): key is string => key !== null))].map(
async (key) => [key, await ctx.blobs.getUrl(key)] as const,
),
),
);
return {
dateLabel: edition.dateLabel,
dateIso: edition.dateIso,
place: edition.place,
radiusKm: edition.radiusKm,
items: items.map((item) => ({
id: item.id,
category: item.category,
isPreview: item.isPreview === 1,
isNew: item.isNew === 1,
couponCode: item.couponCode,
store: item.store,
title: item.title,
detail: item.detail,
url: item.url,
imageUrl: item.imageBlobKey ? (blobUrls.get(item.imageBlobKey) ?? null) : null,
})),
};
}

const IMAGE_CONTENT_TYPES: Record<string, string> = {
"image/png": "png",
"image/jpeg": "jpg",
"image/gif": "gif",
"image/webp": "webp",
};

/**
 * Fetches a thumbnail from its source URL and stores the bytes in
 * ctx.blobs, so the page never renders a remote or expiring URL.
 * Logos have their wasted margin (white / transparent / neutral
 * frame) trimmed at save time so the logo fills the thumbnail frame.
 * Returns the blob key and whether margin was trimmed, or null when
 * the image cannot be confirmed (the row then renders the fallback).
 */
async function fetchImageToBlob(
ctx: Ctx,
imageUrl: string,
kind: "logo" | "photo",
): Promise<{ key: string; trimmed: boolean } | null> {
for (let attempt = 0; attempt < 2; attempt += 1) {
try {
const response = await fetch(imageUrl, {
headers: { "user-agent": "Mozilla/5.0 (compatible; MuseSpace/1.0)" },
signal: AbortSignal.timeout(15000),
});
if (!response.ok) return null;
const contentType = (response.headers.get("content-type") ?? "")
.split(";")[0]
?.trim()
.toLowerCase();
const ext = contentType ? IMAGE_CONTENT_TYPES[contentType] : undefined;
if (!contentType || !ext) return null;
const bytes = await response.arrayBuffer();
if (bytes.byteLength === 0 || bytes.byteLength > 6_000_000) return null;
let hash = 5381;
for (let i = 0; i < imageUrl.length; i += 1) {
hash = ((hash << 5) + hash + imageUrl.charCodeAt(i)) >>> 0;
}
if (kind === "logo") {
// Margin trimming runs in the privileged host handler (image
// decoding is host-only). Without a privileged host it throws and
// the original bytes are stored below instead of failing the save.
try {
const input = new Uint8Array(bytes);
let binary = "";
for (let i = 0; i < input.length; i += 0x8000) {
binary += String.fromCharCode(...input.subarray(i, i + 0x8000));
}
const result = await ctx.executePrivileged(imageContracts.trimLogoImage, {
dataBase64: btoa(binary),
contentType,
});
if (result.pngBase64) {
const decoded = atob(result.pngBase64);
const pngBytes = new Uint8Array(decoded.length);
for (let i = 0; i < decoded.length; i += 1) {
pngBytes[i] = decoded.charCodeAt(i);
}
const key = `deal-img/v2/logo-${hash.toString(16)}.png`;
await ctx.blobs.put(key, pngBytes, { contentType: "image/png" });
return { key, trimmed: result.trimmed };
}
} catch {
// fall through to storing the original bytes
}
}
const key = `deal-img/v2/${kind}-${hash.toString(16)}.${ext}`;
await ctx.blobs.put(key, bytes, { contentType });
return { key, trimmed: false };
} catch {
// retry once below
}
}
return null;
}


/**
 * Resolves each candidate store's logo for the map-tab list. The
 * recorded chain logo table wins over the caller-supplied logoUrl
 * (a supplied URL can be a photo, a placeholder, or dead, which is
 * how logos silently stopped showing); the supplied URL is only a
 * fallback when the table has no logo or its fetch fails, and the
 * previously saved source is the last fallback. Bytes are fetched
 * once per unique URL, margin-trimmed, and kept in ctx.blobs; a
 * store whose logo cannot be confirmed keeps its source URL with
 * no blob (the list renders the initial-letter fallback and a
 * later save retries). An unchanged store with a stored blob
 * reuses it instead of re-fetching every morning.
 */
async function resolveCandidateLogos(
ctx: Ctx,
entries: Array<{
store: string;
supplied: string | null;
previous: { imageUrl: string | null; imageBlobKey: string | null } | null;
}>,
): Promise<Array<{ imageUrl: string | null; imageBlobKey: string | null }>> {
const plans = entries.map((entry) => {
const previous = entry.previous;
if (
previous?.imageBlobKey &&
(entry.supplied === null || entry.supplied === previous.imageUrl)
) {
return {
kept: { imageUrl: previous.imageUrl, imageBlobKey: previous.imageBlobKey },
candidates: [] as string[],
};
}
const candidates = [
logoForStore(entry.store)?.url ?? null,
entry.supplied,
previous?.imageUrl ?? null,
].filter(
(url, index, all): url is string =>
typeof url === "string" && url.length > 0 && all.indexOf(url) === index,
);
return { kept: null, candidates };
});
const uniqueUrls = [...new Set(plans.flatMap((plan) => plan.candidates))];
const blobKeyByUrl = new Map<string, string | null>();
await Promise.all(
uniqueUrls.map(async (url) => {
const fetched = await fetchImageToBlob(ctx, url, "logo");
blobKeyByUrl.set(url, fetched?.key ?? null);
}),
);
return plans.map((plan) => {
if (plan.kept) return plan.kept;
for (const url of plan.candidates) {
const key = blobKeyByUrl.get(url);
if (key) return { imageUrl: url, imageBlobKey: key };
}
return { imageUrl: plan.candidates[0] ?? null, imageBlobKey: null };
});
}

async function storeEdition(
ctx: Ctx,
edition: {
dateLabel: string;
dateIso: string;
place: string;
radiusKm: number;
notes: string[];
items: z.infer<typeof itemInputSchema>[];
},
): Promise<{ withImage: number }> {
const db = ctx.db<typeof schema>();
// Icons are unified on store logos. The recorded chain logo table
// wins over an agent-supplied imageUrl: a supplied URL can be a
// signage photo, a placeholder image, or dead, and preferring it
// is how logos silently stopped showing (スシロー・ココス・
// 洋服の青山が頭文字、セブン-イレブンが「画像が取得できません」
// になっていた). The supplied URL is only a fallback when the
// table has no logo or its fetch fails. Signage/storefront photos
// are never used; with no confirmed logo the row renders the
// initial-letter fallback.
const logoPlans = edition.items.map((item) => {
const candidates = [logoForStore(item.store)?.url ?? null, item.imageUrl].filter(
(url, index, all): url is string =>
typeof url === "string" && url.length > 0 && all.indexOf(url) === index,
);
return { item, candidates };
});
const uniqueImages = [...new Set(logoPlans.flatMap((plan) => plan.candidates))];
const blobKeyByImage = new Map<string, string | null>();
await Promise.all(
uniqueImages.map(async (url) => {
const fetched = await fetchImageToBlob(ctx, url, "logo");
blobKeyByImage.set(url, fetched?.key ?? null);
}),
);
const resolvedItems = logoPlans.map(({ item, candidates }) => {
for (const url of candidates) {
const key = blobKeyByImage.get(url);
if (key) {
return { ...item, imageKind: "logo" as const, imageUrl: url, imageBlobKey: key };
}
}
return {
...item,
imageKind: "logo" as const,
imageUrl: candidates[0] ?? null,
imageBlobKey: null as string | null,
};
});
// 新着判定: compare against the previous stored edition. Same store +
// same title yesterday means not new. With no previous edition (first
// save) nothing is marked new. A same-day re-save carries the flags
// over so badges do not vanish mid-day.
const itemKey = (store: string, title: string) =>
`${store.replace(/[\s　]+/g, " ").trim()}\n${title.replace(/[\s　]+/g, " ").trim()}`;
const prevEditions = await db
.select()
.from(schema.editions)
.orderBy(desc(schema.editions.id))
.limit(1);
const prevEdition = prevEditions[0];
const prevItems = prevEdition
? await db
.select()
.from(schema.dealItems)
.where(eq(schema.dealItems.editionId, prevEdition.id))
: [];
const prevByKey = new Map(prevItems.map((item) => [itemKey(item.store, item.title), item]));
const isNewFor = (item: { store: string; title: string }): boolean => {
if (!prevEdition || prevItems.length === 0) return false;
const prev = prevByKey.get(itemKey(item.store, item.title));
if (prevEdition.dateIso === edition.dateIso) {
return prev ? prev.isNew === 1 : true;
}
return !prev;
};
const [inserted] = await db
.insert(schema.editions)
.values({
dateLabel: edition.dateLabel,
dateIso: edition.dateIso,
place: edition.place,
radiusKm: edition.radiusKm,
notes: JSON.stringify(edition.notes),
updatedAt: new Date(),
})
.returning();
if (!inserted) throw new Error("保存できませんでした");
const statements: BatchItem<"sqlite">[] = [db.delete(schema.dealItems)];
if (resolvedItems.length > 0) {
statements.push(
db.insert(schema.dealItems).values(
resolvedItems.map((item, index) => ({
editionId: inserted.id,
category: item.category,
isPreview: item.isPreview ? 1 : 0,
isNew: isNewFor(item) ? 1 : 0,
couponCode: item.couponCode ?? null,
store: item.store,
title: item.title,
detail: item.detail,
url: item.url,
imageUrl: item.imageUrl ?? null,
imageBlobKey: item.imageBlobKey,
imageKind: item.imageKind,
sortOrder: index,
})),
),
);
}
const [first,...rest] = statements;
if (first) await db.batch([first,...rest]);
// Prune any remaining older editions (ids are monotonic, but be exact).
const all = await db.select({ id: schema.editions.id}).from(schema.editions);
for (const row of all) {
if (row.id!== inserted.id) {
await db.delete(schema.editions).where(eq(schema.editions.id, row.id));
}
}
return {
withImage: resolvedItems.filter((item) => item.imageBlobKey).length,
};
}

function refreshMessage(place: string, radiusKm: number, excludedStores: string[]): string {
const today = new Intl.DateTimeFormat("ja-JP", {
timeZone: "Asia/Tokyo",
year: "numeric",
month: "numeric",
day: "numeric",
weekday: "short",
}).format(new Date());
return [
`「${place}」から半径${radiusKm}km圏内のお得情報を、今日（${today}、Asia/Tokyo）分として調べて、このスペースの replaceEdition アクションで保存してください。`,
"",
"",
`- 中心は「${place}」、半径は${radiusKm}km。店舗・施設の住所で、中心から半径${radiusKm}km以内かを確認し、圏外のものは載せない。圏内か確認できないものも載せない。`,
...(excludedStores.length > 0
? [
`- 次のお店は利用者が「リストから外す」でリストから外したため、載せない：${excludedStores.map((name) => `「${name}」`).join("、")}。店舗名まで一致するものはもちろん、チェーン名だけが書かれている場合はそのチェーンの店舗も載せない。`,
]
: []),
"【候補リスト（監視リスト）の作り方と使い方】固定の店舗リストには頼らず、店名を1つずつ足す形にもしない。候補リストは保存して使い回し、毎朝ゼロから作り直さない。",
"- セールとイベントの監視対象はチェーン店だけにする。チェーン店とは、同じブランドで複数店舗を展開する店をいう。全国チェーンに加え、五味八珍や炭焼きレストランさわやかのような、地域で複数店舗を展開するローカルチェーンも含める（この2つは例であり、固定リストではない）。個人経営・単独店舗の店は、業種が合ってもセール・イベントの候補リストに入れず、セール・イベントにも載せない。複数店舗の展開を確認できない店は個人経営として扱い、セール・イベントの対象にしない。チェーンで運営される商業施設そのものと、その中のチェーン店テナントは対象になる。公共・文化施設、単独のイベント会場、自治体・地域の祭りなど、チェーン店でない主催者のイベントは載せない。",
"- 新店情報だけは個人経営も対象にし、監視リストとは別経路で拾う。新店の発見経路は、地域メディアの新店記事、商業施設のオープン・リニューアルのお知らせ、「市区町村名 オープン」検索の3つを毎朝確認する。個人経営も拾い、新店カテゴリに載せる。個人経営のオープン記念セールは、セールカテゴリではなく新店として扱う範囲で載せる。個人経営の通常のセール・イベント・閉店セールは載せない。新店として見つけた個人経営の店は候補リストには入れない（入れるとセール・イベントの監視対象になってしまう）。チェーン店の新店は候補リストにも加える。",
"- まず getCandidates で保存済み候補リストを見る。候補が空のとき（初回）、保存済みの場所・半径が今の条件と違うとき（場所や半径が変わったとき）、前回の洗い出し日（enumeratedDateIso）から7日以上たったときは、洗い替えを1日で全部やらず、経路・業種を7つに分けて毎日7分の1ずつ洗い替える（1日目：チェーン一覧の小売、2日目：チェーン一覧の飲食、3日目：チェーン一覧のサービス、4日目：OpenStreetMap、5日目：商業施設テナント一覧、6日目：チラシ集約サイト、7日目：検証と差分の反映）。洗い替えの最終日に enumeratedDateIso を今日にする。それ以外の毎朝は、保存済み候補を店舗ごとではなくチェーン単位で確認する（同じチェーンの店舗は本部キャンペーンを1回確認し、店舗固有の企画だけ店舗ごとに見る）。セール・割引・イベントの有無を確認し、あわせて新店（個人経営を含む）・チェーン店の閉店・移転の差分を確認して候補リストを更新し、saveCandidates で保存し直す（enumeratedDateIso は前回の洗い出し日のまま変えない）。閉店が確認できたチェーン店は候補から外す。保存済み候補に個人経営・単独店舗・公共施設が混ざっていたら、新しい基準に合わせて外す。",
"- 候補リストは地図表示にも使う。saveCandidates には、中心の場所の座標（centerLat / centerLng）と、各候補の住所から取得した座標（lat / lng）を付ける。座標は住所のジオコーディング、または地図・店舗検索で店そのものを特定して取得し、町名・市区町村の中心のような粗い座標や、別の店の座標は付けない。商業施設内のテナントは、その施設の座標でよい。座標が確認できない店は lat / lng を省略する（地図に出ない店として一覧に表示される。推測で付けない）。既に保存済みの座標は getCandidates で返るので、そのまま引き継ぎ、毎回取得し直さない。座標を取得するのは、新しく候補に入る店、移転した店、住所が変わった店、中心の場所が変わったときだけ。住所は番地まで書く（町名だけの住所は座標が取れないことがある）。",
"- 候補リストは地図タブのお店の一覧にもロゴ付きで表示される。saveCandidates の各候補に logoUrl（「店名 ロゴ」で検索したお店のロゴ画像URL。公式サイトのロゴを優先し、同じチェーンは同じロゴでよい。セールの告知画像、商品・料理写真、看板・外観の写真、別の店のロゴは使わない）を付ける。getCandidates で返る既存の logoUrl はそのまま引き継ぎ、毎回検索し直さない。検索するのは新しく候補に入る店だけ。ロゴが確認できない店は logoUrl を省略する（店名の頭文字表示になる）。画像はサーバーが取得し、余白を切り取って保存する。",
"- 監視リストの作成は次の4経路をこの順序で行い、経路ごとに取得件数を記録する。経路1（チェーンから探す）：対象業種の全国チェーンと、その都道府県のローカルチェーンの一覧を先に作る（作り方は下記）。チェーンごとに公式の店舗検索で市区町村を指定して圏内店舗を確認し、公式検索が使えないチェーンは「チェーン名 市区町村名」で検索して店舗名と住所を確認する。経路2（地図データで拾う）：OpenStreetMapのOverpass APIで中心座標と半径を指定し、圏内の店を全件取得する（取得条件は下記）。経路3（施設とチラシで補う）：圏内の商業施設は公式テナント一覧・ショップガイドを実際に開いて全テナントを1件ずつ判定し、スーパーとドラッグストアはチラシ集約サイト（トクバイ・Shufoo）の市区町村掲載店舗一覧を全件見る。経路4（判定と検証）：集めた店をチェーン判定と業種基準にかけ、チェーン店だけを監視リストに入れ、正解セットで漏れを検証する（下記）。",
"- チェーン一覧の作り方：対象業種ごとに、全国展開するチェーンを業種名で検索して列挙し（例：「スーパー チェーン 一覧」「ファミリーレストラン チェーン」）、あわせてその都道府県で複数店舗を展開するローカルチェーンを「都道府県名 ローカルチェーン スーパー」のように業種ごとに検索して列挙する。静岡県の例：遠鉄ストア、杏林堂薬局、エブリィビッグデー（ビッグ富士）、炭焼きレストランさわやか、五味八珍、食鮮館タイヨー、知久屋。チェーン一覧は上限にしない。経路2・3で見つかった店のチェーン名は一覧に足し、次回から経路1でも確認する。一覧のチェーンは、圏内に店がなさそうでも1つずつ確認し、0件として記録する。",
"- Overpass APIの取得条件：中心の場所の座標（centerLat / centerLng）と半径（m）を指定し、shopタグのある店、amenityが restaurant / cafe / fast_food / ice_cream / pharmacy / fuel / cinema / karaoke_box / bowling_alley の店、leisureが fitness_centre / amusement_arcade / sports_centre の店を、nameタグがあるものだけ取得する。クエリの形：[out:json][timeout:90];(nw[\"shop\"][\"name\"](around:半径m,中心緯度,中心経度);nw[\"amenity\"~\"^(restaurant|cafe|fast_food|ice_cream|pharmacy|fuel|cinema|karaoke_box|bowling_alley)$\"][\"name\"](around:半径m,中心緯度,中心経度);nw[\"leisure\"~\"^(fitness_centre|amusement_arcade|sports_centre)$\"][\"name\"](around:半径m,中心緯度,中心経度););out center tags;。公式エンドポイントが混雑で失敗したらミラー（overpass.openstreetmap.fr等）で再試行する。取得した全件をチェーン判定にかけ、個人経営・公共施設・対象外業種（自動車販売等）は外す。OSMは登録がまばらな地域があるため、OSMにないことを店がない証拠にしない。",
"- テナント一覧の洗い方：圏内の商業施設（ショッピングモール・大型商業施設）を先に列挙し、施設ごとに公式テナント一覧・ショップガイドを開いて全テナントを数え、1件ずつチェーン判定と業種基準にかける。既に候補にあるテナント、基準外（金融・保険・不動産・自動車販売・宝くじ・公共施設・医療・契約前提の携帯キャリアショップ等）、個人経営・単独店を除いた残りを候補に加える。テナントは施設の住所と座標で保存する。ロゴは施設公式のテナントロゴ画像を使い、店舗外観写真は使わない。",
"- チラシ集約サイトの見方：トクバイとShufooで市区町村の掲載店舗一覧を開き、スーパーとドラッグストアの掲載店舗を全件数えて候補と突き合わせる。掲載されていない店はチラシ経路では拾えないため、経路1・2で補う。チラシの有無で候補への出入りを決めない。",
"- チェーン判定の基準：同じブランドで複数店舗を展開していること。公式サイトに店舗一覧・店舗検索があるか、同じ店名の店舗が複数確認できるかで判定する。全国チェーンとローカルチェーンは同じ扱い。複数店舗の展開を確認できない店は個人経営として扱い、セール・イベントの候補に入れない。運営会社名や旧ブランド名が店名と違うチェーンは、店名に運営会社・旧名を併記して候補に残す（例：エブリィビッグデー（ビッグ富士））。対象業種は、日常的に利用し、割引やクーポン、体験で得をする業種だけにする。小売（スーパー、ドラッグストア、コンビニ、衣料・生活用品、家電、ホームセンター等）に加え、飲食、美容・理容、エステ・リラクゼーション、整体・接骨、フィットネス、習い事・スクール、レジャー・映画・カラオケ・ボウリング・ゲーム、温泉・日帰り入浴、クリーニング、写真館、ペット関連、ガソリンスタンド、洗車・車検・整備、レンタル、家事代行、小規模な修理を入れる。不動産、葬儀、結婚式場、自動車販売、大規模リフォーム、保険・金融、士業など、高額・低頻度・契約前提のものは入れない。公共・文化施設は入れない。",
"- 半径の判定方法：店の住所をジオコーディングして座標を取り、中心座標からの直線距離が半径以内かで判定する。商業施設テナントは施設の座標で判定する。住所が町名までしか分からない店は、地図・店舗検索で店そのものを特定して座標を取る。圏内か確認できない店は入れない。境界付近（半径の前後200m）は住所の番地まで確認してから判定する。",
"- 検証（正解セットの確認）：洗い出しの最後に、過去に漏れた店と、その地域で確実にあるはずの店を正解セットとして1件ずつ候補リストと突き合わせる。磐田駅・半径5kmの正解セットは、エブリィビッグデー（ビッグ富士）、バロー、マックスバリュ、無印良品、ガソリンスタンド（ENEOS・apollostation・コスモ石油等）、炭焼きレストランさわやか、ミスタードーナツ。別の場所では、その地域で漏れやすいローカルチェーンと施設内テナントを正解セットにする。正解セットの店が候補にない場合は漏れとして扱い、店名を足して済ませず、どの経路で落ちたかを見直してその経路をやり直す。検証結果（正解セットの件数と入っていた件数）は notes に書く。",
`- チェーン一覧を作る対象業種は、次の業種名一覧を全部使う（例ではなく、この一覧そのものが対象業種）。業種名一覧：${SEARCH_GENRES.join("、")}。この一覧にない業種でも、日常的に利用し割引やクーポン、体験で得をするという基準に合えばチェーン一覧に加え、その業種も記録する。逆に一覧の業種は省略しない（圏内に店がなさそうでもチェーンを確認し、0件として記録する）。`,
"- 割引の表示に法的な制限がある分野が基準に合って候補に入る場合は、公式に公表されている企画だけを対象にし、誇大な表現をしない。確認できない割引は載せない。",
"- 洗い出しの記録：経路ごとに、使った検索ワードと確認した件数を saveCandidates の searchLog に [{keyword, checkedCount}] の形で候補リストと一緒に保存する。経路1はチェーンごとに「チェーン名 市区町村名」をワードとし、checkedCount はそのチェーンで確認した店舗数（圏外含む。0件なら0）。経路2は「OpenStreetMap Overpass 半径○km」をワードとし、checkedCount は取得した店の総数。経路3は施設ごとに「施設名 テナント一覧」（checkedCount はテナント総数）と、「トクバイ 市区町村名 掲載店舗」「Shufoo 市区町村名 掲載店舗」（checkedCount は掲載店舗数）。経路ごとの取得件数（候補に加えた件数）と検証結果は notes に書く。記録がない経路は実行していないものとして扱い、記録がない洗い出しは完了とみなさない。毎朝の差分確認で追加検索をした場合は、getCandidates で返る searchLog にそのワードと件数を加え（同じワードは新しい件数で置き換え）、保存し直す。",
"- チェーン一覧は監視対象の上限にしない。一覧にない店でも、経路2・3で見つかり、チェーン判定を通れば候補に入れ、そのチェーン名を一覧に足す。",
"- 前日の一覧にあった店は、翌日も必ず確認する（まず getEdition で前日の一覧を見る）。前日にあって今日載せない項目は、企画が終了したのか確認漏れなのかを区別し、漏れなら載せ直す。終了したものは、その理由を記録する。前日のチェーン店が候補リストにない場合は漏れとして扱う。前日の項目が個人経営のセール・イベントや公共施設のイベントだった場合は、基準変更で対象外になったものとして載せず、その理由を記録する（確認漏れとは区別する）。新店は、オープン日から1ヶ月間は前日分から引き継いで確認し、新店タブに載せ続ける（オープン前は予告、オープン後1ヶ月を過ぎたら載せない）。",
"- 場所と半径が変わっても、同じ方法でその地域の候補を洗い出す。特定の地域の店名を前提にしない。",
"- 確認した店と、載せなかった理由（割引率不足、圏外、根拠リンクなし、企画なし等）を記録し、replaceEdition の notes に、業種ごとの確認済み候補と除外理由の要約を入れる。公式Xの確認結果（確認したチェーン数、基準を満たす企画があったチェーン、企画なしのチェーン数、公式アカウントが確認できなかったチェーン）も notes に入れる。",
"- 漏れが見つかったら、その店名を足して済ませず、洗い出しの経路や業種の分け方のどこで落ちたかを見直し、経路・業種を直して再び洗い出し、候補リストへ反映する。見直した内容は notes に書く。",
"- 全国チェーンのキャンペーンは、圏内に実施店舗がある場合だけ載せ、店名に圏内の店舗名を付ける（例：「○○ △△店」）。",
"- デリバリーは、中心周辺が配達エリアに入るものだけ載せる。",
"- セールは割引率25%以上（実質25%以上含む：半額、1個買うと1個もらえる、25%以上のポイント還元、定価との比較で25%以上と計算できる値引き）のみ。割引率が確認できないもの（「特価」「セール開催中」だけのもの等）は載せない。",
"- 公式X（旧Twitter）のクーポン・キャンペーンは、セール確認の正式な経路として必ず確認する。監視リストの全チェーンについて、そのチェーンの公式Xアカウントのクーポン・キャンペーン投稿を確認する（下の1.本部キャンペーン層に含める。飲食チェーンは3.飲食層でも確認する）。公式Xアカウントが確認できないチェーン、公式アカウントはあるが基準を満たす企画がないチェーンは、その旨を notes に記録する（確認したチェーン数と、企画なし・公式アカウントなしの内訳）。記録がないチェーンは未確認として扱う。",
"- X由来の情報は、そのチェーンの公式アカウントの投稿か、公式ページや報道で裏が取れるものだけ載せる。個人の投稿、まとめアカウントの投稿、真偽不明の情報は載せない。公式アカウントかどうかは、公式サイトからリンクされているか、公式サイト・報道でそのハンドルが公式と明記されているかで確認し、同名の非公式アカウントやなりすましアカウントの投稿は使わない。",
"- X限定クーポン（公式X投稿のQRコード・2次元コードを券売機やレジで提示するもの、投稿画面の提示で割引になるもの等）も、割引率25%以上・チェーン店だけ・半径以内・根拠リンクありの基準を満たせば載せる。detail には期間に続けて利用方法（例：「公式X投稿のQRコードを券売機にかざす」）を書く。根拠リンクは公式X投稿のURLを優先し、投稿URLが取得できない場合はその投稿を引用・紹介している報道記事や公式ページのURLを付ける。終了日が未定のXクーポンは、detail に「終了日未定」と書き、前日の一覧にあったものは終了が確認できるまで引き継いで確認する（X由来であることを理由に外さない）。抽選型・フォロー＆リポスト型で、割引率25%以上と計算できないものは載せない。",
"- クーポンコードがある企画は、公式ページ・公式X投稿等で確認できたコードを couponCode にそのまま入れる（画面ではタップでコピーできる形で表示される）。確認できないコードは推測で作らない。コードがない項目は couponCode を省略する。コードを title や detail に重ねて書かない。",
"- 各項目に根拠リンク（公式ページ・公式X投稿等のURL）を1つ付ける。リンクのない項目は載せない。割引率・価格・日程は公式ページ、公式X投稿、チラシ、またはそれらを引用する報道で確認できたものだけ書く。確認できない数字は書かない。",
"- 各項目の画像（imageUrl）は、「店名 ロゴ」で検索して取得するお店のロゴ・看板の画像にする。公式サイトのロゴを優先する。同じチェーンの項目は同じロゴでよく、店舗名がある項目はそのチェーンのロゴでよい。セールの告知画像、商品写真、料理写真、チラシ画像、看板・外観の写真は使わない。アイコンはお店のロゴで統一する。別の店・別のチェーンのロゴ、生成画像、サイト共通の汎用画像も使わない。店名が合っているか必ず確認する。どうしてもロゴが確認できない項目だけ imageUrl を省略する（店名の頭文字表示になる）。看板・外観の写真で代用しない。期限切れになる署名付きURLや一時的なCDNリンクは使わず、安定した公開URLを使う。画像はサーバーが取得して保存するので、画面が外部サイトから直接読み込むことはない。ロゴ画像の周りの白・透明の余白は、サーバーが保存時に自動で切り取ってロゴ本体が枠いっぱいに表示されるようにするので、余白の多い画像でもよいが、ロゴ本体が大きく写っている画像を優先する。形式はPNG・JPEG・WebP・GIFのいずれか。",
"",
"",
"1. 本部キャンペーン層：洗い出した候補のチェーンについて、本部の公式ニュースリリース／キャンペーンページと、そのチェーンの公式Xアカウントのクーポン・キャンペーン投稿を確認する（コンビニ等の全国チェーンを含む）。公式Xの確認は全チェーンが対象で、公式アカウントが確認できないチェーンと、基準を満たす企画がなかったチェーンを記録する。",
"2. 店舗・施設層：圏内の大型商業施設・スーパー・ホームセンター・家電・衣料・ドラッグストア等の公式お知らせとチラシ（トクバイ等）を確認する。洗い出した候補のスーパー・衣料・生活用品店は、すべて公式お知らせとチラシを確認し、その店舗のセール・割引企画を見る。週替わり価格の衣料チェーン（例：ユニクロの期間限定価格、GUのアプリ会員様特別価格）は金曜〜木曜の週替わりなので、通常価格と限定価格から割引率を計算し、25%以上の代表品目があれば載せる。他の衣料チェーンも同じ形で確認する。",
"3. 飲食層：圏内の飲食チェーン店（全国チェーンとローカルチェーン）。公式プレスリリース、キャンペーンページ、公式Xアカウントのクーポン・キャンペーン投稿で確認する（飲食チェーンは公式X限定クーポンが多いため、公式Xの確認を省略しない）。個人経営の飲食店のセール・イベントは確認対象にしない（新店だけ5で拾う）。定例日（例：丸亀製麺「釜揚げうどんの日」毎月1日半額）は当日と前日に必ず確認し、前日分はセールカテゴリに予告（isPreview=true）として入れる。",
"4. 閉店チェック：チェーン店について、商業施設のお知らせ欄の閉店情報、地元メディアの閉店記事、ウェブ検索で閉店・閉店セールを確認する。個人経営の閉店・閉店セールは載せない。閉店日が未来のものはセールカテゴリに予告（isPreview=true）として入れ、detailに閉店日を書く。",
"5. 新店チェック：チェーン店と個人経営の両方について、商業施設のオープン・リニューアル欄、地元メディアの新店記事、ウェブ検索で新規・リニューアル・移転オープンを確認する。個人経営のオープン記念セールは新店として扱う範囲で載せる。新店の表示期間は、オープン前は予告（isPreview=true）として新店カテゴリに入れ、オープン日から1ヶ月間、新店タブに表示する。オープン後1ヶ月を過ぎたら表示しない（載せない）。detailの先頭にオープン日を必ず書く。",
"6. その他ジャンル：自治体・キャッシュレス還元、デリバリーアプリ（Uber Eats・出前館等）、娯楽、美容・サロン、リユース・買取、クリーニング、フィットネス・入浴施設のチェーン店の割引・入会キャンペーンを公式発表で確認する。自治体・キャッシュレス還元は、圏内のチェーン店で使えるものだけ載せる。ガソリンスタンドは業種として洗い出した候補について、給油割引・クーポン・ポイント企画を公式発表で確認する（特定の店名に固定しない。セールの割引率25%以上の基準はそのまま適用し、ガソリン価格そのものの相場は載せない）。",
"7. リリース横断：PR TIMES等を「半額」「クーポン祭り」「キャンペーン」等で横断検索し、圏内に店舗があるチェーン事業者の発表を拾う。あわせて「公式X クーポン」「X限定クーポン」等で横断検索し、監視リストのチェーンの公式Xクーポン・キャンペーンの拾い漏れを探す（見つけたものは公式アカウントの投稿か、公式ページ・報道で裏が取れるものだけ載せる）。個人経営の発表は、新店のものだけ拾う。最後にウェブ検索で拾い漏れを探す。",
"",
"",
"- セールとイベントに載せるのはチェーン店（ローカルチェーンを含む）だけ。新店には個人経営も載せる。カテゴリはセール／イベント／新店の3つだけ。「予告」カテゴリはない。まだ始まっていないものは、内容に合うカテゴリに入れて isPreview=true にする（画面では「予告」バッジが付く）。セールの予告はセール、イベントの予告はイベント、新店の予告は新店に入れる。予告の detail には開始日・オープン日・閉店日などの日付を必ず書く。",
"- セールは、期間に今日が含まれるものを通常の項目として載せる。終了済みは載せない。開始日が未来のセールはセールカテゴリに予告として入れる。割引率25%以上の基準は予告のセールにも適用する。",
"- イベントは今日開催のものと、今後7日以内に始まるものを通常の項目として載せる。それより先に始まるイベントを先行して載せる場合は、イベントカテゴリに予告として入れる。",
"- 基準を満たすセールが0件の日は、セール0件のまま保存する（無理に埋めない）。",
"",
"",
`- replaceEdition に dateLabel（例：「12/13（日）」）、dateIso（今日の日付 YYYY-MM-DD）、place は「${place}」、radiusKm は ${radiusKm}、notes（注記。業種ごとの確認済み候補、載せなかった理由の要約、公式Xを確認したチェーン数と企画の有無・公式アカウントなしの内訳、前日から消えた項目の理由、漏れを見つけて見直した経路・業種を入れる）、items を渡す。`,
"- items の各項目は category（sale=セール / event=イベント / new_store=新店）、isPreview（予告なら true、通常は false か省略）、store（店名。圏内店舗名まで）、title（内容の要点。なければ空文字。割引率・価格・お得表現は「50%増量」「30%OFF」「半額」「649円」のように数字・言葉のまま含める。画面ではその部分が取り出されてカード右側に大きく表示され、内容の段には重ねて表示されない。価格の変化は detail に「869円→649円」の形で書くと、右側の価格の下に通常価格として表示される）、detail（先頭に期間・日付を書き、「・」で区切って価格・場所などの説明を続ける1行。例：「12/2〜12/13・お値段そのまま50%増量」「発券12/8〜12/14・引換12/15〜12/21」。予告は開始日・オープン日・閉店日を先頭に書く。画面では期間が店名・内容の下に太字で表示される。「本日開催」「明日終了」「明日開催」「今日終了」「本日終了」「本日開始」に当たる場合は、その言葉を detail の最後に「・」区切りの独立した部分として含める。画面ではその言葉自体は表示されず、明日終了は期間が黄色の丸いバッジに、本日終了・今日終了は赤系の丸いバッジになる。本文からは取り除かれるので、説明文の中に同じ言葉を重ねて書かない）、url（根拠リンク1つ）、couponCode（クーポンコードがある企画だけ、確認できたコードそのまま。なければ省略）、imageUrl（「店名 ロゴ」で検索した店のロゴ画像URL。公式優先。セール・商品・料理・看板・外観の写真は不可。確認できなければ省略）。",
"- 「新着」バッジはサーバーが前日の一覧（同じ店・同じ内容があるか）と比較して自動で付ける。項目に新着かどうかを書く必要はない。",
"- 並びはセール→イベント→新店の順。各カテゴリ内は、通常の項目を終了・開催が近い順に先に並べ、予告の項目はその後ろに開始・オープン・閉店が近い順に並べる。",
"- 調査が完了しなかった場合や、基準を満たす項目を1件も確認できなかった場合は、replaceEdition を呼ばずに終了する（前回の表示が残る）。推測で項目を作らない。",
].join("\n");
}

/**
 * Repairs stored deal-item icons onto the recorded chain logos:
 * an item whose store has a table logo gets it fetched,
 * margin-trimmed, and stored in owned blob storage, replacing a
 * supplied photo, placeholder, or dead URL (the cause of logos
 * silently not showing). A photo with no confirmed logo is
 * cleared to the initial-letter fallback; an existing logo not in
 * the table is kept. Safe to run again.
 */
async function unifyDealLogos(ctx: Ctx): Promise<{
total: number;
logo: number;
fallback: number;
replaced: number;
cleared: number;
failed: number;
}> {
const db = ctx.db<typeof schema>();
const items = await db.select().from(schema.dealItems);
const uniqueUrls = [
...new Set(
items
.map((item) => logoForStore(item.store)?.url)
.filter((url): url is string => typeof url === "string"),
),
];
const fetchedByUrl = new Map<string, { key: string; trimmed: boolean } | null>();
await Promise.all(
uniqueUrls.map(async (url) => {
fetchedByUrl.set(url, await fetchImageToBlob(ctx, url, "logo"));
}),
);
let replaced = 0;
let cleared = 0;
let failed = 0;
for (const item of items) {
const found = logoForStore(item.store);
if (found) {
if (
item.imageKind === "logo" &&
item.imageUrl === found.url &&
item.imageBlobKey
) {
continue;
}
const fetched = fetchedByUrl.get(found.url) ?? null;
if (!fetched) {
failed += 1;
if (item.imageKind === "photo" && item.imageBlobKey) {
// A photo must not stay even when the logo fetch fails.
await db
.update(schema.dealItems)
.set({ imageUrl: null, imageBlobKey: null, imageKind: "logo" })
.where(eq(schema.dealItems.id, item.id));
cleared += 1;
}
continue;
}
await db
.update(schema.dealItems)
.set({
imageUrl: found.url,
imageBlobKey: fetched.key,
imageKind: "logo",
})
.where(eq(schema.dealItems.id, item.id));
replaced += 1;
} else if (item.imageKind === "photo" && item.imageBlobKey) {
await db
.update(schema.dealItems)
.set({ imageUrl: null, imageBlobKey: null, imageKind: "logo" })
.where(eq(schema.dealItems.id, item.id));
cleared += 1;
}
}
const after = await db.select().from(schema.dealItems);
const logoCount = after.filter(
(item) => item.imageKind === "logo" && item.imageBlobKey,
).length;
return {
total: after.length,
logo: logoCount,
fallback: after.length - logoCount,
replaced,
cleared,
failed,
};
}

/**
 * Merges recorded sweep/rebuild additions into the saved candidate
 * list once (matched by store name, so re-running adds nothing),
 * fetching logos (recorded chain logo table first, then the
 * supplied logo URL), repairing logos of already-saved additions
 * that have none, merging the route search-log entries, and
 * regenerating the static fallback map image.
 */
async function mergeCandidateAdditions(
ctx: Ctx,
additions: Array<{
store: string;
genre: string;
address: string | null;
lat: number | null;
lng: number | null;
url?: string | null;
logoUrl?: string | null;
}>,
searchLog: SearchLogEntry[],
): Promise<{ added: number }> {
const db = ctx.db<typeof schema>();
const meta = await loadCandidateMeta(ctx);
if (!meta) return { added: 0 };
const existing = await loadCandidateRows(ctx);
const existingByName = new Map(existing.map((row) => [row.store, row]));
const fresh = additions.filter((addition) => !existingByName.has(addition.store));
const logos = await resolveCandidateLogos(
ctx,
fresh.map((addition) => ({
store: addition.store,
supplied: addition.logoUrl ?? null,
previous: null,
})),
);
const startOrder =
existing.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1;
if (fresh.length > 0) {
await db.insert(schema.candidateStores).values(
fresh.map((addition, index) => ({
store: addition.store,
genre: addition.genre,
address: addition.address,
lat: addition.lat,
lng: addition.lng,
url: addition.url ?? null,
imageUrl: logos[index]?.imageUrl ?? null,
imageBlobKey: logos[index]?.imageBlobKey ?? null,
sortOrder: startOrder + index,
})),
);
}
const repair = additions.filter((addition) => {
const row = existingByName.get(addition.store);
return row !== undefined && !row.imageBlobKey;
});
if (repair.length > 0) {
const repairLogos = await resolveCandidateLogos(
ctx,
repair.map((addition) => ({
store: addition.store,
supplied: addition.logoUrl ?? null,
previous: existingByName.get(addition.store) ?? null,
})),
);
for (const [index, addition] of repair.entries()) {
const row = existingByName.get(addition.store);
const logo = repairLogos[index];
if (!row || !logo) continue;
if (logo.imageUrl !== row.imageUrl || logo.imageBlobKey !== row.imageBlobKey) {
await db
.update(schema.candidateStores)
.set({ imageUrl: logo.imageUrl, imageBlobKey: logo.imageBlobKey })
.where(eq(schema.candidateStores.id, row.id));
}
}
}
const merged = new Map(
parseSearchLog(meta.searchLog).map((entry) => [entry.keyword, entry]),
);
for (const entry of searchLog) {
merged.set(entry.keyword, entry);
}
await db
.update(schema.candidateMeta)
.set({
searchLog: JSON.stringify([...merged.values()]),
updatedAt: new Date(),
})
.where(eq(schema.candidateMeta.id, 1));
await refreshMapFallback(ctx);
return { added: fresh.length };
}

export const Actions = {
getEdition: defineAction({
description:
"Returns the saved place/radius settings, the latest daily deals edition gathered for its stated condition, the stores removed with リストから外す (map tab), the sale items hidden with このセールを非表示 (keyed by store + title; the store stays on the watch list), the items pinned to the top of their tab （ピン留め, keyed by category + store + title), and the refresh status.",
request: z.object({}),
response: z.object({
settings: settingsSchema,
edition: editionSchema.nullable(),
excludedStores: z.array(z.string()),
hiddenSales: z.array(hiddenSaleSchema),
pinnedItems: z.array(pinnedItemSchema),
status: refreshStatusSchema,
}),
async handler(ctx) {
return {
settings: await loadSettings(ctx),
edition: await loadEdition(ctx),
excludedStores: await loadExcludedStores(ctx),
hiddenSales: await loadHiddenSales(ctx),
pinnedItems: await loadPinnedItems(ctx),
status: await refreshStatus(ctx, REFRESH_KEY),
};
},
}),

getSettings: defineAction({
description:
"Returns the saved center place, radius in km, and whether the first-run tutorial is done.",
request: z.object({}),
response: settingsSchema,
async handler(ctx) {
return loadSettings(ctx);
},
}),

updateSettings: defineAction({
description:
"Saves the center place (station, area, or address name) and radius in km (1-20) used for the heading and the morning refresh.",
request: z.object({
place: z.string().trim().min(1).max(100),
radiusKm: z.number().int().min(1).max(20),
}),
response: settingsSchema,
async handler(ctx, args) {
const current = await loadSettings(ctx);
const saved = await saveSettings(ctx, {
place: args.place,
radiusKm: args.radiusKm,
tutorialDone: current.tutorialDone,
});
if (args.radiusKm !== current.radiusKm) {
// Do not rebuild the static map image here: fetching it took
// seconds and blocked the save. Clear it; the client rebuilds
// it in the background via regenerateMapFallback.
await clearMapFallback(ctx);
}
ctx.invalidateQueries();
return saved;
},
}),

completeTutorial: defineAction({
description:
"Marks the first-run tutorial done and saves the chosen center place and radius in km (pass the defaults to skip).",
request: z.object({
place: z.string().trim().min(1).max(100),
radiusKm: z.number().int().min(1).max(20),
}),
response: settingsSchema,
async handler(ctx, args) {
const saved = await saveSettings(ctx, {
place: args.place,
radiusKm: args.radiusKm,
tutorialDone: true,
});
ctx.invalidateQueries();
return saved;
},
}),

replaceEdition: defineAction({
description:
"Replaces the stored daily edition with the given date, place, radius, notes, and items (each item may carry a couponCode when the source publishes one; 新着 flags are computed server-side against the previous edition). Rejects data whose place/radius differ from the saved settings, and items without a source link.",
privileged: [imageContracts.trimLogoImage],
request: z.object({
dateLabel: z.string().trim().min(1).max(50),
dateIso: z
.string()
.trim()
.regex(/^\d{4}-\d{2}-\d{2}$/, "日付は YYYY-MM-DD で指定してください"),
place: z.string().trim().min(1).max(100),
radiusKm: z.number().int().min(1).max(20),
notes: z.array(z.string().trim().min(1).max(1000)).max(10).default([]),
items: z.array(itemInputSchema).max(300),
}),
response: z.object({
ok: z.boolean(),
counts: z.object({
sale: z.number().int(),
event: z.number().int(),
new_store: z.number().int(),
total: z.number().int(),
}),
withImage: z.number().int(),
droppedExcluded: z.number().int(),
}),
async handler(ctx, args) {
const settings = await loadSettings(ctx);
if (args.place!== settings.place || args.radiusKm!== settings.radiusKm) {
throw new Error(
`条件が保存済みの設定（${settings.place}から半径${settings.radiusKm}km）と食い違うため保存しませんでした`,
);
}
if (args.items.length === 0) {
throw new Error("項目が0件のため保存しませんでした");
}
const excluded = await loadExcludedStores(ctx);
const keptItems = args.items.filter(
(item) => !isExcludedStore(item.store, excluded),
);
const droppedExcluded = args.items.length - keptItems.length;
if (keptItems.length === 0) {
throw new Error("リストから外したお店の項目だけのため保存しませんでした");
}
const editionData = { ...args, items: keptItems };
let withImage = 0;
const status = await finishBackgroundRefresh(ctx, REFRESH_KEY, {
label: "近所のオトク情報",
data: editionData,
isEmpty: () => false,
save: async (data) => {
withImage = (await storeEdition(ctx, data)).withImage;
},
});
void status;
ctx.invalidateQueries();
const counts = { sale: 0, event: 0, new_store: 0, total: 0};
for (const item of keptItems) {
counts[item.category] += 1;
counts.total += 1;
}
return { ok: true, counts, withImage, droppedExcluded};
},
}),

appendEditionItems: defineAction({
description:
"Adds items to the currently stored edition without replacing it (for deals found after the morning refresh, e.g. an official-X coupon). Items already in the edition (same store and title) and items for excluded stores are skipped, so calling it again with the same items adds nothing. Each item may name afterStore to be inserted right after that store's item; otherwise it goes at the end of its category's non-preview items (preview items at the end of their category). Added items are marked 新着 and get the recorded chain logo.",
privileged: [imageContracts.trimLogoImage],
request: z.object({
items: z
.array(
itemInputSchema.extend({
afterStore: z.string().trim().min(1).max(200).optional(),
}),
)
.min(1)
.max(50),
}),
response: z.object({
ok: z.boolean(),
added: z.number().int(),
addedStores: z.array(z.string()),
skippedDuplicates: z.number().int(),
droppedExcluded: z.number().int(),
withImage: z.number().int(),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const editions = await db
.select()
.from(schema.editions)
.orderBy(desc(schema.editions.id))
.limit(1);
const edition = editions[0];
if (!edition) {
throw new Error("表示中の一覧がないため追加できませんでした");
}
const excluded = await loadExcludedStores(ctx);
const kept = args.items.filter((item) => !isExcludedStore(item.store, excluded));
const droppedExcluded = args.items.length - kept.length;
const itemKey = (store: string, title: string) =>
`${store.replace(/[\s　]+/g, " ").trim()}\n${title.replace(/[\s　]+/g, " ").trim()}`;
const existing = await db
.select()
.from(schema.dealItems)
.where(eq(schema.dealItems.editionId, edition.id))
.orderBy(asc(schema.dealItems.sortOrder));
const seen = new Set(existing.map((item) => itemKey(item.store, item.title)));
const fresh = kept.filter((item) => {
const key = itemKey(item.store, item.title);
if (seen.has(key)) return false;
seen.add(key);
return true;
});
const skippedDuplicates = kept.length - fresh.length;
// Resolve logos the same way storeEdition does: the recorded chain
// logo table wins, the supplied imageUrl is only a fallback.
const resolved = await Promise.all(
fresh.map(async (item) => {
const candidates = [logoForStore(item.store)?.url ?? null, item.imageUrl].filter(
(url, index, all): url is string =>
typeof url === "string" && url.length > 0 && all.indexOf(url) === index,
);
for (const url of candidates) {
const fetched = await fetchImageToBlob(ctx, url, "logo");
if (fetched) return { item, imageUrl: url, imageBlobKey: fetched.key };
}
return { item, imageUrl: candidates[0] ?? null, imageBlobKey: null as string | null };
}),
);
// Insert one by one so each insertion point sees the previous ones.
// sortOrder is renumbered over the whole edition at the end.
const ordered = existing.map((item) => ({ id: item.id, category: item.category, isPreview: item.isPreview === 1, store: item.store }));
const insertedIds: number[] = [];
for (const { item, imageUrl, imageBlobKey } of resolved) {
const [row] = await db
.insert(schema.dealItems)
.values({
editionId: edition.id,
category: item.category,
isPreview: item.isPreview ? 1 : 0,
isNew: 1,
couponCode: item.couponCode ?? null,
store: item.store,
title: item.title,
detail: item.detail,
url: item.url,
imageUrl,
imageBlobKey,
imageKind: "logo",
sortOrder: Number.MAX_SAFE_INTEGER,
})
.returning();
if (!row) throw new Error("追加できませんでした");
insertedIds.push(row.id);
let insertAt = -1;
if (item.afterStore) {
const anchor = item.afterStore;
for (let i = ordered.length - 1; i >= 0; i -= 1) {
const candidate = ordered[i];
if (candidate && candidate.category === item.category && candidate.store.startsWith(anchor)) {
insertAt = i + 1;
break;
}
}
}
if (insertAt < 0) {
for (let i = ordered.length - 1; i >= 0; i -= 1) {
const candidate = ordered[i];
if (
candidate &&
candidate.category === item.category &&
(item.isPreview || !candidate.isPreview)
) {
insertAt = i + 1;
break;
}
}
}
if (insertAt < 0) insertAt = ordered.length;
ordered.splice(insertAt, 0, {
id: row.id,
category: item.category,
isPreview: item.isPreview,
store: item.store,
});
}
if (insertedIds.length > 0) {
const statements: BatchItem<"sqlite">[] = ordered.map((entry, index) =>
db
.update(schema.dealItems)
.set({ sortOrder: index })
.where(eq(schema.dealItems.id, entry.id)),
);
const [first, ...rest] = statements;
if (first) await db.batch([first, ...rest]);
}
ctx.invalidateQueries();
return {
ok: true,
added: insertedIds.length,
addedStores: fresh.map((item) => item.store),
skippedDuplicates,
droppedExcluded,
withImage: resolved.filter((entry) => entry.imageBlobKey).length,
};
},
}),

refreshDeals: defineAction({
description:
"Starts the morning refresh: an agent researches today's deals within the saved place and radius and saves them through replaceEdition. The previous edition stays visible until the new one arrives.",
request: z.object({}),
response: z.object({ status: refreshStatusSchema}),
async handler(ctx) {
const settings = await loadSettings(ctx);
const status = await startBackgroundRefresh(ctx, REFRESH_KEY, {
message: refreshMessage(settings.place, settings.radiusKm, await loadExcludedStores(ctx)),
expectsAction: "replaceEdition",
label: "近所のオトク情報",
});
ctx.invalidateQueries();
return { status};
},
}),

excludeStore: defineAction({
description:
"Removes a store from the list （リストから外す, offered only on the map tab): its items disappear from the list, the map, and the watch list, and future refreshes exclude it. Pass the store name exactly as shown on the item (branch name included when present). To hide a single sale without removing the store, use hideSale instead.",
request: z.object({ store: z.string().trim().min(1).max(200) }),
response: z.object({ store: z.string(), excludedStores: z.array(z.string()) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.insert(schema.excludedStores)
.values({ store: args.store })
.onConflictDoNothing();
// Rebuilding the static map image here (an external fetch) made
// リストから外す take about five seconds. Clear the stale image
// and return at once; the client rebuilds it in the background
// via regenerateMapFallback.
await clearMapFallback(ctx);
ctx.invalidateQueries();
return { store: args.store, excludedStores: await loadExcludedStores(ctx) };
},
}),

restoreStore: defineAction({
description:
"Restores a store removed with リストから外す so its items show again and future refreshes include it.",
request: z.object({ store: z.string().trim().min(1).max(200) }),
response: z.object({ store: z.string(), excludedStores: z.array(z.string()) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.delete(schema.excludedStores)
.where(eq(schema.excludedStores.store, args.store));
await clearMapFallback(ctx);
ctx.invalidateQueries();
return { store: args.store, excludedStores: await loadExcludedStores(ctx) };
},
}),

hideSale: defineAction({
description:
"Hides one sale item （このセールを非表示, left flick on the セール tab), keyed by store + title so the same sale stays hidden across the morning refresh. Only that sale is hidden: the store stays on the watch list and its other sales still show. Pass the store, title, and detail exactly as shown on the item. Restore it with restoreHiddenSale.",
request: z.object({
store: z.string().trim().min(1).max(200),
title: z.string().max(500),
detail: z.string().max(1000),
}),
response: z.object({ hiddenSales: z.array(hiddenSaleSchema) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.insert(schema.hiddenSales)
.values({ store: args.store, title: args.title, detail: args.detail })
.onConflictDoUpdate({
target: [schema.hiddenSales.store, schema.hiddenSales.title],
set: { detail: args.detail },
});
ctx.invalidateQueries();
return { hiddenSales: await loadHiddenSales(ctx) };
},
}),

restoreHiddenSale: defineAction({
description:
"Restores a sale item hidden with このセールを非表示 so it shows again in the セール tab.",
request: z.object({
store: z.string().trim().min(1).max(200),
title: z.string().max(500),
}),
response: z.object({ hiddenSales: z.array(hiddenSaleSchema) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.delete(schema.hiddenSales)
.where(
and(
eq(schema.hiddenSales.store, args.store),
eq(schema.hiddenSales.title, args.title),
),
);
ctx.invalidateQueries();
return { hiddenSales: await loadHiddenSales(ctx) };
},
}),

setPinned: defineAction({
description:
"Pins an item to the top of its tab （ピン留め, pinned: true) or unpins it (pinned: false, returning it to its original position). The pin is keyed by category + store + title (pass the item's title exactly as stored; for a map-tab store use category \"map\" and an empty title), so it survives the morning refresh replacing the edition: the same store and content stay pinned at the top.",
request: z.object({
category: z.enum(["sale", "event", "new_store", "map"]),
store: z.string().trim().min(1).max(200),
title: z.string().max(500),
pinned: z.boolean(),
}),
response: z.object({
pinnedItems: z.array(pinnedItemSchema),
pinnedStores: z.array(z.string()),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
if (args.pinned) {
await db
.insert(schema.pinnedItems)
.values({ category: args.category, store: args.store, title: args.title })
.onConflictDoNothing();
} else {
await db
.delete(schema.pinnedItems)
.where(
and(
eq(schema.pinnedItems.category, args.category),
eq(schema.pinnedItems.store, args.store),
eq(schema.pinnedItems.title, args.title),
),
);
}
ctx.invalidateQueries();
const pinnedItems = await loadPinnedItems(ctx);
return {
pinnedItems,
pinnedStores: pinnedItems
.filter((item) => item.category === "map")
.map((item) => item.store),
};
},
}),

regenerateMapFallback: defineAction({
description:
"Rebuilds the stored static fallback map image (center, radius circle, pins for the watch list excluding stores removed with リストから外す) and returns whether an image is stored. The client calls this in the background after リストから外す / 戻す / a radius change, so those taps return immediately instead of waiting for the external static-map fetch.",
request: z.object({}),
response: z.object({ fallback: z.boolean() }),
async handler(ctx) {
const fallback = await refreshMapFallback(ctx);
ctx.invalidateQueries();
return { fallback };
},
}),

getCandidates: defineAction({
description:
"Returns the saved candidate store list (chain stores only, including local chains, for sale/event monitoring; genre-by-genre enumeration for the saved place/radius, reused every morning) with its condition, last full-enumeration date, the center coordinates, each store's saved coordinates (lat/lng, null when unresolved), and each store's saved logo source URL (logoUrl, null when unconfirmed). Carry the coordinates and logoUrl forward into saveCandidates instead of re-resolving them; only resolve coordinates for new, moved, or address-changed stores, and only search a logo for newly added stores. Also returns searchLog: every search word actually used in the last full enumeration with the number of results checked per word, kept with the candidate list for later verification. Empty candidates or a condition mismatch means a full enumeration is needed. Independently owned stores are not candidates; they appear only as new-store items.",
request: z.object({}),
response: z.object({
place: z.string().nullable(),
radiusKm: z.number().int().nullable(),
enumeratedDateIso: z.string().nullable(),
centerLat: z.number().nullable(),
centerLng: z.number().nullable(),
searchLog: searchLogSchema,
candidates: z.array(
z.object({
store: z.string(),
genre: z.string(),
address: z.string().nullable(),
lat: z.number().nullable(),
lng: z.number().nullable(),
url: z.string().nullable(),
logoUrl: z.string().nullable(),
}),
),
}),
async handler(ctx) {
const meta = await loadCandidateMeta(ctx);
const rows = await loadCandidateRows(ctx);
return {
place: meta?.place ?? null,
radiusKm: meta?.radiusKm ?? null,
enumeratedDateIso: meta?.enumeratedDateIso ?? null,
centerLat: meta?.centerLat ?? null,
centerLng: meta?.centerLng ?? null,
searchLog: parseSearchLog(meta?.searchLog),
candidates: rows.map((row) => ({
store: row.store,
genre: row.genre,
address: row.address,
lat: row.lat,
lng: row.lng,
url: row.url,
logoUrl: row.imageUrl,
})),
};
},
}),

saveCandidates: defineAction({
description:
"Saves the candidate store list (chain stores only, including local chains; no independently owned stores or public facilities) for the saved place/radius, replacing the previous list. Pass enumeratedDateIso as today after a full genre-by-genre enumeration (first run, condition change, or weekly rebuild), or keep the previous enumeratedDateIso for a daily diff update (new/closed/relocated only). Include centerLat/centerLng for the center place and lat/lng per store resolved from its address (mall tenants may use the facility coordinates); omit lat/lng when a store's coordinates cannot be confirmed — never guess or use a town/city centroid. Coordinates already saved are carried forward by the server when omitted for the same store and address, so do not re-resolve them every day. Include logoUrl per store (the store logo found by 「店名 ロゴ」 search, official first; never a sale, product, food, signage, or storefront photo, and never another store's logo) for the map-tab list; carry the saved logoUrl from getCandidates forward and only search logos for newly added stores. Omit logoUrl when no logo can be confirmed (the list shows the initial letter). The server fetches, margin-trims, and stores the logo bytes. After a full enumeration, pass searchLog with every search word actually used (place name + genre and district name + genre, for the full genre list in the refresh instructions) and how many results were checked per word (0 when none), plus the other routes used (mall tenant lists, flyer aggregators, official store guides) as keyword entries; it is saved with the candidate list so the enumeration can be verified later. Omit searchLog on a daily diff update to carry the saved log forward, or pass the merged log when additional searches were run.",
privileged: [imageContracts.trimLogoImage],
request: z.object({
place: z.string().trim().min(1).max(100),
radiusKm: z.number().int().min(1).max(20),
enumeratedDateIso: z
.string()
.trim()
.regex(/^\d{4}-\d{2}-\d{2}$/, "日付は YYYY-MM-DD で指定してください"),
centerLat: z.number().min(-90).max(90).nullable().optional().default(null),
centerLng: z.number().min(-180).max(180).nullable().optional().default(null),
searchLog: searchLogSchema.optional(),
candidates: z
.array(
z.object({
store: z.string().trim().min(1).max(200),
genre: z.string().trim().min(1).max(100),
address: z.string().trim().max(300).nullable().optional().default(null),
lat: z.number().min(-90).max(90).nullable().optional().default(null),
lng: z.number().min(-180).max(180).nullable().optional().default(null),
url: z
.string()
.trim()
.max(2000)
.refine((v) => /^https?:\/\/\S+$/.test(v), {
message: "URLはhttp/httpsのURLで指定してください",
})
.nullable()
.optional()
.default(null),
logoUrl: z
.string()
.trim()
.max(2000)
.refine((v) => /^https?:\/\/\S+$/.test(v), {
message: "ロゴ画像URLはhttp/httpsのURLで指定してください",
})
.nullable()
.optional()
.default(null),
}),
)
.min(1)
.max(1000),
}),
response: z.object({
ok: z.boolean(),
total: z.number().int(),
pinned: z.number().int(),
unpinned: z.number().int(),
withLogo: z.number().int(),
searchLogCount: z.number().int(),
}),
async handler(ctx, args) {
const settings = await loadSettings(ctx);
if (args.place !== settings.place || args.radiusKm !== settings.radiusKm) {
throw new Error(
`条件が保存済みの設定（${settings.place}から半径${settings.radiusKm}km）と食い違うため保存しませんでした`,
);
}
const db = ctx.db<typeof schema>();
// Coordinates are resolved once and carried forward: when the caller
// omits them for a store whose name and address are unchanged, keep
// the stored pair instead of dropping the pin.
const previousMeta = await loadCandidateMeta(ctx);
const previousRows = await loadCandidateRows(ctx);
const previousByStore = new Map(previousRows.map((row) => [row.store, row]));
const resolved = args.candidates.map((candidate) => {
let lat = candidate.lat ?? null;
let lng = candidate.lng ?? null;
if (lat === null || lng === null) {
lat = null;
lng = null;
const previous = previousByStore.get(candidate.store);
if (
previous &&
previous.lat !== null &&
previous.lng !== null &&
(previous.address ?? null) === (candidate.address ?? null)
) {
lat = previous.lat;
lng = previous.lng;
}
}
return { ...candidate, lat, lng };
});
const logos = await resolveCandidateLogos(
ctx,
resolved.map((candidate) => ({
store: candidate.store,
supplied: candidate.logoUrl ?? null,
previous: previousByStore.get(candidate.store) ?? null,
})),
);
const centerLat =
args.centerLat ??
(previousMeta && previousMeta.place === args.place
? previousMeta.centerLat
: null);
const centerLng =
args.centerLng ??
(previousMeta && previousMeta.place === args.place
? previousMeta.centerLng
: null);
const metaValues = {
id: 1,
place: args.place,
radiusKm: args.radiusKm,
enumeratedDateIso: args.enumeratedDateIso,
centerLat,
centerLng,
fallbackImageBlobKey: previousMeta?.fallbackImageBlobKey ?? null,
searchLog: args.searchLog
? JSON.stringify(args.searchLog)
: (previousMeta?.searchLog ?? null),
updatedAt: new Date(),
};
const statements: BatchItem<"sqlite">[] = [
db.delete(schema.candidateStores),
db
.insert(schema.candidateMeta)
.values(metaValues)
.onConflictDoUpdate({ target: schema.candidateMeta.id, set: metaValues }),
db.insert(schema.candidateStores).values(
resolved.map((candidate, index) => ({
store: candidate.store,
genre: candidate.genre,
address: candidate.address ?? null,
lat: candidate.lat,
lng: candidate.lng,
url: candidate.url ?? null,
imageUrl: logos[index]?.imageUrl ?? null,
imageBlobKey: logos[index]?.imageBlobKey ?? null,
sortOrder: index,
})),
),
];
const [first, ...rest] = statements;
if (first) await db.batch([first, ...rest]);
await refreshMapFallback(ctx);
ctx.invalidateQueries();
const pinned = resolved.filter(
(candidate) => candidate.lat !== null && candidate.lng !== null,
).length;
return {
ok: true,
total: resolved.length,
pinned,
unpinned: resolved.length - pinned,
withLogo: logos.filter((logo) => logo.imageBlobKey).length,
searchLogCount: parseSearchLog(metaValues.searchLog).length,
};
},
}),

getCandidateMap: defineAction({
description:
"Returns the watch-list map data: the saved place/radius, the candidate list's condition and center coordinates, every candidate store with its genre, address, saved coordinates (lat/lng null means unmapped), and owned logo image URL (imageUrl null means the initial-letter fallback), excluding stores removed with リストから外す, plus the stored static fallback image URL when available and searchLog (every search word used in the last full enumeration with its checked count).",
request: z.object({}),
response: z.object({
place: z.string(),
radiusKm: z.number().int(),
candidatePlace: z.string().nullable(),
candidateRadiusKm: z.number().int().nullable(),
centerLat: z.number().nullable(),
centerLng: z.number().nullable(),
fallbackImageUrl: z.string().nullable(),
pinnedStores: z.array(z.string()),
searchLog: searchLogSchema,
candidates: z.array(
z.object({
store: z.string(),
genre: z.string(),
address: z.string().nullable(),
lat: z.number().nullable(),
lng: z.number().nullable(),
url: z.string().nullable(),
imageUrl: z.string().nullable(),
}),
),
}),
async handler(ctx) {
const settings = await loadSettings(ctx);
const meta = await loadCandidateMeta(ctx);
const excluded = await loadExcludedStores(ctx);
const rows = await loadCandidateRows(ctx);
const visible = rows.filter((row) => !isExcludedStore(row.store, excluded));
const blobUrls = new Map<string, string>(
await Promise.all(
[...new Set(visible.map((row) => row.imageBlobKey).filter((key): key is string => key !== null))].map(
async (key) => [key, await ctx.blobs.getUrl(key)] as const,
),
),
);
return {
place: settings.place,
radiusKm: settings.radiusKm,
candidatePlace: meta?.place ?? null,
candidateRadiusKm: meta?.radiusKm ?? null,
centerLat: meta?.centerLat ?? null,
centerLng: meta?.centerLng ?? null,
fallbackImageUrl: meta?.fallbackImageBlobKey
? await ctx.blobs.getUrl(meta.fallbackImageBlobKey)
: null,
pinnedStores: (await loadPinnedItems(ctx))
.filter((item) => item.category === "map")
.map((item) => item.store),
searchLog: parseSearchLog(meta?.searchLog),
candidates: visible.map((row) => ({
store: row.store,
genre: row.genre,
address: row.address,
lat: row.lat,
lng: row.lng,
url: row.url,
imageUrl: row.imageBlobKey ? (blobUrls.get(row.imageBlobKey) ?? null) : null,
})),
};
},
}),

applyCandidateCoords: defineAction({
description:
"Writes the recorded coordinates (resolved from store addresses on 2026-12-13 for the 磐田駅 radius-5km candidate list) into the stored candidate rows matched by store name, sets the center coordinates when the candidate condition is 磐田駅, and regenerates the static fallback map image. Stores with no recorded coordinates stay unmapped. Safe to run again; returns total, pinned, and unpinned counts.",
request: z.object({}),
response: z.object({
total: z.number().int(),
pinned: z.number().int(),
unpinned: z.number().int(),
matched: z.number().int(),
fallback: z.boolean(),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const rows = await loadCandidateRows(ctx);
const byStore = new Map(CANDIDATE_COORDS.map((entry) => [entry.store, entry]));
let matched = 0;
for (const row of rows) {
const entry = byStore.get(row.store);
if (!entry) continue;
matched += 1;
await db
.update(schema.candidateStores)
.set({ address: entry.address, lat: entry.lat, lng: entry.lng })
.where(eq(schema.candidateStores.id, row.id));
}
const meta = await loadCandidateMeta(ctx);
if (meta && meta.place === CANDIDATE_CENTER.place) {
await db
.update(schema.candidateMeta)
.set({
centerLat: CANDIDATE_CENTER.lat,
centerLng: CANDIDATE_CENTER.lng,
updatedAt: new Date(),
})
.where(eq(schema.candidateMeta.id, 1));
}
const fallback = await refreshMapFallback(ctx);
const after = await loadCandidateRows(ctx);
const pinned = after.filter(
(row) => row.lat !== null && row.lng !== null,
).length;
ctx.invalidateQueries();
return {
total: after.length,
pinned,
unpinned: after.length - pinned,
matched,
fallback,
};
},
}),

applyCandidateLogos: defineAction({
description:
"Fetches and stores a logo for every stored candidate store that does not have one yet (recorded chain logo table first, then the saved logo source URL), margin-trimmed into owned blob storage for the map-tab list, and regenerates the static fallback map image with the center point on top of the pins. Stores with no confirmed logo keep the initial-letter fallback. Safe to run again; returns total, withLogo, withoutLogo, failed, and fallback counts.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({
total: z.number().int(),
withLogo: z.number().int(),
withoutLogo: z.number().int(),
failed: z.number().int(),
fallback: z.boolean(),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const rows = await loadCandidateRows(ctx);
const logos = await resolveCandidateLogos(
ctx,
rows.map((row) => ({
store: row.store,
supplied: logoForStore(row.store)?.url ?? null,
previous: row,
})),
);
let failed = 0;
for (const [index, row] of rows.entries()) {
const logo = logos[index];
if (!logo) continue;
if (logo.imageUrl && !logo.imageBlobKey) failed += 1;
if (logo.imageUrl !== row.imageUrl || logo.imageBlobKey !== row.imageBlobKey) {
await db
.update(schema.candidateStores)
.set({ imageUrl: logo.imageUrl, imageBlobKey: logo.imageBlobKey })
.where(eq(schema.candidateStores.id, row.id));
}
}
const fallback = await refreshMapFallback(ctx);
ctx.invalidateQueries();
const withLogo = logos.filter((logo) => logo.imageBlobKey).length;
return {
total: rows.length,
withLogo,
withoutLogo: rows.length - withLogo,
failed,
fallback,
};
},
}),

importInitialEdition: defineAction({
description:
"Seeds the default settings (磐田駅, radius 5km) and the initial 2026-12-12 edition (50 items) only when nothing is stored yet.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({ imported: z.boolean(), total: z.number().int()}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const existing = await db
.select({ id: schema.editions.id})
.from(schema.editions)
.limit(1);
if (existing.length > 0) {
const edition = await loadEdition(ctx);
return { imported: false, total: edition?.items.length?? 0};
}
const settingsRows = await db
.select({ id: schema.settings.id})
.from(schema.settings)
.limit(1);
if (settingsRows.length === 0) {
await saveSettings(ctx, {
place: DEFAULT_PLACE,
radiusKm: DEFAULT_RADIUS_KM,
tutorialDone: false,
});
}
await storeEdition(ctx, {
dateLabel: INITIAL_EDITION.dateLabel,
dateIso: INITIAL_EDITION.dateIso,
place: DEFAULT_PLACE,
radiusKm: DEFAULT_RADIUS_KM,
notes: [...INITIAL_EDITION.notes],
items: INITIAL_EDITION.items.map((item) => ({
isPreview: false,
couponCode: null,
...item,
})),
});
ctx.invalidateQueries();
return { imported: true, total: INITIAL_EDITION.items.length};
},
}),

unifyLogos: defineAction({
description:
"Unifies stored item icons on store logos: items whose store has a recorded logo (found by 「店名 ロゴ」 search, official first) get that logo fetched, margin-trimmed, and stored in owned blob storage, replacing any signage/storefront photo, placeholder, or dead supplied URL. Items with a photo but no confirmed logo lose the photo and render the initial-letter fallback; an existing logo not in the table is kept. Returns total, logo, and fallback counts plus how many were replaced or cleared. Safe to run again.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({
total: z.number().int(),
logo: z.number().int(),
fallback: z.number().int(),
replaced: z.number().int(),
cleared: z.number().int(),
failed: z.number().int(),
}),
async handler(ctx) {
const result = await unifyDealLogos(ctx);
ctx.invalidateQueries();
return result;
},
}),

applyTenantSweep: defineAction({
description:
"Applies the recorded 2026-12-13 commercial-facility tenant-list sweep （ららぽーと磐田162件・アピタ磐田46件・イオンタウン磐田20件の全テナントを確認） to the saved candidate list for 磐田駅から半径5km: adds the 157 chain tenants that were missing (ミスタードーナツ2店を含む。店名で照合するので再実行しても増えない), with facility address and coordinates, fetching and margin-trimming each logo into owned blob storage (recorded chain logo table first, then the facility's official tenant logo). Records the sweep in the search log, regenerates the static fallback map image, and repairs stored deal-item logos onto the recorded chain logos. When the saved condition is not 磐田駅・半径5km it adds nothing and only repairs deal logos. Returns added, skipped, total, withLogo, and the deal-logo repair counts.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({
added: z.number().int(),
skipped: z.number().int(),
total: z.number().int(),
withLogo: z.number().int(),
dealLogo: z.number().int(),
dealFallback: z.number().int(),
dealReplaced: z.number().int(),
}),
async handler(ctx) {
const meta = await loadCandidateMeta(ctx);
let added = 0;
if (
meta &&
meta.place === TENANT_SWEEP_CONDITION.place &&
meta.radiusKm === TENANT_SWEEP_CONDITION.radiusKm
) {
added = (
await mergeCandidateAdditions(
ctx,
TENANT_SWEEP_ADDITIONS,
TENANT_SWEEP_SEARCH_LOG,
)
).added;
}
const deal = await unifyDealLogos(ctx);
ctx.invalidateQueries();
const after = await loadCandidateRows(ctx);
return {
added,
skipped: TENANT_SWEEP_ADDITIONS.length - added,
total: after.length,
withLogo: after.filter((row) => row.imageBlobKey).length,
dealLogo: deal.logo,
dealFallback: deal.fallback,
dealReplaced: deal.replaced,
};
},
}),

applyWatchlistRebuild: defineAction({
description:
"Applies the recorded 2026-12-13 watchlist rebuild for 磐田駅から半径5km, made with the new method in order: 1. chain-first （全国チェーンと静岡県のローカルチェーンをチェーンごとに公式店舗検索・「チェーン名 磐田市」検索で確認。コンビニ・ガソリンスタンドは店舗ごとに確認）, 2. OpenStreetMap Overpass APIで半径5km圏内の店74件を取得， 3. 商業施設テナント一覧全件（ららぽーと磐田162・アピタ磐田46・イオンタウン磐田20）とチラシ集約サイト（トクバイ磐田市掲載20件）で補完， 4. チェーン店だけ・日常利用業種だけに判定し、半径は住所ジオコーディングの直線距離で判定、漏れた7件（エブリィビッグデー（ビッグ富士）・バロー・マックスバリュ・無印良品・ガソリンスタンド・さわやか・ミスタードーナツ）全件の存在を検証済み。テナント追加157件と作り直し追加75件（チェーン経路56・チラシ経路16・OSM経路3）を店名照合で一度だけ統合し（再実行しても増えない）、ロゴ取得・余白切り取り、経路ごとの検索ワードと確認件数の記録、静止画地図の再生成、保存済みセール項目のロゴ修復まで行う。保存条件が磐田駅・半径5kmでない場合は追加せず、セール項目のロゴ修復だけ行う。Returns tenantAdded, rebuildAdded, total, withLogo, and the deal-logo repair counts.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({
tenantAdded: z.number().int(),
rebuildAdded: z.number().int(),
total: z.number().int(),
withLogo: z.number().int(),
dealLogo: z.number().int(),
dealFallback: z.number().int(),
dealReplaced: z.number().int(),
}),
async handler(ctx) {
const meta = await loadCandidateMeta(ctx);
let tenantAdded = 0;
let rebuildAdded = 0;
if (
meta &&
meta.place === WATCHLIST_REBUILD_CONDITION.place &&
meta.radiusKm === WATCHLIST_REBUILD_CONDITION.radiusKm
) {
tenantAdded = (
await mergeCandidateAdditions(
ctx,
TENANT_SWEEP_ADDITIONS,
TENANT_SWEEP_SEARCH_LOG,
)
).added;
rebuildAdded = (
await mergeCandidateAdditions(
ctx,
WATCHLIST_REBUILD_ADDITIONS,
WATCHLIST_REBUILD_SEARCH_LOG,
)
).added;
}
const deal = await unifyDealLogos(ctx);
ctx.invalidateQueries();
const after = await loadCandidateRows(ctx);
return {
tenantAdded,
rebuildAdded,
total: after.length,
withLogo: after.filter((row) => row.imageBlobKey).length,
dealLogo: deal.logo,
dealFallback: deal.fallback,
dealReplaced: deal.replaced,
};
},
}),

trimStoredLogos: defineAction({
description:
"Re-fetches every stored logo from its recorded source URL, trims its wasted margin (white / transparent / neutral frame) so the logo fills the thumbnail frame, and points the item at the trimmed copy. A logo whose source cannot be fetched keeps its current image. Safe to run again.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({
total: z.number().int(),
logoItems: z.number().int(),
updated: z.number().int(),
trimmed: z.number().int(),
failed: z.number().int(),
photoItems: z.number().int(),
withImage: z.number().int(),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const items = await db.select().from(schema.dealItems);
const logoItems = items.filter((item) => item.imageKind === "logo");
const uniqueUrls = [
...new Set(
logoItems
.map((item) => item.imageUrl)
.filter((url): url is string => typeof url === "string" && url.length > 0),
),
];
const fetchedByUrl = new Map<string, { key: string; trimmed: boolean } | null>();
await Promise.all(
uniqueUrls.map(async (url) => {
fetchedByUrl.set(url, await fetchImageToBlob(ctx, url, "logo"));
}),
);
let updated = 0;
let trimmed = 0;
let failed = 0;
for (const item of logoItems) {
if (!item.imageUrl) {
failed += 1;
continue;
}
const fetched = fetchedByUrl.get(item.imageUrl) ?? null;
if (!fetched) {
failed += 1;
continue;
}
await db
.update(schema.dealItems)
.set({ imageBlobKey: fetched.key })
.where(eq(schema.dealItems.id, item.id));
updated += 1;
if (fetched.trimmed) trimmed += 1;
}
const after = await db.select().from(schema.dealItems);
ctx.invalidateQueries();
return {
total: after.length,
logoItems: logoItems.length,
updated,
trimmed,
failed,
photoItems: items.filter((item) => item.imageKind === "photo").length,
withImage: after.filter((item) => item.imageBlobKey).length,
};
},
}),
} satisfies ActionsModule;
