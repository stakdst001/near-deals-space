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
import { asc, desc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import { INITIAL_EDITION } from "./initialEdition";
import { logoForStore } from "./storeLogos";
import { CANDIDATE_CENTER, CANDIDATE_COORDS } from "./candidateCoords";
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
async function refreshMapFallback(ctx: Ctx): Promise<boolean> {
const db = ctx.db<typeof schema>();
const meta = await loadCandidateMeta(ctx);
const clear = async () => {
if (meta?.fallbackImageBlobKey) {
await db
.update(schema.candidateMeta)
.set({ fallbackImageBlobKey: null })
.where(eq(schema.candidateMeta.id, 1));
}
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
// Center marker last: markers draw in order, so the center point
// stays on top of the store pins instead of hiding under them.
const markers = [
...pinned.map((row) => `${row.lat},${row.lng}`),
`scale:2|${centerLat},${centerLng}`,
];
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
const items = allItems.filter((item) => !isExcludedStore(item.store, excluded));
const blobUrls = new Map<string, string>();
for (const item of items) {
if (item.imageBlobKey && !blobUrls.has(item.imageBlobKey)) {
blobUrls.set(item.imageBlobKey, await ctx.blobs.getUrl(item.imageBlobKey));
}
}
return {
dateLabel: edition.dateLabel,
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
 * source is the caller-supplied logoUrl, else the previously saved
 * source, else the recorded chain logo table. Bytes are fetched once
 * per unique URL, margin-trimmed, and kept in ctx.blobs; a store
 * whose logo cannot be confirmed keeps its source URL with no blob
 * (the list renders the initial-letter fallback and a later save
 * retries). An unchanged store with a stored blob reuses it instead
 * of re-fetching every morning.
 */
async function resolveCandidateLogos(
ctx: Ctx,
entries: Array<{
store: string;
supplied: string | null;
previous: { imageUrl: string | null; imageBlobKey: string | null } | null;
}>,
): Promise<Array<{ imageUrl: string | null; imageBlobKey: string | null }>> {
const resolved: Array<{ imageUrl: string | null; imageBlobKey: string | null }> =
entries.map((entry) => {
const previous = entry.previous;
if (
previous?.imageBlobKey &&
(entry.supplied === null || entry.supplied === previous.imageUrl)
) {
return { imageUrl: previous.imageUrl, imageBlobKey: previous.imageBlobKey };
}
return {
imageUrl:
entry.supplied ?? previous?.imageUrl ?? logoForStore(entry.store)?.url ?? null,
imageBlobKey: null,
};
});
const uniqueUrls = [
...new Set(
resolved
.filter((entry) => entry.imageUrl && !entry.imageBlobKey)
.map((entry) => entry.imageUrl as string),
),
];
const blobKeyByUrl = new Map<string, string | null>();
await Promise.all(
uniqueUrls.map(async (url) => {
const fetched = await fetchImageToBlob(ctx, url, "logo");
blobKeyByUrl.set(url, fetched?.key ?? null);
}),
);
return resolved.map((entry) =>
entry.imageUrl && !entry.imageBlobKey
? { ...entry, imageBlobKey: blobKeyByUrl.get(entry.imageUrl) ?? null }
: entry,
);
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
// Icons are unified on store logos. An agent-supplied imageUrl is a
// logo found by 「店名 ロゴ」 search; items without one get the
// recorded chain logo from the table. Signage/storefront photos are
// never used; with no confirmed logo the row renders the
// initial-letter fallback.
const resolvedItems = edition.items.map((item) => {
if (item.imageUrl) {
return { ...item, imageKind: "logo" as const };
}
const found = logoForStore(item.store);
return {
...item,
imageUrl: found?.url ?? null,
imageKind: "logo" as const,
};
});
const uniqueImages = [
...new Map(
resolvedItems
.filter(
(item): item is typeof item & { imageUrl: string } =>
typeof item.imageUrl === "string" && item.imageUrl.length > 0,
)
.map((item) => [
`${item.imageKind}:${item.imageUrl}`,
{ url: item.imageUrl, kind: item.imageKind },
]),
).values(),
];
const blobKeyByImage = new Map<string, string | null>();
await Promise.all(
uniqueImages.map(async ({ url, kind }) => {
const fetched = await fetchImageToBlob(ctx, url, kind);
blobKeyByImage.set(`${kind}:${url}`, fetched?.key ?? null);
}),
);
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
imageBlobKey: item.imageUrl
? (blobKeyByImage.get(`${item.imageKind}:${item.imageUrl}`) ?? null)
: null,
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
withImage: resolvedItems.filter(
(item) =>
item.imageUrl && blobKeyByImage.get(`${item.imageKind}:${item.imageUrl}`),
).length,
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
"- 新店情報だけは個人経営も対象にする。新店の発見経路（地域メディアの新店記事、商業施設のお知らせ、地図・店舗検索の新店情報等）では個人経営も拾い、新店カテゴリに載せる。個人経営のオープン記念セールは、セールカテゴリではなく新店として扱う範囲で載せる。個人経営の通常のセール・イベント・閉店セールは載せない。新店として見つけた個人経営の店は候補リストには入れない（入れるとセール・イベントの監視対象になってしまう）。チェーン店の新店は候補リストにも加える。",
"- まず getCandidates で保存済み候補リストを見る。候補が空のとき（初回）、保存済みの場所・半径が今の条件と違うとき（場所や半径が変わったとき）、前回の洗い出し日（enumeratedDateIso）から7日以上たったとき（週1回の洗い替え）は、業種ごとの洗い出しをやり直して候補リストを作り直し、saveCandidates で保存する（enumeratedDateIso は今日）。それ以外の毎朝は、保存済み候補（チェーン店）すべてについてセール・割引・イベントの有無を確認し、あわせて新店（個人経営を含む）・チェーン店の閉店・移転の差分を確認して候補リストを更新し、saveCandidates で保存し直す（enumeratedDateIso は前回の洗い出し日のまま変えない）。閉店が確認できたチェーン店は候補から外す。保存済み候補に個人経営・単独店舗・公共施設が混ざっていたら、新しい基準に合わせて外す。",
"- 候補リストは地図表示にも使う。saveCandidates には、中心の場所の座標（centerLat / centerLng）と、各候補の住所から取得した座標（lat / lng）を付ける。座標は住所のジオコーディング、または地図・店舗検索で店そのものを特定して取得し、町名・市区町村の中心のような粗い座標や、別の店の座標は付けない。商業施設内のテナントは、その施設の座標でよい。座標が確認できない店は lat / lng を省略する（地図に出ない店として一覧に表示される。推測で付けない）。既に保存済みの座標は getCandidates で返るので、そのまま引き継ぎ、毎回取得し直さない。座標を取得するのは、新しく候補に入る店、移転した店、住所が変わった店、中心の場所が変わったときだけ。住所は番地まで書く（町名だけの住所は座標が取れないことがある）。",
"- 候補リストは地図タブのお店の一覧にもロゴ付きで表示される。saveCandidates の各候補に logoUrl（「店名 ロゴ」で検索したお店のロゴ画像URL。公式サイトのロゴを優先し、同じチェーンは同じロゴでよい。セールの告知画像、商品・料理写真、看板・外観の写真、別の店のロゴは使わない）を付ける。getCandidates で返る既存の logoUrl はそのまま引き継ぎ、毎回検索し直さない。検索するのは新しく候補に入る店だけ。ロゴが確認できない店は logoUrl を省略する（店名の頭文字表示になる）。画像はサーバーが取得し、余白を切り取って保存する。",
"- 洗い出しは次の順序で行う。1. 業種と地区で分けて、圏内の店を洗い出す。この段階では全国チェーン、ローカルチェーン、個人経営を区別せず拾う。どのローカルチェーンがあるかは分からないから洗い出すのであり、チェーン名を知らないと探せない形（ローカルチェーンを別に探す経路）は作らない。2. 洗い出した店について、チェーン店かどうかを判定する（複数店舗を展開しているか、公式サイトに店舗一覧があるか）。3. チェーン店だけをセール・イベントの監視リストに入れる。個人経営は新店情報の対象としてだけ扱う。対象業種は、日常的に利用し、割引やクーポン、体験で得をする業種だけにする。小売（スーパー、ドラッグストア、コンビニ、衣料・生活用品、家電、ホームセンター等）に加え、消費者向けサービス業では、飲食、美容・理容、エステ・リラクゼーション、整体・接骨、フィットネス、習い事・スクール、レジャー・映画・カラオケ・ボウリング・ゲーム、温泉・日帰り入浴、クリーニング、写真館、ペット関連、ガソリンスタンド、洗車・車検・整備、レンタル、家事代行、小規模な修理など、日常利用で割引が効くものを入れる。公共・文化施設はチェーン店ではないため入れない。不動産、葬儀、結婚式場、自動車販売、大規模リフォーム、保険・金融、士業など、高額・低頻度・契約前提のものは入れない。この業種一覧は例であり上限にしない。新しい業種は、日常的に利用し割引やクーポン、体験で得をするかどうかという基準に合うかで判断する。チェーン店の新店・閉店情報も候補へ反映する。個人経営の新店は候補に入れず、新店情報としてだけ拾う。",
"- 割引の表示に法的な制限がある分野が基準に合って候補に入る場合は、公式に公表されている企画だけを対象にし、誇大な表現をしない。確認できない割引は載せない。",
"- 洗い出しは複数の経路で行い、1つのリストに頼らない：地図・店舗検索（場所名＋業種で検索）、チェーン公式の店舗案内・店舗検索、商業施設のテナント一覧（施設ごとに全テナントを洗う）、チラシ集約サイト（トクバイ等の業種別掲載店舗一覧を全件見る）、地域メディアの新店・閉店・移転情報。経路どうしで突き合わせ、1つの経路でしか出てこない店も洗い出し結果に残し、チェーン判定にかける。検索ワードは次の一覧と形に従う。洗い出した店は、公式の店舗一覧等で複数店舗の展開を確認できたものだけを候補に入れる。運営会社名や旧ブランド名が店名と違うチェーンは、店名に運営会社・旧名を併記して候補に残す（例：店名が変わっていても公式サイトの会社名で確認できる形にする）。",
`- 洗い出しの検索ワードは、次の業種名一覧を全部使う（例ではなく、この一覧そのものが対象業種）。業種名一覧：${SEARCH_GENRES.join("、")}。この一覧にない業種でも、日常的に利用し割引やクーポン、体験で得をするという基準に合えば検索ワードに加え、そのワードも記録する。逆に一覧の業種は省略しない（圏内に店がなさそうでも検索し、0件として記録する）。`,
"- 検索ワードの形は「場所名＋業種名」と「地区名＋業種名」の2形にする（例の形：「磐田駅 スーパー」「今之浦 スーパー」。地区名はその土地のものに置き換える）。地区名は、中心の場所から半径圏内にかかる町名・地区名を先に洗い出して全部使う。場所名だけの検索は上位の全国チェーンに寄り、ローカルチェーンが漏れるため、地区名でも検索する。検索は料理名・商品名ではなく業種名で行い、地図・店舗検索のカテゴリ検索の結果を最後まで確認する。",
"- 洗い出しの記録：実際に使った検索ワード（場所名＋業種名と地区名＋業種名のすべて）と、各ワードで確認した件数（検索結果を最後まで確認した店舗数。0件なら0）を記録し、saveCandidates の searchLog に [{keyword, checkedCount}] の形で候補リストと一緒に保存する。商業施設のテナント一覧、チラシ集約サイト、公式の店舗案内などの経路も、「施設名 テナント一覧」のようにワードとして同じ形で記録する。記録がない洗い出しは後から検証できないため、完了とみなさない。毎朝の差分確認で追加検索をした場合は、getCandidates で返る searchLog にそのワードと件数を加え（同じワードは新しい件数で置き換え）、保存し直す。",
"- 主要チェーンの一覧は、洗い出し結果の突き合わせの補助としてだけ使い、監視対象の上限にしない。一覧にない店でも、業種と地区の洗い出しで見つかり、チェーン判定を通れば候補に入れる。",
"- 前日の一覧にあった店は、翌日も必ず確認する（まず getEdition で前日の一覧を見る）。前日にあって今日載せない項目は、企画が終了したのか確認漏れなのかを区別し、漏れなら載せ直す。終了したものは、その理由を記録する。前日のチェーン店が候補リストにない場合は漏れとして扱う。前日の項目が個人経営のセール・イベントや公共施設のイベントだった場合は、基準変更で対象外になったものとして載せず、その理由を記録する（確認漏れとは区別する）。個人経営の新店は、オープンから1週間程度の間は前日分から引き継いで確認する。",
"- 場所と半径が変わっても、同じ方法でその地域の候補を洗い出す。特定の地域の店名を前提にしない。",
"- 確認した店と、載せなかった理由（割引率不足、圏外、根拠リンクなし、企画なし等）を記録し、replaceEdition の notes に、業種ごとの確認済み候補と除外理由の要約を入れる。",
"- 漏れが見つかったら、その店名を足して済ませず、洗い出しの経路や業種の分け方のどこで落ちたかを見直し、経路・業種を直して再び洗い出し、候補リストへ反映する。見直した内容は notes に書く。",
"- 全国チェーンのキャンペーンは、圏内に実施店舗がある場合だけ載せ、店名に圏内の店舗名を付ける（例：「○○ △△店」）。",
"- デリバリーは、中心周辺が配達エリアに入るものだけ載せる。",
"- セールは割引率25%以上（実質25%以上含む：半額、1個買うと1個もらえる、25%以上のポイント還元、定価との比較で25%以上と計算できる値引き）のみ。割引率が確認できないもの（「特価」「セール開催中」だけのもの等）は載せない。",
"- X（旧Twitter）由来の情報は載せない。X限定クーポンは他経路で見つかっても載せない。",
"- クーポンコードがある企画は、公式ページ等で確認できたコードを couponCode にそのまま入れる（画面ではタップでコピーできる形で表示される）。確認できないコードは推測で作らない。コードがない項目は couponCode を省略する。コードを title や detail に重ねて書かない。",
"- 各項目に根拠リンク（公式ページ等のURL）を1つ付ける。リンクのない項目は載せない。割引率・価格・日程は公式ページかチラシで確認できたものだけ書く。確認できない数字は書かない。",
"- 各項目の画像（imageUrl）は、「店名 ロゴ」で検索して取得するお店のロゴ・看板の画像にする。公式サイトのロゴを優先する。同じチェーンの項目は同じロゴでよく、店舗名がある項目はそのチェーンのロゴでよい。セールの告知画像、商品写真、料理写真、チラシ画像、看板・外観の写真は使わない。アイコンはお店のロゴで統一する。別の店・別のチェーンのロゴ、生成画像、サイト共通の汎用画像も使わない。店名が合っているか必ず確認する。どうしてもロゴが確認できない項目だけ imageUrl を省略する（店名の頭文字表示になる）。看板・外観の写真で代用しない。期限切れになる署名付きURLや一時的なCDNリンクは使わず、安定した公開URLを使う。画像はサーバーが取得して保存するので、画面が外部サイトから直接読み込むことはない。ロゴ画像の周りの白・透明の余白は、サーバーが保存時に自動で切り取ってロゴ本体が枠いっぱいに表示されるようにするので、余白の多い画像でもよいが、ロゴ本体が大きく写っている画像を優先する。形式はPNG・JPEG・WebP・GIFのいずれか。",
"",
"",
"1. 本部キャンペーン層：洗い出した候補のチェーンについて、本部の公式ニュースリリース／キャンペーンページを確認する（コンビニ等の全国チェーンを含む）。",
"2. 店舗・施設層：圏内の大型商業施設・スーパー・ホームセンター・家電・衣料・ドラッグストア等の公式お知らせとチラシ（トクバイ等）を確認する。洗い出した候補のスーパー・衣料・生活用品店は、すべて公式お知らせとチラシを確認し、その店舗のセール・割引企画を見る。週替わり価格の衣料チェーン（例：ユニクロの期間限定価格、GUのアプリ会員様特別価格）は金曜〜木曜の週替わりなので、通常価格と限定価格から割引率を計算し、25%以上の代表品目があれば載せる。他の衣料チェーンも同じ形で確認する。",
"3. 飲食層：圏内の飲食チェーン店（全国チェーンとローカルチェーン）。公式プレスリリースとキャンペーンページで確認する。個人経営の飲食店のセール・イベントは確認対象にしない（新店だけ5で拾う）。定例日（例：丸亀製麺「釜揚げうどんの日」毎月1日半額）は当日と前日に必ず確認し、前日分はセールカテゴリに予告（isPreview=true）として入れる。",
"4. 閉店チェック：チェーン店について、商業施設のお知らせ欄の閉店情報、地元メディアの閉店記事、ウェブ検索で閉店・閉店セールを確認する。個人経営の閉店・閉店セールは載せない。閉店日が未来のものはセールカテゴリに予告（isPreview=true）として入れ、detailに閉店日を書く。",
"5. 新店チェック：チェーン店と個人経営の両方について、商業施設のオープン・リニューアル欄、地元メディアの新店記事、ウェブ検索で新規・リニューアル・移転オープンを確認する。個人経営のオープン記念セールは新店として扱う範囲で載せる。オープン日が未来のものは新店カテゴリに予告（isPreview=true）として入れ、detailにオープン日を書く。オープン後は新店としてオープンから1週間程度載せる。",
"6. その他ジャンル：自治体・キャッシュレス還元、デリバリーアプリ（Uber Eats・出前館等）、娯楽、美容・サロン、リユース・買取、クリーニング、フィットネス・入浴施設のチェーン店の割引・入会キャンペーンを公式発表で確認する。自治体・キャッシュレス還元は、圏内のチェーン店で使えるものだけ載せる。ガソリンスタンドは業種として洗い出した候補について、給油割引・クーポン・ポイント企画を公式発表で確認する（特定の店名に固定しない。セールの割引率25%以上の基準はそのまま適用し、ガソリン価格そのものの相場は載せない）。",
"7. リリース横断：PR TIMES等を「半額」「クーポン祭り」「キャンペーン」等で横断検索し、圏内に店舗があるチェーン事業者の発表を拾う。個人経営の発表は、新店のものだけ拾う。最後にウェブ検索で拾い漏れを探す。",
"",
"",
"- セールとイベントに載せるのはチェーン店（ローカルチェーンを含む）だけ。新店には個人経営も載せる。カテゴリはセール／イベント／新店の3つだけ。「予告」カテゴリはない。まだ始まっていないものは、内容に合うカテゴリに入れて isPreview=true にする（画面では「予告」バッジが付く）。セールの予告はセール、イベントの予告はイベント、新店の予告は新店に入れる。予告の detail には開始日・オープン日・閉店日などの日付を必ず書く。",
"- セールは、期間に今日が含まれるものを通常の項目として載せる。終了済みは載せない。開始日が未来のセールはセールカテゴリに予告として入れる。割引率25%以上の基準は予告のセールにも適用する。",
"- イベントは今日開催のものと、今後7日以内に始まるものを通常の項目として載せる。それより先に始まるイベントを先行して載せる場合は、イベントカテゴリに予告として入れる。",
"- 基準を満たすセールが0件の日は、セール0件のまま保存する（無理に埋めない）。",
"",
"",
`- replaceEdition に dateLabel（例：「12/13（日）」）、dateIso（今日の日付 YYYY-MM-DD）、place は「${place}」、radiusKm は ${radiusKm}、notes（注記。業種ごとの確認済み候補、載せなかった理由の要約、前日から消えた項目の理由、漏れを見つけて見直した経路・業種を入れる）、items を渡す。`,
"- items の各項目は category（sale=セール / event=イベント / new_store=新店）、isPreview（予告なら true、通常は false か省略）、store（店名。圏内店舗名まで）、title（内容の要点。なければ空文字。割引率・お得表現は「50%増量」「30%OFF」「半額」のように数字・言葉のまま含める。画面でその部分が強調表示される）、detail（先頭に期間・日付を書き、「・」で区切って価格・場所などの説明を続ける1行。例：「12/2〜12/13・お値段そのまま50%増量」「発券12/8〜12/14・引換12/15〜12/21」。予告は開始日・オープン日・閉店日を先頭に書く。画面では期間が独立した行に表示される。「本日開催」「明日終了」「明日開催」「今日終了」「本日開始」に当たる場合は、その言葉を detail の最後に「・」区切りの独立した部分として含める。画面ではバッジとして表示され、本文からは取り除かれるので、説明文の中に同じ言葉を重ねて書かない）、url（根拠リンク1つ）、couponCode（クーポンコードがある企画だけ、確認できたコードそのまま。なければ省略）、imageUrl（「店名 ロゴ」で検索した店のロゴ画像URL。公式優先。セール・商品・料理・看板・外観の写真は不可。確認できなければ省略）。",
"- 「新着」バッジはサーバーが前日の一覧（同じ店・同じ内容があるか）と比較して自動で付ける。項目に新着かどうかを書く必要はない。",
"- 並びはセール→イベント→新店の順。各カテゴリ内は、通常の項目を終了・開催が近い順に先に並べ、予告の項目はその後ろに開始・オープン・閉店が近い順に並べる。",
"- 調査が完了しなかった場合や、基準を満たす項目を1件も確認できなかった場合は、replaceEdition を呼ばずに終了する（前回の表示が残る）。推測で項目を作らない。",
].join("\n");
}

export const Actions = {
getEdition: defineAction({
description:
"Returns the saved place/radius settings, the latest daily deals edition gathered for its stated condition, the stores removed with リストから外す, and the refresh status.",
request: z.object({}),
response: z.object({
settings: settingsSchema,
edition: editionSchema.nullable(),
excludedStores: z.array(z.string()),
status: refreshStatusSchema,
}),
async handler(ctx) {
return {
settings: await loadSettings(ctx),
edition: await loadEdition(ctx),
excludedStores: await loadExcludedStores(ctx),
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
await refreshMapFallback(ctx);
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
"Removes a store from the list （リストから外す）: its items disappear from the list, the map, and the watch list, and future refreshes exclude it. Pass the store name exactly as shown on the item (branch name included when present).",
request: z.object({ store: z.string().trim().min(1).max(200) }),
response: z.object({ store: z.string(), excludedStores: z.array(z.string()) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.insert(schema.excludedStores)
.values({ store: args.store })
.onConflictDoNothing();
await refreshMapFallback(ctx);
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
await refreshMapFallback(ctx);
ctx.invalidateQueries();
return { store: args.store, excludedStores: await loadExcludedStores(ctx) };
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
const blobUrls = new Map<string, string>();
for (const row of visible) {
if (row.imageBlobKey && !blobUrls.has(row.imageBlobKey)) {
blobUrls.set(row.imageBlobKey, await ctx.blobs.getUrl(row.imageBlobKey));
}
}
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
"Unifies stored item icons on store logos: items whose store has a recorded logo (found by 「店名 ロゴ」 search, official first) get that logo fetched, margin-trimmed, and stored in owned blob storage, replacing any signage/storefront photo. Items with a photo but no confirmed logo lose the photo and render the initial-letter fallback; an existing logo not in the table is kept. Returns total, logo, and fallback counts plus how many were replaced or cleared. Safe to run again.",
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
ctx.invalidateQueries();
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
