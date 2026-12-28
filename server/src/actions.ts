// Actions for 近くのお得情報 (place + radius are configurable).
//
// Data model: one settings row (center place, radius km, tutorial done)
// and the latest daily edition gathered for a stated condition. The
// morning refresh spawns an agent task that runs the news-centered
// check (see refreshInstruction.ts) and writes back through
// `replaceEdition` and `saveWatchState`, which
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
import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import { NEWS_REFRESH_INSTRUCTION } from "./refreshInstruction";
import { logoForStore } from "./storeLogos";
import { CANDIDATE_CENTER } from "./candidateCoords";
import { imageContracts } from "@space/privileged";

const REFRESH_KEY = "deals";
const DEFAULT_PLACE = "磐田駅";
const DEFAULT_RADIUS_KM = 5;
const DEFAULT_DISCOUNT_THRESHOLD_PERCENT = 20;
// Default center: 磐田駅 (resolved via the places graph, recorded in
// candidateCoords.ts). The user picks the center on a map in settings
// and names it freely; the name is only a label, the coordinates are
// the actual condition.
const DEFAULT_CENTER = { lat: CANDIDATE_CENTER.lat, lng: CANDIDATE_CENTER.lng };

const categorySchema = z.enum(["sale", "event", "new_store"]);

const itemInputSchema = z.object({
category: categorySchema,
isPreview: z.boolean().optional().default(false),
isStoreLimited: z.boolean().optional().default(false),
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
discountThresholdPercent: z.number().int(),
centerLat: z.number().nullable(),
centerLng: z.number().nullable(),
tutorialDone: z.boolean(),
});

