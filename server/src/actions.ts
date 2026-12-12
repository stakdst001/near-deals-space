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
import { imageContracts } from "@space/privileged";

const REFRESH_KEY = "deals";
const DEFAULT_PLACE = "磐田駅";
const DEFAULT_RADIUS_KM = 5;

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
 * An item is excluded when its store matches a 不要 store exactly, or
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
`- 次のお店は利用者が「不要」にしたため、載せない：${excludedStores.map((name) => `「${name}」`).join("、")}。店舗名まで一致するものはもちろん、チェーン名だけが書かれている場合はそのチェーンの店舗も載せない。`,
]
: []),
"- 監視リスト：ビッグ富士、バロー、マックスバリュ、無印良品、ガソリンスタンド（業種）。選んだ場所と半径の中に店舗がある場合は、その店舗のセール・割引企画を必ず確認する（場所が変わっても、圏内に店舗があれば見る。圏内に店舗がなければ対象外）。ガソリンスタンドは給油割引・クーポン・ポイント企画が対象で、ガソリン価格の相場は載せない。割引率25%以上の基準は監視リストにもそのまま適用する。",
"- 全国チェーンのキャンペーンは、圏内に実施店舗がある場合だけ載せ、店名に圏内の店舗名を付ける（例：「○○ △△店」）。",
"- デリバリーは、中心周辺が配達エリアに入るものだけ載せる。",
"- セールは割引率25%以上（実質25%以上含む：半額、1個買うと1個もらえる、25%以上のポイント還元、定価との比較で25%以上と計算できる値引き）のみ。割引率が確認できないもの（「特価」「セール開催中」だけのもの等）は載せない。",
"- X（旧Twitter）由来の情報は載せない。X限定クーポンは他経路で見つかっても載せない。",
"- クーポンコードがある企画は、公式ページ等で確認できたコードを couponCode にそのまま入れる（画面ではタップでコピーできる形で表示される）。確認できないコードは推測で作らない。コードがない項目は couponCode を省略する。コードを title や detail に重ねて書かない。",
"- 各項目に根拠リンク（公式ページ等のURL）を1つ付ける。リンクのない項目は載せない。割引率・価格・日程は公式ページかチラシで確認できたものだけ書く。確認できない数字は書かない。",
"- 各項目の画像（imageUrl）は、「店名 ロゴ」で検索して取得するお店のロゴ・看板の画像にする。公式サイトのロゴを優先する。同じチェーンの項目は同じロゴでよく、店舗名がある項目はそのチェーンのロゴでよい。セールの告知画像、商品写真、料理写真、チラシ画像、看板・外観の写真は使わない。アイコンはお店のロゴで統一する。別の店・別のチェーンのロゴ、生成画像、サイト共通の汎用画像も使わない。店名が合っているか必ず確認する。どうしてもロゴが確認できない項目だけ imageUrl を省略する（店名の頭文字表示になる）。看板・外観の写真で代用しない。期限切れになる署名付きURLや一時的なCDNリンクは使わず、安定した公開URLを使う。画像はサーバーが取得して保存するので、画面が外部サイトから直接読み込むことはない。ロゴ画像の周りの白・透明の余白は、サーバーが保存時に自動で切り取ってロゴ本体が枠いっぱいに表示されるようにするので、余白の多い画像でもよいが、ロゴ本体が大きく写っている画像を優先する。形式はPNG・JPEG・WebP・GIFのいずれか。",
"",
"",
"1. 本部キャンペーン層：コンビニ（セブン-イレブン、ファミリーマート、ローソン）等の公式ニュースリリース／キャンペーンページ、全国チェーン本部のキャンペーンを確認する。",
"2. 店舗・施設層：圏内の大型商業施設・スーパー・ホームセンター・家電・衣料・ドラッグストア等の公式お知らせとチラシ（トクバイ等）を確認する。監視リストの「ビッグ富士」「バロー」「マックスバリュ」「無印良品」は、圏内に店舗がある場合は必ず公式お知らせとチラシを確認し、その店舗のセール・割引企画を見る（中心が磐田駅のときは、半径圏内のビッグ富士・バロー・マックスバリュの店舗を必ず見る。圏内に店舗がない場合は対象外）。週替わり衣料チェーン（ユニクロの期間限定価格、GUのアプリ会員様特別価格等）は金曜〜木曜の週替わりなので、通常価格と限定価格から割引率を計算し、25%以上の代表品目があれば載せる。",
"3. 飲食層：圏内の飲食店（チェーン・個人店とも）。チェーンは公式プレスリリースとキャンペーンページ、個人店は地元メディア・クーポンサイト・公式告知（Xを除く）で確認する。定例日（例：丸亀製麺「釜揚げうどんの日」毎月1日半額）は当日と前日に必ず確認し、前日分はセールカテゴリに予告（isPreview=true）として入れる。",
"4. 閉店チェック：商業施設のお知らせ欄の閉店情報、地元メディアの閉店記事、ウェブ検索で閉店・閉店セールを確認する。閉店日が未来のものはセールカテゴリに予告（isPreview=true）として入れ、detailに閉店日を書く。",
"5. 新店チェック：商業施設のオープン・リニューアル欄、地元メディアの新店記事、ウェブ検索で新規・リニューアル・移転オープンを確認する。オープン日が未来のものは新店カテゴリに予告（isPreview=true）として入れ、detailにオープン日を書く。オープン後は新店としてオープンから1週間程度載せる。",
"6. その他ジャンル：自治体・キャッシュレス還元、デリバリーアプリ（Uber Eats・出前館等）、娯楽、美容・サロン、リユース・買取、クリーニング、フィットネス・入浴施設の割引・入会キャンペーンを公式発表で確認する。ガソリンスタンドも監視対象の業種として、圏内の店舗の給油割引・クーポン・ポイント企画を公式発表で確認する（特定の店名に固定せず、選んだ場所と半径の中の店舗を見る。セールの割引率25%以上の基準はそのまま適用し、ガソリン価格そのものの相場は載せない）。",
"7. リリース横断：PR TIMES等を「半額」「クーポン祭り」「キャンペーン」等で横断検索し、圏内に店舗がある事業者の発表を拾う。最後にウェブ検索で拾い漏れを探す。",
"",
"",
"- カテゴリはセール／イベント／新店の3つだけ。「予告」カテゴリはない。まだ始まっていないものは、内容に合うカテゴリに入れて isPreview=true にする（画面では「予告」バッジが付く）。セールの予告はセール、イベントの予告はイベント、新店の予告は新店に入れる。予告の detail には開始日・オープン日・閉店日などの日付を必ず書く。",
"- セールは、期間に今日が含まれるものを通常の項目として載せる。終了済みは載せない。開始日が未来のセールはセールカテゴリに予告として入れる。割引率25%以上の基準は予告のセールにも適用する。",
"- イベントは今日開催のものと、今後7日以内に始まるものを通常の項目として載せる。それより先に始まるイベントを先行して載せる場合は、イベントカテゴリに予告として入れる。",
"- 基準を満たすセールが0件の日は、セール0件のまま保存する（無理に埋めない）。",
"",
"",
`- replaceEdition に dateLabel（例：「12/13（日）」）、dateIso（今日の日付 YYYY-MM-DD）、place は「${place}」、radiusKm は ${radiusKm}、notes（注記。確認した範囲や注意点を短く。なければ空配列）、items を渡す。`,
"- items の各項目は category（sale=セール / event=イベント / new_store=新店）、isPreview（予告なら true、通常は false か省略）、store（店名。圏内店舗名まで）、title（内容の要点。なければ空文字。割引率・お得表現は「50%増量」「30%OFF」「半額」のように数字・言葉のまま含める。画面でその部分が強調表示される）、detail（先頭に期間・日付を書き、「・」で区切って価格・場所などの説明を続ける1行。例：「12/2〜12/13・お値段そのまま50%増量」「発券12/8〜12/14・引換12/15〜12/21」。予告は開始日・オープン日・閉店日を先頭に書く。画面では期間が独立した行に表示される。「本日開催」「明日終了」「明日開催」「今日終了」「本日開始」に当たる場合は、その言葉を detail の最後に「・」区切りの独立した部分として含める。画面ではバッジとして表示され、本文からは取り除かれるので、説明文の中に同じ言葉を重ねて書かない）、url（根拠リンク1つ）、couponCode（クーポンコードがある企画だけ、確認できたコードそのまま。なければ省略）、imageUrl（「店名 ロゴ」で検索した店のロゴ画像URL。公式優先。セール・商品・料理・看板・外観の写真は不可。確認できなければ省略）。",
"- 「新着」バッジはサーバーが前日の一覧（同じ店・同じ内容があるか）と比較して自動で付ける。項目に新着かどうかを書く必要はない。",
"- 並びはセール→イベント→新店の順。各カテゴリ内は、通常の項目を終了・開催が近い順に先に並べ、予告の項目はその後ろに開始・オープン・閉店が近い順に並べる。",
"- 調査が完了しなかった場合や、基準を満たす項目を1件も確認できなかった場合は、replaceEdition を呼ばずに終了する（前回の表示が残る）。推測で項目を作らない。",
].join("\n");
}

export const Actions = {
getEdition: defineAction({
description:
"Returns the saved place/radius settings, the latest daily deals edition gathered for its stated condition, the excluded （不要） stores, and the refresh status.",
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
throw new Error("不要なお店の項目だけのため保存しませんでした");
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
"Marks a store as 不要: its items disappear from the list and future refreshes exclude it. Pass the store name exactly as shown on the item (branch name included when present).",
request: z.object({ store: z.string().trim().min(1).max(200) }),
response: z.object({ store: z.string(), excludedStores: z.array(z.string()) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.insert(schema.excludedStores)
.values({ store: args.store })
.onConflictDoNothing();
ctx.invalidateQueries();
return { store: args.store, excludedStores: await loadExcludedStores(ctx) };
},
}),

restoreStore: defineAction({
description:
"Removes a store from the 不要 list so its items show again and future refreshes include it.",
request: z.object({ store: z.string().trim().min(1).max(200) }),
response: z.object({ store: z.string(), excludedStores: z.array(z.string()) }),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
await db
.delete(schema.excludedStores)
.where(eq(schema.excludedStores.store, args.store));
ctx.invalidateQueries();
return { store: args.store, excludedStores: await loadExcludedStores(ctx) };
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