const editionSchema = z.object({
dateLabel: z.string(),
dateIso: z.string(),
place: z.string(),
radiusKm: z.number().int(),
centerLat: z.number().nullable(),
centerLng: z.number().nullable(),
items: z.array(
z.object({
id: z.number().int(),
category: categorySchema,
isPreview: z.boolean(),
isNew: z.boolean(),
isStoreLimited: z.boolean(),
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
discountThresholdPercent: DEFAULT_DISCOUNT_THRESHOLD_PERCENT,
centerLat: DEFAULT_CENTER.lat,
centerLng: DEFAULT_CENTER.lng,
tutorialDone: false,
};
}
let centerLat = row.centerLat;
let centerLng = row.centerLng;
if (centerLat === null || centerLng === null) {
// Legacy row from before the center was picked on a map: fall
// back to the default place's coordinates. A custom name with
// neither stays null and the map picker starts at the default.
if (row.place === DEFAULT_PLACE) {
centerLat = DEFAULT_CENTER.lat;
centerLng = DEFAULT_CENTER.lng;
} else {
centerLat = null;
centerLng = null;
}
}
return {
place: row.place,
radiusKm: row.radiusKm,
discountThresholdPercent: row.discountThresholdPercent,
centerLat,
centerLng,
tutorialDone: row.tutorialDone === 1,
};
}

async function saveSettings(
ctx: Ctx,
next: {
place: string;
radiusKm: number;
discountThresholdPercent: number;
centerLat: number | null;
centerLng: number | null;
tutorialDone: boolean;
},
): Promise<Settings> {
const db = ctx.db<typeof schema>();
const previous = await loadSettings(ctx);
const values = {
id: 1,
place: next.place,
radiusKm: next.radiusKm,
discountThresholdPercent: next.discountThresholdPercent,
centerLat: next.centerLat,
centerLng: next.centerLng,
tutorialDone: next.tutorialDone? 1: 0,
};
await db
.insert(schema.settings)
.values(values)
.onConflictDoUpdate({ target: schema.settings.id, set: values});
// A rename with the same center and radius is only a label change:
// the gathered edition and candidate list stay valid, so carry the
// new name into them instead of flagging a condition change until
// the next morning refresh.
const sameCenter =
previous.centerLat !== null &&
previous.centerLng !== null &&
next.centerLat !== null &&
next.centerLng !== null &&
Math.abs(previous.centerLat - next.centerLat) < 1e-9 &&
Math.abs(previous.centerLng - next.centerLng) < 1e-9;
if (
previous.place !== next.place &&
previous.radiusKm === next.radiusKm &&
sameCenter
) {
await db
.update(schema.editions)
.set({ place: next.place })
.where(eq(schema.editions.place, previous.place));
}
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
 * replaced by the morning refresh.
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

const hiddenItemSchema = z.object({
category: z.enum(["sale", "event", "new_store"]),
store: z.string(),
title: z.string(),
detail: z.string(),
/** When the item was hidden (ISO instant); the client reads a sale / event end date against this day to expire it from the footer. */
createdAt: z.string(),
});

/**
 * Items hidden with このセールを非表示 / このイベントを非表示 /
 * この新店を非表示, keyed by category + store + title. Only that item
 * is hidden; the store stays on the watch list and its other items
 * still show. The item itself stays in the edition, so restoring from
 * the tab's footer brings it back at once, and the same item stays
 * hidden across the morning refresh. The client drops a hidden
 * sale / event from the footer once its end date (read against
 * createdAt) has passed, and a hidden new store on its display
 * schedule; the rows themselves stay stored.
 */
async function loadHiddenItems(ctx: Ctx) {
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.hiddenSales)
.orderBy(asc(schema.hiddenSales.id));
return rows.map((row) => ({
category: row.category,
store: row.store,
title: row.title,
detail: row.detail,
createdAt: row.createdAt.toISOString(),
}));
}

function isHiddenItem(
item: { category: string; store: string; title: string },
hidden: Array<{ category: string; store: string; title: string }>,
): boolean {
return hidden.some(
(row) =>
row.category === item.category &&
row.store === item.store &&
row.title === item.title,
);
}

/**
 * An item is excluded only when its store is the very store the user
 * switched to このお店を表示しない (stored in excluded_stores, the
 * old 調べない list): the same store name exactly, or that name with
 * a parenthetical note appended. Another branch of the same chain
 * never matches, so hiding one store does not hide the whole chain.
 */
function isExcludedStore(store: string, excluded: string[]): boolean {
return excluded.some(
(name) =>
store === name ||
store.startsWith(`${name}（`) ||
store.startsWith(`${name}(`),
);
}

async function loadExcludedItemMatcher(
ctx: Ctx,
): Promise<(store: string) => boolean> {
const excluded = await loadExcludedStores(ctx);
return (store) => isExcludedStore(store, excluded);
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
const isExcludedItem = await loadExcludedItemMatcher(ctx);
const hidden = await loadHiddenItems(ctx);
const items = allItems.filter(
(item) => !isExcludedItem(item.store) && !isHiddenItem(item, hidden),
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
centerLat: edition.centerLat,
centerLng: edition.centerLng,
items: items.map((item) => ({
id: item.id,
category: item.category,
isPreview: item.isPreview === 1,
isNew: item.isNew === 1,
isStoreLimited: item.isStoreLimited === 1,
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
for (let attempt = 0; attempt < 3; attempt += 1) {
try {
const response = await fetch(imageUrl, {
headers: {
"user-agent": "Mozilla/5.0 (compatible; MuseSpace/1.0)",
accept: "image/png,image/jpeg,image/gif,image/webp,image/*;q=0.5",
},
signal: AbortSignal.timeout(15000),
});
if (!response.ok) {
// A recorded logo URL can be refused transiently (429 from a
// host hit by many parallel logo fetches, 5xx, timeouts at the
// edge). Returning null on the first refusal is how ピザーラ
// kept a storeLogos record but no image: retry those statuses
// with backoff instead of treating them as a dead URL.
const retryable =
response.status === 408 ||
response.status === 425 ||
response.status === 429 ||
response.status >= 500;
if (!retryable || attempt === 2) return null;
const retryAfter = Number(response.headers.get("retry-after"));
const waitMs =
Number.isFinite(retryAfter) && retryAfter > 0
? Math.min(retryAfter * 1000, 5000)
: 600 * (attempt + 1);
await new Promise((resolve) => setTimeout(resolve, waitMs));
continue;
}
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
if (attempt === 2) return null;
await new Promise((resolve) =>
setTimeout(resolve, 600 * (attempt + 1)),
);
}
}
return null;
}

/**
 * Fetches logo URLs a few at a time. Firing every listed store's
 * logo fetch at once (50+ parallel requests, many to the same
 * host) invites 429 refusals that leave recorded logos imageless.
 */
async function fetchLogosLimited(
ctx: Ctx,
urls: string[],
): Promise<Map<string, { key: string; trimmed: boolean } | null>> {
const fetched = new Map<string, { key: string; trimmed: boolean } | null>();
let next = 0;
const workers = Array.from(
{ length: Math.min(4, urls.length) },
async () => {
while (next < urls.length) {
const url = urls[next];
next += 1;
if (url) fetched.set(url, await fetchImageToBlob(ctx, url, "logo"));
}
},
);
await Promise.all(workers);
return fetched;
}

/**
 * Logo-record matching between an item's store name (branch included,
 * e.g. 「ステーキのあさくま 磐田店」) and a recorded name (chain name
 * or full branch name): exact, or one is a prefix of the other. The
 * shorter side must be at least 2 characters so a bare fragment never
 * matches, and a short ASCII recorded name must not be followed by
 * another ASCII letter or digit (same guard as logoForStore).
 */
function logoRecordMatches(recorded: string, store: string): boolean {
if (recorded === store) return true;
const [shorter, longer] =
recorded.length <= store.length ? [recorded, store] : [store, recorded];
if (shorter.length < 2 || !longer.startsWith(shorter)) return false;
if (/^[A-Za-z]{1,3}$/.test(shorter)) {
const next = longer.charAt(shorter.length);
if (/[A-Za-z0-9]/.test(next)) return false;
}
return true;
}

/** Logo URL recorded in the watch state for a store, longest match wins. */
function recordedLogoUrl(state: WatchState, store: string): string | null {
let best: { store: string; logoUrl: string } | null = null;
for (const entry of state.storeLogos) {
if (!logoRecordMatches(entry.store, store)) continue;
if (!best || entry.store.length > best.store.length) best = entry;
}
return best?.logoUrl ?? null;
}

function todayIsoJst(): string {
return new Intl.DateTimeFormat("en-CA", {
timeZone: "Asia/Tokyo",
year: "numeric",
month: "2-digit",
day: "2-digit",
}).format(new Date());
}

/**
 * Closes the logo leak mechanically, at every save (replaceEdition,
 * appendEditionItems, unifyLogos): a listed store must never end up
 * with an empty image and neither a logo record nor an unconfirmed
 * record — that is how ステーキのあさくま 磐田店 rendered the
 * initial-letter fallback with nothing recorded anywhere. Stores
 * saved with a fetched logo are recorded in storeLogos (and leave
 * logoUnconfirmed) even when the refresh agent forgot to record
 * them; stores saved with no image and no record at all are added
 * to logoUnconfirmed as searched-again-next-time, with the reason
 * stated, so the next run's instruction picks them up. Returns the
 * unique store names saved with no image.
 */
async function recordLogoOutcomes(
ctx: Ctx,
entries: Array<{
store: string;
imageUrl: string | null;
imageBlobKey: string | null;
}>,
dateIso: string,
): Promise<string[]> {
const missingEntries = entries.filter((entry) => !entry.imageBlobKey);
const missing = [...new Set(missingEntries.map((entry) => entry.store))];
const state = await loadWatchState(ctx);
let changed = false;
for (const entry of entries) {
if (entry.imageBlobKey && entry.imageUrl) {
// Record the URL that actually fetched, updating a stale
// recorded URL for the same store/chain instead of leaving
// the dead one in storeLogos to fail again next time.
let recorded = false;
for (const logo of state.storeLogos) {
if (!logoRecordMatches(logo.store, entry.store)) continue;
recorded = true;
if (logo.logoUrl !== entry.imageUrl) {
logo.logoUrl = entry.imageUrl;
logo.confirmedAtIso = dateIso;
changed = true;
}
}
if (!recorded) {
state.storeLogos.push({
store: entry.store,
logoUrl: entry.imageUrl,
confirmedAtIso: dateIso,
});
changed = true;
}
const before = state.logoUnconfirmed.length;
state.logoUnconfirmed = state.logoUnconfirmed.filter(
(unconfirmed) => !logoRecordMatches(unconfirmed.store, entry.store),
);
if (state.logoUnconfirmed.length !== before) changed = true;
}
}
for (const store of missing) {
// A store saved with no image is recorded in logoUnconfirmed
// even when storeLogos already holds a URL for it: that URL's
// fetch just failed, so the logo is unconfirmed in effect.
// Skipping this because a record existed is how ピザーラ
// stayed imageless with nothing flagging it for the next run.
const failedUrl =
missingEntries.find((entry) => entry.store === store)?.imageUrl ??
recordedLogoUrl(state, store);
const note = failedUrl
? `ロゴ取得失敗：記録済みロゴURL（${failedUrl}）を取得できず画像が空で保存された。次回掲載時に別の公式ロゴURLを探して差し替える`
: "画像が空のまま保存されたため未確認として記録。次回掲載時に公式ロゴを探す";
const existing = state.logoUnconfirmed.find((unconfirmed) =>
logoRecordMatches(unconfirmed.store, store),
);
if (existing) {
if (existing.note !== note || existing.searchedAtIso !== dateIso) {
existing.note = note;
existing.searchedAtIso = dateIso;
changed = true;
}
} else {
state.logoUnconfirmed.push({ store, searchedAtIso: dateIso, note });
changed = true;
}
}
if (changed) {
state.storeLogos = state.storeLogos.slice(-1000);
state.logoUnconfirmed = state.logoUnconfirmed.slice(-500);
const db = ctx.db<typeof schema>();
const values = {
id: 1,
state: JSON.stringify(state),
updatedAt: new Date(),
};
await db
.insert(schema.watchState)
.values(values)
.onConflictDoUpdate({ target: schema.watchState.id, set: values });
}
return missing;
}

/**
 * Sale items must carry a discount / price figure the card can show
 * large on its right side. The client pulls that figure out of the
 * title, the notes, or a period segment （引換12月17日〜30日、
 * 実質50%引き）; an item with no such figure anywhere rendered with
 * an empty right side （セブン-イレブンのプライチ項目）. This is
 * the save-time check mirroring the client's extraction: a deal
 * expression in the title, in a non-period detail segment, or a
 * non-plain-price deal expression inside a period segment counts
 * (a plain price inside a period segment is a condition such as
 * 500円以上， which the client does not lift to the right side).
 * プライチ alone also counts, as the client shows it as the deal.
 * Saving is refused while any sale item is missing its figure, so
 * the refresh supplements it from the content / period / notes or
 * drops the item and records it as an unconfirmed candidate
 * instead of listing it with an empty right side.
 */
const DEAL_EXPR_RE =
/(?:最大|約)?\d+(?:\.\d+)?\s*[%％](?:以上)?(?:増量|引き|引|OFF|off|オフ|還元|割引)?|ウルトラ半額祭|最大半額|半額祭|半額|\d+割(?:引き|引|増量)?|(?:ポイント)?\d+(?:\.\d+)?倍|[\d,]+円(?:引き|引|OFF|off|オフ)|\d+個買うと\d+個もらえる|\d+箱購入で\d+箱無料|\d+箱で\d+箱無料|入場無料|入館無料|(?:最大)?\d+(?:か月|ヶ月|ヵ月|カ月)無料|無料|[\d,]+円〜?/;
const PERIOD_DATE_RE =
/(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d{1,4}\/\d{1,2}(?:\/\d{1,2})?/;

function isPeriodSegmentText(segment: string, prevWasPeriod: boolean): boolean {
if (/^開催中/.test(segment)) return true;
if (/^(今日|明日|明後日)(まで|から|オープン|開店|閉店)/.test(segment))
return true;
if (/^\d{1,2}:\d{2}/.test(segment)) return true;
if (/^[〜～~\-－–—]\d{1,2}(?:\/\d{1,2}|:\d{2}|日|まで|（|\(|$)/.test(segment))
return true;
if (/^\d{1,2}日まで/.test(segment)) return true;
if (
prevWasPeriod &&
/^\d{1,2}日?(?:まで|から)?(?:（[^）]*）)?$/.test(segment)
)
return true;
const dateIndex = segment.search(PERIOD_DATE_RE);
if (dateIndex < 0) return false;
const prefix = segment.slice(0, dateIndex);
return prefix.length <= 8 && !/[円%％]/.test(prefix);
}

function hasRightSideDeal(item: {
title: string;
detail: string;
}): boolean {
if (DEAL_EXPR_RE.test(item.title)) return true;
if (/プライチ/.test(`${item.title} ${item.detail}`)) return true;
let prevWasPeriod = false;
for (const raw of item.detail.split("・")) {
const segment = raw.trim();
if (!segment) continue;
const periodSegment = isPeriodSegmentText(segment, prevWasPeriod);
prevWasPeriod = periodSegment;
if (!periodSegment) {
if (DEAL_EXPR_RE.test(segment)) return true;
continue;
}
// Inside a period segment only a real deal figure counts, not a
// plain price (a condition such as 500円以上）.
for (const match of segment.matchAll(
new RegExp(DEAL_EXPR_RE.source, "g"),
)) {
if (!/^[\d,]+円〜?$/.test(match[0].replace(/\s+/g, ""))) return true;
}
}
return false;
}

const RATE_IN_DETAIL_RE =
/\d+(?:\.\d+)?\s*[%％]|半額|\d+割(?:引き|引|増量)?|(?:ポイント)?\d+(?:\.\d+)?倍/;

const FRAGMENT_NOTES = new Set([
"等",
"上限",
"対象品",
"以下",
"次回",
"実質",
"が",
"は",
"を",
"に",
"で",
"と",
"の",
]);

// A notes segment that is only a fragment — stored as one （等）,
// or left as one once the card lifts its price / deal figures to
// the right side （コート等5990円→3990円 leaves 等,
// 500円以上、上限300円 leaves 上限) — renders as a meaningless
// one-word notes row. The client drops such fragments, but new
// saves must not write them.
function hasFragmentNotes(item: { detail: string }): boolean {
let prevWasPeriod = false;
for (const raw of item.detail.split("・")) {
const segment = raw.trim();
if (!segment) continue;
const periodSegment = isPeriodSegmentText(segment, prevWasPeriod);
prevWasPeriod = periodSegment;
if (periodSegment) continue;
if (/[市区町村].*\d/.test(segment) && !/[円%％]/.test(segment)) continue;
const stripped = segment
.replace(/[\d,]+円〜?\s*→\s*[\d,]+円〜?/g, "")
.replace(/通常[\d,]+円〜?/g, "")
.replace(new RegExp(DEAL_EXPR_RE.source, "g"), "")
.replace(/実質|次回/g, "")
.replace(/^[・、。\s→]+|[・、。\s→]+$/g, "")
.trim();
if (!stripped) continue;
if (
stripped.length <= 1 ||
FRAGMENT_NOTES.has(stripped) ||
!/[\p{L}\p{N}]/u.test(stripped) ||
/[、\s](?:等|上限|対象品|以下|次回|実質)$/.test(stripped) ||
/^.{1,3}等$/.test(stripped)
) {
return true;
}
}
return false;
}

function assertSaleDealsPresent(
items: Array<{ category: string; store: string; title: string; detail: string }>,
): void {
const missing = items.filter(
(item) => item.category === "sale" && !hasRightSideDeal(item),
);
if (missing.length > 0) {
const names = missing
.map((item) => `${item.store}「${item.title}」`)
.join("、");
throw new Error(
`右側に表示する割引情報や価格が入っていないセール項目があるため保存しませんでした：${names}。内容・期間・備考に割引情報や価格を補って保存し直すか、その項目を外して未確認候補として記録してください`,
);
}
// A discount / return rate belongs in the title, where the card
// lifts it to the right side; written in detail's period or notes
// （実質50%引き in the notes under a もう1個無料 title) it stayed
// in the notes row. Plain prices and price transitions in detail
// are fine. The client still moves a legacy rate to the right
// side, but new saves must put it in the title.
const rateInDetail = items.filter(
(item) =>
item.category === "sale" && RATE_IN_DETAIL_RE.test(item.detail),
);
if (rateInDetail.length > 0) {
const names = rateInDetail
.map((item) => `${item.store}「${item.title}」`)
.join("、");
throw new Error(
`割引率や還元率が detail の期間・備考に書かれたセール項目があるため保存しませんでした：${names}。割引率や還元率（実質50%offなど）は detail から外して title に入れ、保存し直してください`,
);
}
const fragmentNotes = items.filter((item) => hasFragmentNotes(item));
if (fragmentNotes.length > 0) {
const names = fragmentNotes
.map((item) => `${item.store}「${item.title}」`)
.join("、");
throw new Error(
`備考が意味のない断片だけになる項目があるため保存しませんでした：${names}。detail の備考は意味のある文にし、「等」「上限」「対象品」だけの断片や、価格・割引を取り除くと断片だけ残る書き方をやめて、保存し直してください`,
);
}
}

/**
 * Sale items are chain stores, so a logo icon always exists and is
 * searched for until found: official site, commercial-facility shop
 * page, official SNS, official press release, operator, in that
 * order. A sale item must never be saved without its icon — the
 * 2026-12-28 edition listed がブリチキン。 and
 * エクシアホワイトニング sales with an empty image because the
 * search stopped early. This save-time check rejects the whole save
 * while any sale item has no fetched logo (imageUrl empty and no
 * recorded logo, or every candidate URL failed to fetch), naming
 * the stores so the refresh records the sources it searched in
 * logoUnconfirmed, keeps searching until the logo is found, and
 * saves again. Event and new-store items (マルシェ, independent
 * stores) may still render the initial-letter fallback.
 */
function assertSaleLogosPresent(
items: Array<{
category: string;
store: string;
title: string;
imageBlobKey: string | null;
}>,
): void {
const missing = items.filter(
(item) => item.category === "sale" && !item.imageBlobKey,
);
if (missing.length > 0) {
const names = missing
.map((item) => `${item.store}「${item.title}」`)
.join("、");
throw new Error(
`ロゴアイコンが付いていないセール項目があるため保存しませんでした：${names}。セール情報はチェーン店のため、公式サイト、商業施設の店舗ページ、公式SNS、公式プレスリリース、運営会社の順に、アイコンが見つかるまで探してください。探した情報源（種類・URL・検索した言葉・探した日）を logoUnconfirmed に記録し、見つけたロゴを imageUrl と storeLogos に記録してから保存し直してください。アイコンなしでセールを保存したり、その項目を外して済ませたりしないでください`,
);
}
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
): Promise<{ withImage: number; logoMissingStores: string[] }> {
const db = ctx.db<typeof schema>();
// Icons are unified on store logos. The recorded chain logo table
// wins over an agent-supplied imageUrl: a supplied URL can be a
// signage photo, a placeholder image, or dead, and preferring it
// is how logos silently stopped showing (スシロー・ココス・
// 洋服の青山が頭文字、セブン-イレブンが「画像が取得できません」
// になっていた). Next is the logo recorded in the watch state
// (storeLogos), so a logo the refresh found once is reused even
// when a later run omits imageUrl. The supplied URL is only a
// fallback when neither record has a logo or its fetch fails.
// Signage/storefront photos are never used; with no confirmed logo
// the row renders the initial-letter fallback, and
// recordLogoOutcomes below guarantees such a store is recorded in
// logoUnconfirmed instead of vanishing from every record.
const watchState = await loadWatchState(ctx);
const logoPlans = edition.items.map((item) => {
const candidates = [
logoForStore(item.store)?.url ?? null,
recordedLogoUrl(watchState, item.store),
item.imageUrl,
].filter(
(url, index, all): url is string =>
typeof url === "string" && url.length > 0 && all.indexOf(url) === index,
);
return { item, candidates };
});
const uniqueImages = [...new Set(logoPlans.flatMap((plan) => plan.candidates))];
const fetchedByImage = await fetchLogosLimited(ctx, uniqueImages);
const blobKeyByImage = new Map<string, string | null>(
[...fetchedByImage].map(([url, fetched]) => [url, fetched?.key ?? null]),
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
// A sale item without a fetched logo rejects the whole edition
// before anything is written; the previous edition stays visible.
assertSaleLogosPresent(resolvedItems);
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
// Stamp the center coordinates this edition was gathered for, so
// moving the center on the map (same name, same radius) still flags
// the displayed edition as gathered for the old condition.
const settings = await loadSettings(ctx);
const stampCenter =
settings.place === edition.place && settings.radiusKm === edition.radiusKm
? { centerLat: settings.centerLat, centerLng: settings.centerLng }
: edition.place === DEFAULT_PLACE
? { centerLat: DEFAULT_CENTER.lat, centerLng: DEFAULT_CENTER.lng }
: { centerLat: null, centerLng: null };
const [inserted] = await db
.insert(schema.editions)
.values({
dateLabel: edition.dateLabel,
dateIso: edition.dateIso,
place: edition.place,
radiusKm: edition.radiusKm,
centerLat: stampCenter.centerLat,
centerLng: stampCenter.centerLng,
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
isStoreLimited: item.isStoreLimited ? 1 : 0,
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
const logoMissingStores = await recordLogoOutcomes(
ctx,
resolvedItems,
edition.dateIso,
);
return {
withImage: resolvedItems.filter((item) => item.imageBlobKey).length,
logoMissingStores,
};
}

function refreshMessage(
place: string,
radiusKm: number,
center: { lat: number; lng: number } | null,
excludedStores: string[],
watchState: WatchState,
): string {
const today = new Intl.DateTimeFormat("ja-JP", {
timeZone: "Asia/Tokyo",
year: "numeric",
month: "numeric",
day: "numeric",
weekday: "short",
}).format(new Date());
const centerText = center
? `緯度${center.lat}、経度${center.lng}`
: null;
// The required entrances and the previous unconfirmed candidates are
// spelled out in the assignment itself, so the run cannot miss them
// by skimming the large getWatchState record.
const requiredEntrances = [
...watchState.patrolList.nationwide,
...watchState.patrolList.regional,
].filter((entry) =>
REQUIRED_PATROL_KINDS.some((kind) => entry.kind.includes(kind)),
);
const requiredEntranceLines = requiredEntrances.map(
(entry) => `- [${entry.kind}] ${entry.name}：${entry.url}`,
);
// A replica starts with no recorded patrol list: when the list is
// empty or a required kind is missing, the assignment itself orders
// creating the list first (the seed covers the nationwide kinds and,
// near Iwata, the regional ones; the rest is created for the target
// municipalities).
const recordedKinds = [
...watchState.patrolList.nationwide,
...watchState.patrolList.regional,
].map((entry) => entry.kind);
const missingCreationKinds = PATROL_CREATION_KINDS.filter(
(kind) => !recordedKinds.some((recorded) => recorded.includes(kind)),
);
const previousUnconfirmedLines = watchState.unconfirmedCandidates
.slice(0, 30)
.map(
(candidate) =>
`- ${candidate.chain}「${candidate.title}」（期間：${candidate.period || "未確認"}、未確認項目：${candidate.uncheckedItems.join("、") || "未記録"}）`,
);
return [
centerText
? `「${place}」（中心座標：${centerText}）から半径${radiusKm}km圏内のお得情報を、今日（${today}、Asia/Tokyo）分として調べてください。保存の順序は、まず saveWatchState で候補内訳を保存し、返り値の saved が true になってから replaceEdition で一覧を保存すること。未開見出し、未判定候補、失敗した入口、不完全である理由が残っていても、その日の候補内訳が保存されていれば版を保存できます。その日の候補内訳が保存されていない場合だけ replaceEdition が保存を拒否します。`
: `「${place}」から半径${radiusKm}km圏内のお得情報を、今日（${today}、Asia/Tokyo）分として調べてください。保存の順序は、まず saveWatchState で候補内訳を保存し、返り値の saved が true になってから replaceEdition で一覧を保存すること。未開見出し、未判定候補、失敗した入口、不完全である理由が残っていても、その日の候補内訳が保存されていれば版を保存できます。その日の候補内訳が保存されていない場合だけ replaceEdition が保存を拒否します。`,
"",
"【必ず開く入口】次の入口は保存済みの巡回入口です。毎朝すべて開き（開けない場合は理由付きで uncheckedEntrances に記録）、入口ごとに開いたURL・確認日時・候補数／抽出数を entranceCandidateCounts に記録してください。商業施設入口はショップニュース等の詳細ページまで開き、テナントセール・イベント・新店を候補に記録してください。入口ごとに、見出し数（headlineCount。一覧ページを開いた時点で抽出した見出しの数とし、取得中に増えた見出しは次回の対象とする）、詳細を開いた件数（openedDetailCount）、未開件数（unopenedCount）、重複・対象外・終了・判定済みとして理由を記録した件数（duplicateCount、outOfScopeCount、endedCount、judgedCount）、前回未開を開いた件数（previousUnopenedOpenedCount）、新しい見出しを開いた件数（newHeadlineOpenedCount）を記録し、開いた一覧ページのURLは入口一覧のURLと違う場合だけ openedListUrl に記録し、開いた詳細ページのURLを openedUrls に全部入れてください。見出し数は開いた件数と未開件数と理由を記録した件数の合計と合わせ、開けなかった見出しは未開見出しの一覧（unopenedHeadlines。入口名 entranceName、見出し headline、見出しの日付 headlineDate（ISO形式、ない場合は空）、一覧での位置 position、一覧ページのURL listUrl、詳細URL detailUrl（分からない場合は空と detailUrlUnknownReason に理由）、最初に記録した日付 firstRecordedDateIso、最後に確認した日付 lastConfirmedDateIso、同じ同一性の件数 count）に記録してください。詳細URLが分からない見出しも未開見出しとして残し、入口の失敗にはしないでください。詳細URLの取り直しは、その入口の一覧ページを開くときに1回だけ行い、アクセス制限を受けたホストでは行わないでください。一覧ページの見出しだけで詳細を開かずに数えてよいのは、終了・重複・対象外・判定済みの決まりに当たる場合だけです。詳細ページを開く順番と取得45分上限は指示文の決まりに従ってください。",
...(watchState.migrationIncomplete.length > 0
? [
"",
`【不完全な移行】詳細URLを取り直せなかった未開見出しが${watchState.migrationIncomplete.reduce((sum, entry) => sum + entry.count, 0)}件残っています（${watchState.migrationIncomplete.map((entry) => `入口「${entry.entranceName}」見出し「${entry.headline}」${entry.count}件：${entry.reason}`).join("／")}）。その入口の一覧ページを開いて照合し、見出しの文面と見出しの日付が一致するものは詳細URLを取り直して記録してください。一覧に現れない見出しは、消えたものとして数え、不完全な移行の記録（migrationIncomplete）から消してください。`,
]
: []),
...requiredEntranceLines,
...(missingCreationKinds.length > 0
? [
"",
`【巡回リスト作成】巡回リストが空、または必須の種類（${missingCreationKinds.join("・")}）が欠けています。初回更新の最初に巡回リストを作成してください。作成対象は、全国共通のセール入口（クーポン・プライチまとめ、グルメニュース、決済連携、チラシ集約）、週替わり価格（ユニクロ／GU等）、商業施設（ららぽーと、アピタ、イオンタウン等の公式イベント・ショップニュース・オープン／リニューアル）、飲食チェーン公式（すかいらーく、ドミノ・ピザ、ピザーラ、ココス等、半径内に店舗があるチェーン）、デリバリー（出前館、Uber Eats等）、決済連携（PayPay、d払い、au PAY等）、新店・閉店・イベント地域入口（号外NET、地域メディア、食べログ新規オープン、開店閉店マップ、自治体・観光協会、マルシェ主催者、Instagram話題検索）、試合入口（スタジアム・競技場・体育館、本拠地チーム、競技団体、自治体・観光協会の公式試合日程）です。入口名、URL、種類、対象タブ（categories）、全国共通か地域かを保存し、URL未確認の入口は未確認として記録して次回最初に確認してください。作成が終わるまでは市区町村名検索と作成済み入口だけで更新し、古い地域入口は使わないでください。場所・半径変更時も同じ作り直しを行ってください。`,
]
: []),
...(previousUnconfirmedLines.length > 0
? [
"",
"【前回未確認候補】次の候補は引継ぎ表示（getWatchState view=\"carryover\"）でも読み、今回の candidates に掲載する／掲載しない／未確認／未判定の判定を付けて必ず入れてください。未確認のまま残るものは、不足する項目（missingItems）、調べた情報源のURLまたは検索した言葉・確認した日付・分かったことと分からなかったこと（sourceChecks）を記録してください。",
...previousUnconfirmedLines,
]
: []),
"",
"【毎朝更新の指示】次の指示をそのまま実行すること。",
NEWS_REFRESH_INSTRUCTION,
"",
"【保存のしかた】",
centerText
? `- 中心は利用者が地図で選んだ座標（${centerText}）、半径は${radiusKm}km。「${place}」は利用者が付けた呼び名であり、地名とは限らない（例：「自宅」）。名前から場所を推測せず、必ずこの座標を中心にすること。店舗・施設の住所をジオコーディングし、中心座標からの直線距離が半径${radiusKm}km以内かを確認して、圏外のものは載せない。圏内か確認できないものも載せない。市区町村名は中心座標と半径の円から特定する。`
: `- 中心は「${place}」、半径は${radiusKm}km。店舗・施設の住所で、中心から半径${radiusKm}km以内かを確認し、圏外のものは載せない。圏内か確認できないものも載せない。`,
"- 記録の保存先：まず getWatchState に view=\"carryover\" と kind（unconfirmed、unjudged、unopened、failedEntrances）と limit=20 を渡し、種類ごとに offset を20ずつ進めて返る件数が20件未満になるまで読み、total と照合する（recordVersion が変わったらその種類を最初から読み直す。entrances が入口一覧で、入口名はその名前をそのまま使う）。あわせて getWatchState で前回の記録（チェーン単位の確認用一覧、候補、未確認候補 unconfirmedCandidates、未判定候補 unjudgedCandidates、チェーン確認の残り、未確認の範囲、前回の中心地点・半径・対象市区町村、全国共通と地域ごとの巡回リスト patrolList、店ごとの公式ロゴ記録 storeLogos、ロゴ未確認 logoUnconfirmed）を読む。候補の内訳だけを読み戻す場合は getWatchState に view は candidateBreakdown、judgment は 掲載しない か 未確認 か 未判定（全件なら省略）、offset と limit（既定8件）を渡し、nextOffset で続きを読む。candidateBreakdown の candidateCount・listedCount・rejectedCount・unconfirmedCount・unjudgedCount は内訳から数えた件数で、total は絞り込んだ件数。件数の比較元は、最新の版の日付より前の日付で保存された版のうち最も新しいもの（comparisonEditionDate）であり、同日の再実行でもその日の版自身とは比べない。開く割合（openingRatio。「2対1」または「1対1」）と配分（allocationShare。「通常」または「60%側」）は記録の値を読み、記録に値がない最初の更新は2対1と通常の配分で開く。切り替えは未開見出しの合計を比較元の版の合計と比べて翌日の更新から適用し、切り替えの履歴（openingRatioHistory。日付、切り替え前、切り替え後、未開見出しの合計）も記録する。再実行のときは、直前の試行で保存された記録と比べて、判定、理由、不足する項目、調べた情報源、未開・失敗の状態のいずれかが変わった項目を新しい内容で記録してから版を保存する（保存は全項目を送り、変わっていない項目は保存側がそのまま残す）。前回の対象市区町村と今回の対象市区町村（中心地点から半径の円と重なる市区町村）を比べ、組み合わせが変わっていたら指示どおり地域リストを作り直す。replaceEdition の前に必ず saveWatchState で記録全体を保存し、返り値の saved が true であることを確認してから replaceEdition を呼ぶ（saved が false の場合は mismatches の合わない入口・候補・件数を1回直して保存し直す。同じ入口または候補について同じ種類の不一致（mismatchType）で再び弾かれた場合だけ、記録の complete に false、不完全である理由（incompleteReasons）に弾かれた内容を入れて保存し直すことができ、その場合は版を保存できるが完全とは記録されない。途中で止まった場合も、未確認の範囲を記録して saveWatchState で保存する）。候補内訳の checkedAt はサーバーが保存時刻（Asia/Tokyo）で記録する。巡回リストは入口URLと一緒に patrolList.nationwide（全国共通）と patrolList.regional（地域ごと）へ記録し、各入口で確認するタブを categories（sale＝セール、event＝イベント、new_store＝新店。複数タブで確認する入口は全部）に記録し、入口の種類を kind に記録し、確認する曜日を checkWeekdays（月、火、水、木、金、土、日の一覧）、曜日以外の確認条件を checkRule（『祝日』『月末』『毎月1日』のような日本語の条件文。条件がない場合は空）に記録する（週替わり価格・飲食チェーン公式・デリバリー・決済連携・クーポンまとめ・グルメニュース・チラシ集約は categories は sale、商業施設は sale・event・new_store の全部、試合は event。既存の入口は置き換えず新しい入口を足す）。patrolList.targetMunicipalities、regionalBuiltAt、regionalStatus、lastMonthlyReviewDateIso と condition.targetMunicipalities も更新する。records には毎回、開いた入口URL（openedUrls）、確認日時（checkedAt）、抽出した候補の数（extractedCandidateCount）、候補の全件と判定（candidates）、入口ごとの候補数と抽出数（entranceCandidateCounts）、候補数・掲載数・掲載しなかった数・未確認数・未判定数（candidateCount、listedCandidateCount、rejectedCandidateCount、unconfirmedCandidateCount、unjudgedCandidateCount）、未開見出しの一覧（unopenedHeadlines）、片付けた見出し（cleanedHeadlines。理由は重複・対象外・終了・判定済み）、開く割合（openingRatio）と配分（allocationShare）、失敗した入口（failedEntrances。入口名、失敗の内容、時刻、代替として調べた公式情報源のURL（代替を調べなかった場合は『なし』）、連続失敗回数、見出し数が分からない場合は headlineCountKnown=false）、入口ごとの結果（entranceOutcomes。成功・失敗・廃止・移転・確認対象でない）、掲載しなかった候補と理由（rejected）、未確認の入口（uncheckedEntrances）と検索ワード、検索ごとの返却件数と確認件数（keywords の returnedCount と checkedCount。Instagram話題検索の検索語・返却件数・確認件数も keywords に入れ、抽出した候補と掲載しなかった理由は candidates と rejected に、検索で返らなかった投稿がある旨と終わらなかった分は uncheckedScope に記録する）、ロゴが確認できなかった店名（logoUnconfirmedStores）を記録する。getEdition で前日の一覧と非表示にした項目を見る。店舗単位のお店リストは作らない。",
"- 候補の記録：セール用の巡回入口の1ページ目にある候補（割引、半額、%OFF、プライチ、1個買うと1個もらえる、還元、無料、特別価格、特価、値下げ、お得、円引き、増量、ポイント倍、セール、祭り、キャンペーンのいずれかが書かれた企画。割引率や通常価格が書かれていないものも含む）は、掲載条件で落とす前に全件を saveWatchState の records の最新1件の candidates に記録する。各候補には chain（チェーン名）、title（企画名）、target（対象商品。対象商品がない企画は対象店舗または支払方法）、condition（条件）、period（期間。入口に書かれていない場合は空にして期間未確認とする）、entrances（見つけた入口。複数入口にある同じ候補は1件にまとめて全部書く）、url（記事のURL。記事URLがない場合は見つけた入口のURLを書き、空にしない）、judgment（掲載する／掲載しない／未確認／未判定のいずれか1つ）、entranceName（最初に見つかった入口名。引継ぎ表示の入口一覧にある名前をそのまま使う）、detailUrl（候補を特定する詳細URL）、storeName（店舗名）、periodStartIso・periodEndIso（開始日・終了日）、firstRecordedDateIso（最初に記録した日。前回から続く候補はその日を引き継ぐ）、category（sale／event／new_store。商業施設入口のイベント・新店・移転・リニューアル・閉店候補も記録する）、chainJudgment（チェーン判定。「チェーン店である」「チェーン店でない」「分からない」のいずれかで始める）、radiusJudgment（半径判定。「半径内である」「半径外である」「分からない」のいずれかで始める。距離が半径以下なら半径内、住所が市区町村までしか分からない場合は分からない）、hiddenCheck（非表示照合。「非表示に当たる」「当たらない」「分からない」のいずれかで始める。getEdition の hiddenItems と excludedStores を読んで判断し、当たるものは再表示せず掲載しない理由として記録する）、分からない場合は理由の種類（アクセス制限、入口の取得失敗、取得45分上限、情報源に記載がない）と内容（chainJudgmentUnknownReason、radiusJudgmentUnknownReason、hiddenCheckUnknownReason）、evidenceUrl（根拠リンク。ない候補は掲載しない）、calculation（実質割引率の計算に使った金額）、isFirstExtracted（今回初めて抽出した候補なら true）を全候補に書く。繰り返し規則（毎週○曜日、毎月○日等）がある候補は recurrenceRule に規則、periodStartIso と periodEndIso に規則から計算した直近の実施期間を書く（実施中は通常掲載、開始前は予告掲載、開始日が7日より先のものは候補として記録して掲載しない判定とし、理由に開始が7日より先であることを書き、7日以内になった朝に掲載判定する。割引率が詳細でも確認できない候補は未確認として次回最初に確認する）。1つの告知に期間が切り替わる複数の回がある場合は期間ごとに別候補として全部記録し、各回に roundTotal（告知内の回総数）、roundRecordedCount（記録した回数）、periodStartIso と periodEndIso（その回の期間）を書く（実施中と開始日が14日以内の回は掲載判定し、14日より先の回は候補として記録して掲載しない判定とし、理由に開始が14日より先であることを書き、14日以内になった朝に掲載判定する。開始前の回は予告掲載し、割引率や対象商品が未発表の回は未確認として次回最初に確認し、予告掲載した回は開始日当日に通常掲載へ切り替える。入口から告知が消えても記録した候補を根拠リンクで再確認する）。対象店舗が未確認の全国・チェーン全体の企画は、公式キャンペーンページの対象店舗一覧リンク、公式対象店舗一覧、決済・アプリ事業者の公式ページ（関係する場合のみ）、チェーン公式店舗ページ、商業施設の店舗ページの順に確認し、確認できた時点で残りは省略してよい。対象店舗確認済みとするのは、半径内の店舗名と住所が対象一覧にある場合、または公式ページに対象範囲が明記され半径内店舗がその範囲に入り、対象外一覧が存在する場合はその一覧にない場合だけとし、確認に使った情報源名とURLを targetStoreCheck に書く。複数店舗の一部だけが対象の場合は対象店舗だけを記録する。確認できない場合は未確認とし、未確認項目と試した情報源名・URLを記録して次回最初に確認する。一部対象外店舗ありという記載だけで落とさない。掲載は実質割引率が割引率の下限以上、チェーン店のみ、半径内、表示しないお店・非表示照合、根拠リンクの全条件を満たす場合だけとする。同じ店舗・同じ内容・同じ期間の候補は1件に統合し、見つけた入口をすべて entrances に書く。これらの候補も入口ごとの照合と候補内訳に含める。掲載しない場合は reason に理由を書く。未確認は、不足する項目ごとに決めた情報源を調べ終えたうえで項目が決まらない場合だけとし、missingItems と uncheckedItems（不足する項目）、sourceChecks（情報源の種類、調べた情報源のURLまたは公式サイト内で検索した言葉と検索結果の題名、確認した日付、分かったことと分からなかったこと）、triedSources（試した情報源。公式のものを先に試し、見られなかった情報源はその旨も書き、今日の日付 YYYY-MM-DD を含める）を書く。調べた記録と分からなかった項目がない記録では未確認と判定しない。未判定は情報源をまだ調べ終えていない場合だけとし、nextSourceKind（次に調べる情報源の種類）を書く。終了日不明で掲載を続ける候補は recheckFailedDays（再確認できなかった日数。再確認できた日に0へ戻す）を書く。前回の未確認候補・未判定候補・未開見出し・失敗した入口は、今回の記録に判定・片付け・未開一覧・失敗記録・入口の成功記録・廃止または移転の記録のいずれかとして必ず現れるようにする（現れない場合は前回記録の欠落として保存が弾かれる）。未確認一覧 unconfirmedCandidates と未判定一覧 unjudgedCandidates はサーバーが最新 records の候補から作るため、それだけに残さない。重複した候補はサーバーが統合する。企画期間が終わった未確認候補と、最初に記録した日から7日たっても期間が確認できない未確認候補は、今回の candidates に掲載しない（reason に企画期間終了、または7日たっても期間未確認と書く）として記録し、未確認一覧から外す。ただし新店・閉店の日付未定候補には7日の決まりを適用せず、入口から消えたら外す。入口ごとの候補数と抽出した候補数は entranceCandidateCounts（entrance、url、candidateCount＝入口で数えた候補数、extractedCount＝抽出した候補数、note、kind＝入口の種類、checkedAt＝確認日時、openedUrls＝その入口で開いたURL、headlineCount＝一覧ページを開いた時点で抽出した見出し数、openedDetailCount＝詳細を開いた件数、unopenedCount＝未開件数、duplicateCount・outOfScopeCount・endedCount・judgedCount＝重複・対象外・終了・判定済みとして理由を記録した件数、openedListUrl＝開いた一覧ページのURL（入口一覧のURLと違う場合だけ）、previousUnopenedOpenedCount＝前回未開を開いた件数、newHeadlineOpenedCount＝新しい見出しを開いた件数）に記録して照合し、見出し数が開いた件数と未開件数と理由を記録した件数の合計と合い、未開件数が unopenedHeadlines のその入口の件数と合うようにし、複数入口で同じ候補を見つけた場合は入口ごとの抽出数には各入口で1件と数えて候補記録は1件にまとめ、差がある場合は入口をもう1回確認し、照合できない差分は未確認として note と uncheckedScope に記録したうえで一覧を保存する（表示しないお店・非表示・重複の照合は保存前に必ず行う）。検索上限120回に達した場合は未処理分を未確認の範囲として記録して次回最初に確認し、確認の優先順位は前回未確認、終了が近いもの、開始が近い予告、割引率が大きいもの、入口の掲載順の順とする。候補数・掲載数・掲載しなかった数・未確認数・未判定数は candidateCount、listedCandidateCount、rejectedCandidateCount、unconfirmedCandidateCount、unjudgedCandidateCount に記録する（サーバーが candidates の判定から数え直し、saveWatchState の返り値でも返す。前回分と今回分の解消・残り・新規はサーバーが carryoverCounts に記録する）。商業施設入口で候補がある場合は、ショップニュース等の詳細ページURLをその入口の openedUrls に含め、候補の entrances にその入口名を書く（候補0件の商業施設入口は、詳細告知がなかった旨を note に書く）。必須種類（週替わり価格・商業施設・飲食チェーン公式・デリバリー・決済連携・試合）の入口はすべて、入口別記録か理由付きの uncheckedEntrances のどちらかに必ず入れる。試合候補は category を event とし、chain にチーム名、title に対戦カード、eventDate（開催日 YYYY-MM-DD）、startTime（開始時刻）、competition（大会名）、matchup（対戦カード）、venueName（会場名）、venueAddress（住所）、distance（中心地点からの距離）、evidenceUrl（根拠リンク）、spectatingEvidence（一般客が会場で観戦できることの根拠）、entrances（入口名）、checkedAt（確認日時）、judgment（判定）、掲載しない場合は reason、未確認の場合は uncheckedItems を記録する。同じ試合は開催日・開始時刻・大会名・対戦カード・会場で1件に統合し、ダブルヘッダーは分ける。非表示にした試合は再表示せず掲載しない理由として記録する。週1回月曜日に試合入口を開いて1か月以内の試合を候補抽出し、毎朝は掲載中試合の延期・中止・会場変更と7日以内の新規発表だけ確認する。更新を終える前に、候補の全件に判定が付いているかと、saveWatchState の返り値 saved が true かを確認する。",
"- 実施未確認・公式根拠未確認・破棄：指示文の決まりどおり、圏内店舗があることが確認できていて実施するかだけが分からない候補は掲載し、reason に『実施未確認』、圏内店舗名とその存在を確認した情報源のURL、調べた情報源のURLまたは検索した言葉、確認した日付を記録して missingItems・uncheckedItems に実施店舗を入れない。公式の根拠が確認できなくても価格・期間・割引率が分かる候補は掲載し、reason に『公式根拠未確認』と根拠にした情報源のURL、公式の根拠を調べた情報源のURLまたは検索した言葉、確認した日付を記録する（両方に当たる場合は両方を記録する）。不足項目ごとに決めた情報源を調べ終えたうえで割引率・通常価格・実質の価値、期間・開始日・終了日（終了日だけ不明で開始日が確認でき開催中のものは除く）、対象商品・主な条件・企画の内容、圏内店舗があること自体のいずれかが分からない候補は、未確認として残さず judgment を掲載しない、reason を『破棄』とし、分からなかった項目を missingItems・uncheckedItems に記録して次回へ引き継がない。掲載できる理由と破棄する理由の両方を持つ候補は破棄する。イベントの開催日時が分からない候補は破棄せず未確認として残す。",
"- 引継ぎと取得の順番：入口の一覧ページを開く時間も取得45分に含める。順番は、失敗した入口の一覧ページ（入口一覧の順）、その日の確認対象である他の入口の一覧ページ、終了日が今日か明日の詳細ページ、未判定候補と終了日不明の再確認の情報源、前回未開と新しい見出しの交互とする。交互に開く範囲では記録の openingRatio（2対1なら前回未開2件、新しい見出し1件の順。終了日または開催日が今日か明日と分かる新しい見出しは先に開く）で開き、入口ごとに前回未開を開いた件数と新しい見出しを開いた件数を進捗記録に残す。一覧ページの確認を終えた時点で残っている取得時間の配分は、記録の allocationShare に従い、通常は終了日が今日か明日の詳細ページに40%まで、未判定候補と再確認の情報源に20%まで、交互に開く範囲に40%以上とし、60%側は20%まで・20%まで・60%以上とする。各範囲で余った時間は交互に開く範囲へ回す。割合と配分の切り替えは、未開見出しの合計を比較元（最新の版の日付より前の日付で保存された版のうち最も新しいもの）の版の合計と比べ、翌日の更新から適用する（減る日が2日続いたら1対1と通常へ戻し、増える日が2日続いたら2対1へ戻し、2対1でも2日続けて増えたら60%側にする）。20%の時間の中では、終了日不明の再確認を、再確認できない日数が多い候補から先に行い、残りの時間で未判定候補の情報源を調べる。一覧ページの確認で45分を超えた場合は、詳細ページを開かず、一覧ページを開けなかった入口を失敗した入口として理由『取得時間の上限』と記録し、見出しが分かっている範囲は未開として記録して判定と保存へ進む。その日確認する入口は、entrances の checkWeekdays に今日の曜日が含まれる入口、checkRule が今日に当たる入口、checkWeekdays も checkRule もない毎日の入口とする。同じホストでアクセス制限を受けた後は、そのホストの失敗した入口も開かず、理由『アクセス制限で未取得』として記録する。掲載中の候補の再確認は、候補記録の根拠URLを開き直し、期間と実施中であることを確認する。根拠URLが開けない場合は、記録された期間が今日を含む場合だけ掲載を続け、再確認できなかったことを記録する。終了日不明の再確認が、未判定候補の情報源を調べる時間の中で届かなかった日も、再確認できない日数に数える。廃止した入口は、毎月1日の更新で公式トップページと公式サイト内検索を確認し、入口名が見つかった場合に巡回対象へ戻す。進捗記録の間隔と停止判定の30分は、正常に完了した更新で30分以上の記録の空白が出た場合、または生きている更新と再実行が重なった場合に見直す。見直し条件は、同じ未開見出しが3日連続で残った場合と、同じ項目名（保存側が返す欠けた項目の名前）の記録の欠けが2日続いた場合とし、MuseがgetRefreshLogの記録（oldestUnopenedDays と missingItemNames）で条件に当たったことを知り、次の06:00更新の前に開き方と記録の方法を見直す。同じ条件での見直しは、変えた内容が反映されるまで繰り返さない。再実行2回までは、再実行も止まってその日の版が保存されなかった場合に見直す。見直しは、見張りの報告または更新ログで条件に当たったことを知ったMuseが、次の06:00更新の前に行い、変えた内容をユーザーへ報告する。見張りの時刻が変わった場合は、07:35と09:05の境目を2つの時刻の中間に変える。",
...(excludedStores.length > 0
? [
`- 次のお店は利用者が「このお店を表示しない」に切り替えたため、その店舗だけを調べず、載せない：${excludedStores.map((name) => `「${name}」`).join("、")}。単位はその店舗だけであり、同じチェーンの別の店舗は対象外なので、圏内の別の実施店舗で条件を満たす場合はその店舗名で載せてよい。告知にチェーン名だけが書かれている場合も、圏内の実施店舗がこの店舗でないことを確認できれば載せてよい（実施店舗名まで書く）。`,
]
: []),
"- 閉店は新店カテゴリ（new_store）に入れ、title は「閉店」で始める（画面に「閉店」バッジが付く）。isPreview は false とし、detail の先頭に閉店日を書く。閉店日まで表示し、翌日に外す。",
"- イベントは今日開催のものと今後7日以内に始まるものを通常の項目とし、それより先に始まるものは isPreview=true として入れる。試合は開催日の1か月前から開催日まで掲載し（7日より先は isPreview=true）、終了翌日に外す。延期・中止・会場変更は確認した更新で直すか外す。",
"- 新店はオープン日の1か月前から isPreview=true として新店カテゴリに入れ、オープン日から1か月間表示する。detail の先頭にオープン日を書く。",
"- まだ始まっていないセールはセールカテゴリに isPreview=true として入れる。実質割引率が割引率の下限以上という基準は予告にも適用する。繰り返し規則のセールは開始日が7日以内のものだけ予告掲載し、期間が切り替わる複数の回のセールは開始日が14日以内の回だけ予告掲載する（それより先のものは候補として記録し、掲載しない）。予告掲載した回は開始日当日に isPreview=false の通常掲載へ切り替える。",
"- 基準を満たすセールが0件の日は、セール0件のまま保存する（無理に埋めない）。",
"- 各項目に根拠リンク（公式ページ・公式X投稿等のURL）を1つ付ける。リンクのない項目は載せない。割引率・価格・日程は確認できたものだけ書く。公式X由来は公式アカウントの投稿か、公式ページや報道で裏が取れるものだけ載せる。",
"- 各項目の画像（imageUrl）は、その店・チェーンの公式ロゴにする。新しい店・チェーンが掲載に入る場合は、保存する前に必ず「店名 ロゴ」で検索して公式ロゴを探し、imageUrl に記録するとともに、saveWatchState の storeLogos に店名・ロゴURL・確認日を記録する。storeLogos に記録がある店はそのロゴを使う。公式サイトのロゴを優先し、同じチェーンは同じロゴでよい。同じ運営会社でも店名が違う場合は、それぞれの店名のロゴを分けて探して記録し、別の店名のロゴで代用しない（例：松屋と松のや）。セールの告知画像、商品・料理・看板・外観・メニューの写真、別の店のロゴ、生成画像、期限切れになる署名付きURLは使わない。セール情報はチェーン店のためロゴアイコンが必ずある。セールの店・チェーンは、公式サイトのヘッダー・フッター・ファビコン（ブランドマークが見える場合だけ使う）、商業施設の店舗ページのロゴ、公式SNSのプロフィール画像、公式プレスリリースのロゴ、運営会社の公式ページのブランド一覧の順に、アイコンが見つかるまで探す。ブランド名またはブランドマークが見える画像だけをロゴとし、商業施設や運営会社だけのロゴは使わない。探索は取得45分上限の中で詳細ページの取得の範囲が終わった後の残り時間に行い、アクセス制限を受けたホストでは行わない。取得45分上限またはアクセス制限で探し終えられない場合は、探した情報源と探せなかった理由を不完全である理由と logoUnconfirmed に記録し、次回更新の最初に探し直す。ロゴは入手先のページが変わった場合と記録してから6か月たった場合に再確認し、見つけたロゴは入手先のURLと一緒にチェーン名（候補記録の chain の表記）で記録して次回も再利用する。アイコンなしでセールを保存しない。保存時の照合で、セールの imageUrl が空で記録済みロゴもない場合と、ロゴURLを取得できない場合は保存が弾かれ、店名が示される。弾かれた場合は、探した情報源（種類・URL・検索した言葉・探した日）を saveWatchState の logoUnconfirmed に記録し、探し続けて見つけたロゴを imageUrl と storeLogos に記録してから保存し直す。その項目を外して済ませない。イベント・新店でロゴを探しても確認できない場合だけ imageUrl を省略して頭文字表示とし、店名・探した日・探した方法を saveWatchState の logoUnconfirmed に未確認として記録する（探さずに省略しない）。logoUnconfirmed にある店が次回も掲載に入る場合は、もう一度ロゴを探し、見つかれば imageUrl と storeLogos に記録して logoUnconfirmed から外す。保存する前に、掲載する全項目について画像（imageUrl）が空の店を洗い出し、storeLogos にも logoUnconfirmed にも記録がない店が残らないようにする。保存後は replaceEdition の返り値 logoMissingStores（画像が空で保存されたイベント・新店の店名）を確認する。セールは画像が空のまま保存されず、保存自体が弾かれる。storeLogos に記録があっても logoMissingStores にある店は、記録済みロゴURLの取得に失敗して画像が空で保存された店として扱い、同じURLを再記録して完了にしない。別の公式ロゴURLを探して storeLogos と imageUrl を更新し、unifyLogos か再保存で画像が付いたこと（logoMissingStores にその店名がないこと）を確認する。別のURLが確認できない場合は、その店名・探した日・探した方法・取得失敗したURLを saveWatchState の logoUnconfirmed に記録する（サーバーも取得失敗として logoUnconfirmed へ自動で記録するが、探した方法は自分で書く）。この再保存でも records の最新記録はそのまま残す。storeLogos に記録がある店は、imageUrl を省略してもサーバーがそのロゴを使う。画像はサーバーが取得し、余白を切り取って保存する。",
`- replaceEdition に dateLabel（例：「12/13（日）」）、dateIso（今日の日付 YYYY-MM-DD）、place は「${place}」、radiusKm は ${radiusKm}、notes（注記。開いた巡回入口と確認日時、候補の抽出数・掲載数・掲載しなかった数・未確認数、入口ごとの候補数と抽出数の照合結果、使った検索ワードと返却・確認件数、確認した情報源と情報源ごとの新しい告知の件数、未確認の入口・範囲と未確認の検索ワード、候補になったが掲載しなかった項目と理由の要約、前日から消えた項目の理由、地域リストの作成・作り直しの進み具合、ロゴが確認できず頭文字表示になった店名を入れる。巡回リストの月1回見直しの結果と、外した入口と理由は saveWatchState の records の notes にも記録する）、items を渡す。`,
"- items の各項目は category（sale=セール / event=イベント / new_store=新店）、isPreview（予告なら true）、isStoreLimited（当該店舗限定のセールなら true。判定は次の項目のとおり。true の項目はカードに「セール内容や商品【店舗名】」の形で表示され、false の項目には店舗名が付かない。title 自体に店舗名や【店舗名】を書かない）、store（店名。圏内店舗名まで。全国キャンペーンは圏内の実施店舗名を付ける）、title（内容の要点。店名はカードに表示されないため、title だけでセール内容・対象商品が分かるように書く。対象商品がある企画は商品名を入れ、対象商品がない企画は支払方法・対象店舗など内容を入れる。割引率・価格だけ、クーポン名だけ（例：「Xクーポン」だけ）にしない。割引率・価格は「50%off」「半額」「649円」のように数字・言葉のまま含める。画面ではその部分がカード右側に大きく表示され、残りが内容として表示されるため、保存前に割引率・価格を取り除いても内容が残るか全項目確認する。あわせて、セールの全項目について、カード右側に大きく表示される割引情報や価格（割引率・半額・円off・価格・ポイント倍・プライチなど）が title・期間・備考のいずれかに入っているか保存前に確認する。入っていない項目は、根拠から割引情報や価格を補ってから保存する。補えない項目は掲載せず、未確認候補として記録する。割引情報や価格が入っていないセール項目は保存時に検出されて保存できないため、その場合は補うか外して記録し、保存し直す。割引率や還元率（実質50%offなど）は detail の期間・備考に書かず、必ず title に入れる。detail に書かれた割引率や還元率も保存時に検出されて保存できないため、その場合は detail から外して title に移し、保存し直す。detail の備考は意味のある文にし、「等」「上限」「対象品」だけの断片や、価格・割引を右側へ移すと断片だけ残る書き方（コート等5990円→3990円など）をしない。意味のない備考の断片も保存時に検出されて保存できないため、その場合は備考を書き直すか外して、保存し直す。価格の変化は detail に「869円→649円」の形で書く）、detail（先頭に期間・日付を書き、日付はすべて月/日の形（例：12/18〜12/31。年が違う日付は2027/1/11のように年を付ける）、割引表示は「off」に統一（例：40%off、実質50%off、150円off）し、「・」で区切って説明を続ける1行。住所は書くが、中心地点からの距離（約○km）は表示しないため detail に書かない（半径内かどうかの判定は従来どおり行う）。期間は太字で表示される。「本日終了」に当たる場合はその言葉を detail の最後に「・」区切りの独立した部分として含めると、ロゴの下に「本日終了」だけの小さい赤系の丸バッジが付く（期間や備考の文字はバッジの中に入らない）。「明日終了」に当たる場合もその言葉を同じ形で detail の最後に含めるが、バッジは付かず画面にも表示されない。本文に同じ言葉を重ねて書かない）、url（根拠リンク1つ）、imageUrl（お店のロゴ画像URL。セールはチェーン店のため見つかるまで探して必ず入れる。記録済みロゴがある店は省略してもよい。イベント・新店で確認できなければ省略）。",
"- 当該店舗限定（isStoreLimited=true）とは、そのセール・クーポンが圏内のその1店舗だけで実施され、同じチェーンの他の店舗では使えない場合をいう。根拠リンクや公式告知で、対象がその店舗だけであること（例：「○○店限定」「○○店のみ実施」、対象店舗一覧にその店だけが載っている、その店舗だけのチラシ・お知らせ）が確認できた場合だけ true にする。全国・チェーン全体のキャンペーン、対象店舗が複数ある企画、「一部店舗を除く」「対象商品を取り扱う店舗」など実施店舗がその店に限らないもの、アプリクーポンや決済クーポンでチェーンの対象店舗で使えるものは false にする。対象範囲が確認できないものも false にし、推測で true にしない。イベントと新店は false のままにする。",
"- 「新着」バッジはサーバーが前日の一覧と比較して自動で付ける。",
"- 並びはセール→イベント→新店の順。各カテゴリ内は、セールは終了が近い順、イベントは開催日が近い順、新店はオープン日が近い順に並べ、日付が分からないものは後ろに置く。",
"- 掲載条件を満たすことが確認できた項目は、未開見出し、未判定候補、失敗した入口、不完全である理由が残っていることを理由に掲載から外さず、その日の候補内訳を saveWatchState で保存してから replaceEdition で保存する。基準を満たす項目を1件も確認できなかった場合は、replaceEdition を呼ばずに終了する（前回の表示が残る）。ただし saveWatchState で未確認の範囲と候補内訳は必ず保存する。推測で項目を作らない。",
].join("\n");
}

/**
 * Repairs stored deal-item icons onto the recorded logos: an item
 * whose store has a table logo or a watch-state storeLogos record
 * gets it fetched, margin-trimmed, and stored in owned blob
 * storage, replacing a supplied photo, placeholder, or dead URL
 * (the cause of logos silently not showing). An item with an
 * imageUrl but no fetched image retries that URL. A photo with no
 * confirmed logo is cleared to the initial-letter fallback; an
 * existing logo not in any record is kept. Afterwards every store
 * is recorded through recordLogoOutcomes, so no listed store is
 * left with an empty image and neither a logo record nor an
 * unconfirmed record. Safe to run again.
 */
async function unifyDealLogos(ctx: Ctx): Promise<{
total: number;
logo: number;
fallback: number;
replaced: number;
cleared: number;
failed: number;
fallbackStores: string[];
failedStores: string[];
}> {
const db = ctx.db<typeof schema>();
const items = await db.select().from(schema.dealItems);
const watchState = await loadWatchState(ctx);
const candidateUrlFor = (item: (typeof items)[number]): string | null =>
logoForStore(item.store)?.url ??
recordedLogoUrl(watchState, item.store) ??
(item.imageBlobKey ? null : item.imageUrl);
// Only fetch logos that are not already applied: re-fetching
// every stored logo at once is what provoked the refusals.
const uniqueUrls = [
...new Set(
items
.filter((item) => {
const url = candidateUrlFor(item);
return !(
url &&
item.imageKind === "logo" &&
item.imageUrl === url &&
item.imageBlobKey
);
})
.map((item) => candidateUrlFor(item))
.filter((url): url is string => typeof url === "string" && url.length > 0),
),
];
const fetchedByUrl = await fetchLogosLimited(ctx, uniqueUrls);
let replaced = 0;
let cleared = 0;
let failed = 0;
const failedStores: string[] = [];
for (const item of items) {
const foundUrl = candidateUrlFor(item);
if (foundUrl) {
if (
item.imageKind === "logo" &&
item.imageUrl === foundUrl &&
item.imageBlobKey
) {
continue;
}
const fetched = fetchedByUrl.get(foundUrl) ?? null;
if (!fetched) {
failed += 1;
if (!failedStores.includes(item.store)) failedStores.push(item.store);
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
imageUrl: foundUrl,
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
const fallbackStores = await recordLogoOutcomes(ctx, after, todayIsoJst());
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
fallbackStores,
failedStores,
};
}

const watchChainSchema = z.object({
chain: z.string().trim().min(1).max(200),
genre: z.string().trim().max(100).default(""),
stores: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
pastDiscounts: z
.array(
z.object({
title: z.string().trim().max(300).default(""),
dateIso: z.string().trim().max(20).default(""),
ratePercent: z.number().min(0).max(100).nullable().default(null),
calculation: z.string().trim().max(1000).default(""),
url: z.string().trim().max(2000).default(""),
}),
)
.max(50)
.default([]),
repeatReason: z.string().trim().max(1000).default(""),
campaignUrl: z.string().trim().max(2000).default(""),
foundedYearMonth: z.string().trim().max(20).default(""),
storeOpenedYearMonths: z.array(z.string().trim().max(50)).max(100).default([]),
anniversaryCheckedAt: z.string().trim().max(30).default(""),
lastCheckedAt: z.string().trim().max(30).default(""),
lastCheckUrl: z.string().trim().max(2000).default(""),
lastCheckResult: z.string().trim().max(1000).default(""),
});

const patrolEntrySchema = z.object({
name: z.string().trim().min(1).max(200),
/** Entrance URL opened on patrol; empty until confirmed on the first patrol. */
url: z.string().trim().max(2000).default(""),
/**
* Tabs this entrance is checked for （セール / イベント / 新店）,
* recorded by the refresh; an entrance checked for several tabs
* lists them all and appears in each group of the settings
* 巡回リスト. Empty on entries recorded before this field existed:
* getPatrolList then derives the group from the list it sits in
* (nationwide = sale; regional = event / new store by name and URL).
*/
categories: z
.array(z.enum(["sale", "event", "new_store"]))
.max(3)
.default([]),
/** Source kind, e.g. クーポンまとめ / 地域メディア / 商業施設公式 / 自治体・観光協会 / マルシェ主催者 / 開店・閉店集約 / グルメ新規オープン一覧. */
kind: z.string().trim().max(100).default(""),
municipality: z.string().trim().max(100).default(""),
/** Instagram account ("@name") for discovery-only checks; never a source link. */
instagram: z.string().trim().max(100).default(""),
hashtag: z.string().trim().max(100).default(""),
/** Weekdays this entrance is checked （月〜日）; empty with an empty checkRule means every day. */
checkWeekdays: z
.array(z.enum(["月", "火", "水", "木", "金", "土", "日"]))
.max(7)
.default([]),
/** Non-weekday check condition as a Japanese phrase （祝日 / 月末 / 毎月1日等）; empty when none. */
checkRule: z.string().trim().max(200).default(""),
lastCheckedAt: z.string().trim().max(30).default(""),
lastNewCount: z.number().int().min(0).max(100000).default(0),
status: z.string().trim().max(100).default(""),
notes: z.string().trim().max(1000).default(""),
});

/**
* One investigated source for a candidate's missing items: the source
* kind, its URL or the words searched on the official site when no
* page was found (with the search-result titles or that there were
* none), the date checked, and what was and was not found there. A
* search record like this stands in for an evidence URL when the
* source page does not exist.
*/
const sourceCheckSchema = z.object({
sourceKind: z.string().trim().max(200).default(""),
urlOrSearchWords: z.string().trim().max(2000).default(""),
searchResultTitles: z.string().trim().max(1000).default(""),
checkedDateIso: z.string().trim().max(20).default(""),
found: z.string().trim().max(1000).default(""),
notFound: z.string().trim().max(1000).default(""),
});

/**
* One sale candidate extracted from a patrol entrance before any
* listing filter is applied (a plan mentioning 割引/半額/%OFF/プライチ/
* 還元/無料/特別価格/特価/値下げ/お得/円引き/増量/ポイント倍/セール/
* 祭り/キャンペーン, even with no discount rate or regular price).
* Unit: same chain + plan name + target + condition is one candidate;
* a different period is a separate candidate. Every candidate gets
* exactly one judgment: 掲載する / 掲載しない (with reason) / 未確認
* (only when a listing condition could not be confirmed; the
* unconfirmed items, sources tried, and first-recorded date are kept
* so the next run checks it first).
*/
const candidateSchema = z.object({
chain: z.string().trim().min(1).max(200),
/** 企画名. */
title: z.string().trim().max(300).default(""),
/** 対象商品; for plans with no target product, 対象店舗または支払方法. */
target: z.string().trim().max(300).default(""),
condition: z.string().trim().max(500).default(""),
/** 期間 as written at the entrance; empty when not written (recorded as 未確認）. */
period: z.string().trim().max(200).default(""),
/** Entrances where this candidate was found (merged into one candidate). */
entrances: z.array(z.string().trim().min(1).max(500)).max(50).default([]),
url: z.string().trim().max(2000).default(""),
judgment: z.enum(["掲載する", "掲載しない", "未確認", "未判定"]).default("未確認"),
/** Reason: 掲載しない reason (破棄 records the missing items), or for a listed 実施未確認 / 公式根拠未確認 candidate the marker with the in-radius store, source URLs or search words, and checked date the instruction requires. */
reason: z.string().trim().max(2000).default(""),
/** Listing conditions not yet confirmed, when judgment is 未確認. */
uncheckedItems: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
/** Sources tried for the unconfirmed items, official ones first. */
triedSources: z.array(z.string().trim().min(1).max(500)).max(100).default([]),
firstRecordedDateIso: z.string().trim().max(20).default(""),
/** Tab this candidate belongs to; commercial-facility entrances also yield event / new-store candidates. */
category: z.enum(["sale", "event", "new_store"]).default("sale"),
/** Chain-store judgment for sale candidates （チェーン店 / チェーン店でない / 未確認 with grounds). */
chainJudgment: z.string().trim().max(500).default(""),
/** Radius judgment （半径内 / 半径外 / 未確認 with the store or venue checked). */
radiusJudgment: z.string().trim().max(500).default(""),
/** Hidden-item / excluded-store match result; a match is never re-listed. */
hiddenCheck: z.string().trim().max(500).default(""),
/** When chainJudgment is 分からない: the reason kind （アクセス制限 / 入口の取得失敗 / 取得45分上限 / 情報源に記載がない） and its content, "種類：内容". Empty otherwise. */
chainJudgmentUnknownReason: z.string().trim().max(1000).default(""),
/** When radiusJudgment is 分からない: reason kind and content, as above. */
radiusJudgmentUnknownReason: z.string().trim().max(1000).default(""),
/** When hiddenCheck is 分からない: reason kind and content, as above. */
hiddenCheckUnknownReason: z.string().trim().max(1000).default(""),
/** Evidence link; a candidate without one is never listed. */
evidenceUrl: z.string().trim().max(2000).default(""),
/** Amounts used in the effective-discount calculation (regular price, discounted price, fees, points, caps). */
calculation: z.string().trim().max(1000).default(""),
/** True when this candidate was first extracted in this run (confirmation priority at the search cap). */
isFirstExtracted: z.boolean().default(false),
/** Match candidates （試合）: event date (YYYY-MM-DD), start time, competition, matchup, venue name/address, distance from the center, evidence that the general public can watch at the venue, and when this candidate was checked. Empty for non-match candidates. The same match merges on date + start time + competition + matchup + venue; a doubleheader stays separate. */
eventDate: z.string().trim().max(20).default(""),
startTime: z.string().trim().max(20).default(""),
competition: z.string().trim().max(300).default(""),
matchup: z.string().trim().max(300).default(""),
venueName: z.string().trim().max(300).default(""),
venueAddress: z.string().trim().max(500).default(""),
distance: z.string().trim().max(100).default(""),
spectatingEvidence: z.string().trim().max(500).default(""),
checkedAt: z.string().trim().max(30).default(""),
/** Recurring rule as written on the detail page （毎週○曜日、毎月○日等）; empty for non-recurring plans. A recurring candidate records the next run's period computed from the rule in periodStartIso/periodEndIso: listed normally while running, as a preview before it starts, and only recorded (not listed) while its start is more than 7 days away. */
recurrenceRule: z.string().trim().max(300).default(""),
/** This candidate's period start/end (YYYY-MM-DD): the next run computed from recurrenceRule, or this round's period when one announcement switches periods across rounds. */
periodStartIso: z.string().trim().max(20).default(""),
periodEndIso: z.string().trim().max(20).default(""),
/** When one announcement has several rounds with switching periods, each round is its own candidate: roundTotal is the announcement's round count and roundRecordedCount how many rounds were recorded. Rounds running or starting within 14 days are judged for listing; later rounds are only recorded until they come within 14 days. 0 when not a multi-round announcement. */
roundTotal: z.number().int().min(0).max(1000).default(0),
roundRecordedCount: z.number().int().min(0).max(1000).default(0),
/** For a nationwide / chain-wide plan whose target stores were unconfirmed: the source name and URL used to confirm them (official target-store list link, official target-store list, payment/app operator official page when relevant, chain official store page, commercial-facility store page, checked in that order, stopping once confirmed). Confirmed only when a store in radius (name and address) is on the target list, or the official page states the target scope, the in-radius store falls in it, and it is absent from any exclusion list. */
targetStoreCheck: z.string().trim().max(1000).default(""),
/** Entrance where this candidate was first found (the carryover entrance name, verbatim); unjudged candidates count under this entrance, or 入口不明 when unknown. */
entranceName: z.string().trim().max(500).default(""),
/** Detail-page URL identifying this candidate, with periodStartIso/periodEndIso; empty when unknown. */
detailUrl: z.string().trim().max(2000).default(""),
/** Store name identifying this candidate when there is no detail URL (with title and periodStartIso, or firstRecordedDateIso). */
storeName: z.string().trim().max(200).default(""),
/** Missing items for a 未確認 candidate (kept in step with uncheckedItems). */
missingItems: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
/** Sources investigated for the missing items, or the search record when no source page was found. */
sourceChecks: z.array(sourceCheckSchema).max(100).default([]),
/** For a 未判定 candidate: the kind of source to investigate next. */
nextSourceKind: z.string().trim().max(200).default(""),
/** Days a listed 終了日不明 candidate could not be rechecked in a row; reset to 0 when rechecked, and at 3 the candidate is dropped on the 4th day. */
recheckFailedDays: z.number().int().min(0).max(1000).default(0),
});

/**
* One headline whose detail page was not opened, carried to the
* next run. Identity (2026-12-28): entrance name + normalized
* detail URL (tracking parameters utm_* / session / sid / token /
* v / _ removed, http unified to https, www. and the trailing
* slash removed, remaining parameters sorted by name) + headline
* date (ISO); with no detail URL, entrance name + headline text +
* headline date (position is not part of the identity). Headlines
* sharing one identity merge into one entry whose count records
* how many there are. A headline whose detail URL is unknown
* stays unopened and is never counted as an entrance failure; the
* detail URL is re-fetched once when that entrance's list page is
* opened, never on a host that rate-limited the run.
*/
const unopenedHeadlineSchema = z.object({
entranceName: z.string().trim().min(1).max(500),
headline: z.string().trim().min(1).max(500),
detailUrl: z.string().trim().max(2000).default(""),
/** Position in the entrance list (1-based; 0 when unknown). */
position: z.number().int().min(0).max(100000).default(0),
/** Headline date in ISO form (YYYY-MM-DD); empty when the list shows none. Legacy M/D values are normalized on load/save against the record date. */
headlineDate: z.string().trim().max(50).default(""),
/** URL of the list page this headline was seen on. */
listUrl: z.string().trim().max(2000).default(""),
/** Why the detail URL is unknown; empty when detailUrl is recorded. */
detailUrlUnknownReason: z.string().trim().max(1000).default(""),
/** Date this headline was first recorded as unopened (YYYY-MM-DD). */
firstRecordedDateIso: z.string().trim().max(20).default(""),
/** Date this headline was last confirmed on the list (YYYY-MM-DD). */
lastConfirmedDateIso: z.string().trim().max(20).default(""),
/** How many headlines share this identity. */
count: z.number().int().min(1).max(100000).default(1),
});

/** One headline disposed of without opening its detail page, with the reason. */
const cleanedHeadlineSchema = unopenedHeadlineSchema.extend({
reason: z.enum(["重複", "対象外", "終了", "判定済み"]),
});

/** One entrance whose list page could not be opened or extracted this run. */
const failedEntranceSchema = z.object({
entranceName: z.string().trim().min(1).max(500),
failure: z.string().trim().max(1000).default(""),
time: z.string().trim().max(30).default(""),
/** Official source checked instead, or なし when none was checked. */
alternativeSourceUrl: z.string().trim().max(2000).default(""),
consecutiveFailureCount: z.number().int().min(0).max(100000).default(0),
/** False when the headline count is unknown (e.g. not fetched because the host was rate-limited). */
headlineCountKnown: z.boolean().default(true),
});

/** How one entrance ended this run; 成功 / 廃止 / 移転 resolve a previous failure. */
const entranceOutcomeSchema = z.object({
entranceName: z.string().trim().min(1).max(500),
outcome: z.enum(["成功", "失敗", "廃止", "移転", "確認対象でない"]),
url: z.string().trim().max(2000).default(""),
note: z.string().trim().max(1000).default(""),
});

/** One save-time reconciliation mismatch, retained on an incomplete save. */
const mismatchSchema = z.object({
mismatchType: z.enum([
"見出し数の不一致",
"未開一覧の件数の不一致",
"未確認候補の記録不足",
"未判定候補の記録不足",
"前回記録の欠落",
"候補内訳の件数の不一致",
"記録項目の不足",
]),
entranceName: z.string().default(""),
candidateLabel: z.string().default(""),
detail: z.string().default(""),
});

/**
* Previous-vs-current carryover counts, computed by the server on
* save against the comparison record (the newest record saved
* with a date before the latest edition's date). For unopened
* headlines, resolved means the detail page was opened or the
* headline was counted without opening for an ended / duplicate /
* out-of-scope / judged reason; a headline that left the list
* page is disappeared, never resolved, and previous count =
* resolved + remaining + disappeared. When an entrance's headline
* count fell below half of the previous count, extraction may
* have failed, so its disappeared headlines count as remaining
* instead. disappeared is counted for unopened headlines only and
* is 0 for the other kinds.
*/
const carryoverKindCountsSchema = z.object({
resolved: z.number().int().min(0).default(0),
remaining: z.number().int().min(0).default(0),
new: z.number().int().min(0).default(0),
disappeared: z.number().int().min(0).default(0),
});
const carryoverCountsSchema = z.object({
unconfirmed: carryoverKindCountsSchema.default({
resolved: 0,
remaining: 0,
new: 0,
disappeared: 0,
}),
unjudged: carryoverKindCountsSchema.default({
resolved: 0,
remaining: 0,
new: 0,
disappeared: 0,
}),
failedEntrances: carryoverKindCountsSchema.default({
resolved: 0,
remaining: 0,
new: 0,
disappeared: 0,
}),
unopened: carryoverKindCountsSchema
.extend({
opened: z.number().int().min(0).default(0),
cleaned: z.number().int().min(0).default(0),
})
.default({
resolved: 0,
remaining: 0,
new: 0,
disappeared: 0,
opened: 0,
cleaned: 0,
}),
});

/** One morning-refresh run record, including every extracted candidate and its judgment. */
const recordSchema = z.object({
dateIso: z.string().trim().max(20).default(""),
kind: z.string().trim().max(50).default(""),
keywords: z
.array(
z.object({
keyword: z.string().trim().min(1).max(200),
returnedCount: z.number().int().min(0).max(100000).default(0),
checkedCount: z.number().int().min(0).max(100000),
}),
)
.max(200)
.default([]),
openedUrls: z.array(z.string().trim().min(1).max(2000)).max(300).default([]),
checkedAt: z.string().trim().max(30).default(""),
extractedCandidateCount: z.number().int().min(0).max(100000).default(0),
/** Every candidate extracted this run, each with one judgment （掲載する/掲載しない/未確認）. */
candidates: z.array(candidateSchema).max(2000).default([]),
/** Per-entrance candidate count vs extracted count, reconciled before filtering; note keeps any remaining difference and its reason. */
entranceCandidateCounts: z
.array(
z.object({
entrance: z.string().trim().min(1).max(500),
url: z.string().trim().max(2000).default(""),
candidateCount: z.number().int().min(0).max(100000).default(0),
extractedCount: z.number().int().min(0).max(100000).default(0),
note: z.string().trim().max(1000).default(""),
/** Entrance kind （週替わり価格 / 商業施設 / 飲食チェーン公式 / デリバリー / 決済連携 / 既存の種類）. */
kind: z.string().trim().max(100).default(""),
/** When this entrance was checked. */
checkedAt: z.string().trim().max(30).default(""),
/** URLs opened for this entrance (first page, further pages, detail pages); opening pages does not count toward the 120 web-search cap. */
openedUrls: z.array(z.string().trim().min(1).max(2000)).max(300).default([]),
/** Commercial-facility shop-news / notices list: total headlines on the first page and how many detail pages were opened. Every headline's detail page is opened without filtering by wording; unopened headlines are recorded unconfirmed in note and the record's uncheckedScope. -1 when not recorded (entrances other than a shop-news / notices list). */
headlineCount: z.number().int().min(-1).max(100000).default(-1),
openedDetailCount: z.number().int().min(-1).max(100000).default(-1),
/** Headlines not opened at this entrance; headlineCount = openedDetailCount + unopenedCount + the reason counts below. -1 when not recorded. */
unopenedCount: z.number().int().min(-1).max(100000).default(-1),
duplicateCount: z.number().int().min(0).max(100000).default(0),
outOfScopeCount: z.number().int().min(0).max(100000).default(0),
endedCount: z.number().int().min(0).max(100000).default(0),
judgedCount: z.number().int().min(0).max(100000).default(0),
/** List-page URL actually opened, recorded only when it differs from the entrance list URL (url). */
openedListUrl: z.string().trim().max(2000).default(""),
/** Previous unopened headlines opened at this entrance this run; -1 when not recorded. */
previousUnopenedOpenedCount: z.number().int().min(-1).max(100000).default(-1),
/** New headlines opened at this entrance this run; -1 when not recorded. */
newHeadlineOpenedCount: z.number().int().min(-1).max(100000).default(-1),
}),
)
.max(300)
.default([]),
/** Candidate tallies for this run: extracted / listed / not listed / unconfirmed. */
candidateCount: z.number().int().min(0).max(100000).default(0),
listedCandidateCount: z.number().int().min(0).max(100000).default(0),
rejectedCandidateCount: z.number().int().min(0).max(100000).default(0),
unconfirmedCandidateCount: z.number().int().min(0).max(100000).default(0),
unjudgedCandidateCount: z.number().int().min(0).max(100000).default(0),
/** Headlines left unopened this run, per entrance, carried to the next run. */
unopenedHeadlines: z.array(unopenedHeadlineSchema).max(2000).default([]),
/** Headlines disposed of without opening （重複 / 対象外 / 終了 / 判定済み）. */
cleanedHeadlines: z.array(cleanedHeadlineSchema).max(2000).default([]),
/** Entrances whose list page failed this run, with consecutive failure counts. */
failedEntrances: z.array(failedEntranceSchema).max(300).default([]),
/** How each checked entrance ended （成功 / 失敗 / 廃止 / 移転 / 確認対象でない）. */
entranceOutcomes: z.array(entranceOutcomeSchema).max(300).default([]),
/** Previous-vs-current counts for unconfirmed / unjudged / failed / unopened. */
carryoverCounts: carryoverCountsSchema.default({
unconfirmed: { resolved: 0, remaining: 0, new: 0, disappeared: 0 },
unjudged: { resolved: 0, remaining: 0, new: 0, disappeared: 0 },
failedEntrances: { resolved: 0, remaining: 0, new: 0, disappeared: 0 },
unopened: {
resolved: 0,
remaining: 0,
new: 0,
disappeared: 0,
opened: 0,
cleaned: 0,
},
}),
/** Opening ratio used this run for previous-unopened vs new headlines: "2対1" or "1対1"; empty on records saved before the ratio was recorded (the first such run opens 2対1 with the normal allocation). */
openingRatio: z.enum(["2対1", "1対1", ""]).default(""),
/** Fetch-time allocation used this run: "通常" (40%まで / 20%まで / 40%以上） or "60%側" (20%まで / 20%まで / 60%以上）; empty on older records. */
allocationShare: z.enum(["通常", "60%側", ""]).default(""),
/** Names of record items missing in this record, computed by the server on save (e.g. chainJudgment, headlineCount); getRefreshLog returns these for the last two saved records so a repeated gap is visible. */
missingItemNames: z.array(z.string().trim().min(1).max(200)).max(200).default([]),
/** False when this record was saved incomplete after the same mismatch was rejected twice; incompleteReasons then holds the rejected content. */
complete: z.boolean().default(true),
incompleteReasons: z.array(z.string().trim().max(2000)).max(200).default([]),
rejectedMismatches: z.array(mismatchSchema).max(200).default([]),
uncheckedEntrances: z.array(z.string().trim().min(1).max(500)).max(300).default([]),
/** Store names listed this run whose logo could not be confirmed (initial-letter fallback). */
logoUnconfirmedStores: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
sources: z.string().trim().max(2000).default(""),
uncheckedScope: z.string().trim().max(2000).default(""),
rejected: z
.array(
z.object({
title: z.string().trim().max(300).default(""),
reason: z.string().trim().max(500).default(""),
}),
)
.max(200)
.default([]),
notes: z.string().trim().max(2000).default(""),
});

const watchStateSchema = z.object({
condition: z
.object({
place: z.string().trim().max(100).default(""),
radiusKm: z.number().int().min(1).max(20).default(5),
centerLat: z.number().nullable().default(null),
centerLng: z.number().nullable().default(null),
/** Municipalities overlapping the radius circle at the last run; compared each run to detect a place change. */
targetMunicipalities: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
})
.nullable()
.default(null),
/**
* Patrol lists with entrance URLs: nationwide deal sources opened
* every morning before municipality searches, and the regional
* list (号外NET, regional media, commercial facilities, Instagram
* accounts, hashtags) for the target municipalities, rebuilt when
* the combination of target municipalities changes.
*/
patrolList: z
.object({
nationwide: z.array(patrolEntrySchema).max(100).default([]),
regional: z.array(patrolEntrySchema).max(300).default([]),
targetMunicipalities: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
regionalBuiltAt: z.string().trim().max(30).default(""),
regionalStatus: z.string().trim().max(100).default(""),
lastMonthlyReviewDateIso: z.string().trim().max(20).default(""),
})
.default({
nationwide: [],
regional: [],
targetMunicipalities: [],
regionalBuiltAt: "",
regionalStatus: "",
lastMonthlyReviewDateIso: "",
}),
/**
* Official logo URL recorded per store/chain name, found before an
* item is saved (「店名 ロゴ」 search, official site first). Same
* operator, different store names are recorded separately (松屋 and
* 松のや). The morning refresh reuses these and searches only for
* names with no record.
*/
storeLogos: z
.array(
z.object({
store: z.string().trim().min(1).max(200),
logoUrl: z.string().trim().min(1).max(2000),
confirmedAtIso: z.string().trim().max(20).default(""),
}),
)
.max(1000)
.default([]),
/**
* Stores whose logo was searched for but not confirmed; their items
* render the initial-letter fallback. Searched again the next time
* the store is listed, and removed from here once a logo is found.
*/
logoUnconfirmed: z
.array(
z.object({
store: z.string().trim().min(1).max(200),
searchedAtIso: z.string().trim().max(20).default(""),
note: z.string().trim().max(500).default(""),
}),
)
.max(500)
.default([]),
previousCandidateChainNames: z.array(z.string().trim().min(1).max(200)).max(2000).default([]),
judgedGenres: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
watchChains: z.array(watchChainSchema).max(1000).default([]),
saleCandidates: z
.array(
z.object({
chain: z.string().trim().min(1).max(200),
title: z.string().trim().max(300).default(""),
dateIso: z.string().trim().max(20).default(""),
url: z.string().trim().max(2000).default(""),
recordedAtIso: z.string().trim().max(20).default(""),
judged: z.boolean().default(false),
}),
)
.max(500)
.default([]),
/**
* Candidates still 未確認 after the last run, carried into the next
* run's unchecked scope and checked first there. Merged by
* chain+title+target+condition+period on save (like logoUnconfirmed), and a
* candidate judged 掲載する/掲載しない in the latest record leaves
* this list. Expired plans and plans whose period stayed unconfirmed
* for 7 days from firstRecordedDateIso are removed by the refresh.
*/
unconfirmedCandidates: z.array(candidateSchema).max(1000).default([]),
/** Candidates still 未判定 after the last run, derived from the latest record like unconfirmedCandidates. */
unjudgedCandidates: z.array(candidateSchema).max(1000).default([]),
/** Bumped on every saveWatchState; carryover readers re-read a kind when it changes mid-read. */
recordVersion: z.number().int().min(0).default(0),
/** Save-time mismatches already rejected, so the same mismatch rejected twice can then be saved incomplete. */
saveRejections: z
.array(
z.object({
dateIso: z.string().trim().max(20).default(""),
mismatchType: z.string().trim().max(100).default(""),
entranceName: z.string().trim().max(500).default(""),
candidateLabel: z.string().trim().max(500).default(""),
count: z.number().int().min(0).max(100000).default(0),
}),
)
.max(500)
.default([]),
weeklyRemaining: z.array(z.string().trim().min(1).max(200)).max(1000).default([]),
monthlyRemaining: z.array(z.string().trim().min(1).max(200)).max(1000).default([]),
listBuildRemaining: z.array(z.string().trim().min(1).max(200)).max(2000).default([]),
uncheckedScope: z.string().trim().max(2000).default(""),
lastWeeklyDateIso: z.string().trim().max(20).default(""),
lastMonthlyDateIso: z.string().trim().max(20).default(""),
/** Version of the built-in required-entrance seed already merged into patrolList; once seeded, entrances removed by the monthly review or a regional rebuild are not resurrected. */
patrolSeedVersion: z.number().int().min(0).max(1000).default(0),
/** Opening ratio for the next run （前回未開：新しい見出し）; empty until first recorded, when the run opens 2対1. Switched from the next day's run by comparing the saved unopened total with the comparison edition's total. */
openingRatio: z.enum(["2対1", "1対1", ""]).default(""),
/** Fetch-time allocation for the next run: 通常 or 60%側； empty until first recorded. */
allocationShare: z.enum(["通常", "60%側", ""]).default(""),
/** Ratio/allocation switch history: date, values before and after, and the unopened total at the switch. */
openingRatioHistory: z
.array(
z.object({
dateIso: z.string().trim().max(20).default(""),
before: z.string().trim().max(50).default(""),
after: z.string().trim().max(50).default(""),
allocationBefore: z.string().trim().max(50).default(""),
allocationAfter: z.string().trim().max(50).default(""),
unopenedTotal: z.number().int().min(0).max(100000).default(0),
}),
)
.max(200)
.default([]),
/** True once the one-time migration of the unopened headlines and failed entrances recorded at the 2026-12-28 record-format change into the new record has run. */
migrationDone: z.boolean().default(false),
/** Migration remainder: headlines whose detail URL could not be re-fetched from the list page (entrance, headline, count, reason). The next run opens that entrance and reconciles; a headline that no longer appears is counted disappeared and its entry here is removed. While this is non-empty the refresh assignment carries the migration sentence. */
migrationIncomplete: z
.array(
z.object({
entranceName: z.string().trim().min(1).max(500),
headline: z.string().trim().min(1).max(500),
count: z.number().int().min(1).max(100000).default(1),
reason: z.string().trim().max(1000).default(""),
}),
)
.max(500)
.default([]),
records: z.array(recordSchema).max(120).default([]),
});

type WatchState = z.infer<typeof watchStateSchema>;
type Candidate = z.infer<typeof candidateSchema>;
type CandidateJudgment = Candidate["judgment"];

/**
* Readable slice of the latest run's candidate breakdown. The full
* state is one large nested object whose candidate list is hard to
* read back (nested arrays get truncated by readers), so
* getWatchState also returns this: tallies counted from the
* breakdown itself, plus one page of candidates (optionally only
* one judgment), each with chain, title, target, condition, period,
* entrances, article URL, judgment, reason, unchecked items,
* sources tried, and first-recorded date.
*/
const candidateBreakdownSchema = z.object({
dateIso: z.string(),
checkedAt: z.string(),
candidateCount: z.number().int(),
listedCount: z.number().int(),
rejectedCount: z.number().int(),
unconfirmedCount: z.number().int(),
unjudgedCount: z.number().int(),
judgment: z.enum(["掲載する", "掲載しない", "未確認", "未判定"]).nullable(),
offset: z.number().int(),
limit: z.number().int(),
total: z.number().int(),
nextOffset: z.number().int().nullable(),
candidates: z.array(candidateSchema),
});
type CandidateBreakdown = z.infer<typeof candidateBreakdownSchema>;

function isMatchCandidate(candidate: Candidate): boolean {
return candidate.matchup !== "" || candidate.competition !== "";
}

function candidateExactKey(candidate: Candidate): string {
if (isMatchCandidate(candidate)) {
// The same match is one candidate; a doubleheader (different start
// time or matchup) stays separate.
return [
"match",
candidate.eventDate,
candidate.startTime,
candidate.competition,
candidate.matchup,
candidate.venueName,
].join("\u0000");
}
return [
candidate.chain,
candidate.title,
candidate.target,
candidate.condition,
candidate.period,
].join("\u0000");
}

/** Merges two records of the same candidate, keeping every filled field. */
function mergeCandidate(base: Candidate, next: Candidate): Candidate {
const pick = (a: string, b: string) => (b ? b : a);
const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
const firstDates = [base.firstRecordedDateIso, next.firstRecordedDateIso]
.filter(Boolean)
.sort();
return {
chain: pick(base.chain, next.chain),
title: pick(base.title, next.title),
target: pick(base.target, next.target),
condition: pick(base.condition, next.condition),
period: pick(base.period, next.period),
entrances: union(base.entrances, next.entrances),
url:
next.url && next.url !== "記事URL未記録" ? next.url : base.url,
judgment: next.judgment,
reason: pick(base.reason, next.reason),
uncheckedItems: union(base.uncheckedItems, next.uncheckedItems),
triedSources: union(base.triedSources, next.triedSources),
firstRecordedDateIso: firstDates[0] ?? "",
category: next.category,
chainJudgment: pick(base.chainJudgment, next.chainJudgment),
radiusJudgment: pick(base.radiusJudgment, next.radiusJudgment),
hiddenCheck: pick(base.hiddenCheck, next.hiddenCheck),
chainJudgmentUnknownReason: pick(
base.chainJudgmentUnknownReason,
next.chainJudgmentUnknownReason,
),
radiusJudgmentUnknownReason: pick(
base.radiusJudgmentUnknownReason,
next.radiusJudgmentUnknownReason,
),
hiddenCheckUnknownReason: pick(
base.hiddenCheckUnknownReason,
next.hiddenCheckUnknownReason,
),
evidenceUrl: pick(base.evidenceUrl, next.evidenceUrl),
calculation: pick(base.calculation, next.calculation),
isFirstExtracted: base.isFirstExtracted || next.isFirstExtracted,
eventDate: pick(base.eventDate, next.eventDate),
startTime: pick(base.startTime, next.startTime),
competition: pick(base.competition, next.competition),
matchup: pick(base.matchup, next.matchup),
venueName: pick(base.venueName, next.venueName),
venueAddress: pick(base.venueAddress, next.venueAddress),
distance: pick(base.distance, next.distance),
spectatingEvidence: pick(base.spectatingEvidence, next.spectatingEvidence),
checkedAt: pick(base.checkedAt, next.checkedAt),
recurrenceRule: pick(base.recurrenceRule, next.recurrenceRule),
periodStartIso: pick(base.periodStartIso, next.periodStartIso),
periodEndIso: pick(base.periodEndIso, next.periodEndIso),
roundTotal: Math.max(base.roundTotal, next.roundTotal),
roundRecordedCount: Math.max(
base.roundRecordedCount,
next.roundRecordedCount,
),
targetStoreCheck: pick(base.targetStoreCheck, next.targetStoreCheck),
entranceName: pick(base.entranceName, next.entranceName),
detailUrl: pick(base.detailUrl, next.detailUrl),
storeName: pick(base.storeName, next.storeName),
missingItems: union(base.missingItems, next.missingItems),
sourceChecks:
next.sourceChecks.length > 0 ? next.sourceChecks : base.sourceChecks,
nextSourceKind: pick(base.nextSourceKind, next.nextSourceKind),
recheckFailedDays: Math.max(
base.recheckFailedDays,
next.recheckFailedDays,
),
};
}

function dedupeCandidates(candidates: Candidate[]): Candidate[] {
const byKey = new Map<string, Candidate>();
for (const candidate of candidates) {
const key = candidateExactKey(candidate);
const existing = byKey.get(key);
byKey.set(key, existing ? mergeCandidate(existing, candidate) : candidate);
}
return [...byKey.values()];
}

/**
* Loose same-plan match for unconfirmed lists saved before fields
* were filled in: same chain, same title or same target, and
* compatible periods. Sparse early records of a plan (empty target,
* condition, period) match its later full record this way, so they
* merge instead of piling up as duplicates.
*/
function sameCandidateLoose(a: Candidate, b: Candidate): boolean {
if (isMatchCandidate(a) || isMatchCandidate(b)) {
return candidateExactKey(a) === candidateExactKey(b);
}
if (a.chain !== b.chain) return false;
const titleOrTarget =
a.title === b.title || (a.target !== "" && a.target === b.target);
const periodCompatible =
a.period === "" || b.period === "" || a.period === b.period;
return titleOrTarget && periodCompatible;
}

function dedupeCandidatesLoose(candidates: Candidate[]): Candidate[] {
const result: Candidate[] = [];
for (const candidate of candidates) {
const index = result.findIndex((entry) =>
sameCandidateLoose(entry, candidate),
);
const existing = index >= 0 ? result[index] : undefined;
if (existing) {
result[index] = mergeCandidate(existing, candidate);
} else {
result.push(candidate);
}
}
return result;
}

/**
* Makes the candidate breakdown, its tallies, and the unconfirmed
* list agree, on both save and read (the stored row is rewritten on
* the next save): duplicate candidates in a record merge, missing
* first-recorded dates take the record date, a 掲載しない candidate
* without a reason and a 未確認 candidate without unchecked items
* say so explicitly instead of reading as blank, tallies are
* recounted from the candidates, and unconfirmedCandidates becomes
* exactly the latest record's 未確認 candidates. The refresh
* re-judges every previous unconfirmed candidate into the new
* record's candidates, so anything not there was judged or dropped
* and must not linger as a stale duplicate. When no record carries
* candidates (a stopped run), the unconfirmed list is only deduped.
*/
type UnopenedHeadline = z.infer<typeof unopenedHeadlineSchema>;

/**
* Normalized detail URL for headline identity: http unified to
* https, www. removed from the host, trailing slash removed,
* tracking parameters (utm_* and session / sid / token / v / _)
* dropped, remaining parameters sorted by name.
*/
function normalizeDetailUrl(raw: string): string {
const value = raw.trim();
if (!value) return "";
try {
const url = new URL(value);
url.protocol = "https:";
url.hostname = url.hostname.replace(/^www\./, "");
url.pathname = url.pathname.replace(/\/+$/, "") || "/";
const rawParams: Array<[string, string]> = [];
url.searchParams.forEach((paramValue, name) => {
rawParams.push([name, paramValue]);
});
const params = rawParams
.filter(
([name]) =>
!name.startsWith("utm_") &&
!["session", "sid", "token", "v", "_"].includes(name),
)
.sort(([a], [b]) => a.localeCompare(b));
url.search = "";
for (const [name, paramValue] of params) {
url.searchParams.append(name, paramValue);
}
url.hash = "";
return url.toString().replace(/\/$/, "");
} catch {
return value;
}
}

/** Headline date as ISO: an ISO date stays, M/D takes the year that puts it within six months of the record date, anything else stays as written. */
function normalizeHeadlineDate(value: string, recordDateIso: string): string {
const trimmed = value.trim();
if (!trimmed) return "";
if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
const match = trimmed.match(/^(\d{1,2})\/(\d{1,2})$/);
const record = recordDateIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
if (!match || !record) return trimmed;
const month = Number(match[1]);
const day = Number(match[2]);
const recordYear = Number(record[1]);
const recordTime = Date.UTC(recordYear, Number(record[2]) - 1, Number(record[3]));
let best = "";
let bestDiff = Number.POSITIVE_INFINITY;
for (const year of [recordYear - 1, recordYear, recordYear + 1]) {
const time = Date.UTC(year, month - 1, day);
const diff = Math.abs(time - recordTime);
if (diff < bestDiff) {
bestDiff = diff;
best = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
}
return best;
}

/**
* Unopened-headline identity: entrance + normalized detail URL +
* headline date (ISO), or entrance + headline text + headline
* date when the detail URL is unknown. Position never counts.
*/
function headlineIdentityKey(headline: {
entranceName: string;
headline: string;
detailUrl: string;
headlineDate: string;
}): string {
const detailUrl = normalizeDetailUrl(headline.detailUrl);
return detailUrl
? ["url", headline.entranceName, detailUrl, headline.headlineDate].join("\u0000")
: ["name", headline.entranceName, headline.headline, headline.headlineDate].join(
"\u0000",
);
}

/** Total unopened headlines, counting merged duplicates. */
function unopenedTotal(headlines: UnopenedHeadline[]): number {
return headlines.reduce((sum, headline) => sum + headline.count, 0);
}

function normalizeWatchState(state: WatchState): WatchState {
// Entrance name -> entrance URL, for filling a candidate whose
// article URL was left empty: the entrance it was found at is the
// closest recorded source, and an explicit marker beats a blank.
const patrolEntranceUrls = new Map<string, string>();
for (const entry of [
...state.patrolList.nationwide,
...state.patrolList.regional,
]) {
if (entry.url) patrolEntranceUrls.set(entry.name, entry.url);
}
for (const record of state.records) {
// Unopened headlines: ISO headline dates, list URL and
// first-recorded date filled from the patrol list and the
// record date when missing, and headlines sharing one identity
// merged with their count recorded.
const normalizeHeadlines = <T extends UnopenedHeadline>(headlines: T[]): T[] => {
const byKey = new Map<string, T>();
for (const headline of headlines) {
const normalized = {
...headline,
headlineDate: normalizeHeadlineDate(headline.headlineDate, record.dateIso),
listUrl:
headline.listUrl ||
patrolEntranceUrls.get(headline.entranceName) ||
"",
firstRecordedDateIso:
headline.firstRecordedDateIso || record.dateIso,
};
const key = headlineIdentityKey(normalized);
const existing = byKey.get(key);
if (existing) {
existing.count += normalized.count;
if (!existing.detailUrl && normalized.detailUrl) {
existing.detailUrl = normalized.detailUrl;
existing.detailUrlUnknownReason = "";
}
if (
normalized.lastConfirmedDateIso > existing.lastConfirmedDateIso
) {
existing.lastConfirmedDateIso = normalized.lastConfirmedDateIso;
}
if (
normalized.firstRecordedDateIso &&
(!existing.firstRecordedDateIso ||
normalized.firstRecordedDateIso < existing.firstRecordedDateIso)
) {
existing.firstRecordedDateIso = normalized.firstRecordedDateIso;
}
} else {
byKey.set(key, normalized);
}
}
return [...byKey.values()];
};
record.unopenedHeadlines = normalizeHeadlines(record.unopenedHeadlines);
record.cleanedHeadlines = normalizeHeadlines(record.cleanedHeadlines);
if (record.candidates.length === 0) continue;
const entranceUrls = new Map(patrolEntranceUrls);
for (const count of record.entranceCandidateCounts) {
if (count.url) entranceUrls.set(count.entrance, count.url);
}
record.candidates = dedupeCandidates(record.candidates).map(
(candidate) => ({
...candidate,
entrances:
candidate.entrances.length > 0
? candidate.entrances
: ["入口未記録"],
url:
candidate.url && candidate.url !== "記事URL未記録"
? candidate.url
: (candidate.entrances
.map((entrance) => entranceUrls.get(entrance))
.find((url) => url) ?? "記事URL未記録"),
firstRecordedDateIso:
candidate.firstRecordedDateIso || record.dateIso,
reason:
candidate.judgment === "掲載しない" && !candidate.reason
? "理由未記録"
: candidate.reason,
uncheckedItems:
candidate.judgment === "未確認" &&
candidate.uncheckedItems.length === 0 &&
candidate.missingItems.length === 0
? ["確認項目未記録"]
: candidate.uncheckedItems.length > 0
? candidate.uncheckedItems
: candidate.missingItems,
missingItems:
candidate.missingItems.length > 0
? candidate.missingItems
: candidate.uncheckedItems,
entranceName:
candidate.entranceName ||
candidate.entrances.find(
(entrance) => entrance !== "入口未記録",
) ||
"",
detailUrl:
candidate.detailUrl ||
(/^https?:\/\/\S+$/.test(candidate.url) ? candidate.url : ""),
storeName: candidate.storeName || candidate.chain,
}),
);
record.candidateCount = record.candidates.length;
record.extractedCandidateCount = record.candidates.length;
record.listedCandidateCount = record.candidates.filter(
(candidate) => candidate.judgment === "掲載する",
).length;
record.rejectedCandidateCount = record.candidates.filter(
(candidate) => candidate.judgment === "掲載しない",
).length;
record.unconfirmedCandidateCount = record.candidates.filter(
(candidate) => candidate.judgment === "未確認",
).length;
record.unjudgedCandidateCount = record.candidates.filter(
(candidate) => candidate.judgment === "未判定",
).length;
}
const latest = [...state.records]
.reverse()
.find((record) => record.candidates.length > 0);
if (latest) {
state.unconfirmedCandidates = latest.candidates.filter(
(candidate) => candidate.judgment === "未確認",
);
state.unjudgedCandidates = latest.candidates.filter(
(candidate) => candidate.judgment === "未判定",
);
} else {
state.unconfirmedCandidates = dedupeCandidatesLoose(
state.unconfirmedCandidates,
).slice(-1000);
}
return state;
}

function buildCandidateBreakdown(
state: WatchState,
args: { judgment?: CandidateJudgment; offset: number; limit: number },
): CandidateBreakdown {
const latest =
[...state.records]
.reverse()
.find((record) => record.candidates.length > 0) ??
state.records[state.records.length - 1];
const candidates = latest?.candidates ?? [];
const filtered = args.judgment
? candidates.filter((candidate) => candidate.judgment === args.judgment)
: candidates;
return {
dateIso: latest?.dateIso ?? "",
checkedAt: latest?.checkedAt ?? "",
candidateCount: candidates.length,
listedCount: candidates.filter(
(candidate) => candidate.judgment === "掲載する",
).length,
rejectedCount: candidates.filter(
(candidate) => candidate.judgment === "掲載しない",
).length,
unconfirmedCount: candidates.filter(
(candidate) => candidate.judgment === "未確認",
).length,
unjudgedCount: candidates.filter(
(candidate) => candidate.judgment === "未判定",
).length,
judgment: args.judgment ?? null,
offset: args.offset,
limit: args.limit,
total: filtered.length,
nextOffset:
args.offset + args.limit < filtered.length
? args.offset + args.limit
: null,
candidates: filtered.slice(args.offset, args.offset + args.limit),
};
}

/**
* Salvages a stored state that no longer parses as a whole (for
* example a merged list grew past its schema cap): each field is
* parsed on its own, records and unconfirmed candidates entry by
* entry, so one bad field cannot erase the candidate breakdown.
*/
function salvageWatchState(raw: unknown): WatchState {
const base = watchStateSchema.parse({});
if (!raw || typeof raw !== "object") return base;
const record = raw as Record<string, unknown>;
const salvaged: Record<string, unknown> = { ...base };
for (const key of Object.keys(watchStateSchema.shape) as Array<
keyof typeof watchStateSchema.shape
>) {
const value = record[key];
const parsed = watchStateSchema.shape[key].safeParse(value);
if (parsed.success) {
salvaged[key] = parsed.data;
continue;
}
if (Array.isArray(value)) {
for (const cap of [1000, 120, 20]) {
const sliced = watchStateSchema.shape[key].safeParse(
value.slice(-cap),
);
if (sliced.success) {
salvaged[key] = sliced.data;
break;
}
}
}
}
if (Array.isArray(record.records)) {
salvaged.records = record.records
.flatMap((entry) => {
const parsed = recordSchema.safeParse(entry);
return parsed.success ? [parsed.data] : [];
})
.slice(-120);
}
if (Array.isArray(record.unjudgedCandidates)) {
salvaged.unjudgedCandidates = record.unjudgedCandidates
.flatMap((entry) => {
const parsed = candidateSchema.safeParse(entry);
return parsed.success ? [parsed.data] : [];
})
.slice(-1000);
}
if (Array.isArray(record.unconfirmedCandidates)) {
salvaged.unconfirmedCandidates = record.unconfirmedCandidates
.flatMap((entry) => {
const parsed = candidateSchema.safeParse(entry);
return parsed.success ? [parsed.data] : [];
})
.slice(-1000);
}
const parsed = watchStateSchema.safeParse(salvaged);
return parsed.success ? parsed.data : base;
}

type PatrolEntry = z.infer<typeof patrolEntrySchema>;
type PatrolCategory = PatrolEntry["categories"][number];

/**
* Which tabs a patrol entrance is checked for, for the settings
* 巡回リスト groups （セール / イベント / 新店）. Recorded
* categories win. Entries recorded before that field existed are
* derived from the procedure: the nationwide list is the daily sale
* patrol, and the regional list is the Monday event / new-store
* check, split by the entrance's name and URL — an opening/closing
* page is 新店, an event / marché / tourism page is イベント, and
* a general regional entrance (commercial facility page, Instagram
* account, hashtag search) is checked for both.
*/
function patrolCategories(
entry: PatrolEntry,
scope: "nationwide" | "regional",
): PatrolCategory[] {
if (entry.categories.length > 0) return entry.categories;
// Entrance kinds added for leak prevention: weekly-price, restaurant-
// chain official, delivery, and payment entrances are sale checks; a
// commercial-facility entrance is checked for sale, event, and new
// store alike, so it appears in all three settings groups.
if (
/週替わり価格|飲食チェーン公式|デリバリー|決済連携/.test(entry.kind)
) {
return ["sale"];
}
if (/商業施設/.test(entry.kind)) return ["sale", "event", "new_store"];
if (/試合/.test(entry.kind)) return ["event"];
if (scope === "nationwide") return ["sale"];
// Hashtag topic search discovers events and new stores alike,
// whatever words the hashtags themselves contain.
if (entry.hashtag) return ["event", "new_store"];
const text =
`${entry.name} ${entry.url} ${entry.kind} ${entry.notes} ${entry.instagram}`.toLowerCase();
const categories: PatrolCategory[] = [];
if (
/イベント|event|マルシェ|marche|文化祭|観光|いこーよ|iko-yo|試合|スタジアム|競技場|体育館|jubilo/.test(text)
) {
categories.push("event");
}
if (
/開店|閉店|新規オープン|オープン|openclose|openrenewal|kaiten|heiten|opening|\/change/.test(
text,
)
) {
categories.push("new_store");
}
if (/ショップニュース|shopnews|テナント|バザール/.test(text)) {
return ["sale", "event", "new_store"];
}
return categories.length > 0 ? categories : ["event", "new_store"];
}

async function loadWatchState(ctx: Ctx): Promise<WatchState> {
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.watchState)
.where(eq(schema.watchState.id, 1))
.limit(1);
const row = rows[0];
if (!row) return watchStateSchema.parse({});
try {
const raw: unknown = JSON.parse(row.state);
const parsed = watchStateSchema.safeParse(raw);
return normalizeWatchState(
parsed.success ? parsed.data : salvageWatchState(raw),
);
} catch {
return watchStateSchema.parse({});
}
}

/**
* Required entrance kinds: every morning run must account for each
* kind with a checked entrance record (opened URLs, checked time,
* candidate vs extracted counts) or an unchecked entrance with a
* reason, or replaceEdition refuses to complete the update. This is
* the mechanism behind the leak fix: procedure text alone did not
* make the refresh agent open these entrances or save the candidate
* breakdown.
*/
const REQUIRED_PATROL_KINDS = [
"週替わり価格",
"商業施設",
"飲食チェーン公式",
"デリバリー",
"決済連携",
"試合",
] as const;

/**
* Kinds a complete patrol list must contain. A replica starts with no
* recorded patrol list (the distribution package carries none), so
* when the list is empty or any of these kinds is missing, the first
* refresh creates the list before anything else; refreshMessage names
* the missing kinds in the assignment. The built-in seed below covers
* the nationwide kinds and, near Iwata, the regional kinds; elsewhere
* the refresh creates the regional and match entrances for its target
* municipalities under the same rule, and a place/radius change
* rebuilds them the same way.
*/
const PATROL_CREATION_KINDS = [
"クーポンまとめ",
"グルメニュース",
"チラシ集約",
"週替わり価格",
"商業施設",
"飲食チェーン公式",
"デリバリー",
"決済連携",
"地域メディア",
"開店・閉店集約",
"自治体・観光協会",
"マルシェ主催者",
"Instagram話題検索",
"試合",
] as const;

const PATROL_SEED_VERSION = 2;

type SeedEntrance = {
scope: "nationwide" | "regional";
entry: PatrolEntry;
};

function seedEntry(
name: string,
url: string,
kind: string,
categories: PatrolCategory[],
notes: string,
municipality = "",
discovery: { instagram?: string; hashtag?: string } = {},
): PatrolEntry {
return {
name,
url,
categories,
kind,
municipality,
instagram: discovery.instagram ?? "",
hashtag: discovery.hashtag ?? "",
checkWeekdays: [],
checkRule: "",
lastCheckedAt: "",
lastNewCount: 0,
status: "",
notes,
};
}

/**
* Built-in initial entrances for the required kinds, merged into the
* stored patrolList once (patrolSeedVersion) by
* ensurePatrolEntrances, at refresh start, and on save. Nationwide
* entrances apply anywhere; the Iwata commercial facilities are
* seeded only when the saved center is in or near Iwata, and a place
* change rebuilds the regional list under the existing rule.
* Official URLs verified 2026-12-16 (see DATA-PLAN.md).
*/
const INITIAL_PATROL_ENTRANCES: SeedEntrance[] = [
{
scope: "nationwide",
entry: seedEntry(
"ユニクロ期間限定価格",
"https://www.uniqlo.com/jp/ja/special-feature/flyer/digital-flyer",
"週替わり価格",
["sale"],
"デジタルチラシと期間限定価格の詳細まで開き、通常価格と限定価格が両方読める品目を候補にする。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"GU期間限定価格",
"https://www.gu-global.com/jp/ja/",
"週替わり価格",
["sale"],
"公式トップから期間限定価格・アプリ会員特別価格の詳細まで開き、通常価格と限定価格が両方読める品目を候補にする。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"すかいらーく公式キャンペーン",
"https://www.skylark.co.jp/campaign2/",
"飲食チェーン公式",
["sale"],
"グループ全体のキャンペーン（半額クーポン祭り等）。終わっていたら後継キャンペーンと各ブランドのキャンペーンページへ進む。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"すかいらーく公式クーポン",
"https://www.skylark.co.jp/cross_brand/coupon/index.html",
"飲食チェーン公式",
["sale"],
"公式アプリクーポンの入口。アプリ限定キャンペーンの告知も確認する。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"ドミノ・ピザ公式キャンペーン",
"https://www.dominos.jp/",
"飲食チェーン公式",
["sale"],
"公式トップのキャンペーン・クーポン告知から詳細ページまで開く（お持ち帰り半額、デリバリー割引等）。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"ピザーラ公式キャンペーン",
"https://www.pizza-la.co.jp/",
"飲食チェーン公式",
["sale"],
"公式トップのキャンペーン・感謝祭告知から詳細ページまで開く。開けない場合は試した方法を記録して未確認にする。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"ココス公式キャンペーン",
"https://www.cocos-jpn.co.jp/",
"飲食チェーン公式",
["sale"],
"公式トップとニュース一覧からキャンペーン詳細まで開く（Uber Eats連携の割引告知を含む）。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"出前館公式キャンペーン",
"https://demae-can.com/",
"デリバリー",
["sale"],
"クーポン・キャンペーン一覧から詳細まで開く。最低注文額・送料・サービス料を実質割引率の計算に入れる。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"Uber Eats公式キャンペーン",
"https://www.uber.com/ja-JP/blog/",
"デリバリー",
["sale"],
"Uber公式ブログのUber Eatsキャンペーン記事から詳細まで開く。最低注文額・配達手数料・サービス料を計算に入れる。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"PayPay公式キャンペーン",
"https://paypay.ne.jp/event/",
"決済連携",
["sale"],
"開催中キャンペーン一覧から詳細まで開く。最低購入金額・上限・付与条件を実質割引率の計算に入れる。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"d払い公式キャンペーン",
"https://service.smt.docomo.ne.jp/keitai_payment/info/",
"決済連携",
["sale"],
"最新のお知らせのキャンペーン告知から詳細まで開く。最低購入金額・上限・付与条件を計算に入れる。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"au PAY公式キャンペーン",
"https://media.aupay.wallet.auone.jp/news",
"決済連携",
["sale"],
"au PAY magazineのニュース・キャンペーン一覧から詳細まで開く。最低購入金額・上限・付与条件を計算に入れる。",
),
},
{
scope: "regional",
entry: seedEntry(
"ららぽーと磐田ショップニュース",
"https://mitsui-shopping-park.com/lalaport/iwata/shopnews/",
"商業施設",
["sale", "event", "new_store"],
"ショップニュース詳細まで開き、テナントセール・イベント・新店・閉店を候補にする。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"ららぽーと磐田イベント",
"https://mitsui-shopping-park.com/lalaport/iwata/event/",
"商業施設",
["sale", "event", "new_store"],
"イベント詳細まで開き、施設イベントとテナント告知を候補にする。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"ららぽーと磐田オープン・リニューアル",
"https://mitsui-shopping-park.com/lalaport/iwata/openrenewal/",
"商業施設",
["sale", "event", "new_store"],
"オープン・リニューアル・閉店の詳細まで開き、新店候補として記録する。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"アピタ磐田店お知らせ",
"https://www.uny.co.jp/shop/single.php?shop_id=99999199",
"商業施設",
["sale", "event", "new_store"],
"店舗からのお知らせとおすすめ・お得情報（バザール等）の詳細まで開き、テナントセールと新店を候補にする。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"イオンタウン磐田お知らせ",
"https://www.aeontown.co.jp/iwata/",
"商業施設",
["sale", "event", "new_store"],
"公式トップの告知とショップ一覧から詳細まで開き、テナントセールと新店告知（ヘアーサロンひだまりのような新店）を新店候補として記録する。",
"磐田市",
),
},
];


/**
* Seed version 2: the rest of a complete patrol list, so a replica
* whose first refresh starts from an empty list gets the same
* entrances the procedure creates — nationwide coupon / gourmet /
* flyer sources, and near Iwata the regional new-store, event, and
* match entrances (the Iwata initial list from the procedure,
* including the Jubilo Iwata official site as the match entrance).
* Entrances whose official URL is not recorded yet (くふう トクバイ,
* Shufoo!, アットエス) seed with an empty URL and are confirmed on
* the first patrol, recorded unconfirmed until then. Official URLs
* are the procedure's recorded entrances (see DATA-PLAN.md).
*/
const PATROL_ENTRANCES_V2: SeedEntrance[] = [
...(
[
["おつかいねこ懸賞生活ブログ", "https://tokaikensyo.com/sweepstakes/convenience/", "クーポンまとめ"],
["クポミル", "https://kupomiru.jp/", "クーポンまとめ"],
["プライシー", "https://www.pricey.jp/web/coupon/today", "クーポンまとめ"],
["とっぽのブログ", "https://tsukigoman.hatenablog.com/", "クーポンまとめ"],
["ヨリトク", "https://yoritoku.jp/", "クーポンまとめ"],
["ココトク", "https://kojinabi.com/blog-category-33.html", "クーポンまとめ"],
["ハコガイログ", "https://hakogai-log.com/sale/daily/", "クーポンまとめ"],
["東京バーゲンマニア", "https://bg-mania.jp/article/sale/", "クーポンまとめ"],
["激安探検隊", "https://www.gekitan.com/", "クーポンまとめ"],
["うま得ナビ", "https://umatoku.jp/category/restaurant", "グルメニュース"],
["グルメ Watch", "https://gourmet.watch.impress.co.jp/", "グルメニュース"],
["えん食べ", "https://entabe.jp/", "グルメニュース"],
["ウレぴあ総研", "https://ure.pia.co.jp/search/author/%E3%81%86%E3%81%BE%E3%81%86%E3%82%81%E3%81%97", "グルメニュース"],
["Peachy", "https://news.livedoor.com/article/category/803/", "グルメニュース"],
["gourmetbiz", "http://www.gourmetbiz.net/category/news/", "グルメニュース"],
] as const
).map(
([name, url, kind]): SeedEntrance => ({
scope: "nationwide",
entry: seedEntry(
name,
url,
kind,
["sale"],
"1ページ目の本文を確認し、1つの記事に載るチェーンとクーポンは掲載条件で落とす前に全部候補として抽出する。",
),
}),
),
{
scope: "nationwide",
entry: seedEntry(
"くふう トクバイ",
"",
"チラシ集約",
["sale"],
"対象市区町村のページを開く。入口URL未確認のため初回巡回時に公式の入口URLを確認して記録し、確認できない場合は未確認として記録する。",
),
},
{
scope: "nationwide",
entry: seedEntry(
"Shufoo!",
"",
"チラシ集約",
["sale"],
"対象市区町村のページを開く。入口URL未確認のため初回巡回時に公式の入口URLを確認して記録し、確認できない場合は未確認として記録する。",
),
},
{
scope: "regional",
entry: seedEntry(
"号外NET磐田市・袋井市・掛川市開店/閉店",
"https://iwata-fukuroi-kakegawa.goguynet.jp/category/cat_openclose/",
"地域メディア",
["new_store"],
"開店・閉店記事の詳細まで開き、新店・閉店候補として記録する。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"号外NET磐田市・袋井市・掛川市イベント",
"https://iwata-fukuroi-kakegawa.goguynet.jp/category/cat_event/",
"地域メディア",
["event"],
"イベント記事の詳細まで開き、イベント候補として記録する。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"フクロイワタリまちの変化",
"https://fukuroi-media.shizuoka.jp/archives/category/change",
"地域メディア",
["new_store"],
"まちの変化の記事詳細まで開き、新店・閉店候補として記録する。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"食べログ静岡県ニューオープン順",
"https://tabelog.com/shizuoka/rstLst/cond16-00-00/2/",
"グルメ新規オープン一覧",
["new_store"],
"新規オープン一覧から半径内の新店候補を記録する。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"開店閉店マップ磐田市",
"https://kaiten-heiten-map.com/city/%E9%9D%99%E5%B2%A1%E7%A3%90%E7%94%B0%E5%B8%82",
"開店・閉店集約",
["new_store"],
"対象市区町村ページの開店・閉店を新店・閉店候補として記録する。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"全国開店図鑑静岡県",
"https://kaiten-heiten.saitama-magazine.co.jp/opening-history/prefecture/shizuoka/2026/",
"開店・閉店集約",
["new_store"],
"都道府県ページの開店情報を新店候補として記録する（年の部分は実行年に合わせる）。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"ピアゴ上岡田店お知らせ",
"https://www.uny.co.jp/shop/single.php?shop_id=9999933",
"商業施設",
["sale", "event", "new_store"],
"店舗からのお知らせの詳細まで開き、テナントセールと新店を候補にする。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"磐田市公式イベントカレンダー",
"https://www.city.iwata.shizuoka.jp/event_calendar.html",
"自治体・観光協会",
["event"],
"自治体のイベント情報。マルシェ・軽トラ市・試合の開催日と開催場所住所の根拠に使う。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"磐田市観光協会イベント情報",
"https://kanko-iwata.jp/category/events-info/",
"自治体・観光協会",
["event"],
"観光協会のイベント情報。マルシェ・軽トラ市・試合の開催日と開催場所住所の根拠に使う。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"いこーよ掛川・磐田・袋井",
"https://iko-yo.net/events?area_ids[]=171&prefecture_ids[]=22",
"イベント情報",
["event"],
"イベント一覧の詳細まで開き、イベント候補として記録する。",
"磐田市",
),
},
{
scope: "regional",
entry: seedEntry(
"アットエス静岡西部週末イベントまとめ",
"",
"地域メディア",
["event"],
"入口URL未確認のため初回確認時に公式の入口URLを確認して記録し、確認できない場合は未確認として記録する。",
"磐田市",
),
},
...(
[
["koko♡marché", "@kokomarche4"],
["ゆるり日", "@yururibi_marche"],
["COCO marché", "@coco.marche.2026"],
["はちマルシェ", "@hachi_marche"],
["TOMONICAマルシェ", "@tomonica.marche"],
] as const
).map(
([name, instagram]): SeedEntrance => ({
scope: "regional",
entry: seedEntry(
name,
"",
"マルシェ主催者",
["event"],
"Instagram話題検索の手がかり（アカウント名で検索する。プロフィールを開いて投稿一覧は読まない）。投稿は発見だけに使い、根拠は主催者公式ページ・自治体・観光協会・地域メディアとする。",
"磐田市",
{ instagram },
),
}),
),
{
scope: "regional",
entry: seedEntry(
"Instagram話題検索（磐田）",
"",
"Instagram話題検索",
["event", "new_store"],
"利用者のアカウント接続なしに、対象市区町村名＋イベント／マルシェ／新店／オープン／閉店と地域ハッシュタグ（#磐田イベント、#磐田グルメ、#磐田カフェ、#磐田マルシェ）で直近7日分の投稿を話題検索する。発見だけに使い、根拠にはしない。検索で返らなかった投稿は未確認として記録する。",
"磐田市",
{ hashtag: "#磐田イベント" },
),
},
{
scope: "regional",
entry: seedEntry(
"ジュビロ磐田公式サイト",
"https://jubilo-iwata.co.jp/",
"試合",
["event"],
"試合入口。週1回月曜日に開き、1か月以内の試合（一般客が会場で観戦できるもの）を候補抽出する。毎朝は掲載中試合の延期・中止・会場変更と7日以内の新規発表だけ確認する。月1回見直しでURL・本拠地・会場変更も確認する。",
"磐田市",
),
},
];

function mergePatrolEntry(existing: PatrolEntry, addition: PatrolEntry): PatrolEntry {
return {
...existing,
url: existing.url || addition.url,
categories:
existing.categories.length > 0 ? existing.categories : addition.categories,
kind: existing.kind || addition.kind,
municipality: existing.municipality || addition.municipality,
instagram: existing.instagram || addition.instagram,
hashtag: existing.hashtag || addition.hashtag,
checkWeekdays:
existing.checkWeekdays.length > 0
? existing.checkWeekdays
: addition.checkWeekdays,
checkRule: existing.checkRule || addition.checkRule,
lastCheckedAt: existing.lastCheckedAt || addition.lastCheckedAt,
status: existing.status || addition.status,
notes: existing.notes || addition.notes,
};
}

/** Adds entrances that are not already recorded (matched by name or URL); existing entries keep their recorded fields and only gain missing ones. */
function mergePatrolEntrances(
existing: PatrolEntry[],
additions: PatrolEntry[],
): PatrolEntry[] {
const merged = [...existing];
for (const addition of additions) {
const index = merged.findIndex(
(entry) =>
entry.name === addition.name ||
(entry.url !== "" && addition.url !== "" && entry.url === addition.url),
);
const current = index >= 0 ? merged[index] : undefined;
if (current) {
merged[index] = mergePatrolEntry(current, addition);
} else {
merged.push(addition);
}
}
return merged;
}

function distanceKm(
a: { lat: number; lng: number },
b: { lat: number; lng: number },
): number {
const rad = Math.PI / 180;
const dLat = (b.lat - a.lat) * rad;
const dLng = (b.lng - a.lng) * rad;
const h =
Math.sin(dLat / 2) ** 2 +
Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/**
* Merges the built-in required entrances into the state once. The
* Iwata facilities seed only when the center is in or near Iwata
* (target municipalities include 磐田市, the place label names it,
* or the center is close enough that a facility could be in radius);
* elsewhere the regional rebuild rule creates the local list.
* Returns true when the state changed.
*/
function ensureInitialPatrolEntrances(
state: WatchState,
settings: Settings,
): boolean {
if (state.patrolSeedVersion >= PATROL_SEED_VERSION) return false;
// Only the seed versions not yet merged are added, so entrances the
// monthly review or a regional rebuild removed are not resurrected.
const seeds = [
...(state.patrolSeedVersion < 1 ? INITIAL_PATROL_ENTRANCES : []),
...PATROL_ENTRANCES_V2,
];
const nearIwata =
state.patrolList.targetMunicipalities.includes("磐田市") ||
(state.condition?.targetMunicipalities.includes("磐田市") ?? false) ||
settings.place.includes("磐田") ||
(settings.centerLat !== null &&
settings.centerLng !== null &&
distanceKm(
{ lat: settings.centerLat, lng: settings.centerLng },
DEFAULT_CENTER,
) <=
settings.radiusKm + 5);
for (const scope of ["nationwide", "regional"] as const) {
if (scope === "regional" && !nearIwata) continue;
state.patrolList[scope] = mergePatrolEntrances(
state.patrolList[scope],
seeds.filter((seed) => seed.scope === scope).map((seed) => seed.entry),
);
}
state.patrolSeedVersion = PATROL_SEED_VERSION;
return true;
}

async function persistWatchState(ctx: Ctx, state: WatchState): Promise<void> {
const db = ctx.db<typeof schema>();
const values = {
id: 1,
state: JSON.stringify(state),
updatedAt: new Date(),
};
await db
.insert(schema.watchState)
.values(values)
.onConflictDoUpdate({ target: schema.watchState.id, set: values });
}

/** Seeds the required entrances into the stored records if not done yet; returns the state either way. */
async function ensureStoredPatrolEntrances(ctx: Ctx): Promise<WatchState> {
const settings = await loadSettings(ctx);
const state = await loadWatchState(ctx);
if (ensureInitialPatrolEntrances(state, settings)) {
await persistWatchState(ctx, state);
}
return state;
}

type WatchRecord = WatchState["records"][number];

/** Latest run record: newest dateIso, ties broken by array order (a same-day rerun appends after the morning record). */
function latestRecord(state: WatchState): WatchRecord | undefined {
let latest: WatchRecord | undefined;
for (const record of state.records) {
if (!latest || record.dateIso >= latest.dateIso) latest = record;
}
return latest;
}

/** The record before the latest one (the previous run, whose unconfirmed candidates must be re-judged). */
function previousRecord(state: WatchState): WatchRecord | undefined {
const latest = latestRecord(state);
if (!latest) return undefined;
const index = state.records.lastIndexOf(latest);
let previous: WatchRecord | undefined;
for (let i = 0; i < index; i += 1) {
const record = state.records[i];
if (record && (!previous || record.dateIso >= previous.dateIso)) {
previous = record;
}
}
return previous;
}


type Mismatch = z.infer<typeof mismatchSchema>;
type CarryoverKind =
| "unconfirmed"
| "unjudged"
| "unopened"
| "failedEntrances";

/**
 * Candidate identity for carryover matching: detail URL + period
 * start/end; with no period, detail URL + headline + first-recorded
 * date; with no detail URL, store + plan name + start date (or
 * first-recorded date). The same detail URL with a changed period
 * is a new run of the plan, not the same candidate.
 */
function candidateIdentityKey(candidate: Candidate): string {
const detailUrl = candidate.detailUrl || candidate.url;
const store = candidate.storeName || candidate.chain;
if (detailUrl && (candidate.periodStartIso || candidate.periodEndIso)) {
return [
"url-period",
detailUrl,
candidate.periodStartIso,
candidate.periodEndIso,
].join("\u0000");
}
if (detailUrl) {
return [
"url-headline",
detailUrl,
candidate.title,
candidate.firstRecordedDateIso,
].join("\u0000");
}
return [
"store-plan",
store,
candidate.title,
candidate.periodStartIso || candidate.firstRecordedDateIso,
].join("\u0000");
}

function sameCandidateIdentity(a: Candidate, b: Candidate): boolean {
if (
a.periodStartIso &&
b.periodStartIso &&
a.periodStartIso !== b.periodStartIso
) {
return false;
}
if (
a.periodEndIso &&
b.periodEndIso &&
a.periodEndIso !== b.periodEndIso
) {
return false;
}
if (candidateIdentityKey(a) === candidateIdentityKey(b)) return true;
const aUrl = a.detailUrl || a.url;
const bUrl = b.detailUrl || b.url;
if (aUrl && bUrl && aUrl === bUrl) return true;
return sameCandidateLoose(a, b);
}

/** The record before the latest one with an earlier date: the comparison baseline for counts. */
function comparisonRecord(state: WatchState): WatchRecord | undefined {
const latest = latestRecord(state);
if (!latest) return undefined;
let comparison: WatchRecord | undefined;
for (const record of state.records) {
if (record === latest || record.dateIso >= latest.dateIso) continue;
if (!comparison || record.dateIso >= comparison.dateIso) {
comparison = record;
}
}
return comparison;
}

function carryoverCandidates(
record: WatchRecord | undefined,
judgment: "未確認" | "未判定",
): Candidate[] {
return (record?.candidates ?? []).filter(
(candidate) => candidate.judgment === judgment,
);
}

/** Whether a previously failed entrance resolved this run: success, abolished, or moved. */
function failedEntranceResolved(
entranceName: string,
current: WatchRecord,
): boolean {
if (
current.entranceOutcomes.some(
(outcome) =>
outcome.entranceName === entranceName &&
(outcome.outcome === "成功" ||
outcome.outcome === "廃止" ||
outcome.outcome === "移転"),
)
) {
return true;
}
if (
current.failedEntrances.some(
(failed) => failed.entranceName === entranceName,
)
) {
return false;
}
return current.entranceCandidateCounts.some(
(count) =>
count.entrance === entranceName &&
count.checkedAt.startsWith(current.dateIso) &&
count.openedUrls.length > 0,
);
}

/**
* Previous-vs-current counts. Resolved means judged 掲載する /
* 掲載しない (including 終了 / 対象外 reasons) for candidates,
* 成功 / 廃止 / 移転 for failed entrances; an unconfirmed candidate
* moving to unjudged (or the reverse) is remaining, not resolved.
* For unopened headlines, resolved means opened (a candidate with
* the same normalized detail URL was recorded) or counted without
* opening （重複 / 対象外 / 終了 / 判定済み in cleanedHeadlines);
* a headline absent from the current list without either is
* disappeared, not resolved, unless its entrance's headline count
* fell below half of the previous count (extraction may have
* failed), in which case it counts as remaining. Previous count
* always equals resolved + remaining + disappeared.
*/
type CarryoverByEntranceEntry = {
entranceName: string;
resolvedCount: number;
remainingCount: number;
newCount: number;
disappearedCount: number;
};

function computeUnopenedCounts(
previous: WatchRecord | undefined,
current: WatchRecord,
): {
counts: WatchRecord["carryoverCounts"]["unopened"];
byEntrance: CarryoverByEntranceEntry[];
} {
const prevHeadlines = previous?.unopenedHeadlines ?? [];
const currentByKey = new Map<string, number>();
for (const headline of current.unopenedHeadlines) {
const key = headlineIdentityKey(headline);
currentByKey.set(key, (currentByKey.get(key) ?? 0) + headline.count);
}
const cleanedByKey = new Map<string, number>();
for (const headline of current.cleanedHeadlines) {
const key = headlineIdentityKey(headline);
cleanedByKey.set(key, (cleanedByKey.get(key) ?? 0) + headline.count);
}
const openedUrls = new Set(
current.candidates
.map((candidate) =>
normalizeDetailUrl(candidate.detailUrl || candidate.url),
)
.filter(Boolean),
);
const previousHeadlineCount = new Map(
(previous?.entranceCandidateCounts ?? []).map((count) => [
count.entrance,
count.headlineCount,
]),
);
const currentHeadlineCount = new Map(
current.entranceCandidateCounts.map((count) => [
count.entrance,
count.headlineCount,
]),
);
const extractionSuspected = (entranceName: string): boolean => {
const before = previousHeadlineCount.get(entranceName) ?? -1;
const now = currentHeadlineCount.get(entranceName) ?? -1;
return before > 0 && now >= 0 && now * 2 < before;
};
let opened = 0;
let cleaned = 0;
let remaining = 0;
let disappeared = 0;
const byEntranceMap = new Map<string, CarryoverByEntranceEntry>();
const entranceEntry = (entranceName: string) => {
const entry = byEntranceMap.get(entranceName) ?? {
entranceName,
resolvedCount: 0,
remainingCount: 0,
newCount: 0,
disappearedCount: 0,
};
byEntranceMap.set(entranceName, entry);
return entry;
};
const remainingShareByKey = new Map<string, number>();
for (const headline of prevHeadlines) {
const key = headlineIdentityKey(headline);
const entry = entranceEntry(headline.entranceName);
let left = headline.count;
const cleanedHere = Math.min(left, cleanedByKey.get(key) ?? 0);
cleaned += cleanedHere;
entry.resolvedCount += cleanedHere;
left -= cleanedHere;
if (
left > 0 &&
headline.detailUrl &&
openedUrls.has(normalizeDetailUrl(headline.detailUrl))
) {
opened += left;
entry.resolvedCount += left;
left = 0;
}
const remainingHere = Math.min(left, currentByKey.get(key) ?? 0);
remainingShareByKey.set(
key,
(remainingShareByKey.get(key) ?? 0) + remainingHere,
);
remaining += remainingHere;
entry.remainingCount += remainingHere;
left -= remainingHere;
if (left > 0) {
if (extractionSuspected(headline.entranceName)) {
remaining += left;
entry.remainingCount += left;
} else {
disappeared += left;
entry.disappearedCount += left;
}
}
}
// New: current headlines beyond the remaining share of each
// identity, plus identities never seen before.
let fresh = 0;
const remainingByKey = new Map(remainingShareByKey);
for (const headline of current.unopenedHeadlines) {
const key = headlineIdentityKey(headline);
const entry = entranceEntry(headline.entranceName);
const carried = Math.min(
headline.count,
remainingByKey.get(key) ?? 0,
);
remainingByKey.set(key, (remainingByKey.get(key) ?? 0) - carried);
const freshHere = headline.count - carried;
fresh += freshHere;
entry.newCount += freshHere;
}
return {
counts: {
resolved: opened + cleaned,
remaining,
new: fresh,
disappeared,
opened,
cleaned,
},
byEntrance: [...byEntranceMap.values()].sort((a, b) =>
a.entranceName.localeCompare(b.entranceName, "ja"),
),
};
}

function computeCarryoverCounts(
previous: WatchRecord | undefined,
current: WatchRecord,
): WatchRecord["carryoverCounts"] {
const candidateCounts = (judgment: "未確認" | "未判定") => {
const other = judgment === "未確認" ? "未判定" : "未確認";
const prev = carryoverCandidates(previous, judgment);
const prevOther = carryoverCandidates(previous, other);
const now = carryoverCandidates(current, judgment);
let resolved = 0;
let remaining = 0;
for (const candidate of prev) {
const matched = current.candidates.find((entry) =>
sameCandidateIdentity(candidate, entry),
);
if (
matched &&
(matched.judgment === "掲載する" ||
matched.judgment === "掲載しない")
) {
resolved += 1;
} else {
remaining += 1;
}
}
const fresh = now.filter(
(candidate) =>
!prev.some((entry) => sameCandidateIdentity(entry, candidate)) &&
!prevOther.some((entry) => sameCandidateIdentity(entry, candidate)),
).length;
return { resolved, remaining, new: fresh, disappeared: 0 };
};
const prevFailed = previous?.failedEntrances ?? [];
const failedResolved = prevFailed.filter((failed) =>
failedEntranceResolved(failed.entranceName, current),
).length;
const failedRemaining = prevFailed.length - failedResolved;
const failedNew = current.failedEntrances.filter(
(failed) =>
!prevFailed.some(
(entry) => entry.entranceName === failed.entranceName,
),
).length;
return {
unconfirmed: candidateCounts("未確認"),
unjudged: candidateCounts("未判定"),
failedEntrances: {
resolved: failedResolved,
remaining: failedRemaining,
new: failedNew,
disappeared: 0,
},
unopened: computeUnopenedCounts(previous, current).counts,
};
}

/** Per-entrance resolved / remaining / new / disappeared for one carryover kind. */
function carryoverByEntrance(
kind: CarryoverKind,
previous: WatchRecord | undefined,
current: WatchRecord,
): CarryoverByEntranceEntry[] {
if (kind === "unopened") {
return computeUnopenedCounts(previous, current).byEntrance;
}
const byEntranceMap = new Map<string, CarryoverByEntranceEntry>();
const entranceEntry = (entranceName: string) => {
const entry = byEntranceMap.get(entranceName) ?? {
entranceName,
resolvedCount: 0,
remainingCount: 0,
newCount: 0,
disappearedCount: 0,
};
byEntranceMap.set(entranceName, entry);
return entry;
};
if (kind === "failedEntrances") {
const prevFailed = previous?.failedEntrances ?? [];
for (const failed of prevFailed) {
const entry = entranceEntry(failed.entranceName);
if (failedEntranceResolved(failed.entranceName, current)) {
entry.resolvedCount += 1;
} else {
entry.remainingCount += 1;
}
}
for (const failed of current.failedEntrances) {
if (
!prevFailed.some(
(entry) => entry.entranceName === failed.entranceName,
)
) {
entranceEntry(failed.entranceName).newCount += 1;
}
}
} else {
const judgment = kind === "unconfirmed" ? "未確認" : "未判定";
const other = judgment === "未確認" ? "未判定" : "未確認";
const prev = carryoverCandidates(previous, judgment);
const prevOther = carryoverCandidates(previous, other);
for (const candidate of prev) {
const entry = entranceEntry(candidate.entranceName || "入口不明");
const matched = current.candidates.find((item) =>
sameCandidateIdentity(candidate, item),
);
if (
matched &&
(matched.judgment === "掲載する" ||
matched.judgment === "掲載しない")
) {
entry.resolvedCount += 1;
} else {
entry.remainingCount += 1;
}
}
for (const candidate of carryoverCandidates(current, judgment)) {
if (
!prev.some((entry) => sameCandidateIdentity(entry, candidate)) &&
!prevOther.some((entry) => sameCandidateIdentity(entry, candidate))
) {
entranceEntry(candidate.entranceName || "入口不明").newCount += 1;
}
}
}
return [...byEntranceMap.values()].sort((a, b) =>
a.entranceName.localeCompare(b.entranceName, "ja"),
);
}

/**
 * Save-time reconciliation (the five mismatch kinds). A save with
 * any mismatch is rejected with the entrances, candidates, and
 * counts that do not agree; only after the same entrance/candidate
 * and mismatch kind has been rejected twice may the record be saved
 * incomplete, with the rejected content kept in incompleteReasons.
 */
const UNKNOWN_REASON_KINDS = [
"アクセス制限",
"入口の取得失敗",
"取得45分上限",
"情報源に記載がない",
] as const;

function validateRecordMismatches(
previousRecords: WatchRecord[],
current: WatchRecord,
): { mismatches: Mismatch[]; missingItemNames: string[] } {
const mismatches: Mismatch[] = [];
const missingItemNames = new Set<string>();
for (const count of current.entranceCandidateCounts) {
const reasonCount =
count.duplicateCount +
count.outOfScopeCount +
count.endedCount +
count.judgedCount;
const unopenedListed = unopenedTotal(
current.unopenedHeadlines.filter(
(headline) => headline.entranceName === count.entrance,
),
);
if (count.headlineCount >= 0) {
const accounted =
Math.max(count.openedDetailCount, 0) +
Math.max(count.unopenedCount, 0) +
reasonCount;
if (accounted !== count.headlineCount) {
mismatches.push({
mismatchType: "見出し数の不一致",
entranceName: count.entrance,
candidateLabel: "",
detail: `入口「${count.entrance}」の見出し数${count.headlineCount}が、開いた件数${Math.max(count.openedDetailCount, 0)}と未開件数${Math.max(count.unopenedCount, 0)}と理由を記録した件数${reasonCount}（重複${count.duplicateCount}・対象外${count.outOfScopeCount}・終了${count.endedCount}・判定済み${count.judgedCount}）の合計${accounted}と合いません。`,
});
}
}
if (
(count.unopenedCount >= 0 && count.unopenedCount !== unopenedListed) ||
(count.unopenedCount < 0 && unopenedListed > 0)
) {
mismatches.push({
mismatchType: "未開一覧の件数の不一致",
entranceName: count.entrance,
candidateLabel: "",
detail: `入口「${count.entrance}」の未開件数${count.unopenedCount}と未開見出しの一覧の件数${unopenedListed}が合いません。`,
});
}
}
// Per-entrance record items (2026-12-28): headline count,
// opened detail count, unopened count, and how many previous
// unopened / new headlines were opened. A missing item rejects
// the save naming the entrance and item; after one fix attempt
// it may be saved incomplete with the missing items listed.
for (const count of current.entranceCandidateCounts) {
const missingEntranceItems: string[] = [];
if (count.headlineCount < 0) missingEntranceItems.push("headlineCount");
if (count.openedDetailCount < 0) {
missingEntranceItems.push("openedDetailCount");
}
if (count.unopenedCount < 0) missingEntranceItems.push("unopenedCount");
if (count.previousUnopenedOpenedCount < 0) {
missingEntranceItems.push("previousUnopenedOpenedCount");
}
if (count.newHeadlineOpenedCount < 0) {
missingEntranceItems.push("newHeadlineOpenedCount");
}
if (missingEntranceItems.length > 0) {
for (const item of missingEntranceItems) missingItemNames.add(item);
mismatches.push({
mismatchType: "記録項目の不足",
entranceName: count.entrance,
candidateLabel: "",
detail: `入口「${count.entrance}」に記録項目（${missingEntranceItems.join("・")}）がありません。見出し数・詳細を開いた件数・未開件数・前回未開を開いた件数・新しい見出しを開いた件数を記録してください。`,
});
}
}
for (const candidate of current.candidates) {
const label = `${candidate.chain} ${candidate.title}`.trim();
if (candidate.judgment === "未確認") {
const missing =
candidate.missingItems.length > 0
? candidate.missingItems
: candidate.uncheckedItems.filter(
(item) => item !== "確認項目未記録",
);
const investigated =
candidate.sourceChecks.some(
(check) => check.urlOrSearchWords !== "",
) || candidate.triedSources.length > 0;
const checkedDate =
candidate.sourceChecks.some(
(check) => check.checkedDateIso !== "",
) ||
candidate.triedSources.some((source) =>
source.includes(current.dateIso),
);
if (missing.length === 0 || !investigated || !checkedDate) {
mismatches.push({
mismatchType: "未確認候補の記録不足",
entranceName: candidate.entranceName,
candidateLabel: label,
detail: `未確認候補「${label}」に${[
missing.length === 0 ? "不足する項目" : "",
!investigated ? "調べた記録" : "",
!checkedDate ? "確認した日付" : "",
]
.filter(Boolean)
.join("・")}がありません。`,
});
}
}
if (candidate.judgment === "未判定" && !candidate.nextSourceKind) {
mismatches.push({
mismatchType: "未判定候補の記録不足",
entranceName: candidate.entranceName,
candidateLabel: label,
detail: `未判定候補「${label}」に次に調べる情報源の種類がありません。`,
});
}
}
// Per-candidate judgments (2026-12-28): chain judgment, radius
// judgment, and hidden-item check on every candidate, each with
// the fixed wording; a 分からない judgment also records the
// reason kind （アクセス制限 / 入口の取得失敗 / 取得45分上限 /
// 情報源に記載がない） and its content.
for (const candidate of current.candidates) {
const label = `${candidate.chain} ${candidate.title}`.trim();
const judgmentChecks: Array<{
item: string;
value: string;
allowed: string[];
unknownReason: string;
unknownItem: string;
}> = [
{
item: "chainJudgment",
value: candidate.chainJudgment,
allowed: ["チェーン店である", "チェーン店でない", "分からない"],
unknownReason: candidate.chainJudgmentUnknownReason,
unknownItem: "chainJudgmentUnknownReason",
},
{
item: "radiusJudgment",
value: candidate.radiusJudgment,
allowed: ["半径内である", "半径外である", "分からない"],
unknownReason: candidate.radiusJudgmentUnknownReason,
unknownItem: "radiusJudgmentUnknownReason",
},
{
item: "hiddenCheck",
value: candidate.hiddenCheck,
allowed: ["非表示に当たる", "当たらない", "分からない"],
unknownReason: candidate.hiddenCheckUnknownReason,
unknownItem: "hiddenCheckUnknownReason",
},
];
const missingCandidateItems: string[] = [];
for (const check of judgmentChecks) {
const matched = check.allowed.find((word) =>
check.value.startsWith(word),
);
if (!matched) {
missingCandidateItems.push(check.item);
} else if (matched === "分からない") {
const kind = UNKNOWN_REASON_KINDS.find((word) =>
check.unknownReason.startsWith(word),
);
const content = kind
? check.unknownReason.slice(kind.length).replace(/^[：:、\s]+/, "")
: "";
if (!kind || !content) missingCandidateItems.push(check.unknownItem);
}
}
if (missingCandidateItems.length > 0) {
for (const item of missingCandidateItems) missingItemNames.add(item);
mismatches.push({
mismatchType: "記録項目の不足",
entranceName: candidate.entranceName,
candidateLabel: label,
detail: `候補「${label}」に記録項目（${missingCandidateItems.join("・")}）がありません。チェーン判定・半径判定・非表示照合を決めた言葉で記録し、分からない場合は理由の種類と内容を記録してください。`,
});
}
}
const previousCandidates = dedupeCandidatesLoose(
previousRecords.flatMap((record) =>
record.candidates.filter(
(candidate) =>
candidate.judgment === "未確認" ||
candidate.judgment === "未判定",
),
),
);
for (const previous of previousCandidates) {
const matched = current.candidates.some((candidate) =>
sameCandidateIdentity(previous, candidate),
);
if (!matched) {
mismatches.push({
mismatchType: "前回記録の欠落",
entranceName: previous.entranceName,
candidateLabel: `${previous.chain} ${previous.title}`.trim(),
detail: `前回の${previous.judgment}候補「${previous.chain} ${previous.title}」が今回の記録に判定・片付けのいずれとしても現れていません。`,
});
}
}
// Previous unopened headlines absent from this record are not a
// missing-record mismatch: they are counted as disappeared (or
// remaining when extraction may have failed) in carryoverCounts.
const previousFailed = [
...new Map(
previousRecords
.flatMap((record) => record.failedEntrances)
.map((failed) => [failed.entranceName, failed]),
).values(),
];
for (const failed of previousFailed) {
const stillFailed = current.failedEntrances.some(
(entry) => entry.entranceName === failed.entranceName,
);
const notTarget = current.entranceOutcomes.some(
(outcome) =>
outcome.entranceName === failed.entranceName &&
outcome.outcome === "確認対象でない",
);
if (
!stillFailed &&
!notTarget &&
!failedEntranceResolved(failed.entranceName, current)
) {
mismatches.push({
mismatchType: "前回記録の欠落",
entranceName: failed.entranceName,
candidateLabel: "",
detail: `前回失敗した入口「${failed.entranceName}」が今回の記録に失敗記録・入口の成功記録・廃止または移転の記録のいずれとしても現れていません。`,
});
}
}
return { mismatches, missingItemNames: [...missingItemNames] };
}

function hostOf(url: string): string {
try {
return new URL(url).hostname;
} catch {
return "";
}
}

/** Entrance list for the carryover view: name, list URL, host, check weekdays, check rule. */
function carryoverEntrances(state: WatchState) {
const seen = new Set<string>();
const entrances = [];
for (const entry of [
...state.patrolList.nationwide,
...state.patrolList.regional,
]) {
const key = `${entry.name}\u0000${entry.url}`;
if (seen.has(key)) continue;
seen.add(key);
entrances.push({
name: entry.name,
url: entry.url,
host: hostOf(entry.url),
checkWeekdays: entry.checkWeekdays,
checkRule: entry.checkRule,
});
}
return entrances;
}

function nowJstIso(date: Date = new Date()): string {
const parts = new Intl.DateTimeFormat("en-CA", {
timeZone: "Asia/Tokyo",
year: "numeric",
month: "2-digit",
day: "2-digit",
hour: "2-digit",
minute: "2-digit",
second: "2-digit",
hour12: false,
}).formatToParts(date);
const get = (type: string) =>
parts.find((part) => part.type === type)?.value ?? "00";
return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}+09:00`;
}

// Refresh log (2026-12-18): every refresh attempt appends one row
// per stage and rows are never overwritten, so a worker that
// vanishes mid-run (the 2026-12-17 morning refresh, which left
// neither a completion nor an error record) leaves its last stage
// and time behind. The space records 開始 (with the worker's real
// task_id), 判定保存成功, 版保存成功, and ゲート不通過 itself; the
// worker records its own progress through recordRefreshProgress.
// A refresh counts as running while the latest row is within
// 30 minutes and its stage is neither 失敗 nor 版保存成功 (the
// 2026-12-18 run took about 26 minutes; the SDK's own running
// window is capped at 5 minutes, so the status the page and the
// agent read is derived from this log instead).
const REFRESH_RUNNING_WINDOW_MS = 30 * 60 * 1000;
const REFRESH_TERMINAL_STAGES = new Set(["失敗", "版保存成功"]);

const refreshLogEntrySchema = z.object({
id: z.number().int(),
time: z.string(),
stage: z.string(),
reason: z.string().nullable(),
taskId: z.string().nullable(),
});
type RefreshLogEntry = z.infer<typeof refreshLogEntrySchema>;

function toRefreshLogEntry(row: typeof schema.refreshLog.$inferSelect): RefreshLogEntry {
return {
id: row.id,
time: nowJstIso(row.createdAt),
stage: row.stage,
reason: row.reason,
taskId: row.taskId,
};
}

async function appendRefreshLog(
ctx: Ctx,
stage: string,
reason?: string | null,
taskId?: string | null,
): Promise<RefreshLogEntry> {
const db = ctx.db<typeof schema>();
const [row] = await db
.insert(schema.refreshLog)
.values({
stage,
reason: reason?.trim() ? reason.trim() : null,
taskId: taskId && taskId !== "pending" ? taskId : null,
createdAt: new Date(),
})
.returning();
if (!row) throw new Error("更新ログを記録できませんでした");
return toRefreshLogEntry(row);
}

/**
* appendRefreshLog for the save paths: a log failure must not turn
* a completed save (or a gate rejection naming what is missing)
* into a different error for the worker.
*/
async function appendRefreshLogSafe(
ctx: Ctx,
stage: string,
reason?: string | null,
taskId?: string | null,
): Promise<void> {
await appendRefreshLog(ctx, stage, reason, taskId).catch(() => undefined);
}

async function latestRefreshLogRow(
ctx: Ctx,
): Promise<typeof schema.refreshLog.$inferSelect | null> {
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.refreshLog)
.orderBy(desc(schema.refreshLog.id))
.limit(1);
return rows[0] ?? null;
}

function refreshLogRunning(
latest: typeof schema.refreshLog.$inferSelect | null,
): boolean {
if (!latest) return false;
if (REFRESH_TERMINAL_STAGES.has(latest.stage)) return false;
return Date.now() - latest.createdAt.getTime() < REFRESH_RUNNING_WINDOW_MS;
}

/**
* The refresh status with `running` derived from the refresh log
* (latest row within 30 minutes, stage neither 失敗 nor
* 版保存成功) instead of the SDK's 5-minute window. While the log
* says running, the SDK's "taking longer than usual" error (which
* appears after its 5 minutes) is suppressed.
*/
async function loadRefreshStatus(ctx: Ctx) {
const status = await refreshStatus(ctx, REFRESH_KEY);
const latest = await latestRefreshLogRow(ctx);
const running = refreshLogRunning(latest);
return {
...status,
running,
late: running ? false : status.late,
runningUntil:
running && latest
? new Date(
latest.createdAt.getTime() + REFRESH_RUNNING_WINDOW_MS,
).toISOString()
: null,
error: running ? null : status.error,
};
}

/**
* Starts the refresh worker through the SDK and appends the 開始
* stage with the worker's real task_id. The SDK stores the fixed
* string "pending" as the status row's task_id and never replaces
* it, so the real id is captured from spawnTask's result, logged,
* and written over "pending". A worker that cannot start appends
* 失敗 with the reason instead of leaving no record.
*/
async function startRefreshWithLog(ctx: Ctx, message: string) {
let taskId: string | null = null;
const capturingCtx = Object.create(ctx) as Ctx;
Object.defineProperty(capturingCtx, "agent", {
value: {
...ctx.agent,
spawnTask: async (
taskMessage: string,
options?: Parameters<Ctx["agent"]["spawnTask"]>[1],
) => {
const result = await ctx.agent.spawnTask(taskMessage, options);
if (result.ok) taskId = result.taskId;
return result;
},
},
});
let status;
try {
status = await startBackgroundRefresh(capturingCtx, REFRESH_KEY, {
message,
expectsAction: "replaceEdition",
label: "近くのお得情報",
});
} catch (error) {
await appendRefreshLog(
ctx,
"失敗",
error instanceof Error ? error.message : String(error),
taskId,
).catch(() => undefined);
throw error;
}
await appendRefreshLog(ctx, "開始", null, taskId);
if (taskId) {
try {
const db = ctx.db<typeof schema>();
await db.run(
sql`UPDATE hatch_refresh_status SET task_id = ${taskId} WHERE key = ${REFRESH_KEY} AND task_id = 'pending'`,
);
} catch {
// The log already holds the real task_id; the SDK status row
// keeping "pending" does not affect the running derivation.
}
}
void status;
return loadRefreshStatus(ctx);
}

type CandidateRecordCheck = {
complete: boolean;
recordDateIso: string;
recordCheckedAt: string;
missingEntranceKinds: string[];
unaccountedEntrances: string[];
incompleteReasons: string[];
};

/**
* Whether the latest candidate record proves this run opened the
* required entrances and judged every candidate: the record is for
* the expected date with that date's checkedAt, opened URLs are
* recorded, every required kind has a checked entrance record
* (checkedAt that day, opened URLs, candidate vs extracted counts),
* every required-kind patrol entrance is either checked or recorded
* unchecked with a reason, commercial-facility entrances with
* candidates opened a detail page, listed candidates carry evidence
* (and a calculation for sales), unconfirmed candidates carry the
* unconfirmed items and sources tried that day, and every previous
* unconfirmed candidate was re-judged into this record.
* replaceEdition rejects the edition while this is incomplete, so a
* run that skips the entrances or the breakdown cannot complete.
*/
function checkCandidateRecord(
state: WatchState,
expectedDateIso: string,
previousUnconfirmed: Candidate[],
): CandidateRecordCheck {
const reasons: string[] = [];
const missingKinds: string[] = [];
const unaccounted: string[] = [];
const record = latestRecord(state);
if (!record) {
return {
complete: false,
recordDateIso: "",
recordCheckedAt: "",
missingEntranceKinds: [...REQUIRED_PATROL_KINDS],
unaccountedEntrances: [],
incompleteReasons: [
"候補内訳の記録（records）がありません。saveWatchStateで今回の記録を保存してください。",
],
};
}
if (record.dateIso !== expectedDateIso) {
reasons.push(
`候補内訳の日付が${record.dateIso || "未記録"}で、今回の日付${expectedDateIso}と違います。今回の記録をsaveWatchStateで保存してください。`,
);
}
if (!record.checkedAt.startsWith(expectedDateIso)) {
reasons.push(
`候補内訳のcheckedAtが${record.checkedAt || "未記録"}で、今回の実行日時になっていません。`,
);
}
if (record.openedUrls.length === 0) {
reasons.push("開いた入口URL（openedUrls）が記録されていません。");
}
if (record.entranceCandidateCounts.length === 0) {
reasons.push(
"入口別候補数・抽出数（entranceCandidateCounts）が記録されていません。",
);
}
const counts = record.entranceCandidateCounts;
for (const kind of REQUIRED_PATROL_KINDS) {
const checked = counts.some(
(count) =>
count.kind.includes(kind) &&
count.checkedAt.startsWith(expectedDateIso) &&
count.openedUrls.length > 0 &&
count.url !== "",
);
if (!checked) {
missingKinds.push(kind);
reasons.push(
`種類「${kind}」の入口を確認した記録（その日のcheckedAt・開いたURL・入口別候補数／抽出数）がありません。`,
);
}
}
const requiredEntrances = [
...state.patrolList.nationwide,
...state.patrolList.regional,
].filter((entry) =>
REQUIRED_PATROL_KINDS.some((kind) => entry.kind.includes(kind)),
);
for (const entry of requiredEntrances) {
const checked = counts.some(
(count) =>
count.entrance === entry.name ||
(entry.url !== "" && count.url === entry.url),
);
const unchecked = record.uncheckedEntrances.some(
(text) =>
text.includes(entry.name) && text.replace(entry.name, "").trim().length >= 2,
);
if (!checked && !unchecked) {
unaccounted.push(entry.name);
reasons.push(
`入口「${entry.name}」（${entry.kind}）が、確認した入口別記録にも理由付きの未確認入口（uncheckedEntrances）にもありません。`,
);
}
}
for (const count of counts) {
if (count.extractedCount > count.candidateCount) {
reasons.push(
`入口「${count.entrance}」の抽出数${count.extractedCount}が候補数${count.candidateCount}を超えています。`,
);
}
if (
count.candidateCount !== count.extractedCount &&
!count.note.includes("未確認")
) {
reasons.push(
`入口「${count.entrance}」の候補数${count.candidateCount}と抽出数${count.extractedCount}の差分が、未確認としてnoteに記録されていません。照合できない差分は未確認として記録したうえで保存してください。`,
);
}
// Shop-news / notices lists: every first-page headline's detail
// page is opened without filtering by wording, so the headline
// total and opened-detail count are recorded per entrance and the
// opened detail URLs are all in openedUrls. Headlines left
// unopened (search cap etc.) are recorded unconfirmed and checked
// first next run; that record is what lets the edition save.
const isShopNewsList =
count.kind.includes("商業施設") &&
/ショップニュース|お知らせ|shopnews/.test(
`${count.entrance} ${count.url}`,
);
if (isShopNewsList || count.headlineCount >= 0 || count.openedDetailCount >= 0) {
if (count.headlineCount < 0 || count.openedDetailCount < 0) {
reasons.push(
`商業施設入口「${count.entrance}」に見出し総数（headlineCount）と開いた詳細ページ数（openedDetailCount）が記録されていません。ショップニュース・お知らせ一覧1ページ目の見出しは語句で絞らず詳細ページをすべて開いてください。`,
);
} else {
if (count.openedDetailCount > count.headlineCount) {
reasons.push(
`商業施設入口「${count.entrance}」の開いた詳細ページ数${count.openedDetailCount}が見出し総数${count.headlineCount}を超えています。`,
);
}
const detailUrls = new Set(
count.openedUrls.filter((url) => url !== count.url),
);
if (detailUrls.size < count.openedDetailCount) {
reasons.push(
`商業施設入口「${count.entrance}」で開いた詳細ページのURLがopenedUrlsに${detailUrls.size}件しかなく、開いた詳細ページ数${count.openedDetailCount}と合いません。開いた詳細ページのURLを全部記録してください。`,
);
}
if (
count.openedDetailCount < count.headlineCount &&
record.unopenedHeadlines.filter(
(headline) => headline.entranceName === count.entrance,
).length === 0 &&
!(
count.note.includes("未確認") &&
record.uncheckedScope.includes("未確認")
)
) {
reasons.push(
`商業施設入口「${count.entrance}」は見出し${count.headlineCount}件中${count.openedDetailCount}件しか詳細ページを開いていません。開けなかった見出しを未確認としてnoteとuncheckedScopeに記録し、次回最初に開いてください。`,
);
}
}
}
if (count.kind.includes("商業施設")) {
if (count.candidateCount > 0) {
const openedDetail = count.openedUrls.some((url) => url !== count.url);
if (!openedDetail) {
reasons.push(
`商業施設入口「${count.entrance}」でショップニュース等の詳細ページを開いたURLが記録されていません。`,
);
}
const recorded = record.candidates.some((candidate) =>
candidate.entrances.includes(count.entrance),
);
if (!recorded) {
reasons.push(
`商業施設入口「${count.entrance}」の候補がcandidatesに記録されていません（テナントセール・イベント・新店）。`,
);
}
} else if (!count.note) {
reasons.push(
`商業施設入口「${count.entrance}」は候補0件ですが、詳細告知がなかった旨のnoteがありません。`,
);
}
}
}
for (const candidate of record.candidates) {
const label = `候補「${candidate.chain} ${candidate.title}」`;
if (candidate.judgment === "掲載する") {
const evidence = candidate.evidenceUrl || candidate.url;
if (!/^https?:\/\/\S+$/.test(evidence)) {
reasons.push(`${label}に根拠リンクがありません。`);
}
if (candidate.category === "sale" && !candidate.calculation) {
reasons.push(`${label}に実質割引率の計算金額（calculation）がありません。`);
}
if (!candidate.chainJudgment || !candidate.radiusJudgment || !candidate.hiddenCheck) {
reasons.push(
`${label}にチェーン判定・半径判定・非表示照合のいずれかがありません。`,
);
}
if (isMatchCandidate(candidate)) {
// A listed match must carry every recorded field: date, start
// time, competition, matchup, venue name and address, distance,
// evidence link, spectating evidence, entrance, checked time.
const missingMatchFields = [
["開催日", candidate.eventDate],
["開始時刻", candidate.startTime],
["大会名", candidate.competition],
["対戦カード", candidate.matchup],
["会場名", candidate.venueName],
["住所", candidate.venueAddress],
["距離", candidate.distance],
["観戦可否根拠", candidate.spectatingEvidence],
["確認日時", candidate.checkedAt],
]
.filter(([, value]) => !value)
.map(([name]) => name);
if (
candidate.entrances.length === 0 ||
candidate.entrances.includes("入口未記録")
) {
missingMatchFields.push("入口名");
}
if (missingMatchFields.length > 0) {
reasons.push(
`${label}（試合）に${missingMatchFields.join("・")}が記録されていません。`,
);
}
}
}
if (
candidate.judgment === "掲載しない" &&
(!candidate.reason || candidate.reason === "理由未記録")
) {
reasons.push(`${label}に掲載しない理由がありません。`);
}
if (candidate.judgment === "未確認") {
if (
candidate.uncheckedItems.length === 0 ||
candidate.uncheckedItems.includes("確認項目未記録")
) {
reasons.push(`${label}に未確認項目（uncheckedItems）がありません。`);
}
if (
!candidate.triedSources.some((source) => source.includes(expectedDateIso)) &&
!candidate.sourceChecks.some(
(check) => check.checkedDateIso === expectedDateIso,
)
) {
reasons.push(
`${label}の試した情報源（triedSources）に今回の日付${expectedDateIso}を含む再確認記録がありません。`,
);
}
}
}
for (const candidate of record.candidates) {
const label = `候補「${candidate.chain} ${candidate.title}」`;
const validDate = (value: string) =>
/^\d{4}-\d{2}-\d{2}$/.test(value) &&
!Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const daysAfter = (value: string) =>
Math.round(
(Date.parse(`${value}T00:00:00Z`) -
Date.parse(`${expectedDateIso}T00:00:00Z`)) /
86400000,
);
// Recurring plans: the rule and the next run's period computed
// from it are recorded; a run starting more than 7 days away is
// only recorded and judged on the morning it comes within 7 days.
if (candidate.recurrenceRule) {
if (
!validDate(candidate.periodStartIso) ||
!validDate(candidate.periodEndIso) ||
candidate.periodEndIso < candidate.periodStartIso
) {
reasons.push(
`${label}に繰り返し規則（${candidate.recurrenceRule}）から計算した直近の実施期間（periodStartIso・periodEndIso）が記録されていません。`,
);
} else if (
candidate.judgment === "掲載する" &&
daysAfter(candidate.periodStartIso) > 7
) {
reasons.push(
`${label}は繰り返しの開始日${candidate.periodStartIso}が7日より先のため、候補として記録し、7日以内になった朝に掲載判定してください。`,
);
}
}
// Multi-round announcements: every round is its own candidate
// with the announcement's round total and recorded round count;
// a round starting more than 14 days away is only recorded.
if (candidate.roundTotal > 0) {
if (
candidate.roundRecordedCount <= 0 ||
candidate.roundRecordedCount > candidate.roundTotal
) {
reasons.push(
`${label}に告知内の回総数（roundTotal=${candidate.roundTotal}）と記録した回数（roundRecordedCount）が正しく記録されていません。`,
);
}
if (
candidate.roundRecordedCount < candidate.roundTotal &&
!record.uncheckedScope.includes("未確認")
) {
reasons.push(
`${label}は告知内の回${candidate.roundTotal}件中${candidate.roundRecordedCount}件しか記録されていません。未処理の回を未確認の範囲（uncheckedScope）に記録し、次回最初に確認してください。`,
);
}
if (!validDate(candidate.periodStartIso)) {
reasons.push(
`${label}にその回の開始日（periodStartIso）が記録されていません。`,
);
} else if (
candidate.judgment === "掲載する" &&
daysAfter(candidate.periodStartIso) > 14
) {
reasons.push(
`${label}は開始日${candidate.periodStartIso}が14日より先の回のため、候補として記録し、14日以内になった朝に掲載判定してください。`,
);
}
}
// Nationwide / chain-wide plans: a listed candidate that claims
// target-store confirmation records the source name and URL used;
// an unconfirmed target-store candidate records the sources tried
// with their URLs, so it is checked first next run instead of
// being dropped on a 一部対象外 note alone.
if (
candidate.judgment === "掲載する" &&
candidate.targetStoreCheck &&
!/https?:\/\/\S+/.test(candidate.targetStoreCheck)
) {
reasons.push(
`${label}の対象店舗確認（targetStoreCheck）に確認に使った情報源のURLがありません。`,
);
}
if (
candidate.judgment === "掲載する" &&
/対象店舗確認済み/.test(
`${candidate.radiusJudgment} ${candidate.condition}`,
) &&
!/https?:\/\/\S+/.test(candidate.targetStoreCheck)
) {
reasons.push(
`${label}は対象店舗確認済みとしていますが、確認に使った情報源名とURL（targetStoreCheck）が記録されていません。`,
);
}
if (
candidate.judgment === "未確認" &&
candidate.uncheckedItems.some((item) => item.includes("対象店舗")) &&
!candidate.triedSources.some((source) =>
/https?:\/\/\S+/.test(source),
) &&
!candidate.sourceChecks.some(
(check) => check.urlOrSearchWords !== "",
)
) {
reasons.push(
`${label}は対象店舗が未確認ですが、試した情報源名とURL（triedSources）が記録されていません。公式対象店舗一覧等を決めた順に確認し、試した情報源をURL付きで記録してください。`,
);
}
}
for (const previous of previousUnconfirmed) {
const matched = record.candidates.find((candidate) =>
sameCandidateIdentity(previous, candidate),
);
if (!matched) {
reasons.push(
`前回未確認候補「${previous.chain} ${previous.title}」が今回のcandidatesに判定付きで入っていません。最初に確認し、掲載する／掲載しない／未確認／未判定を更新してください。`,
);
}
}
return {
complete: reasons.length === 0,
recordDateIso: record.dateIso,
recordCheckedAt: record.checkedAt,
missingEntranceKinds: missingKinds,
unaccountedEntrances: unaccounted,
incompleteReasons: reasons.slice(0, 100),
};
}

export const Actions = {
getEdition: defineAction({
description:
"Returns the saved settings (the user-chosen name for the center place, the center coordinates picked on the map, the radius, and discountThresholdPercent, the discount-rate lower bound in percent, default 20), the latest daily deals edition gathered for its stated condition, the stores the user switched to このお店を表示しない (excludedStores, one branch each, restorable from the 表示しないお店 list below 非表示にしたセール), the items hidden with このセールを非表示 / このイベントを非表示 / この新店を非表示 (keyed by category + store + title), the items pinned to the top of their tab （ピン留め, keyed by category + store + title), and the refresh status. Each item carries isStoreLimited: true only when the sale is limited to that one store （当該店舗限定）, in which case the card headline shows 「セール内容や商品【店舗名】」; chain-wide items show no store name.",
request: z.object({}),
response: z.object({
settings: settingsSchema,
edition: editionSchema.nullable(),
excludedStores: z.array(z.string()),
hiddenItems: z.array(hiddenItemSchema),
pinnedItems: z.array(pinnedItemSchema),
status: refreshStatusSchema,
}),
async handler(ctx) {
return {
settings: await loadSettings(ctx),
edition: await loadEdition(ctx),
excludedStores: await loadExcludedStores(ctx),
hiddenItems: await loadHiddenItems(ctx),
pinnedItems: await loadPinnedItems(ctx),
status: await loadRefreshStatus(ctx),
};
},
}),

getSettings: defineAction({
description:
"Returns the saved center place name (a user-chosen label), its center coordinates picked on the map, the radius in km, discountThresholdPercent (the discount-rate lower bound in percent, 0-90 in steps of 5, default 20; the morning refresh lists only candidates whose effective discount rate is at or above it), and whether the first-run tutorial is done.",
request: z.object({}),
response: settingsSchema,
async handler(ctx) {
return loadSettings(ctx);
},
}),

updateSettings: defineAction({
description:
"Saves the center place name (a user-chosen label such as 磐田駅 or 自宅), the center coordinates picked on the map (centerLat/centerLng; omit to keep the saved center), the radius in km (1-20) used for the heading and the morning refresh, and discountThresholdPercent (the discount-rate lower bound in percent, 0-90 in steps of 5; omit to keep the saved value). Changing only discountThresholdPercent does not change the current edition; the next morning refresh judges candidates against the new lower bound. Renaming with the same center and radius only changes the label.",
request: z.object({
place: z.string().trim().min(1).max(100),
radiusKm: z.number().int().min(1).max(20),
discountThresholdPercent: z
.number()
.int()
.min(0)
.max(90)
.refine((value) => value % 5 === 0, {
message: "割引率の下限は0%〜90%の5%刻みで指定してください",
})
.optional(),
centerLat: z.number().min(-90).max(90).nullable().optional().default(null),
centerLng: z.number().min(-180).max(180).nullable().optional().default(null),
}),
response: settingsSchema,
async handler(ctx, args) {
const current = await loadSettings(ctx);
const centerLat = args.centerLat ?? current.centerLat;
const centerLng = args.centerLng ?? current.centerLng;
const saved = await saveSettings(ctx, {
place: args.place,
radiusKm: args.radiusKm,
discountThresholdPercent:
args.discountThresholdPercent ?? current.discountThresholdPercent,
centerLat,
centerLng,
tutorialDone: current.tutorialDone,
});
ctx.invalidateQueries();
return saved;
},
}),

completeTutorial: defineAction({
description:
"Marks the first-run tutorial done and saves the chosen center place name, the center coordinates picked on the map, and the radius in km (pass the defaults 磐田駅 / its coordinates / 5km to skip).",
request: z.object({
place: z.string().trim().min(1).max(100),
radiusKm: z.number().int().min(1).max(20),
centerLat: z.number().min(-90).max(90).nullable().optional().default(null),
centerLng: z.number().min(-180).max(180).nullable().optional().default(null),
}),
response: settingsSchema,
async handler(ctx, args) {
const current = await loadSettings(ctx);
const saved = await saveSettings(ctx, {
place: args.place,
radiusKm: args.radiusKm,
discountThresholdPercent: current.discountThresholdPercent,
centerLat: args.centerLat ?? DEFAULT_CENTER.lat,
centerLng: args.centerLng ?? DEFAULT_CENTER.lng,
tutorialDone: true,
});
// No store list is built. Seed the required entrances, then start
// today's refresh right away so the first edition arrives.
const watchState = await ensureStoredPatrolEntrances(ctx);
await startRefreshWithLog(
ctx,
refreshMessage(
saved.place,
saved.radiusKm,
saved.centerLat !== null && saved.centerLng !== null
? { lat: saved.centerLat, lng: saved.centerLng }
: null,
await loadExcludedStores(ctx),
watchState,
),
);
ctx.invalidateQueries();
return saved;
},
}),

replaceEdition: defineAction({
description:
"Replaces the stored daily edition with the given date, place, radius, notes, and items, but only after that date's candidate breakdown was saved through saveWatchState; unopened headlines, unjudged candidates, failed entrances, or an incomplete-save reason remaining do not block the save, and confirmed items are never dropped for remaining scope. Only a missing breakdown for that date rejects the save. （新着 flags are computed server-side against the previous edition). Rejects data whose place/radius differ from the saved settings, items without a source link, sale items carrying no discount / price figure that the card can show large on its right side (supplement the figure from the source, or drop the item and record it as an unconfirmed candidate, then save again), and sale items whose discount / return rate is written in detail's period or notes instead of the title (move the rate into the title, then save again). Set an item's isStoreLimited true only when the sale is limited to that one store （当該店舗限定， confirmed from the source); the card then shows 「セール内容や商品【店舗名】」, while chain-wide / nationwide campaigns (including 一部店舗を除く) stay false and show no store name, and the title itself never carries the store name. Item icons resolve from the recorded logo table, then the watch-state storeLogos record, then the supplied imageUrl. Sale items are chain stores, so a logo always exists: a sale item with no fetched logo (imageUrl empty and no recorded logo, or every candidate URL failed to fetch) rejects the whole save, naming the stores; search the official site, commercial-facility shop page, official SNS, official press release, and operator in that order until the logo is found, record the sources searched in logoUnconfirmed, and save again — never save a sale without its icon or drop the item instead. Stores saved with a logo are recorded in storeLogos; event and new-store items saved with no image are recorded in logoUnconfirmed even when a recorded logo URL exists (its fetch failed). The response logoMissingStores lists the event / new-store stores saved with no image; a store listed there needs a different official logo URL, not the same URL re-recorded.",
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
logoMissingStores: z.array(z.string()),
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
const isExcludedItem = await loadExcludedItemMatcher(ctx);
// Excluded-store, hidden-item (filtered again on read so restoring
// brings the item back), and duplicate checks always run before
// saving, even when a candidate-count difference was recorded
// unconfirmed: the same category + store + title + detail is one
// item, however many entrances it was found at.
const seenItemKeys = new Set<string>();
const keptItems = args.items.filter((item) => {
if (isExcludedItem(item.store)) return false;
const key = [item.category, item.store, item.title, item.detail].join(
"\u0000",
);
if (seenItemKeys.has(key)) return false;
seenItemKeys.add(key);
return true;
});
const droppedExcluded = args.items.length - keptItems.length;
if (keptItems.length === 0) {
throw new Error("表示しないお店の項目だけのため保存しませんでした");
}
assertSaleDealsPresent(keptItems);
// Candidate-breakdown gate: the edition saves whenever that date's
// candidate breakdown was saved first through saveWatchState, even
// when unopened headlines, unjudged candidates, failed entrances,
// or an incomplete-save reason remain — confirmed items are never
// dropped for remaining scope. Only a missing breakdown for the
// date rejects the save.
const watchState = await ensureStoredPatrolEntrances(ctx);
const breakdownSaved = watchState.records.some(
(record) => record.dateIso === args.dateIso,
);
if (!breakdownSaved) {
const reason = `その日（${args.dateIso}）の候補内訳が保存されていません。先に saveWatchState で今回の候補内訳を保存してから replaceEdition を呼び直してください。`;
await appendRefreshLogSafe(ctx, "ゲート不通過", reason);
throw new Error(`候補内訳が保存されていないため保存しませんでした。${reason}`);
}
const editionData = { ...args, items: keptItems };
let withImage = 0;
let logoMissingStores: string[] = [];
let saveError: unknown = null;
const status = await finishBackgroundRefresh(ctx, REFRESH_KEY, {
label: "近くのお得情報",
data: editionData,
isEmpty: () => false,
save: async (data) => {
try {
const saved = await storeEdition(ctx, data);
withImage = saved.withImage;
logoMissingStores = saved.logoMissingStores;
} catch (error) {
saveError = error;
throw error;
}
},
});
ctx.invalidateQueries();
await appendRefreshLogSafe(
ctx,
status.error ? "失敗" : "版保存成功",
saveError instanceof Error ? saveError.message : status.error,
);
// A rejected save (e.g. a sale item with no logo icon) must reach
// the refresh worker with its reason and the store names, not as a
// generic failure behind an ok response: finishBackgroundRefresh
// records the failure but swallows the save error's message.
if (saveError) throw saveError;
const counts = { sale: 0, event: 0, new_store: 0, total: 0};
for (const item of keptItems) {
counts[item.category] += 1;
counts.total += 1;
}
return { ok: true, counts, withImage, droppedExcluded, logoMissingStores};
},
}),

appendEditionItems: defineAction({
description:
"Adds items to the currently stored edition without replacing it (for deals found after the morning refresh, e.g. an official-X coupon). Items already in the edition (same store and title) and items for stores the user switched to このお店を表示しない are skipped, so calling it again with the same items adds nothing. A sale item carrying no discount / price figure that the card can show large on its right side is rejected (supplement the figure from the source, or record the item as an unconfirmed candidate instead), as is a sale item whose discount / return rate is written in detail's period or notes instead of the title (move the rate into the title). Each item may name afterStore to be inserted right after that store's item; otherwise it goes at the end of its category's non-preview items (preview items at the end of their category). Added items are marked 新着 and get the recorded chain logo (logo table, then the watch-state storeLogos record, then the supplied imageUrl). Set isStoreLimited true only when the sale is limited to that one store （当該店舗限定） so the card shows 「セール内容や商品【店舗名】」; otherwise leave it false and no store name is shown. Sale items are chain stores, so a logo always exists: a sale item with no fetched logo (imageUrl empty and no recorded logo, or every candidate URL failed to fetch) rejects the addition, naming the stores; search the official site, commercial-facility shop page, official SNS, official press release, and operator in that order until the logo is found, record the sources searched in logoUnconfirmed, and add again — never add a sale without its icon. Stores added with a logo are recorded in storeLogos and event / new-store stores added with no image are recorded in logoUnconfirmed even when a recorded logo URL exists (its fetch failed); the response logoMissingStores lists the event / new-store stores added with no image.",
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
logoMissingStores: z.array(z.string()),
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
const isExcludedItem = await loadExcludedItemMatcher(ctx);
const kept = args.items.filter((item) => !isExcludedItem(item.store));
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
assertSaleDealsPresent(fresh);
// Resolve logos the same way storeEdition does: the recorded chain
// logo table wins, then the watch-state storeLogos record, and the
// supplied imageUrl is only a fallback. Seeding the required patrol
// entrances here too keeps the recorded patrol list complete (match
// entrance included) even when items are appended before a refresh.
const watchState = await ensureStoredPatrolEntrances(ctx);
const candidatePlans = fresh.map((item) => ({
item,
candidates: [
logoForStore(item.store)?.url ?? null,
recordedLogoUrl(watchState, item.store),
item.imageUrl,
].filter(
(url, index, all): url is string =>
typeof url === "string" && url.length > 0 && all.indexOf(url) === index,
),
}));
const fetchedByUrl = await fetchLogosLimited(ctx, [
...new Set(candidatePlans.flatMap((plan) => plan.candidates)),
]);
const resolved = candidatePlans.map(({ item, candidates }) => {
for (const url of candidates) {
const fetched = fetchedByUrl.get(url);
if (fetched) return { item, imageUrl: url, imageBlobKey: fetched.key };
}
return { item, imageUrl: candidates[0] ?? null, imageBlobKey: null as string | null };
});
// A sale item without a fetched logo rejects the addition before
// anything is inserted.
assertSaleLogosPresent(
resolved.map((entry) => ({ ...entry.item, imageBlobKey: entry.imageBlobKey })),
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
isStoreLimited: item.isStoreLimited ? 1 : 0,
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
const logoMissingStores = await recordLogoOutcomes(
ctx,
resolved.map((entry) => ({
store: entry.item.store,
imageUrl: entry.imageUrl,
imageBlobKey: entry.imageBlobKey,
})),
todayIsoJst(),
);
ctx.invalidateQueries();
return {
ok: true,
added: insertedIds.length,
addedStores: fresh.map((item) => item.store),
skippedDuplicates,
droppedExcluded,
withImage: resolved.filter((entry) => entry.imageBlobKey).length,
logoMissingStores,
};
},
}),


applyListingRuleAdjustments: defineAction({
description:
"Applies the 2026-12-18 listing-rule adjustments to the stored data, idempotently: removes the five listed delivery-service / point-return items (ココス 磐田弥藤太島店「Uber Eats対象商品30%off」、スギ薬局 磐田中泉店「P&G商品のd払い 最大30%還元」、松屋 磐田岩井店「松屋でのd払い 最大20%還元」、ウエルシア磐田岩井店「パンパースの楽天ペイ払い 最大40%還元」、ファミリーマートJR磐田駅店「ファミペイ払い 20%還元」) from the current edition, keeping store-run delivery plans and discount coupons; re-judges the unconfirmed delivery-service candidates (出前館「半額祭」、Uber Eats「初回60%off」、ロケットナウ「初回70%off」) and point-return candidates (PayPay「Nオーガニック最大20%還元」「旭化成ホームプロダクツ最大20%還元」「サンスター最大20%還元」「P&G最大20%還元」、d払い「モバイルオーダー最大20%還元」) as 掲載しない with the reason recorded; lists the three end-date-unknown candidates whose start date, in-radius store, effective 20%-or-more discount, and evidence link are confirmed (松のや「新Xクーポン」from 12/16, ライトオン「リーバイス2本目半額」from 12/17, ZARA「WINTER SALE」from 12/17) with the period shown as 終了日不明 and re-judges them 掲載する; and keeps THE SHOP TK「クリスマス先行セール20%offから」unconfirmed because its start date cannot be confirmed. Items already removed or listed and candidates already re-judged are left as they are, so running it again changes nothing.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({
removedItems: z.array(z.string()),
addedItems: z.array(z.string()),
rejectedCandidates: z.array(z.string()),
listedCandidates: z.array(z.string()),
keptUnconfirmed: z.array(z.string()),
logoMissingStores: z.array(z.string()),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const removedItems: string[] = [];
const addedItems: string[] = [];
const rejectedCandidates: string[] = [];
const listedCandidates: string[] = [];
const keptUnconfirmed: string[] = [];
let logoMissingStores: string[] = [];
const today = todayIsoJst();
const withinFourteenDays = (startIso: string) => {
const days = Math.round(
(Date.parse(`${today}T00:00:00Z`) -
Date.parse(`${startIso}T00:00:00Z`)) /
86400000,
);
return days <= 14;
};
// Edition: remove the five delivery-service / point-return items,
// then add the three confirmed 終了日不明 items at the end of the
// non-preview sales (the page sorts unknown end dates last).
const editions = await db
.select()
.from(schema.editions)
.orderBy(desc(schema.editions.id))
.limit(1);
const edition = editions[0];
if (edition) {
const removeSpecs = [
{ store: "ココス 磐田弥藤太島店", title: "Uber Eats対象商品30%off" },
{ store: "スギ薬局 磐田中泉店", title: "P&G商品のd払い 最大30%還元" },
{ store: "松屋 磐田岩井店", title: "松屋でのd払い 最大20%還元" },
{
store: "ウエルシア磐田岩井店",
title: "パンパースの楽天ペイ払い 最大40%還元",
},
{
store: "ファミリーマートJR磐田駅店",
title: "ファミペイ払い 20%還元",
},
];
const addSpecs = [
{
store: "松のや 磐田岩井店",
title: "ダブルロースかつ定食の盛り合わせ40%off 810円から",
detail: "12/16〜終了日不明・磐田市岩井2026-2・通常1350円→810円・Xクーポン利用",
url: "https://bg-mania.jp/2026/12/16704470.html",
startIso: "2026-12-16",
},
{
store: "ライトオン ららぽーと磐田店",
title: "リーバイスのボトムス2本目半額",
detail: "12/17〜終了日不明・磐田市高見丘1200・2本購入で価格の安い方に適用",
url: "https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3719948.html",
imageUrl:
"https://mitsui-shopping-park.com/lalaport/togo/shopguide/1630837/image1.jpg",
startIso: "2026-12-17",
},
{
store: "ZARA ららぽーと磐田店",
title: "WINTER SALE 秋冬アイテム30%offから",
detail: "12/17〜終了日不明・磐田市高見丘1200・一部除外品がある",
url: "https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3718886.html",
imageUrl:
"https://grand-tree.jp/app/30/img/tenant/3000000061/img_3fdtvf00mge8s.png",
startIso: "2026-12-17",
},
];
const existing = await db
.select()
.from(schema.dealItems)
.where(eq(schema.dealItems.editionId, edition.id))
.orderBy(asc(schema.dealItems.sortOrder));
const removedIds = new Set<number>();
for (const item of existing) {
if (
removeSpecs.some(
(spec) => spec.store === item.store && spec.title === item.title,
)
) {
removedIds.add(item.id);
removedItems.push(`${item.store}「${item.title}」`);
}
}
const remaining = existing.filter((item) => !removedIds.has(item.id));
const fresh = addSpecs.filter(
(spec) =>
withinFourteenDays(spec.startIso) &&
!remaining.some(
(item) => item.store === spec.store && item.title === spec.title,
),
);
assertSaleDealsPresent(
fresh.map((spec) => ({ category: "sale" as const, ...spec })),
);
const watchStateForLogos = await ensureStoredPatrolEntrances(ctx);
const candidatePlans = fresh.map((spec) => ({
spec,
candidates: [
logoForStore(spec.store)?.url ?? null,
recordedLogoUrl(watchStateForLogos, spec.store),
"imageUrl" in spec ? spec.imageUrl : null,
].filter(
(url, index, all): url is string =>
typeof url === "string" && url.length > 0 && all.indexOf(url) === index,
),
}));
const fetchedByUrl = await fetchLogosLimited(ctx, [
...new Set(candidatePlans.flatMap((plan) => plan.candidates)),
]);
const resolved = candidatePlans.map(({ spec, candidates }) => {
for (const url of candidates) {
const fetched = fetchedByUrl.get(url);
if (fetched) return { spec, imageUrl: url, imageBlobKey: fetched.key };
}
return {
spec,
imageUrl: candidates[0] ?? null,
imageBlobKey: null as string | null,
};
});
const ordered = remaining.map((item) => ({
id: item.id,
category: item.category,
isPreview: item.isPreview === 1,
}));
for (const { spec, imageUrl, imageBlobKey } of resolved) {
const [row] = await db
.insert(schema.dealItems)
.values({
editionId: edition.id,
category: "sale",
isPreview: 0,
isNew: 1,
isStoreLimited: 0,
store: spec.store,
title: spec.title,
detail: spec.detail,
url: spec.url,
imageUrl,
imageBlobKey,
imageKind: "logo",
sortOrder: Number.MAX_SAFE_INTEGER,
})
.returning();
if (!row) throw new Error("終了日不明の項目を追加できませんでした");
addedItems.push(`${spec.store}「${spec.title}」`);
let insertAt = -1;
for (let i = ordered.length - 1; i >= 0; i -= 1) {
const candidate = ordered[i];
if (candidate && candidate.category === "sale" && !candidate.isPreview) {
insertAt = i + 1;
break;
}
}
if (insertAt < 0) insertAt = ordered.length;
ordered.splice(insertAt, 0, {
id: row.id,
category: "sale" as const,
isPreview: false,
});
}
if (removedIds.size > 0 || resolved.length > 0) {
const statements: BatchItem<"sqlite">[] = [
...[...removedIds].map((id) =>
db.delete(schema.dealItems).where(eq(schema.dealItems.id, id)),
),
...ordered.map((entry, index) =>
db
.update(schema.dealItems)
.set({ sortOrder: index })
.where(eq(schema.dealItems.id, entry.id)),
),
];
const [first, ...rest] = statements;
if (first) await db.batch([first, ...rest]);
}
if (resolved.length > 0) {
logoMissingStores = await recordLogoOutcomes(
ctx,
resolved.map((entry) => ({
store: entry.spec.store,
imageUrl: entry.imageUrl,
imageBlobKey: entry.imageBlobKey,
})),
today,
);
}
// An added item whose logo fetch failed on an earlier run gets
// another attempt here, so re-running also repairs its icon.
const imageless = remaining.filter(
(item) =>
!item.imageBlobKey &&
addSpecs.some(
(spec) => spec.store === item.store && spec.title === item.title,
),
);
if (imageless.length > 0) {
const repairPlans = imageless.map((item) => {
const spec = addSpecs.find(
(entry) => entry.store === item.store && entry.title === item.title,
);
return {
item,
candidates: [
logoForStore(item.store)?.url ?? null,
recordedLogoUrl(watchStateForLogos, item.store),
spec && "imageUrl" in spec ? spec.imageUrl : null,
].filter(
(url, index, all): url is string =>
typeof url === "string" && url.length > 0 && all.indexOf(url) === index,
),
};
});
const repairFetched = await fetchLogosLimited(ctx, [
...new Set(repairPlans.flatMap((plan) => plan.candidates)),
]);
const repairEntries: Array<{
store: string;
imageUrl: string | null;
imageBlobKey: string | null;
}> = [];
for (const { item, candidates } of repairPlans) {
let imageUrl: string | null = candidates[0] ?? null;
let imageBlobKey: string | null = null;
for (const url of candidates) {
const fetched = repairFetched.get(url);
if (fetched) {
imageUrl = url;
imageBlobKey = fetched.key;
break;
}
}
if (imageBlobKey) {
await db
.update(schema.dealItems)
.set({ imageUrl, imageBlobKey, imageKind: "logo" })
.where(eq(schema.dealItems.id, item.id));
}
repairEntries.push({ store: item.store, imageUrl, imageBlobKey });
}
logoMissingStores = await recordLogoOutcomes(ctx, repairEntries, today);
}
}
// Candidate judgments in the latest record: delivery-service and
// point-return candidates become 掲載しない with the reason, the
// three confirmed 終了日不明 candidates become 掲載する, and
// THE SHOP TK stays 未確認 (its start date is not confirmed).
const state = await loadWatchState(ctx);
const record = latestRecord(state);
if (record) {
const rejectSpecs = [
{ chain: "出前館", title: "半額祭", reason: "デリバリーサービス（出前館・主催）" },
{ chain: "Uber Eats", title: "初回60%off", reason: "デリバリーサービス（Uber Eats・主催）" },
{ chain: "ロケットナウ", title: "初回70%off", reason: "デリバリーサービス（ロケットナウ・主催）" },
{ chain: "PayPay", title: "Nオーガニック最大20%還元", reason: "還元キャンペーン（PayPay）" },
{ chain: "PayPay", title: "旭化成ホームプロダクツ最大20%還元", reason: "還元キャンペーン（PayPay）" },
{ chain: "PayPay", title: "サンスター最大20%還元", reason: "還元キャンペーン（PayPay）" },
{ chain: "PayPay", title: "P&G最大20%還元", reason: "還元キャンペーン（PayPay）" },
{ chain: "d払い", title: "モバイルオーダー最大20%還元", reason: "還元キャンペーン（d払い）" },
];
const listSpecs = [
{ chain: "松のや", title: "新Xクーポン", period: "12/16-終了日不明", periodStartIso: "2026-12-16" },
{ chain: "ライトオン", title: "リーバイス2本目半額", period: "12/17-終了日不明", periodStartIso: "2026-12-17" },
{ chain: "ZARA", title: "WINTER SALE", period: "12/17-終了日不明", periodStartIso: "2026-12-17" },
];
let changed = false;
for (const candidate of record.candidates) {
if (candidate.judgment !== "未確認") continue;
const reject = rejectSpecs.find(
(spec) => spec.chain === candidate.chain && spec.title === candidate.title,
);
if (reject) {
candidate.judgment = "掲載しない";
candidate.reason = reject.reason;
candidate.uncheckedItems = [];
rejectedCandidates.push(`${candidate.chain}「${candidate.title}」`);
changed = true;
continue;
}
const list = listSpecs.find(
(spec) => spec.chain === candidate.chain && spec.title === candidate.title,
);
if (list && withinFourteenDays(list.periodStartIso)) {
candidate.judgment = "掲載する";
candidate.reason = "";
candidate.period = list.period;
candidate.periodStartIso = list.periodStartIso;
candidate.uncheckedItems = ["終了日"];
listedCandidates.push(`${candidate.chain}「${candidate.title}」`);
changed = true;
continue;
}
if (
candidate.chain === "THE SHOP TK" &&
candidate.title === "クリスマス先行セール20%offから"
) {
if (!candidate.uncheckedItems.includes("開始日")) {
candidate.uncheckedItems = ["開始日", "終了日"];
changed = true;
}
keptUnconfirmed.push(`${candidate.chain}「${candidate.title}」`);
}
}
if (changed) {
normalizeWatchState(state);
await persistWatchState(ctx, state);
}
}
ctx.invalidateQueries();
return {
removedItems,
addedItems,
rejectedCandidates,
listedCandidates,
keptUnconfirmed,
logoMissingStores,
};
},
}),

applyUnconfirmedCandidateReview: defineAction({
description:
"Applies the 2026-12-19 manual re-check of that morning's 22 unconfirmed candidates to the stored candidate record, idempotently: seven confirmed from official sources become 掲載する (中央コンタクト「カラコン2+1」、RODEO CROWNS WIDE BOWL「WINTER SALE」、JINS「WINTER SALE 4400円から」、THE SHOP TK「クリスマス先行セール20%offから」、ドミノ・ピザ「持ち帰り半額」、ココス「Gift1 Get1」、Tokyo Glass Company「メガネ2本目50%off」; already added to the edition, which this action does not change), eight become 掲載しない with the reason (コナカ・フタタ、中央コンタクト「アキュビュー20%off」、アピタ・ピアゴ「メディキュット還元」、バーミヤン、不二家洋菓子店、じゅうじゅうカルビ、くら寿司、中央コンタクト「クリスマスキャンペーン最大50%off」as a duplicate of the listed item), and seven stay 未確認 with the reason and the sources tried (ユーコープ、ふくろいクーポン第3弾、イオン「トップバリュ値下げ」、Measis、ピザハット、しまむら、DCM). Each updated candidate records its judgment, reason, period, calculation, radius judgment, and tried sources with the evidence URL, what was confirmed, and the 2026-12-19 check date, so the next morning refresh reads the grounds before judging; unconfirmedCandidates is re-derived from the record and matches the seven still unconfirmed. It also puts the confirmed official logos on the THE SHOP TK ららぽーと磐田店 and Tokyo Glass Company ららぽーと磐田店 cards (recorded in storeLogos; a failed fetch is recorded in logoUnconfirmed instead). Running it again changes nothing.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({
listedCandidates: z.array(z.string()),
rejectedCandidates: z.array(z.string()),
unconfirmedCandidates: z.array(z.string()),
notFound: z.array(z.string()),
candidateCount: z.number().int(),
listedCount: z.number().int(),
rejectedCount: z.number().int(),
unconfirmedCount: z.number().int(),
logoResults: z.array(z.string()),
logoMissingStores: z.array(z.string()),
}),
async handler(ctx) {
type ReviewSpec = {
chain: string;
title: string;
judgment: CandidateJudgment;
reason: string;
period?: string;
periodStartIso?: string;
periodEndIso?: string;
condition?: string;
calculation?: string;
radiusJudgment?: string;
targetStoreCheck?: string;
evidenceUrl?: string;
uncheckedItems: string[];
triedSources: string[];
};
// Manual re-check on 2026-12-19 against official sources; the
// seven 掲載する items are already in the edition and are not
// touched here. Evidence URLs are recorded verbatim in
// triedSources with what each source confirmed.
const specs: ReviewSpec[] = [
{
chain: "中央コンタクト",
title: "カラコン2+1",
judgment: "掲載する",
reason:
"ららぽーと磐田店のみで実施、実質約33%off、11/19時点で開催中、終了日不明のため『終了日不明』として掲載",
period: "開催中〜終了日不明",
calculation: "実質約33%off（対象カラコン2箱購入で1箱無料）",
radiusJudgment: "ららぽーと磐田店のみ・圏内",
targetStoreCheck:
"2026-12-19 ららぽーと磐田公式ショップニュースでららぽーと磐田店のみ実施・開催中を確認 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3669338.html",
evidenceUrl:
"https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3669338.html",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：ららぽーと磐田店のみ、実質約33%off、11/19時点で開催中、終了日不明 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3669338.html",
],
},
{
chain: "RODEO CROWNS WIDE BOWL",
title: "WINTER SALE",
judgment: "掲載する",
reason:
"12/18開始、終了日不明、公式通販で20%off以上の商品を確認（最大割引率の公式発表なし）のため『終了日不明』として掲載",
period: "12/18〜終了日不明",
periodStartIso: "2026-12-18",
calculation:
"公式通販で20%off以上の商品を確認。最大割引率の公式発表なし",
radiusJudgment: "ららぽーと磐田店・圏内",
targetStoreCheck:
"2026-12-19 ららぽーと磐田公式ショップニュースで12/18開始を確認 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3720514.html",
evidenceUrl:
"https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3720514.html",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：12/18開始、終了日不明 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3720514.html",
"2026-12-19 手作業確認：公式通販で20%off以上の商品を確認、最大割引率の公式発表なし https://www.ec-store.net/sws/secure/topics.aspx",
],
},
{
chain: "JINS",
title: "WINTER SALE 4400円から",
judgment: "掲載する",
reason: "12/1〜12/23、通常14,900円→9,900円で約33.6%offのため掲載",
period: "12/1〜12/23",
periodStartIso: "2026-12-01",
periodEndIso: "2026-12-23",
calculation: "通常14,900円→9,900円で約33.6%off",
radiusJudgment: "ららぽーと磐田店・圏内",
targetStoreCheck:
"2026-12-19 ららぽーと磐田公式ショップニュースで実施を確認 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3707089.html",
evidenceUrl: "https://www.jins.com/jp/campaign/sale",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：WINTER SALE 12/1〜12/23 https://www.jins.com/jp/campaign/sale",
"2026-12-19 手作業確認：ららぽーと磐田店で実施 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3707089.html",
"2026-12-19 手作業確認：通常14,900円→9,900円で約33.6%off https://www.jins.com/jp/item/UUF-25S-205.html",
],
},
{
chain: "THE SHOP TK",
title: "クリスマス先行セール20%offから",
judgment: "掲載する",
reason:
"12/4開始、20%offから、終了日不明のため『終了日不明』として掲載。12/4〜12/25は無料ギフトラッピング期間でセール終了日ではない",
period: "12/4〜終了日不明",
periodStartIso: "2026-12-04",
calculation: "20%offから",
radiusJudgment: "ららぽーと磐田店・圏内",
targetStoreCheck:
"2026-12-19 ららぽーと磐田公式ショップニュースで実施を確認 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3707051.html",
evidenceUrl:
"https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3707051.html",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：ららぽーと磐田店で実施、20%offから https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3707051.html",
"2026-12-19 手作業確認：12/4開始、終了日不明。12/4〜12/25は無料ギフトラッピング期間でセール終了日ではない https://hankyu-square.jp/news/detail.html?id=11517",
],
},
{
chain: "ドミノ・ピザ",
title: "持ち帰り半額",
judgment: "掲載する",
reason:
"磐田今之浦店、50%off、実施中〜終了日不明のため『終了日不明』として掲載",
period: "開催中〜終了日不明",
calculation: "50%off（お持ち帰り半額）",
radiusJudgment: "磐田今之浦店・圏内",
targetStoreCheck:
"2026-12-19 公式店舗ページで磐田今之浦店を確認 https://www.dominos.jp/store/87309",
evidenceUrl: "https://www.dominos.jp/coupon",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：持ち帰り半額50%off、実施中〜終了日不明 https://www.dominos.jp/coupon",
"2026-12-19 手作業確認：磐田今之浦店が圏内 https://www.dominos.jp/store/87309",
],
},
{
chain: "ココス",
title: "Gift1 Get1",
judgment: "掲載する",
reason:
"磐田弥藤太島店、実質20%off、12/3〜12/28、LINEギフトで贈ることが条件のため掲載",
period: "12/3〜12/28",
periodStartIso: "2026-12-03",
periodEndIso: "2026-12-28",
condition: "LINEギフトで贈ることが条件",
calculation: "実質20%off",
radiusJudgment: "磐田弥藤太島店・圏内",
targetStoreCheck:
"2026-12-19 公式店舗ページで磐田弥藤太島店を確認 https://maps.cocos-jpn.co.jp/jp/detail/3043.html",
evidenceUrl: "https://linegift.line.me/blog/blog0102/",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：実質20%off、12/3〜12/28、LINEギフトで贈ることが条件 https://linegift.line.me/blog/blog0102/",
"2026-12-19 手作業確認：磐田弥藤太島店が圏内 https://maps.cocos-jpn.co.jp/jp/detail/3043.html",
],
},
{
chain: "Tokyo Glass Company",
title: "メガネ2本目50%off",
judgment: "掲載する",
reason:
"ららぽーと磐田店、2本目50%off、12/18告知時点で実施中、終了日不明のため『終了日不明』として掲載",
period: "開催中〜終了日不明",
calculation: "2本目50%off",
radiusJudgment: "ららぽーと磐田店・圏内",
targetStoreCheck:
"2026-12-19 ららぽーと磐田公式ショップニュースで実施中を確認 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3704961.html",
evidenceUrl:
"https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3704961.html",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：ららぽーと磐田店、12/18告知時点で実施中、終了日不明 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3704961.html",
],
},
{
chain: "コナカ・フタタ",
title: "au PAY最大20%割引クーポン",
judgment: "掲載しない",
reason: "静岡は三島店のみで圏外",
radiusJudgment: "圏外（静岡は三島店のみ）",
targetStoreCheck:
"2026-12-19 公式店舗一覧で静岡は三島店のみを確認 https://www.konaka-jp.com/shop/tokai/shizuoka/",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：静岡は三島店のみで圏外 https://www.konaka-jp.com/shop/tokai/shizuoka/",
],
},
{
chain: "中央コンタクト",
title: "アキュビュー20%off",
judgment: "掲載しない",
reason: "磐田2店舗での実施告知なし",
radiusJudgment: "圏内店舗での実施告知なし",
targetStoreCheck:
"2026-12-19 ららぽーと磐田公式ショップニュースとアピタ磐田店公式店舗ページに実施告知なし https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3704975.html",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：ららぽーと磐田店の実施告知なし https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3704975.html",
"2026-12-19 手作業確認：アピタ磐田店の実施告知なし https://www.uny.co.jp/shop/single.php?shop_id=99999199",
],
},
{
chain: "アピタ・ピアゴ",
title: "メディキュット還元",
judgment: "掲載しない",
reason: "ポイント還元のため掲載しない（還元キャンペーン）",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：ポイント還元のため掲載しない https://www.uny.co.jp/shop/single.php?shop_id=99999199",
],
},
{
chain: "バーミヤン",
title: "半額クーポン祭り",
judgment: "掲載しない",
reason: "圏内店舗なし（最寄り袋井店約7.9km）",
radiusJudgment: "圏外（最寄り袋井店約7.9km）",
targetStoreCheck:
"2026-12-19 最寄りの袋井店（静岡県袋井市旭町1丁目5-1）が約7.9kmで圏外であることを確認 https://www.navitime.co.jp/category/0302001013/22216004000/",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：圏内店舗なし、最寄りは袋井店（静岡県袋井市旭町1丁目5-1）で約7.9km https://www.navitime.co.jp/category/0302001013/22216004000/",
],
},
{
chain: "不二家洋菓子店",
title: "年末大感謝祭 2個で1個無料",
judgment: "掲載しない",
reason: "圏内店舗なし",
radiusJudgment: "圏外",
targetStoreCheck:
"2026-12-19 公式店舗検索で圏内店舗なしを確認 https://shop.fujiya-peko.co.jp/b/fujiya/attr/?kencode=22",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：圏内店舗なし https://shop.fujiya-peko.co.jp/b/fujiya/attr/?kencode=22",
],
},
{
chain: "じゅうじゅうカルビ",
title: "歳末大感謝祭",
judgment: "掲載しない",
reason: "圏内店舗なし",
radiusJudgment: "圏外",
targetStoreCheck:
"2026-12-19 公式店舗一覧で圏内店舗なしを確認 https://www.tomato-a.co.jp/jyujyukarubi/store/",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：圏内店舗なし https://www.tomato-a.co.jp/jyujyukarubi/store/",
],
},
{
chain: "くら寿司",
title: "一皿無料",
judgment: "掲載しない",
reason: "圏内店舗なし",
radiusJudgment: "圏外",
targetStoreCheck:
"2026-12-19 公式情報で圏内店舗なしを確認 https://www.kurasushi.co.jp/author/009225.html",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：圏内店舗なし https://www.kurasushi.co.jp/author/009225.html",
],
},
{
chain: "中央コンタクト",
title: "クリスマスキャンペーン最大50%off",
judgment: "掲載しない",
reason: "既掲載と重複のため掲載しない",
uncheckedItems: [],
triedSources: [
"2026-12-19 手作業確認：既掲載と重複 https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3704975.html",
],
},
{
chain: "ユーコープ",
title: "日曜冷凍20%off",
judgment: "未確認",
reason: "国府台店の割引率が公式で確認できず",
uncheckedItems: ["国府台店の割引率"],
triedSources: [
"2026-12-19 手作業確認：国府台店の割引率が公式で確認できず https://info.ucoop.coop/store/1864/",
],
},
{
chain: "ふくろいクーポン",
title: "第3弾",
judgment: "未確認",
reason: "参加店舗募集が12/25までで対象店舗未確定",
uncheckedItems: ["対象店舗"],
triedSources: [
"2026-12-19 手作業確認：参加店舗募集が12/25までで対象店舗未確定 https://www.city.fukuroi.shizuoka.jp/juyo/15102.html",
],
},
{
chain: "イオン",
title: "トップバリュ値下げ",
judgment: "未確認",
reason: "圏内店舗での同価格販売が確認できず",
uncheckedItems: ["圏内店舗での同価格販売"],
triedSources: [
"2026-12-19 手作業確認：圏内店舗での同価格販売が確認できず https://prtimes.jp/main/html/rd/p/000006251.000007505.html",
],
},
{
chain: "Measis",
title: "土日限定SALE 550円",
judgment: "未確認",
reason: "通常価格不明で割引率確認できず",
uncheckedItems: ["割引率（通常価格不明）"],
triedSources: [
"2026-12-19 手作業確認：通常価格不明で割引率確認できず https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3671884.html",
],
},
{
chain: "ピザハット",
title: "MサイズがS価格",
judgment: "未確認",
reason: "磐田南店が対象か公式で確認できず",
uncheckedItems: ["磐田南店が対象か"],
triedSources: [
"2026-12-19 手作業確認：磐田南店が対象か公式で確認できず https://corp.pizzahut.jp/info/5605",
],
},
{
chain: "しまむら",
title: "歳末SALE",
judgment: "未確認",
reason: "割引率が公式で確認できず",
uncheckedItems: ["割引率"],
triedSources: [
"2026-12-19 手作業確認：割引率が公式で確認できず https://www.shimamura.gr.jp/shop/map_detail_1057.html",
],
},
{
chain: "DCM",
title: "歳末総力祭第二弾",
judgment: "未確認",
reason: "期間12/19〜12/31は確認、割引率確認できず",
period: "12/19〜12/31",
periodStartIso: "2026-12-19",
periodEndIso: "2026-12-31",
uncheckedItems: ["割引率"],
triedSources: [
"2026-12-19 手作業確認：期間12/19〜12/31は確認、割引率確認できず https://www.dcm-hc.co.jp/dcm-webchirashi/03_3006/",
"2026-12-19 手作業確認：割引率確認できず https://tokubai.co.jp/DCM/15410",
],
},
];
const listedCandidates: string[] = [];
const rejectedCandidates: string[] = [];
const unconfirmedCandidates: string[] = [];
const notFound: string[] = [];
const state = await loadWatchState(ctx);
const record = [...state.records]
.reverse()
.find(
(entry) => entry.dateIso === "2026-12-19" && entry.candidates.length > 0,
);
if (record) {
for (const spec of specs) {
const candidate = record.candidates.find(
(entry) => entry.chain === spec.chain && entry.title === spec.title,
);
if (!candidate) {
notFound.push(`${spec.chain}「${spec.title}」`);
continue;
}
candidate.judgment = spec.judgment;
candidate.reason = spec.reason;
if (spec.period !== undefined) candidate.period = spec.period;
if (spec.periodStartIso !== undefined)
candidate.periodStartIso = spec.periodStartIso;
if (spec.periodEndIso !== undefined)
candidate.periodEndIso = spec.periodEndIso;
if (spec.condition !== undefined) candidate.condition = spec.condition;
if (spec.calculation !== undefined)
candidate.calculation = spec.calculation;
if (spec.radiusJudgment !== undefined)
candidate.radiusJudgment = spec.radiusJudgment;
if (spec.targetStoreCheck !== undefined)
candidate.targetStoreCheck = spec.targetStoreCheck;
if (spec.evidenceUrl !== undefined)
candidate.evidenceUrl = spec.evidenceUrl;
candidate.uncheckedItems = spec.uncheckedItems;
for (const source of spec.triedSources) {
if (!candidate.triedSources.includes(source))
candidate.triedSources.push(source);
}
const name = `${spec.chain}「${spec.title}」`;
if (spec.judgment === "掲載する") listedCandidates.push(name);
else if (spec.judgment === "掲載しない") rejectedCandidates.push(name);
else unconfirmedCandidates.push(name);
}
// Tallies are recounted and unconfirmedCandidates is re-derived
// from this record, so the list matches the seven still 未確認.
normalizeWatchState(state);
await persistWatchState(ctx, state);
} else {
for (const spec of specs) notFound.push(`${spec.chain}「${spec.title}」`);
}
// Official logos for the two cards that were listed imageless:
// fetch the recorded logo, store the bytes, and record the
// outcome (storeLogos on success, logoUnconfirmed on failure).
const db = ctx.db<typeof schema>();
const logoStores = [
"THE SHOP TK ららぽーと磐田店",
"Tokyo Glass Company ららぽーと磐田店",
];
const items = (await db.select().from(schema.dealItems)).filter((item) =>
logoStores.includes(item.store),
);
const fetchedByUrl = await fetchLogosLimited(ctx, [
...new Set(
logoStores
.map((store) => logoForStore(store)?.url)
.filter((url): url is string => typeof url === "string"),
),
]);
const logoEntries: Array<{
store: string;
imageUrl: string | null;
imageBlobKey: string | null;
}> = [];
for (const item of items) {
const logoUrl = logoForStore(item.store)?.url ?? null;
let imageUrl: string | null = item.imageUrl;
let imageBlobKey: string | null = item.imageBlobKey;
if (logoUrl && !(item.imageUrl === logoUrl && item.imageBlobKey)) {
const fetched = fetchedByUrl.get(logoUrl) ?? null;
if (fetched) {
await db
.update(schema.dealItems)
.set({ imageUrl: logoUrl, imageBlobKey: fetched.key, imageKind: "logo" })
.where(eq(schema.dealItems.id, item.id));
imageUrl = logoUrl;
imageBlobKey = fetched.key;
} else if (!item.imageBlobKey) {
imageUrl = logoUrl;
}
}
logoEntries.push({ store: item.store, imageUrl, imageBlobKey });
}
const logoMissingStores =
logoEntries.length > 0
? await recordLogoOutcomes(ctx, logoEntries, todayIsoJst())
: [];
const logoResults = logoStores.map((store) => {
if (!items.some((item) => item.store === store))
return `${store}：掲載項目なし`;
return logoMissingStores.includes(store)
? `${store}：ロゴ取得失敗のためロゴ未確認として記録`
: `${store}：ロゴ表示`;
});
ctx.invalidateQueries();
return {
listedCandidates,
rejectedCandidates,
unconfirmedCandidates,
notFound,
candidateCount: record?.candidateCount ?? 0,
listedCount: record?.listedCandidateCount ?? 0,
rejectedCount: record?.rejectedCandidateCount ?? 0,
unconfirmedCount: record?.unconfirmedCandidateCount ?? 0,
logoResults,
logoMissingStores,
};
},
}),


applyListingRule20261227: defineAction({
description:
"Applies the 2026-12-27 listing-rule change to that day's stored candidate record and edition, idempotently: of the 59 unconfirmed candidates, イオン「トップバリュ値下げ」 (in-radius store マックスバリュ磐田西貝塚店 confirmed, only whether that store runs it unknown) becomes 掲載する with reason 実施未確認 and マクドナルド「チキンマックナゲット15ピース540円」 (820円 to 540円, 34.1%off, until 2026-12-28 04:59 from the coupon roundup, no official source confirmed) becomes 掲載する with reason 公式根拠未確認, and both are added to the 2026-12-27 edition if not already there; every other unconfirmed candidate whose discount rate / regular price / effective value, period / start / end date, target product / main conditions / plan content, or in-radius store existence is unknown becomes 掲載しない with reason 破棄 and the missing items kept in missingItems/uncheckedItems, so it is not carried to the next run (a candidate with both a listable and a discard reason is discarded, including ステーキ宮, ステーキガスト, and LINEギフト); candidates missing only venue / event date-time / opening / closing date / address would stay 未確認. Unopened headlines and failed entrances are left untouched for the next refresh. Tallies and the unconfirmed list are re-derived from the record. Running it again changes nothing.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({
listedCandidates: z.array(z.string()),
discardedCandidates: z.array(z.string()),
remainingUnconfirmed: z.array(z.string()),
addedItems: z.array(z.string()),
candidateCount: z.number().int(),
listedCount: z.number().int(),
rejectedCount: z.number().int(),
unconfirmedCount: z.number().int(),
unjudgedCount: z.number().int(),
unopenedCount: z.number().int(),
failedEntranceCount: z.number().int(),
editionItemCount: z.number().int(),
logoMissingStores: z.array(z.string()),
}),
async handler(ctx) {
const state = await loadWatchState(ctx);
const record = [...state.records]
.reverse()
.find(
(entry) => entry.dateIso === "2026-12-27" && entry.candidates.length > 0,
);
const listedCandidates: string[] = [];
const discardedCandidates: string[] = [];
const remainingUnconfirmed: string[] = [];
let changed = false;
if (record) {
for (const candidate of record.candidates) {
if (candidate.judgment !== "未確認") continue;
const missing =
candidate.missingItems.length > 0
? candidate.missingItems
: candidate.uncheckedItems;
const name = `${candidate.chain}「${candidate.title}」`;
if (
candidate.chain === "イオン" &&
candidate.title === "トップバリュ値下げ"
) {
candidate.judgment = "掲載する";
candidate.reason =
"実施未確認：圏内店舗はマックスバリュ磐田西貝塚店（存在確認 https://www.aeon.com/store/list/%E3%82%B9%E3%83%BC%E3%83%91%E3%83%BC%E3%83%9E%E3%83%BC%E3%82%B1%E3%83%83%E3%83%88/%E3%83%9E%E3%83%83%E3%82%AF%E3%82%B9%E3%83%90%E3%83%AA%E3%83%A5/%E4%B8%AD%E9%83%A8%E5%9C%B0%E6%96%B9/%E9%9D%99%E5%B2%A1%E7%9C%8C/%E3%83%9E%E3%83%83%E3%82%AF%E3%82%B9%E3%83%90%E3%83%AA%E3%83%A5%E7%A3%90%E7%94%B0%E8%A5%BF%E8%B2%9D%E5%A1%9A%E5%BA%97/ ）、調べた情報源 https://www.aeon-hokkaido.jp/corporation/news/157542/ 、確認日2026-12-27。次回更新で実施の可否を再確認する";
candidate.storeName = "マックスバリュ磐田西貝塚店";
candidate.calculation =
"通常398円→298円で25.1%off（トップバリュ タスマニアビーフカレー中辛220g）";
candidate.radiusJudgment =
"圏内店舗確認（マックスバリュ磐田西貝塚店、磐田市西貝塚横須賀道北3690）";
candidate.evidenceUrl = candidate.url;
candidate.missingItems = [];
candidate.uncheckedItems = [];
listedCandidates.push(name);
changed = true;
continue;
}
if (
candidate.chain === "マクドナルド" &&
candidate.title.includes("チキンマックナゲット15ピース")
) {
candidate.judgment = "掲載する";
candidate.reason =
"公式根拠未確認：根拠にした情報源 https://kupomiru.jp/ （クーポンまとめ、通常820円→540円で34.1%off、2026-12-28 04:59まで）、公式の根拠を調べた記録「2026-12-27 入口・公式・検索で再確認」、確認日2026-12-27。次回更新で公式の根拠を再確認する";
candidate.period = "開催中-12/28 04:59";
candidate.periodEndIso = "2026-12-28";
candidate.calculation = "通常820円→540円で34.1%off";
candidate.storeName = "マクドナルド 磐田バロー店";
candidate.radiusJudgment =
"圏内店舗確認（マクドナルド 磐田バロー店、磐田市豊島341-1）";
candidate.evidenceUrl = "https://kupomiru.jp/";
candidate.missingItems = [];
candidate.uncheckedItems = [];
listedCandidates.push(name);
changed = true;
continue;
}
const remainOnly =
missing.length > 0 &&
missing.every((item) =>
["会場", "開催日時", "開店日", "閉店日", "住所"].some((key) =>
item.includes(key),
),
);
if (remainOnly) {
remainingUnconfirmed.push(name);
continue;
}
candidate.judgment = "掲載しない";
candidate.reason = `破棄（分からなかった項目：${missing.join("、") || "確認項目未記録"}）`;
candidate.missingItems = missing;
candidate.uncheckedItems = missing;
discardedCandidates.push(name);
changed = true;
}
if (listedCandidates.length === 0 && discardedCandidates.length === 0) {
// Already applied: report the same classification from the
// reason markers, and still ensure the edition items below.
for (const candidate of record.candidates) {
const name = `${candidate.chain}「${candidate.title}」`;
if (
candidate.judgment === "掲載する" &&
(candidate.reason.startsWith("実施未確認") ||
candidate.reason.startsWith("公式根拠未確認"))
) {
listedCandidates.push(name);
} else if (
candidate.judgment === "掲載しない" &&
candidate.reason.startsWith("破棄")
) {
discardedCandidates.push(name);
} else if (
candidate.judgment === "未確認" &&
!remainingUnconfirmed.includes(name)
) {
remainingUnconfirmed.push(name);
}
}
}
const note = `2026-12-27掲載条件変更の適用：未確認59件のうち掲載${listedCandidates.length}件、破棄${discardedCandidates.length}件、未確認として残る${remainingUnconfirmed.length}件。未開見出しと失敗した入口は破棄せず次回更新で開く。`;
if (changed && !record.notes.includes("2026-12-27掲載条件変更の適用")) {
record.notes = (
record.notes ? `${record.notes}\n${note}` : note
).slice(0, 2000);
}
if (changed) {
normalizeWatchState(state);
record.carryoverCounts = computeCarryoverCounts(
comparisonRecord(state),
record,
);
await persistWatchState(ctx, state);
}
}
// Add the two newly listed items to the 2026-12-27 edition
// (deduplicated by store + title, excluded stores skipped, logo
// resolved the same way appendEditionItems does).
const addedItems: string[] = [];
let logoMissingStores: string[] = [];
const db = ctx.db<typeof schema>();
const editions = await db
.select()
.from(schema.editions)
.orderBy(desc(schema.editions.id))
.limit(1);
const edition = editions[0];
let editionItemCount = 0;
if (edition) {
const existing = await db
.select()
.from(schema.dealItems)
.where(eq(schema.dealItems.editionId, edition.id))
.orderBy(asc(schema.dealItems.sortOrder));
editionItemCount = existing.length;
if (edition.dateIso === "2026-12-27" && listedCandidates.length > 0) {
const specs = [
{
store: "マクドナルド 磐田バロー店",
title: "チキンマックナゲット15ピース34.1%off 540円",
detail: "開催中〜12/28 04:59・磐田市豊島341-1・通常820円→540円",
url: "https://kupomiru.jp/",
},
{
store: "マックスバリュ磐田西貝塚店",
title: "トップバリュ タスマニアビーフカレー25%off 298円",
detail:
"12/19〜2027/1/3・磐田市西貝塚横須賀道北3690・通常398円→298円・商品により期間が異なる",
url: "https://www.aeon-hokkaido.jp/corporation/news/157542/",
},
];
const isExcludedItem = await loadExcludedItemMatcher(ctx);
const seen = new Set(
existing.map((item) => `${item.store}\n${item.title}`),
);
const fresh = specs.filter(
(spec) =>
!isExcludedItem(spec.store) &&
!seen.has(`${spec.store}\n${spec.title}`),
);
assertSaleDealsPresent(
fresh.map((spec) => ({ category: "sale", ...spec })),
);
const watchState = await ensureStoredPatrolEntrances(ctx);
const candidatePlans = fresh.map((spec) => ({
spec,
candidates: [
logoForStore(spec.store)?.url ?? null,
recordedLogoUrl(watchState, spec.store),
].filter(
(url, index, all): url is string =>
typeof url === "string" &&
url.length > 0 &&
all.indexOf(url) === index,
),
}));
const fetchedByUrl = await fetchLogosLimited(ctx, [
...new Set(candidatePlans.flatMap((plan) => plan.candidates)),
]);
const resolved = candidatePlans.map(({ spec, candidates }) => {
for (const url of candidates) {
const fetched = fetchedByUrl.get(url);
if (fetched) return { spec, imageUrl: url, imageBlobKey: fetched.key };
}
return {
spec,
imageUrl: candidates[0] ?? null,
imageBlobKey: null as string | null,
};
});
const ordered = existing.map((item) => ({
id: item.id,
category: item.category,
isPreview: item.isPreview === 1,
}));
for (const { spec, imageUrl, imageBlobKey } of resolved) {
const [row] = await db
.insert(schema.dealItems)
.values({
editionId: edition.id,
category: "sale",
isPreview: 0,
isNew: 1,
isStoreLimited: 0,
store: spec.store,
title: spec.title,
detail: spec.detail,
url: spec.url,
imageUrl,
imageBlobKey,
imageKind: "logo",
sortOrder: Number.MAX_SAFE_INTEGER,
})
.returning();
if (!row) throw new Error("追加できませんでした");
addedItems.push(`${spec.store}「${spec.title}」`);
let insertAt = -1;
for (let i = ordered.length - 1; i >= 0; i -= 1) {
const entry = ordered[i];
if (entry && entry.category === "sale" && !entry.isPreview) {
insertAt = i + 1;
break;
}
}
if (insertAt < 0) insertAt = ordered.length;
ordered.splice(insertAt, 0, {
id: row.id,
category: "sale",
isPreview: false,
});
}
if (addedItems.length > 0) {
const statements: BatchItem<"sqlite">[] = ordered.map(
(entry, index) =>
db
.update(schema.dealItems)
.set({ sortOrder: index })
.where(eq(schema.dealItems.id, entry.id)),
);
const [first, ...rest] = statements;
if (first) await db.batch([first, ...rest]);
editionItemCount = ordered.length;
}
logoMissingStores = await recordLogoOutcomes(
ctx,
resolved.map((entry) => ({
store: entry.spec.store,
imageUrl: entry.imageUrl,
imageBlobKey: entry.imageBlobKey,
})),
"2026-12-27",
);
}
}
ctx.invalidateQueries();
return {
listedCandidates,
discardedCandidates,
remainingUnconfirmed,
addedItems,
candidateCount: record?.candidateCount ?? 0,
listedCount: record?.listedCandidateCount ?? 0,
rejectedCount: record?.rejectedCandidateCount ?? 0,
unconfirmedCount: record?.unconfirmedCandidateCount ?? 0,
unjudgedCount: record?.unjudgedCandidateCount ?? 0,
unopenedCount: record?.unopenedHeadlines.length ?? 0,
failedEntranceCount: record?.failedEntrances.length ?? 0,
editionItemCount,
logoMissingStores,
};
},
}),

getPatrolList: defineAction({
description:
"Returns only the patrol lists from the sale-watch records, grouped by the tab each entrance is checked for — sale （セール）, event （イベント）, and newStore （新店）; an entrance checked for several tabs appears in each of its groups. Each entry carries its name, entrance URL, and scope (nationwide 全国共通 or regional 地域）, plus kind (including 週替わり価格, 商業施設, 飲食チェーン公式, デリバリー, 決済連携, and 試合 entrances; a 商業施設 entrance appears in all three groups and a 試合 entrance appears in the event group), municipality, and Instagram account or hashtag for discovery-only entries. For the 巡回リスト section of the settings screen. Read-only; the morning refresh reads and saves the full records through getWatchState and saveWatchState.",
request: z.object({}),
response: z.object({
sale: z.array(
patrolEntrySchema.extend({
scope: z.enum(["nationwide", "regional"]),
}),
),
event: z.array(
patrolEntrySchema.extend({
scope: z.enum(["nationwide", "regional"]),
}),
),
newStore: z.array(
patrolEntrySchema.extend({
scope: z.enum(["nationwide", "regional"]),
}),
),
targetMunicipalities: z.array(z.string()),
}),
async handler(ctx) {
// Seed the built-in entrances first so the settings 巡回リスト shows
// the match entrance on the event side even before the next refresh.
const state = await ensureStoredPatrolEntrances(ctx);
const grouped: Record<
PatrolCategory,
Array<PatrolEntry & { scope: "nationwide" | "regional" }>
> = { sale: [], event: [], new_store: [] };
for (const scope of ["nationwide", "regional"] as const) {
for (const entry of state.patrolList[scope]) {
for (const category of patrolCategories(entry, scope)) {
grouped[category].push({ ...entry, scope });
}
}
}
return {
sale: grouped.sale,
event: grouped.event,
newStore: grouped.new_store,
targetMunicipalities: state.patrolList.targetMunicipalities,
};
},
}),

getWatchState: defineAction({
description:
"Returns the news-centered sale-watch records: the セール確認対象チェーン list (past discounts at or above the saved discountThresholdPercent lower bound (default 20%) with calculations and source links, repeat reasons, official campaign-page URLs, founding and store-opening year-months, last weekly check), sale candidates awaiting judgment, chain-check remainders, unchecked scope, previous condition (center, radius, target municipalities), the patrol lists with entrance URLs (nationwide deal sources and the regional list of 号外NET, regional media, commercial facilities, Instagram accounts, and hashtags), the official logo recorded per store name (storeLogos, same operator's different store names recorded separately) and stores whose logo is unconfirmed (logoUnconfirmed), candidates still unconfirmed (unconfirmedCandidates, checked first next run), and per-refresh records (opened entrance URLs, checked time, every candidate extracted from the patrol entrances before filtering with its judgment 掲載する/掲載しない/未確認/未判定, per-entrance candidate vs extracted counts, candidate tallies, keywords with returned and checked counts, unchecked entrances, sources, rejected items with reasons, stores whose logo could not be confirmed). The morning refresh reads carryover first (view carryover with kind unconfirmed/unjudged/unopened/failedEntrances and limit 20, paging offset by 20 until fewer than 20 return and checking total; re-read a kind from the start when recordVersion changes; entrances lists each entrance name, list URL, host, checkWeekdays, and checkRule, and comparisonEditionDate is the comparison edition date — the newest edition saved with a date before the latest edition\u0027s date, never the latest edition itself, so a same-day rerun still compares against the previous day; the unopened total counts merged duplicates), reads the full records, and saves them back with saveWatchState. To read only the latest candidate breakdown, pass view candidateBreakdown with judgment 掲載しない, 未確認, or 未判定 (omit judgment for all candidates) and page with offset and limit (default 8 per page, nextOffset gives the following page): candidateBreakdown then carries the tallies counted from the breakdown itself (candidateCount = listedCount + rejectedCount + unconfirmedCount + unjudgedCount, total is the filtered count) and one page of candidates with chain, title, target, condition, period, entrances, article URL, judgment, reason, unchecked items, sources tried, and first-recorded date, while state is null so the response stays readable.",
request: z.object({
view: z
.enum(["full", "candidateBreakdown", "carryover"])
.default("full"),
kind: z
.enum(["unconfirmed", "unjudged", "unopened", "failedEntrances"])
.default("unconfirmed"),
judgment: z
.enum(["掲載する", "掲載しない", "未確認", "未判定"])
.optional(),
offset: z.number().int().min(0).max(100000).default(0),
limit: z.number().int().min(1).max(20).default(8),
}),
response: z.object({
candidateBreakdown: candidateBreakdownSchema,
carryover: z
.object({
items: z.array(
z.union([
candidateSchema,
unopenedHeadlineSchema,
failedEntranceSchema,
]),
),
total: z.number().int(),
recordVersion: z.number().int(),
entrances: z.array(
z.object({
name: z.string(),
url: z.string(),
host: z.string(),
checkWeekdays: z.array(
z.enum(["月", "火", "水", "木", "金", "土", "日"]),
),
checkRule: z.string(),
}),
),
comparisonEditionDate: z.string(),
})
.nullable(),
state: watchStateSchema.nullable(),
}),
async handler(ctx, args) {
const state = await loadWatchState(ctx);
let carryover = null;
if (args.view === "carryover") {
const latest = latestRecord(state);
const allItems =
args.kind === "unconfirmed"
? latest && latest.candidates.length > 0
? carryoverCandidates(latest, "未確認")
: state.unconfirmedCandidates
: args.kind === "unjudged"
? latest && latest.candidates.length > 0
? carryoverCandidates(latest, "未判定")
: state.unjudgedCandidates
: args.kind === "unopened"
? (latest?.unopenedHeadlines ?? [])
: (latest?.failedEntrances ?? []);
carryover = {
items: allItems.slice(args.offset, args.offset + args.limit),
// Unopened total counts merged duplicates (each entry's count).
total:
args.kind === "unopened"
? unopenedTotal(latest?.unopenedHeadlines ?? [])
: allItems.length,
recordVersion: state.recordVersion,
entrances: carryoverEntrances(state),
// Comparison edition: the newest edition saved with a date
// before the latest edition's date, read from the records
// (the editions table keeps only the latest edition). Never
// the latest edition itself, so a same-day rerun still
// compares against the previous day.
comparisonEditionDate: comparisonRecord(state)?.dateIso ?? "",
};
}
return {
candidateBreakdown: buildCandidateBreakdown(
state,
args.view === "carryover"
? { offset: 0, limit: 1 }
: args,
),
carryover,
state: args.view === "full" ? state : null,
};
},
}),

saveWatchState: defineAction({
description:
"Saves the whole news-centered sale-watch record set (watch chains, sale candidates, unconfirmed candidates, chain-check remainders, unchecked scope, previous condition with target municipalities, nationwide and regional patrol lists with entrance URLs, official logos recorded per store name, stores whose logo is unconfirmed, refresh records with every extracted candidate and its judgment), replacing the previous set. The morning refresh saves this before replaceEdition on every run, including runs stopped by a search rate limit, and only calls replaceEdition once the response saved is true. A save is rejected (saved false, mismatchType and mismatches naming the entrances, candidates, and counts that do not agree) when an entrance headline count differs from opened + unopened + reason-recorded counts, the unopened count differs from the unopened list, an unconfirmed candidate lacks missing items, an investigated record, or a checked date, an unjudged candidate lacks the next source kind, or a previous unconfirmed/unjudged candidate, unopened headline, or failed entrance appears in none of judgment, cleanup, the unopened list, the failed record, a success record, or an abolished/moved record; after the same entrance/candidate and mismatch kind is rejected twice, the record may be saved with complete false and the rejected content in incompleteReasons, and it is then never recorded complete. incompleteReasons also names what is missing (required entrance kinds 週替わり価格・商業施設・飲食チェーン公式・デリバリー・決済連携・試合 not opened, listed match candidates missing date/start time/competition/matchup/venue/address/distance/spectating evidence/entrance/checked time, entrances neither checked nor recorded unchecked with a reason, commercial-facility detail pages not opened (shop-news / notices lists record headlineCount and openedDetailCount per entrance with every opened detail URL, unopened headlines recorded unconfirmed), recurring candidates without the rule and next period computed from it or listed while starting more than 7 days away, multi-round candidates without roundTotal / roundRecordedCount or listed while starting more than 14 days away, target-store confirmation without the source name and URL in targetStoreCheck, unconfirmed target-store candidates without tried sources with URLs, candidates without judgment evidence, previous unconfirmed candidates not re-judged, unconfirmed candidates without that day's investigated record; an entrance candidate/extracted count difference recorded unconfirmed in the entrance note still saves). Previous-vs-current resolved/remaining/new counts for unconfirmed, unjudged, and failed entrances and resolved (opened or counted without opening)/remaining/new/disappeared for unopened headlines are computed into the record carryoverCounts against the comparison record (an unconfirmed candidate moving to unjudged counts as remaining; a headline that left the list page is disappeared, not resolved, unless its entrance headline count fell below half of the previous count, when it counts as remaining; previous count = resolved + remaining + disappeared). A save is also rejected when the declared candidate tallies disagree with the counts from the saved candidate judgments, or when per-entrance record items (headlineCount, openedDetailCount, unopenedCount, previousUnopenedOpenedCount, newHeadlineOpenedCount) or per-candidate chain/radius/hidden judgments (fixed wording, with the reason kind and content when 分からない) are missing, naming the entrance, candidate, and items; after one fix attempt the same gap may be saved incomplete with the missing items in incompleteReasons and missingItemNames, and the edition still saves. The opening ratio (openingRatio 2対1/1対1) and allocation (allocationShare 通常/60%側) are carried in the state and each record, defaulting to 2対1 and 通常 on the first recorded run. The latest record's checkedAt is stamped by the server with the save time (Asia/Tokyo) when a changed record for today is saved, so the candidate breakdown shows that run's time. Saved patrol entrances and records are merged, not erased, by a partial or stale save (entrances only leave through the monthly review or a regional rebuild, signalled by a newer lastMonthlyReviewDateIso / regionalBuiltAt or changed target municipalities). Logo records (storeLogos and logoUnconfirmed) merge by store name with the saved ones, and a store recorded in storeLogos is removed from logoUnconfirmed. Unconfirmed and unjudged candidates are derived from the latest record's 未確認 and 未判定 candidates (previous ones must reappear in that record's candidates; ones judged 掲載する/掲載しない leave the lists, and duplicates merge), candidate tallies are recounted from the candidate list so they always match the breakdown, an emptied records set does not erase the saved breakdown, and the response returns the tallies for checking.",
request: z.object({ state: watchStateSchema }),
response: z.object({
watchChains: z.number().int(),
saleCandidates: z.number().int(),
candidateCount: z.number().int(),
listedCandidateCount: z.number().int(),
rejectedCandidateCount: z.number().int(),
unconfirmedCandidateCount: z.number().int(),
unjudgedCandidateCount: z.number().int(),
recordDateIso: z.string(),
recordCheckedAt: z.string(),
saved: z.boolean(),
complete: z.boolean(),
mismatchType: mismatchSchema.shape.mismatchType.nullable(),
mismatches: z.array(mismatchSchema),
missingEntranceKinds: z.array(z.string()),
unaccountedEntrances: z.array(z.string()),
incompleteReasons: z.array(z.string()),
}),
async handler(ctx, args) {
const state = args.state;
const existing = await loadWatchState(ctx);
const settings = await loadSettings(ctx);
// Declared candidate tallies of the incoming latest record,
// captured before normalizeWatchState recounts them from the
// candidates: a declared count that disagrees with the saved
// candidate judgments rejects the save (2026-12-28).
const declaredRecord = latestRecord(state);
const declaredTallies = declaredRecord
? {
dateIso: declaredRecord.dateIso,
candidateCount: declaredRecord.candidateCount,
listedCandidateCount: declaredRecord.listedCandidateCount,
rejectedCandidateCount: declaredRecord.rejectedCandidateCount,
unconfirmedCandidateCount: declaredRecord.unconfirmedCandidateCount,
unjudgedCandidateCount: declaredRecord.unjudgedCandidateCount,
counted: (() => {
const saved = dedupeCandidates(declaredRecord.candidates);
return {
candidateCount: saved.length,
listedCandidateCount: saved.filter(
(candidate) => candidate.judgment === "掲載する",
).length,
rejectedCandidateCount: saved.filter(
(candidate) => candidate.judgment === "掲載しない",
).length,
unconfirmedCandidateCount: saved.filter(
(candidate) => candidate.judgment === "未確認",
).length,
unjudgedCandidateCount: saved.filter(
(candidate) => candidate.judgment === "未判定",
).length,
};
})(),
}
: null;
// Opening ratio / allocation / migration state survive a partial
// save like the other record sets; the switch history merges.
if (!state.openingRatio && existing.openingRatio) {
state.openingRatio = existing.openingRatio;
}
if (!state.allocationShare && existing.allocationShare) {
state.allocationShare = existing.allocationShare;
}
{
const historyByKey = new Map(
existing.openingRatioHistory.map((entry) => [
JSON.stringify(entry),
entry,
]),
);
for (const entry of state.openingRatioHistory) {
historyByKey.set(JSON.stringify(entry), entry);
}
state.openingRatioHistory = [...historyByKey.values()].slice(-200);
}
if (!state.migrationDone && existing.migrationDone) {
state.migrationDone = existing.migrationDone;
state.migrationIncomplete = existing.migrationIncomplete;
}
// The seed version only moves forward: an old saved state must not
// resurrect entrances the monthly review or a rebuild removed.
state.patrolSeedVersion = Math.max(
state.patrolSeedVersion,
existing.patrolSeedVersion,
);
ensureInitialPatrolEntrances(state, settings);
// Patrol entrances merge instead of replacing: a partial or stale
// save must not drop recorded entrances (that is how required
// entrances silently disappeared). Entrances leave only through
// the monthly review (newer lastMonthlyReviewDateIso) or a regional
// rebuild (changed target municipalities or a newer
// regionalBuiltAt), which the incoming list then defines.
const monthlyReview =
state.patrolList.lastMonthlyReviewDateIso >
existing.patrolList.lastMonthlyReviewDateIso;
const regionalRebuild =
monthlyReview ||
state.patrolList.regionalBuiltAt > existing.patrolList.regionalBuiltAt ||
(state.patrolList.targetMunicipalities.length > 0 &&
JSON.stringify([...state.patrolList.targetMunicipalities].sort()) !==
JSON.stringify([...existing.patrolList.targetMunicipalities].sort()));
if (!monthlyReview) {
state.patrolList.nationwide = mergePatrolEntrances(
state.patrolList.nationwide,
existing.patrolList.nationwide,
);
}
if (!regionalRebuild) {
state.patrolList.regional = mergePatrolEntrances(
state.patrolList.regional,
existing.patrolList.regional,
);
}
if (
state.patrolList.targetMunicipalities.length === 0 &&
existing.patrolList.targetMunicipalities.length > 0
) {
state.patrolList.targetMunicipalities =
existing.patrolList.targetMunicipalities;
}
// Other record sets also survive a partial save: an emptied field
// keeps the saved one instead of erasing it.
if (!state.condition && existing.condition) {
state.condition = existing.condition;
}
for (const key of [
"previousCandidateChainNames",
"judgedGenres",
"watchChains",
"saleCandidates",
"weeklyRemaining",
"monthlyRemaining",
"listBuildRemaining",
] as const) {
if (state[key].length === 0 && existing[key].length > 0) {
(state as Record<string, unknown>)[key] = existing[key];
}
}
if (!state.uncheckedScope && existing.uncheckedScope) {
state.uncheckedScope = existing.uncheckedScope;
}
if (!state.lastWeeklyDateIso && existing.lastWeeklyDateIso) {
state.lastWeeklyDateIso = existing.lastWeeklyDateIso;
}
if (!state.lastMonthlyDateIso && existing.lastMonthlyDateIso) {
state.lastMonthlyDateIso = existing.lastMonthlyDateIso;
}
// Logo records merge by store name instead of replacing: an omitted
// or emptied set must not erase saved records, while a store whose
// logo has been confirmed leaves logoUnconfirmed for good (so the
// last unconfirmed store can be cleared by recording its logo).
const logoByStore = new Map(
existing.storeLogos.map((entry) => [entry.store, entry]),
);
for (const entry of state.storeLogos) logoByStore.set(entry.store, entry);
state.storeLogos = [...logoByStore.values()];
const unconfirmedByStore = new Map(
existing.logoUnconfirmed.map((entry) => [entry.store, entry]),
);
for (const entry of state.logoUnconfirmed) {
unconfirmedByStore.set(entry.store, entry);
}
// A confirmed logo clears the unconfirmed record even when one side
// names the chain and the other the branch (「ステーキのあさくま」
// recorded, 「ステーキのあさくま 磐田店」 unconfirmed).
for (const [store, unconfirmed] of [...unconfirmedByStore]) {
// A ロゴ取得失敗 record stays even though storeLogos holds a
// URL: that URL failed to fetch, so the logo is unconfirmed
// until a fetched image replaces it.
if (unconfirmed.note.startsWith("ロゴ取得失敗")) continue;
if (
[...logoByStore.keys()].some((recorded) =>
logoRecordMatches(recorded, store),
)
) {
unconfirmedByStore.delete(store);
}
}
state.logoUnconfirmed = [...unconfirmedByStore.values()];
// Records hold the candidate breakdown: merge by record signature
// (date + candidates + entrance counts, ignoring checkedAt and
// tallies) so an emptied, partial, or stale set cannot erase the
// last run's breakdown or the previous unconfirmed candidates, and
// a corrected same-day record replaces its earlier attempt.
const recordSignature = (record: WatchRecord) =>
JSON.stringify({
dateIso: record.dateIso,
candidates: record.candidates,
entranceCandidateCounts: record.entranceCandidateCounts,
openedUrls: record.openedUrls,
uncheckedEntrances: record.uncheckedEntrances,
unopenedHeadlines: record.unopenedHeadlines,
cleanedHeadlines: record.cleanedHeadlines,
failedEntrances: record.failedEntrances,
entranceOutcomes: record.entranceOutcomes,
complete: record.complete,
incompleteReasons: record.incompleteReasons,
});
const mergedRecords = [...existing.records];
for (const record of state.records) {
const index = mergedRecords.findIndex(
(entry) => recordSignature(entry) === recordSignature(record),
);
if (index >= 0) {
mergedRecords[index] = record;
} else {
mergedRecords.push(record);
}
}
state.records = mergedRecords.slice(-120);
// Unconfirmed candidates are derived from the latest record's 未確認
// candidates in normalizeWatchState, so the unconfirmed list, the
// breakdown, and the tallies always agree and judged or duplicate
// entries cannot pile up across runs. Only when no record carries
// candidates (a stopped run) are the saved and incoming lists merged
// and deduped instead, so nothing awaiting confirmation is lost.
const latestWithCandidates = [...state.records]
.reverse()
.find((record) => record.candidates.length > 0);
if (!latestWithCandidates) {
state.unconfirmedCandidates = [
...existing.unconfirmedCandidates,
...state.unconfirmedCandidates,
];
state.unjudgedCandidates = [
...existing.unjudgedCandidates,
...state.unjudgedCandidates,
];
}
normalizeWatchState(state);
// Stamp the latest record with this run's save time when it is a
// changed record for today, so the candidate breakdown's checkedAt
// is that run's execution time. Re-saving an unchanged old record
// does not freshen it.
const today = todayIsoJst();
const latest = latestRecord(state);
const existingLatest = latestRecord(existing);
if (
latest &&
latest.dateIso === today &&
(!existingLatest ||
recordSignature(latest) !== recordSignature(existingLatest))
) {
latest.checkedAt = nowJstIso();
}
// Merged logo lists stay within their schema caps so the stored
// state always parses back whole.
state.storeLogos = state.storeLogos.slice(-1000);
state.logoUnconfirmed = state.logoUnconfirmed.slice(-500);
// Rejection history is server-managed: a stale incoming copy must
// not erase how many times a mismatch was already rejected.
state.saveRejections = existing.saveRejections;
const isNewRecord =
latest !== undefined &&
(!existingLatest ||
latest.dateIso > existingLatest.dateIso ||
(latest.dateIso === existingLatest.dateIso &&
recordSignature(latest) !== recordSignature(existingLatest)));
// Previous records for reconciliation: the latest earlier-date
// record (the comparison baseline, retained until the next edition
// is saved) plus a same-day earlier attempt, whose carryover the
// rerun inherits.
const previousRecords: WatchRecord[] = [];
if (latest) {
let earlier: WatchRecord | undefined;
for (const record of existing.records) {
if (record.dateIso < latest.dateIso) {
if (!earlier || record.dateIso >= earlier.dateIso) earlier = record;
}
}
if (earlier) previousRecords.push(earlier);
if (
existingLatest &&
existingLatest.dateIso === latest.dateIso &&
recordSignature(existingLatest) !== recordSignature(latest)
) {
previousRecords.push(existingLatest);
}
}
const validation =
isNewRecord && latest
? validateRecordMismatches(previousRecords, latest)
: { mismatches: [] as Mismatch[], missingItemNames: [] as string[] };
const mismatches = [...validation.mismatches];
if (
isNewRecord &&
latest &&
declaredTallies &&
declaredTallies.dateIso === latest.dateIso &&
declaredTallies.counted.candidateCount > 0 &&
(declaredTallies.candidateCount !==
declaredTallies.counted.candidateCount ||
declaredTallies.listedCandidateCount !==
declaredTallies.counted.listedCandidateCount ||
declaredTallies.rejectedCandidateCount !==
declaredTallies.counted.rejectedCandidateCount ||
declaredTallies.unconfirmedCandidateCount !==
declaredTallies.counted.unconfirmedCandidateCount ||
declaredTallies.unjudgedCandidateCount !==
declaredTallies.counted.unjudgedCandidateCount)
) {
validation.missingItemNames.push("candidateTallies");
mismatches.push({
mismatchType: "候補内訳の件数の不一致",
entranceName: "",
candidateLabel: "",
detail: `申告した候補内訳の件数（候補${declaredTallies.candidateCount}・掲載${declaredTallies.listedCandidateCount}・掲載しない${declaredTallies.rejectedCandidateCount}・未確認${declaredTallies.unconfirmedCandidateCount}・未判定${declaredTallies.unjudgedCandidateCount}）が、保存された候補記録の判定から数えた件数（候補${declaredTallies.counted.candidateCount}・掲載${declaredTallies.counted.listedCandidateCount}・掲載しない${declaredTallies.counted.rejectedCandidateCount}・未確認${declaredTallies.counted.unconfirmedCandidateCount}・未判定${declaredTallies.counted.unjudgedCandidateCount}）と合いません。`,
});
}
if (latest && isNewRecord) {
latest.missingItemNames = [...new Set(validation.missingItemNames)];
// The run's opening ratio and allocation: recorded values win,
// otherwise the saved state, otherwise the first-run defaults
// (2対1 and the normal allocation). The state then carries the
// values the next run reads.
if (!latest.openingRatio) {
latest.openingRatio = state.openingRatio || "2対1";
}
if (!latest.allocationShare) {
latest.allocationShare = state.allocationShare || "通常";
}
state.openingRatio = latest.openingRatio;
state.allocationShare = latest.allocationShare;
// A migration remainder headline that no longer appears in a
// later day's unopened list is counted disappeared and its
// incomplete-migration entry is removed.
if (
existingLatest &&
latest.dateIso > existingLatest.dateIso &&
state.migrationIncomplete.length > 0
) {
state.migrationIncomplete = state.migrationIncomplete.filter(
(entry) =>
latest.unopenedHeadlines.some(
(headline) =>
headline.entranceName === entry.entranceName &&
headline.headline === entry.headline,
),
);
}
}
const rejectionKey = (entry: {
mismatchType: string;
entranceName: string;
candidateLabel: string;
}) =>
[entry.mismatchType, entry.entranceName, entry.candidateLabel].join(
"\u0000",
);
const incompleteSaveAllowed =
mismatches.length > 0 &&
latest !== undefined &&
latest.complete === false &&
latest.incompleteReasons.length > 0 &&
mismatches.every((mismatch) =>
existing.saveRejections.some(
(entry) =>
rejectionKey(entry) === rejectionKey(mismatch) &&
entry.count >= 2,
),
);
if (mismatches.length > 0 && !incompleteSaveAllowed) {
// Reject the save and return what does not agree; only the
// rejection count is recorded, so the same mismatch rejected
// twice can then be saved incomplete.
const rejections = [...existing.saveRejections];
for (const mismatch of mismatches) {
const index = rejections.findIndex(
(entry) => rejectionKey(entry) === rejectionKey(mismatch),
);
const current = index >= 0 ? rejections[index] : undefined;
if (current) {
rejections[index] = {
...current,
dateIso: latest?.dateIso ?? today,
count: current.count + 1,
};
} else {
rejections.push({
dateIso: latest?.dateIso ?? today,
mismatchType: mismatch.mismatchType,
entranceName: mismatch.entranceName,
candidateLabel: mismatch.candidateLabel,
count: 1,
});
}
}
existing.saveRejections = rejections.slice(-500);
existing.recordVersion += 1;
await persistWatchState(ctx, existing);
ctx.invalidateQueries();
const existingBreakdown = buildCandidateBreakdown(existing, {
offset: 0,
limit: 1,
});
return {
watchChains: existing.watchChains.length,
saleCandidates: existing.saleCandidates.length,
candidateCount: existingBreakdown.candidateCount,
listedCandidateCount: existingBreakdown.listedCount,
rejectedCandidateCount: existingBreakdown.rejectedCount,
unconfirmedCandidateCount: existingBreakdown.unconfirmedCount,
unjudgedCandidateCount: existingBreakdown.unjudgedCount,
recordDateIso: latest?.dateIso ?? "",
recordCheckedAt: latest?.checkedAt ?? "",
saved: false,
complete: false,
mismatchType: mismatches[0]?.mismatchType ?? null,
mismatches,
missingEntranceKinds: [],
unaccountedEntrances: [],
incompleteReasons: mismatches.map((mismatch) => mismatch.detail),
};
}
if (latest) {
latest.carryoverCounts = computeCarryoverCounts(
comparisonRecord(state),
latest,
);
if (mismatches.length > 0) {
// Incomplete save after two rejections: never recorded complete,
// and the rejected content stays in incompleteReasons.
latest.complete = false;
latest.rejectedMismatches = mismatches;
latest.incompleteReasons = [
...new Set([
...latest.incompleteReasons,
...mismatches.map((mismatch) => mismatch.detail),
]),
];
}
}
// Completeness is judged against the unconfirmed candidates that
// were awaiting confirmation before this save (or, on a same-day
// correction, the record before the latest one).
const previous = previousRecord(state);
const check = checkCandidateRecord(
state,
today,
dedupeCandidatesLoose([
...(latest &&
existingLatest &&
recordSignature(latest) !== recordSignature(existingLatest)
? existing.unconfirmedCandidates
: []),
...(previous?.candidates.filter(
(candidate) => candidate.judgment === "未確認",
) ?? []),
]),
);
const complete =
check.complete && mismatches.length === 0 && latest?.complete !== false;
if (latest && isNewRecord) {
latest.complete = complete;
// Stored incompleteReasons holds only the incomplete-save reason
// (the rejected content); other completeness gaps are returned in
// the response but do not inflate the stored count.
if (complete) latest.incompleteReasons = [];
}
state.recordVersion = existing.recordVersion + 1;
await persistWatchState(ctx, state);
ctx.invalidateQueries();
const breakdown = buildCandidateBreakdown(state, { offset: 0, limit: 1 });
await appendRefreshLogSafe(
ctx,
"判定保存成功",
complete
? null
: [
...new Set([
...(latest?.incompleteReasons ?? []),
...check.incompleteReasons,
]),
].join("／"),
);
return {
watchChains: state.watchChains.length,
saleCandidates: state.saleCandidates.length,
candidateCount: breakdown.candidateCount,
listedCandidateCount: breakdown.listedCount,
rejectedCandidateCount: breakdown.rejectedCount,
unconfirmedCandidateCount: breakdown.unconfirmedCount,
unjudgedCandidateCount: breakdown.unjudgedCount,
recordDateIso: check.recordDateIso,
recordCheckedAt: check.recordCheckedAt,
saved: true,
complete,
mismatchType: mismatches[0]?.mismatchType ?? null,
mismatches,
missingEntranceKinds: check.missingEntranceKinds,
unaccountedEntrances: check.unaccountedEntrances,
incompleteReasons: [
...new Set([
...(latest?.incompleteReasons ?? []),
...check.incompleteReasons,
]),
],
};
},
}),

migrateUnopenedHeadlines: defineAction({
description:
"One-time migration of the unopened headlines and failed entrances recorded before the 2026-12-28 record-format change into the new record: applies detail URLs re-fetched once from each entrance's list page (matched by entrance name, headline text, and headline date), fills list URL, first-recorded and last-confirmed dates, merges headlines sharing one identity with their count recorded, keeps the failed entrances as recorded, and stores any headline whose detail URL could not be re-fetched in migrationIncomplete (entrance, headline, count, reason) with migrationDone true, so the next run opens that entrance and reconciles it. Returns the unopened and failed-entrance counts before and after, how many detail URLs were recovered, and the incomplete remainder, so the counts can be checked to agree or the difference to be recorded incomplete. Safe to run again with the same arguments; listing data, settings, and the edition are not changed.",
request: z.object({
updates: z
.array(
z.object({
entranceName: z.string().trim().min(1).max(500),
headline: z.string().trim().min(1).max(500),
headlineDate: z.string().trim().max(50).default(""),
detailUrl: z.string().trim().min(1).max(2000),
listUrl: z.string().trim().max(2000).default(""),
}),
)
.max(500)
.default([]),
incomplete: z
.array(
z.object({
entranceName: z.string().trim().min(1).max(500),
headline: z.string().trim().min(1).max(500),
count: z.number().int().min(1).max(100000).default(1),
reason: z.string().trim().min(1).max(1000),
}),
)
.max(500)
.default([]),
}),
response: z.object({
beforeUnopenedCount: z.number().int(),
afterUnopenedCount: z.number().int(),
beforeFailedEntranceCount: z.number().int(),
afterFailedEntranceCount: z.number().int(),
recoveredDetailUrlCount: z.number().int(),
migrationDone: z.boolean(),
migrationIncomplete: z.array(
z.object({
entranceName: z.string(),
headline: z.string(),
count: z.number().int(),
reason: z.string(),
}),
),
}),
async handler(ctx, args) {
const state = await loadWatchState(ctx);
const latest = latestRecord(state);
const today = todayIsoJst();
const beforeUnopenedCount = unopenedTotal(
latest?.unopenedHeadlines ?? [],
);
const beforeFailedEntranceCount = latest?.failedEntrances.length ?? 0;
let recovered = 0;
if (latest) {
const migrated: typeof latest.unopenedHeadlines = [];
for (const headline of latest.unopenedHeadlines) {
if (!headline.firstRecordedDateIso) {
headline.firstRecordedDateIso = latest.dateIso;
}
const updates = args.updates.filter(
(entry) =>
entry.entranceName === headline.entranceName &&
entry.headline === headline.headline &&
normalizeHeadlineDate(entry.headlineDate, latest.dateIso) ===
headline.headlineDate,
);
if (updates.length === 0) {
if (!headline.detailUrl && !headline.detailUrlUnknownReason) {
headline.detailUrlUnknownReason =
"詳細URLを取り直せなかった（不完全な移行として記録）";
}
migrated.push(headline);
continue;
}
// Headlines merged under one identity while their detail URLs
// were unknown split back apart when distinct detail URLs are
// recovered for each of them.
const distinctUrls = [...new Set(updates.map((u) => u.detailUrl))];
if (distinctUrls.length > 1 && headline.count >= distinctUrls.length) {
let left = headline.count;
for (const update of updates) {
if (left <= 0) break;
if (!headline.detailUrl) recovered += 1;
migrated.push({
...headline,
detailUrl: update.detailUrl,
detailUrlUnknownReason: "",
listUrl: update.listUrl || headline.listUrl,
lastConfirmedDateIso: today,
count: 1,
});
left -= 1;
}
if (left > 0) {
migrated.push({ ...headline, count: left });
}
continue;
}
const update = updates[0];
if (update) {
if (!headline.detailUrl) recovered += headline.count;
headline.detailUrl = update.detailUrl;
headline.detailUrlUnknownReason = "";
if (update.listUrl) headline.listUrl = update.listUrl;
headline.lastConfirmedDateIso = today;
}
migrated.push(headline);
}
latest.unopenedHeadlines = migrated;
// Re-normalize so recovered detail URLs merge identities and
// counts are recorded under the new identity.
normalizeWatchState(state);
}
const incompleteByKey = new Map<string, (typeof args.incomplete)[number]>();
for (const entry of args.incomplete) {
incompleteByKey.set(
`${entry.entranceName}\u0000${entry.headline}`,
entry,
);
}
// Any unopened headline still without a detail URL and not
// named in the incomplete list is recorded incomplete too, so
// no difference is silently dropped.
for (const headline of latest?.unopenedHeadlines ?? []) {
if (headline.detailUrl) continue;
const key = `${headline.entranceName}\u0000${headline.headline}`;
if (!incompleteByKey.has(key)) {
incompleteByKey.set(key, {
entranceName: headline.entranceName,
headline: headline.headline,
count: headline.count,
reason:
headline.detailUrlUnknownReason ||
"詳細URLを取り直せなかった",
});
}
}
state.migrationIncomplete = [...incompleteByKey.values()];
state.migrationDone = true;
state.recordVersion += 1;
await persistWatchState(ctx, state);
ctx.invalidateQueries();
const after = latestRecord(state);
return {
beforeUnopenedCount,
afterUnopenedCount: unopenedTotal(after?.unopenedHeadlines ?? []),
beforeFailedEntranceCount,
afterFailedEntranceCount: after?.failedEntrances.length ?? 0,
recoveredDetailUrlCount: recovered,
migrationDone: state.migrationDone,
migrationIncomplete: state.migrationIncomplete,
};
},
}),

ensurePatrolEntrances: defineAction({
description:
"Records the built-in patrol entrances into the stored patrolList once per seed version, with kind and official URL, so a replica starting from an empty list gets the same entrances the first refresh would create: nationwide クーポンまとめ / グルメニュース / チラシ集約 sources, 週替わり価格 (Uniqlo and GU limited-price pages), 飲食チェーン公式 (Skylark, Domino's Pizza, Pizza-La, Coco's official campaign pages), デリバリー (Demae-can and Uber Eats official campaign pages), 決済連携 (PayPay, d払い, and au PAY official campaign pages), and, seeded when the center is in or near Iwata, 商業施設 (Lalaport Iwata shop news / events / openings, Apita Iwata and Piago Kamiokada notices, Aeon Town Iwata notices), regional new-store/event entrances (号外NET, フクロイワタリ, 食べログ new openings, 開店閉店マップ, 全国開店図鑑, municipality and tourism event pages, マルシェ organizers and Instagram topic search for discovery only), and the 試合 match entrance (Jubilo Iwata official site). Entrances whose official URL is not yet confirmed seed with an empty URL and are recorded unconfirmed until the first patrol confirms them; elsewhere the first refresh creates the regional, commercial-facility, and match entrances for its target municipalities. Existing entrances are kept and merged by name or URL; once seeded, entrances removed by the monthly review or a regional rebuild are not resurrected, and a place change still rebuilds the regional list under the existing rule. Returns the recorded required entrances. Safe to run again.",
request: z.object({}),
response: z.object({
patrolSeedVersion: z.number().int(),
nationwideCount: z.number().int(),
regionalCount: z.number().int(),
requiredEntrances: z.array(
z.object({
name: z.string(),
kind: z.string(),
url: z.string(),
scope: z.enum(["nationwide", "regional"]),
}),
),
}),
async handler(ctx) {
const state = await ensureStoredPatrolEntrances(ctx);
ctx.invalidateQueries();
const requiredEntrances = (
["nationwide", "regional"] as const
).flatMap((scope) =>
state.patrolList[scope]
.filter((entry) =>
REQUIRED_PATROL_KINDS.some((kind) => entry.kind.includes(kind)),
)
.map((entry) => ({
name: entry.name,
kind: entry.kind,
url: entry.url,
scope,
})),
);
return {
patrolSeedVersion: state.patrolSeedVersion,
nationwideCount: state.patrolList.nationwide.length,
regionalCount: state.patrolList.regional.length,
requiredEntrances,
};
},
}),

refreshDeals: defineAction({
description:
"Starts the 6am refresh (does nothing before the tutorial is done): an agent first opens the first page of each nationwide patrol entrance (coupon and プライチ roundups, gourmet news, payment campaign pages, flyer aggregators for the target municipalities) and searches the fixed words including 特別価格, 円引き, and お得, then searches by municipality, for chain sales whose effective discount rate is at or above the saved discountThresholdPercent lower bound (default 20%); every candidate on a patrol entrance's first page (plans mentioning 割引/半額/%OFF/プライチ/還元/無料/特別価格/特価/値下げ/お得/円引き/増量/ポイント倍/セール/祭り/キャンペーン, even without a rate or regular price) is recorded before filtering, per-entrance candidate counts are reconciled, and each candidate is judged 掲載する/掲載しない/未確認/未判定 (unconfirmed only after the sources for its missing items were investigated, unjudged only while they are not, with the next source kind recorded); it checks each implementing store is within the saved radius (delivery by delivery area, payment coupons by usable stores in radius), and places items in the sale/event/new-store tabs; recorded entrances of the kinds 週替わり価格, 商業施設, 飲食チェーン公式, デリバリー, and 決済連携 are also opened every morning (existing entrances kept, new ones added from target municipalities, facilities in radius, the chain watch list, and payment/delivery official campaign pages; commercial-facility new-store, relocation, renewal, and closure notices are recorded as candidates every morning, with undated ones kept unconfirmed until they leave the entrance); new stores, closures (shown as 閉店 in the new-store tab), and events are also checked once a week on Mondays through the regional patrol list (号外NET, regional media, 食べログ new openings, 開店閉店マップ, 全国開店図鑑, commercial facilities, municipality and tourism event pages, and Instagram topic search without an account connection — municipality name plus イベント/マルシェ/新店/オープン/閉店 and regional hashtags, last 7 days, discovery only, with posts the search does not return recorded as unconfirmed); events cover chain stores and commercial facilities themselves plus local markets such as マルシェ and 軽トラ市 and matches （試合）: a match the general public can watch at the venue, with date, start time, and venue address confirmed within the radius, is listed from one month before the match until the match day and removed the next day (practice, closed, stream-only, and unknown-venue matches are not listed; postponements, cancellations, and venue changes are fixed or removed in the run that confirms them). Match entrances (stadiums, arenas, gymnasiums in radius, their home teams, sports federations, municipality/tourism official schedules; near Iwata the Jubilo Iwata official site) are recorded in the regional patrol list by name and URL, opened every Monday to extract matches within one month, while each morning only checks listed matches for postponement/cancellation/venue change and newly announced matches within 7 days; every match candidate records date, start time, competition, matchup, venue name, address, distance, evidence link, spectating evidence, entrance name, checked time, and judgment (reason or unconfirmed items), the same match merges on date + start time + competition + matchup + venue with doubleheaders kept separate, hidden matches are never re-listed, and unconfirmed ones are checked first next run. Events are otherwise listed only when the date and venue address are confirmed within the radius, sourced from the organizer's official page, municipality/tourism pages, or regional media (never an Instagram post), with a periodic market whose next date is two or more months away recorded but not listed until the Monday check near its date. When the patrol list is empty or a required kind is missing (nationwide coupon/gourmet/payment/flyer sources, 週替わり価格, 商業施設, 飲食チェーン公式, デリバリー, 決済連携, regional new-store/event entrances, 試合 match entrances), the first refresh creates the list first — entrance name, URL, kind, categories, and nationwide/regional scope saved, URL-unconfirmed entrances recorded unconfirmed and checked first next run, updating only from municipality searches and created entrances until creation finishes, never using stale regional entrances; a place/radius change rebuilds it the same way (match entrances added/removed by radius by the next Monday check, regional list rebuilt when the target municipalities change, monthly review also checking match entrance URLs, home grounds, and venue changes). When the combination of target municipalities overlapping the radius circle changes, the regional list is rebuilt by the next Monday check; until then only the nationwide patrol and municipality searches run. The patrol lists are reviewed on the first Monday of each month. No store list is built. The required entrances are seeded into the patrol list before the run and named in its assignment together with the previous unconfirmed candidates; the run saves the candidate breakdown through saveWatchState first (opened URLs, checked time, per-entrance candidate/extracted counts, every candidate's judgment; commercial-facility detail pages opened for tenant sales and new stores; shop-news / notices headlines all opened without wording filters with headline and opened-detail counts recorded, recurring plans judged from the next period computed from their rule within 7 days, multi-round announcements recorded round by round and judged within 14 days, nationwide target stores confirmed from official lists in a fixed order with the source recorded) and only then saves items through replaceEdition, which rejects the edition only when that date's breakdown was not saved, so remaining unopened headlines, unjudged candidates, failed entrances, or an incomplete-save reason never block confirmed items. The previous edition stays visible until the new one arrives. Every attempt is appended to the refresh log (the space records 開始 with the worker's real task_id, 判定保存成功, 版保存成功, ゲート不通過, and 再実行開始 when called with source watchdog and a new refresh actually starts; the worker records 担当開始, 進捗, and its other stages through recordRefreshProgress), readable with getRefreshLog. A refresh counts as running while the latest log entry is under 30 minutes old and is neither 失敗 nor 版保存成功; while one is running this returns started false with reason 実行中 and starts nothing, otherwise started true.",
request: z.object({
source: z.string().trim().max(50).optional(),
}),
response: z.object({
status: refreshStatusSchema,
started: z.boolean(),
reason: z.string().nullable(),
}),
async handler(ctx, args) {
const settings = await loadSettings(ctx);
if (!settings.tutorialDone) {
return {
status: await loadRefreshStatus(ctx),
started: false,
reason: "チュートリアル未完了",
};
}
// A refresh whose latest log entry is under 30 minutes old and
// neither 失敗 nor 版保存成功 is still running: never start a
// second one over it. At 30 minutes or more it counts as stopped
// and does not block a rerun.
if (refreshLogRunning(await latestRefreshLogRow(ctx))) {
return {
status: await loadRefreshStatus(ctx),
started: false,
reason: "実行中",
};
}
const watchState = await ensureStoredPatrolEntrances(ctx);
const status = await startRefreshWithLog(
ctx,
refreshMessage(
settings.place,
settings.radiusKm,
settings.centerLat !== null && settings.centerLng !== null
? { lat: settings.centerLat, lng: settings.centerLng }
: null,
await loadExcludedStores(ctx),
watchState,
),
);
if (args.source === "watchdog") {
await appendRefreshLogSafe(ctx, "再実行開始");
}
ctx.invalidateQueries();
return { status, started: true, reason: null };
},
}),

recordRefreshProgress: defineAction({
description:
"Appends one progress stage to the refresh log with the current Asia/Tokyo time: the refresh worker records 担当開始 when it starts, 進捗 before and after each entrance (reason holds the entrance name verbatim from the carryover entrance list), before and after delegating work, and before and after investigating a candidate's sources (reason holds the entrance name or store and plan name), 判定保存前 before saveWatchState, 判定保存後 after it, 版保存前 before replaceEdition, and 失敗 with the reason when it cannot continue; the space itself records 開始 (with the worker's real task_id), 判定保存成功, 版保存成功, ゲート不通過, and 再実行開始, so the worker does not record those.",
request: z.object({
stage: z.string().trim().min(1).max(50),
reason: z.string().trim().max(2000).optional(),
taskId: z.string().trim().min(1).max(200).optional(),
}),
response: z.object({
ok: z.boolean(),
entry: refreshLogEntrySchema,
running: z.boolean(),
}),
async handler(ctx, args) {
const entry = await appendRefreshLog(
ctx,
args.stage,
args.reason ?? null,
args.taskId ?? null,
);
ctx.invalidateQueries();
return {
ok: true,
entry,
running: refreshLogRunning(await latestRefreshLogRow(ctx)),
};
},
}),

getRefreshLog: defineAction({
description:
"Returns the refresh log (append-only, one row per stage of every refresh attempt, each with its Asia/Tokyo time, stage, reason or what was missing when there is one, and the worker's real task_id when known): todayRecords in order, latestRecord overall, whether a refresh counts as running (the latest entry is under 30 minutes old and its stage is neither 失敗 nor 版保存成功), rerunCount (today's 再実行開始 entries), unconfirmedCount and unconfirmedDelta against the comparison edition, unopenedByEntrance, unjudgedByEntrance (by first-found entrance, 入口不明 when unknown), and failedEntrancesByEntrance with per-entrance counts and deltas, incompleteCount and incompleteDelta, comparisonEditionDate (the newest edition saved with a date before the latest edition\u0027s date), hasRemaining (any unopened headline, unjudged candidate, failed entrance, or incomplete reason), carryoverCounts with resolvedCount/remainingCount/newCount/disappearedCount per kind (unconfirmed, unjudged, unopened, failedEntrances; disappeared counted for unopened only, previous count = resolved + remaining + disappeared), byEntrance for unopened headlines and carryoverByEntrance for every kind, oldestUnopenedDays (calendar days from the oldest unopened headline\u0027s first-recorded date to today), and missingItemNames for the last two saved records, so a stalled morning refresh, growing remaining scope, a headline left unopened three days running, and a record item missing two days running are visible instead of leaving no record.",
request: z.object({}),
response: z.object({
todayDateIso: z.string(),
today: z.array(refreshLogEntrySchema),
latest: refreshLogEntrySchema.nullable(),
todayRecords: z.array(refreshLogEntrySchema),
latestRecord: refreshLogEntrySchema.nullable(),
running: z.boolean(),
rerunCount: z.number().int(),
unconfirmedCount: z.number().int(),
unconfirmedDelta: z.number().int(),
unopenedByEntrance: z.array(
z.object({
entranceName: z.string(),
count: z.number().int(),
delta: z.number().int(),
}),
),
unjudgedByEntrance: z.array(
z.object({
entranceName: z.string(),
count: z.number().int(),
delta: z.number().int(),
}),
),
failedEntrancesByEntrance: z.array(
z.object({
entranceName: z.string(),
count: z.number().int(),
delta: z.number().int(),
}),
),
incompleteCount: z.number().int(),
incompleteDelta: z.number().int(),
comparisonEditionDate: z.string(),
hasRemaining: z.boolean(),
/** Resolved / remaining / new / disappeared per carryover kind against the comparison record; disappeared is counted for unopened headlines only (0 for other kinds), and previous count = resolved + remaining + disappeared. */
carryoverCounts: z.object({
unconfirmed: z.object({
resolvedCount: z.number().int(),
remainingCount: z.number().int(),
newCount: z.number().int(),
disappearedCount: z.number().int(),
}),
unjudged: z.object({
resolvedCount: z.number().int(),
remainingCount: z.number().int(),
newCount: z.number().int(),
disappearedCount: z.number().int(),
}),
unopened: z.object({
resolvedCount: z.number().int(),
remainingCount: z.number().int(),
newCount: z.number().int(),
disappearedCount: z.number().int(),
}),
failedEntrances: z.object({
resolvedCount: z.number().int(),
remainingCount: z.number().int(),
newCount: z.number().int(),
disappearedCount: z.number().int(),
}),
}),
/** Per-entrance resolved / remaining / new / disappeared for unopened headlines. */
byEntrance: z.array(
z.object({
entranceName: z.string(),
resolvedCount: z.number().int(),
remainingCount: z.number().int(),
newCount: z.number().int(),
disappearedCount: z.number().int(),
}),
),
/** The same per-entrance counts for every carryover kind. */
carryoverByEntrance: z.array(
z.object({
kind: z.enum([
"unconfirmed",
"unjudged",
"unopened",
"failedEntrances",
]),
entranceName: z.string(),
resolvedCount: z.number().int(),
remainingCount: z.number().int(),
newCount: z.number().int(),
disappearedCount: z.number().int(),
}),
),
/** Calendar days from the oldest unopened headline's first-recorded date to today (Asia/Tokyo); 0 when none remain. */
oldestUnopenedDays: z.number().int(),
oldestUnopenedFirstRecordedDateIso: z.string(),
/** Missing record item names for the last two saved records, newest last. */
missingItemNames: z.array(
z.object({
dateIso: z.string(),
itemNames: z.array(z.string()),
}),
),
}),
async handler(ctx) {
const db = ctx.db<typeof schema>();
const todayDateIso = todayIsoJst();
const todayStart = new Date(`${todayDateIso}T00:00:00+09:00`);
const rows = await db
.select()
.from(schema.refreshLog)
.where(gte(schema.refreshLog.createdAt, todayStart))
.orderBy(desc(schema.refreshLog.id))
.limit(1000);
const latest = await latestRefreshLogRow(ctx);
const todayRecords = rows.reverse().map(toRefreshLogEntry);
const state = await loadWatchState(ctx);
const record = latestRecord(state);
const comparison = comparisonRecord(state);
const byEntrance = (
current: string[],
previous: string[],
) => {
const counts = new Map<string, { count: number; delta: number }>();
for (const name of current) {
const entry = counts.get(name) ?? { count: 0, delta: 0 };
entry.count += 1;
entry.delta += 1;
counts.set(name, entry);
}
for (const name of previous) {
const entry = counts.get(name) ?? { count: 0, delta: 0 };
entry.delta -= 1;
counts.set(name, entry);
}
return [...counts.entries()]
.map(([entranceName, entry]) => ({ entranceName, ...entry }))
.sort((a, b) => a.entranceName.localeCompare(b.entranceName, "ja"));
};
const unconfirmedCount = carryoverCandidates(record, "未確認").length;
const comparisonUnconfirmed = carryoverCandidates(
comparison,
"未確認",
).length;
const incompleteCount = record
? record.incompleteReasons.length +
(record.complete === false && record.incompleteReasons.length === 0
? 1
: 0)
: 0;
const comparisonIncomplete = comparison
? comparison.incompleteReasons.length +
(comparison.complete === false &&
comparison.incompleteReasons.length === 0
? 1
: 0)
: 0;
const unopenedByEntrance = byEntrance(
(record?.unopenedHeadlines ?? []).flatMap((headline) =>
Array.from({ length: headline.count }, () => headline.entranceName),
),
(comparison?.unopenedHeadlines ?? []).flatMap((headline) =>
Array.from({ length: headline.count }, () => headline.entranceName),
),
);
const unjudgedByEntrance = byEntrance(
carryoverCandidates(record, "未判定").map(
(candidate) => candidate.entranceName || "入口不明",
),
carryoverCandidates(comparison, "未判定").map(
(candidate) => candidate.entranceName || "入口不明",
),
);
const failedEntrancesByEntrance = byEntrance(
(record?.failedEntrances ?? []).map(
(failed) => failed.entranceName,
),
(comparison?.failedEntrances ?? []).map(
(failed) => failed.entranceName,
),
);
return {
todayDateIso,
today: todayRecords,
latest: latest ? toRefreshLogEntry(latest) : null,
todayRecords,
latestRecord: latest ? toRefreshLogEntry(latest) : null,
running: refreshLogRunning(latest),
rerunCount: todayRecords.filter(
(entry) => entry.stage === "再実行開始",
).length,
unconfirmedCount,
unconfirmedDelta: unconfirmedCount - comparisonUnconfirmed,
unopenedByEntrance,
unjudgedByEntrance,
failedEntrancesByEntrance,
incompleteCount,
incompleteDelta: incompleteCount - comparisonIncomplete,
comparisonEditionDate: comparison?.dateIso ?? "",
carryoverCounts: (() => {
const counts = record
? computeCarryoverCounts(comparison, record)
: null;
const shape = (
kind: "unconfirmed" | "unjudged" | "unopened" | "failedEntrances",
) => ({
resolvedCount: counts?.[kind].resolved ?? 0,
remainingCount: counts?.[kind].remaining ?? 0,
newCount: counts?.[kind].new ?? 0,
disappearedCount: counts?.[kind].disappeared ?? 0,
});
return {
unconfirmed: shape("unconfirmed"),
unjudged: shape("unjudged"),
unopened: shape("unopened"),
failedEntrances: shape("failedEntrances"),
};
})(),
byEntrance: record
? carryoverByEntrance("unopened", comparison, record)
: [],
carryoverByEntrance: record
? (
[
"unconfirmed",
"unjudged",
"unopened",
"failedEntrances",
] as const
).flatMap((kind) =>
carryoverByEntrance(kind, comparison, record).map((entry) => ({
kind,
...entry,
})),
)
: [],
oldestUnopenedDays: (() => {
const dates = (record?.unopenedHeadlines ?? [])
.map((headline) => headline.firstRecordedDateIso)
.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
.sort();
const oldest = dates[0];
if (!oldest) return 0;
return Math.max(
0,
Math.round(
(Date.parse(`${todayDateIso}T00:00:00Z`) -
Date.parse(`${oldest}T00:00:00Z`)) /
86400000,
),
);
})(),
oldestUnopenedFirstRecordedDateIso:
(record?.unopenedHeadlines ?? [])
.map((headline) => headline.firstRecordedDateIso)
.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
.sort()[0] ?? "",
missingItemNames: state.records.slice(-2).map((entry) => ({
dateIso: entry.dateIso,
itemNames: entry.missingItemNames,
})),
hasRemaining:
(record?.unopenedHeadlines.length ?? 0) > 0 ||
carryoverCandidates(record, "未判定").length > 0 ||
(record?.failedEntrances.length ?? 0) > 0 ||
incompleteCount > 0,
};
},
}),

hideItem: defineAction({
description:
"Hides one item （このセールを非表示 / このイベントを非表示 / この新店を非表示, left flick on its tab), keyed by category + store + title so the same item stays hidden across the morning refresh. Only that item is hidden: the store itself stays shown and its other items still show (hiding the whole store is hideStore). Pass the category, store, title, and detail exactly as shown on the item. Restore it with restoreHiddenItem.",
request: z.object({
category: z.enum(["sale", "event", "new_store"]),
store: z.string().trim().min(1).max(200),
title: z.string().max(500),
detail: z.string().max(1000),
}),
response: z.object({ hiddenItems: z.array(hiddenItemSchema) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.insert(schema.hiddenSales)
.values({
category: args.category,
store: args.store,
title: args.title,
detail: args.detail,
})
.onConflictDoUpdate({
target: [
schema.hiddenSales.category,
schema.hiddenSales.store,
schema.hiddenSales.title,
],
set: { detail: args.detail },
});
ctx.invalidateQueries();
return { hiddenItems: await loadHiddenItems(ctx) };
},
}),

restoreHiddenItem: defineAction({
description:
"Restores an item hidden with このセールを非表示 / このイベントを非表示 / この新店を非表示 so it shows again in its tab.",
request: z.object({
category: z.enum(["sale", "event", "new_store"]),
store: z.string().trim().min(1).max(200),
title: z.string().max(500),
}),
response: z.object({ hiddenItems: z.array(hiddenItemSchema) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.delete(schema.hiddenSales)
.where(
and(
eq(schema.hiddenSales.category, args.category),
eq(schema.hiddenSales.store, args.store),
eq(schema.hiddenSales.title, args.title),
),
);
ctx.invalidateQueries();
return { hiddenItems: await loadHiddenItems(ctx) };
},
}),

hideStore: defineAction({
description:
"Hides one store （このお店を表示しない, the second left-flick button on the セール tab only; the イベント and 新店 tabs have no store-hide button): every item of that store disappears from all tabs and the morning refresh does not list that store again. The unit is that one store (pass its name exactly as shown, branch included); other branches of the same chain stay shown and keep being listed. Stored in the existing excluded-stores list and returned as excludedStores; restore it with restoreHiddenStore (the 表示しないお店 list below 非表示にしたセール).",
request: z.object({
store: z.string().trim().min(1).max(200),
}),
response: z.object({ excludedStores: z.array(z.string()) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.insert(schema.excludedStores)
.values({ store: args.store })
.onConflictDoNothing();
// A store cannot be both 調べる (legacy included list) and hidden.
await db
.delete(schema.includedStores)
.where(eq(schema.includedStores.store, args.store));
ctx.invalidateQueries();
return { excludedStores: await loadExcludedStores(ctx) };
},
}),

restoreHiddenStore: defineAction({
description:
"Restores a store hidden with このお店を表示しない (from the 表示しないお店 list below 非表示にしたセール, or the undo bar) so its items show again and the morning refresh lists it again.",
request: z.object({
store: z.string().trim().min(1).max(200),
}),
response: z.object({ excludedStores: z.array(z.string()) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.delete(schema.excludedStores)
.where(eq(schema.excludedStores.store, args.store));
ctx.invalidateQueries();
return { excludedStores: await loadExcludedStores(ctx) };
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

correctItemTitles: defineAction({
description:
"Corrects the title (sale content / product) of items in the latest stored edition, matched by store name and source URL, without replacing the edition. Use it when a listed item's title does not say what the sale or product is (for example only a discount rate, or only 「Xクーポン」): pass the corrected title, verified against the item's source link, keeping the discount/price wording in it. Pin and hidden-item keys follow the new title. Returns the items updated (store, old title, new title) and any corrections that matched nothing. Safe to run again with the same corrections.",
request: z.object({
corrections: z
.array(
z.object({
store: z.string().trim().min(1).max(200),
url: z.string().trim().min(1).max(2000),
title: z.string().trim().min(1).max(300),
}),
)
.min(1)
.max(50),
}),
response: z.object({
updated: z.array(
z.object({
store: z.string(),
oldTitle: z.string(),
newTitle: z.string(),
}),
),
notFound: z.array(
z.object({
store: z.string(),
url: z.string(),
}),
),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const editions = await db
.select()
.from(schema.editions)
.orderBy(desc(schema.editions.id))
.limit(1);
const edition = editions[0];
const updated: Array<{ store: string; oldTitle: string; newTitle: string }> =
[];
const notFound: Array<{ store: string; url: string }> = [];
if (!edition) {
return {
updated,
notFound: args.corrections.map((c) => ({ store: c.store, url: c.url })),
};
}
for (const correction of args.corrections) {
const rows = await db
.select()
.from(schema.dealItems)
.where(
and(
eq(schema.dealItems.editionId, edition.id),
eq(schema.dealItems.store, correction.store),
eq(schema.dealItems.url, correction.url),
),
);
if (rows.length === 0) {
notFound.push({ store: correction.store, url: correction.url });
continue;
}
for (const row of rows) {
if (row.title !== correction.title) {
await db
.update(schema.dealItems)
.set({ title: correction.title })
.where(eq(schema.dealItems.id, row.id));
// Pins and hidden items are keyed by category + store + title;
// move those keys so the correction does not unpin or unhide.
await db
.update(schema.pinnedItems)
.set({ title: correction.title })
.where(
and(
eq(schema.pinnedItems.category, row.category),
eq(schema.pinnedItems.store, row.store),
eq(schema.pinnedItems.title, row.title),
),
);
await db
.update(schema.hiddenSales)
.set({ title: correction.title })
.where(
and(
eq(schema.hiddenSales.category, row.category),
eq(schema.hiddenSales.store, row.store),
eq(schema.hiddenSales.title, row.title),
),
);
}
updated.push({
store: row.store,
oldTitle: row.title,
newTitle: correction.title,
});
}
}
ctx.invalidateQueries();
return { updated, notFound };
},
}),

correctStoreLimited: defineAction({
description:
"Corrects the isStoreLimited flag of items in the latest stored edition, matched by store name and title, without replacing the edition. Set it true only when the sale is limited to that one store （当該店舗限定， confirmed against the item's source link), so the card headline shows 「セール内容や商品【店舗名】」; set it false for chain-wide / nationwide campaigns so no store name is shown. Returns the items updated (store, title, isStoreLimited) and any corrections that matched nothing. Safe to run again with the same corrections.",
request: z.object({
corrections: z
.array(
z.object({
store: z.string().trim().min(1).max(200),
title: z.string().trim().min(1).max(300),
isStoreLimited: z.boolean(),
}),
)
.min(1)
.max(50),
}),
response: z.object({
updated: z.array(
z.object({
store: z.string(),
title: z.string(),
isStoreLimited: z.boolean(),
}),
),
notFound: z.array(
z.object({
store: z.string(),
title: z.string(),
}),
),
}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const editions = await db
.select()
.from(schema.editions)
.orderBy(desc(schema.editions.id))
.limit(1);
const edition = editions[0];
const updated: Array<{ store: string; title: string; isStoreLimited: boolean }> =
[];
const notFound: Array<{ store: string; title: string }> = [];
if (!edition) {
return {
updated,
notFound: args.corrections.map((c) => ({ store: c.store, title: c.title })),
};
}
for (const correction of args.corrections) {
const rows = await db
.select()
.from(schema.dealItems)
.where(
and(
eq(schema.dealItems.editionId, edition.id),
eq(schema.dealItems.store, correction.store),
eq(schema.dealItems.title, correction.title),
),
);
if (rows.length === 0) {
notFound.push({ store: correction.store, title: correction.title });
continue;
}
for (const row of rows) {
await db
.update(schema.dealItems)
.set({ isStoreLimited: correction.isStoreLimited ? 1 : 0 })
.where(eq(schema.dealItems.id, row.id));
updated.push({
store: row.store,
title: row.title,
isStoreLimited: correction.isStoreLimited,
});
}
}
ctx.invalidateQueries();
return { updated, notFound };
},
}),

unifyLogos: defineAction({
description:
"Unifies stored item icons on store logos: items whose store has a recorded logo (logo table or the watch-state storeLogos record, found by 「店名 ロゴ」 search, official first) get that logo fetched, margin-trimmed, and stored in owned blob storage, replacing any signage/storefront photo, placeholder, or dead supplied URL; an item with an imageUrl but no fetched image retries that URL. Items with a photo but no confirmed logo lose the photo and render the initial-letter fallback; an existing logo not in any record is kept. Afterwards stores with a logo are recorded in storeLogos (updating a stale recorded URL to the one that fetched) and stores with no image are recorded in logoUnconfirmed even when a recorded logo URL exists (its fetch failed). Returns total, logo, and fallback counts, how many were replaced or cleared, fallbackStores (the stores still rendering the initial-letter fallback), and failedStores (stores whose recorded logo URL could not be fetched and need a different official logo URL). Safe to run again.",
privileged: [imageContracts.trimLogoImage],
request: z.object({}),
response: z.object({
total: z.number().int(),
logo: z.number().int(),
fallback: z.number().int(),
replaced: z.number().int(),
cleared: z.number().int(),
failed: z.number().int(),
fallbackStores: z.array(z.string()),
failedStores: z.array(z.string()),
}),
async handler(ctx) {
const result = await unifyDealLogos(ctx);
ctx.invalidateQueries();
return result;
},
}),


} satisfies ActionsModule;
