import {
useEffect,
useMemo,
useRef,
useState,
type ChangeEvent,
type ReactNode,
type RefObject,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { MapViewer } from "@hatch/space-sdk/map";
import {
BookOpen,
Check,
Copy,
Ban,
Image as ImageIcon,
MapPin,
Moon,
Pin,
Settings,
RotateCcw,
Search,
Type,
X,
} from "lucide-react";
import { api, type ApiResponse } from "./api";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Badge } from "./components/ui/badge";
import { Slider } from "./components/ui/slider";
import { Sheet } from "./components/ui/sheet";
import { TabsList, TabsTrigger } from "./components/ui/tabs";
import { cn } from "./lib/utils";

type EditionData = ApiResponse<typeof api, "getEdition">;
type Item = NonNullable<EditionData["edition"]>["items"][number];
type Category = Item["category"];
type CandidateMapData = ApiResponse<typeof api, "getCandidateMap">;
type Candidate = CandidateMapData["candidates"][number];
type ThemeMode = "light" | "dark" | "system";

// Same exclusion rule as the server: exact store name, or a chain name
// followed by a separator also covers its branches. Used for the
// optimistic update so the row disappears the moment リストから外す
// is tapped, before the server answers.
function isExcludedStoreName(store: string, excludedName: string): boolean {
return (
store === excludedName ||
store.startsWith(`${excludedName} `) ||
store.startsWith(`${excludedName}　`) ||
store.startsWith(`${excludedName}（`) ||
store.startsWith(`${excludedName}/`) ||
store.startsWith(`${excludedName}／`)
);
}

// Pin identity: category + store + title, the same key the server
// stores, so a pin survives the edition being replaced each morning.
function pinKey(category: string, store: string, title: string): string {
return `${category}\u0000${store}\u0000${title}`;
}

const CATEGORIES: Array<{ key: Category; label: string }> = [
{ key: "sale", label: "セール" },
{ key: "event", label: "イベント" },
{ key: "new_store", label: "新店" },
];

const STORAGE_KEY = "deals-ui-settings";

interface UiSettings {
fontPercent: number;
themeMode: ThemeMode;
background: string; // "none" | preset id | data URL
}

const DEFAULT_UI: UiSettings = { fontPercent: 80, themeMode: "system", background: "none" };

const BACKGROUND_PRESETS: Array<{ id: string; label: string; css: string }> = [
{ id: "blue", label: "青", css: "linear-gradient(160deg, #d9e6ff 0%, #7096f8 100%)" },
{ id: "green", label: "緑", css: "linear-gradient(160deg, #c2e5d1 0%, #51b883 100%)" },
{ id: "orange", label: "橙", css: "linear-gradient(160deg, #ffe0c7 0%, #ff8d44 100%)" },
{ id: "purple", label: "紫", css: "linear-gradient(160deg, #e3d4fb 0%, #a565f8 100%)" },
];

function loadUiSettings(): UiSettings {
try {
const raw = localStorage.getItem(STORAGE_KEY);
if (!raw) return DEFAULT_UI;
const parsed = JSON.parse(raw) as Partial<UiSettings>;
return {
fontPercent:
typeof parsed.fontPercent === "number"
? Math.min(150, Math.max(50, parsed.fontPercent))
: DEFAULT_UI.fontPercent,
themeMode:
parsed.themeMode === "light" || parsed.themeMode === "dark" || parsed.themeMode === "system"
? parsed.themeMode
: DEFAULT_UI.themeMode,
background: typeof parsed.background === "string" ? parsed.background : "none",
};
} catch {
return DEFAULT_UI;
}
}

// detail is one line of "・"-separated segments, e.g.
// "12/2〜12/13・お値段そのまま50%増量・明日終了". The state words in it
// (明日終了 / 本日開催 etc.) stay in the stored data; for display they are
// removed from the text and instead color the period pill (see
// periodUrgency), so the state is never repeated as a word badge.
// The date/period segments are split out onto their own line.
const BADGE_SEGMENT_RE =
/(?:本日開催中|本日開催|今日開催|明日開催|明後日開催|明日終了|明後日終了|本日終了|今日終了|本日開始|今日開始)(?:予定)?/g;

// How soon the period ends, from the state words in detail. The period
// pill itself carries this by color: ending today is red, ending
// tomorrow is yellow, anything else is plain bold text.
function periodUrgency(detail: string): "today" | "tomorrow" | null {
if (/(?:今日|本日)(?:終了|まで)/.test(detail)) return "today";
if (/明日(?:終了|まで)/.test(detail)) return "tomorrow";
return null;
}
const DATE_RE = /\d{1,4}\/\d{1,2}(?:\/\d{1,2})?|\d{1,2}月\d{1,2}日/;

function isPeriodSegment(segment: string, prevWasPeriod: boolean): boolean {
if (/^開催中/.test(segment)) return true;
if (/^(今日|明日|明後日)(まで|から|オープン|開店|閉店)/.test(segment))
return true;
if (/^\d{1,2}:\d{2}/.test(segment)) return true;
if (/^〜\d{1,2}(?:\/\d{1,2}|:\d{2}|日)/.test(segment)) return true;
// Continuation day, e.g. the "13" in "12/12・13".
if (prevWasPeriod && /^\d{1,2}日?$/.test(segment)) return true;
const dateIndex = segment.search(DATE_RE);
if (dateIndex < 0) return false;
// The date must sit near the start, after at most a short label
// (発券 / 引換 / クーポン利用 / 利用期限 / 〜), so a description that
// merely mentions a date later on stays a description.
const prefix = segment.slice(0, dateIndex);
return prefix.length <= 8 && !/[円%％]/.test(prefix);
}

function parseDetail(detail: string): { period: string[]; description: string } {
const period: string[] = [];
const description: string[] = [];
let prevWasPeriod = false;
for (const raw of detail.split("・")) {
const segment = raw
.replace(BADGE_SEGMENT_RE, "")
.replace(/^[・、。！!\s]+|[・、。！!\s]+$/g, "")
.trim();
if (!segment) continue;
if (isPeriodSegment(segment, prevWasPeriod)) {
period.push(segment);
prevWasPeriod = true;
} else {
description.push(segment);
prevWasPeriod = false;
}
}
return { period, description: description.join("・") };
}

// End date of an item for the セール tab's ending-soonest order: the
// latest date in the period segments (so 発券…・引換… and
// クーポン利用〜… count to their last usable day), interpreted
// against the edition date so a yearless 1/9 in a December edition
// means next January. State words （本日終了 / 明日終了 / 明後日終了）
// count when no date is written. Null when the end is unknown
// （開催中（終了日未発表）など）; those items go last.
function parsePeriodDates(detail: string, editionDate: Date): number[] {
const { period } = parseDetail(detail);
const text = period.join("・");
const dates: number[] = [];
const dateRe = /(?:(\d{4})\/)?(\d{1,2})\/(\d{1,2})|(\d{1,2})月(\d{1,2})日/g;
for (const match of text.matchAll(dateRe)) {
const yearText = match[1];
const month = Number(match[2] ?? match[4]);
const day = Number(match[3] ?? match[5]);
if (!month || !day || month > 12 || day > 31) continue;
if (yearText) {
dates.push(new Date(Number(yearText), month - 1, day).getTime());
} else {
// Pick the year that puts the date closest to the edition date.
const baseYear = editionDate.getFullYear();
dates.push(
[baseYear - 1, baseYear, baseYear + 1]
.map((year) => new Date(year, month - 1, day).getTime())
.reduce((best, value) =>
Math.abs(value - editionDate.getTime()) <
Math.abs(best - editionDate.getTime())
? value
: best,
),
);
}
}
return dates;
}

function itemEndDate(detail: string, editionDateIso: string): number | null {
const editionDate = new Date(`${editionDateIso}T00:00:00`);
if (Number.isNaN(editionDate.getTime())) return null;
const dates = parsePeriodDates(detail, editionDate);
if (dates.length > 0) return Math.max(...dates);
const dayMs = 24 * 60 * 60 * 1000;
if (/(?:今日|本日)(?:終了|まで)/.test(detail)) return editionDate.getTime();
if (/明日(?:終了|まで)/.test(detail)) return editionDate.getTime() + dayMs;
if (/明後日(?:終了|まで)/.test(detail))
return editionDate.getTime() + 2 * dayMs;
return null;
}

// 新店 display window: shown with a 予告 badge before opening, then
// for one month from the opening date; after that it is not shown.
// The opening date is the first date in the period segments. Null
// when no opening date is written (shown as stored).
function newStoreOpeningDate(
detail: string,
editionDateIso: string,
): number | null {
const editionDate = new Date(`${editionDateIso}T00:00:00`);
if (Number.isNaN(editionDate.getTime())) return null;
const dates = parsePeriodDates(detail, editionDate);
return dates[0] ?? null;
}

function isNewStoreVisible(item: Item, editionDateIso: string): boolean {
const opening = newStoreOpeningDate(item.detail, editionDateIso);
if (opening === null) return true;
const editionDate = new Date(`${editionDateIso}T00:00:00`);
const limit = new Date(opening);
limit.setMonth(limit.getMonth() + 1);
return editionDate.getTime() <= limit.getTime();
}

// お得さを示す数字・表現（50%増量、30%OFF、半額、3割引き、
// 1個買うと1個もらえる、無料など）を文の中で強調する。
// 文そのものは変えないので、数字が二重に表示されることはない。
const DEAL_PATTERN =
"(?:\\d+(?:\\.\\d+)?\\s*[%％](?:増量|引き|引|OFF|off|オフ|還元|割引)?|最大半額|半額|\\d+割(?:引き|引)?|\\d+個買うと\\d+個もらえる|(?:\\d+(?:か月|ヶ月|ヵ月|カ月))?無料)";
const DEAL_SPLIT_RE = new RegExp(`(${DEAL_PATTERN})`, "g");
const DEAL_TEST_RE = new RegExp(`^${DEAL_PATTERN}$`);

function HighlightedText({ text }: { text: string }) {
const parts = text.split(DEAL_SPLIT_RE);
if (parts.length === 1) return <>{text}</>;
return (
<>
{parts.map((part, index) =>
DEAL_TEST_RE.test(part) ? (
<span
key={index}
className="text-[1.08em] font-bold text-[var(--warn-text)]"
>
{part}
</span>
) : (
<span key={index}>{part}</span>
),
)}
</>
);
}

// The price / discount expression is pulled out of the title (or, when
// the title has none, out of the notes) and shown large on the right of
// the card. It is removed from where it was found, so the content row
// never repeats it. A complementary figure (the final price under a
// rate, the usual price under a final price, a second rate) becomes
// the smaller line under it.
const PRICE_TRANSITION_RE =
/([\d,]+円(?:〜[\d,]+円)?)\s*(?:→|から)\s*([\d,]+円(?:〜[\d,]+円)?)/;
const PRICE_NORMAL_RE = /([\d,]+円)（(?:平常|通常)([\d,]+円)）/;
const DEAL_EXPR_RE =
/(?:最大|約)?\d+(?:\.\d+)?\s*[%％](?:以上)?(?:増量|引き|引|OFF|off|オフ|還元|割引)?|ウルトラ半額祭|最大半額|半額祭|半額|\d+割(?:引き|引|増量)?|[\d,]+円(?:引き|引|OFF|off|オフ)|\d+個買うと\d+個もらえる|\d+箱購入で\d+箱無料|\d+箱で\d+箱無料|入場無料|入館無料|(?:最大)?\d+(?:か月|ヶ月|ヵ月|カ月)無料|無料|[\d,]+円〜?/;

interface DealMatch {
display: string;
start: number;
end: number;
}

function normalizeDeal(raw: string): string {
const compact = raw.replace(/\s+/g, "");
if (compact.includes("半額祭")) return "半額";
// Long buy-one-get-one wording would shrink to unreadable size in the
// right area; show the short form instead (1個買うと1個もらえる ->
// もう1個無料). The full wording stays in the stored title/detail.
const buyGet = /^(\d+)個買うと(\d+)個もらえる$/.exec(compact);
if (buyGet) return `もう${buyGet[2]}個無料`;
const boxFree = /^(\d+)箱(?:購入で|で)(\d+)箱無料$/.exec(compact);
if (boxFree) return `もう${boxFree[2]}箱無料`;
return compact;
}

function findDeal(text: string): DealMatch | null {
const match = DEAL_EXPR_RE.exec(text);
if (!match) return null;
return {
display: normalizeDeal(match[0]),
start: match.index,
end: match.index + match[0].length,
};
}

function removeRange(text: string, start: number, end: number): string {
return text.slice(0, start) + text.slice(end);
}

// Tidy what is left after a deal expression is taken out: empty
// brackets, dangling separators, a lone parenthetical.
function cleanLeftover(text: string): string {
let t = text
.replace(/（\s*）|\(\s*\)/g, "")
.replace(/・{2,}/g, "・")
.replace(/\s+/g, " ")
.trim();
t = t
.replace(/^[・、。！!／/+＋:：\-〜~]+|[・、。！!／/+＋:：\-〜~]+$/g, "")
.trim();
t = t.replace(/で$/, "").replace(/^の(?=\d)/, "");
if (/^（[^（）]*）$/.test(t)) t = t.slice(1, -1).trim();
return t;
}

// Discount value in percent, for spotting the same deal stated twice
// (半額 in the title, 50%OFF in the notes). 増量 is not a discount.
function dealPercent(display: string): number | null {
if (display.includes("増量")) return null;
if (display.includes("半額")) return 50;
const percent = /(\d+(?:\.\d+)?)[%％]/.exec(display);
if (percent?.[1]) return Number(percent[1]);
const wari = /(\d+)割/.exec(display);
if (wari?.[1]) return Number(wari[1]) * 10;
return null;
}

function sameDeal(a: string, b: string): boolean {
if (a === b) return true;
const pa = dealPercent(a);
const pb = dealPercent(b);
return pa !== null && pa === pb;
}

interface DealDisplay {
main: string | null;
sub: string | null;
title: string;
description: string;
}

function priceRangeDisplay(price: string): string {
return price.replace("円〜", "〜");
}

// Remove a price transition, with a preceding 通常 if there is one.
function removeTransition(text: string, match: RegExpExecArray): string {
let start = match.index;
if (text.slice(Math.max(0, start - 2), start) === "通常") start -= 2;
return removeRange(text, start, match.index + match[0].length);
}

// Drop every restatement of a deal already shown on the right
// (半額 in the title, 50%OFF in the notes, and so on).
function stripSameDeals(text: string, displays: Array<string | null>): string {
const shown = displays.filter((d): d is string => d !== null);
if (shown.length === 0) return text;
const re = new RegExp(DEAL_EXPR_RE.source, "g");
let result = "";
let last = 0;
for (const match of text.matchAll(re)) {
const display = normalizeDeal(match[0]);
if (shown.some((d) => sameDeal(d, display))) {
result += text.slice(last, match.index);
last = match.index + match[0].length;
}
}
return result + text.slice(last);
}

function extractDeal(title: string, description: string): DealDisplay {
let main: string | null = null;
let sub: string | null = null;
let restTitle = title;
let restDescription = description;

// A price transition in the title is the deal itself.
const titleTransition =
PRICE_TRANSITION_RE.exec(restTitle) ?? PRICE_NORMAL_RE.exec(restTitle);
if (titleTransition) {
const isNormalForm = PRICE_NORMAL_RE.test(titleTransition[0]);
const finalPrice = isNormalForm
? (titleTransition[1] ?? "")
: (titleTransition[2] ?? "");
const usualPrice = isNormalForm
? (titleTransition[2] ?? "")
: (titleTransition[1] ?? "");
main = priceRangeDisplay(finalPrice);
sub = `通常${priceRangeDisplay(usualPrice)}`;
restTitle = removeTransition(restTitle, titleTransition);
}

const titleDeal = main ? null : findDeal(restTitle);
if (titleDeal) {
main = titleDeal.display;
restTitle = removeRange(restTitle, titleDeal.start, titleDeal.end);
}

if (main) {
// A second, different expression in the title goes under the first
// (お持ち帰り半額／デリバリー40%OFF); the same deal restated is dropped.
const totalMatch = /（単品合計([\d,]+円〜?)）/.exec(restTitle);
if (totalMatch && !sub) {
sub = `単品合計${totalMatch[1] ?? ""}`;
restTitle = removeRange(
restTitle,
totalMatch.index,
totalMatch.index + totalMatch[0].length,
);
} else {
const second = findDeal(restTitle);
if (second) {
if (!sameDeal(main, second.display) && !sub) sub = second.display;
restTitle = removeRange(restTitle, second.start, second.end);
}
}
// A price transition in the notes complements the title deal: the
// usual price under a final price, the final price under a rate.
const transition =
PRICE_TRANSITION_RE.exec(restDescription) ??
PRICE_NORMAL_RE.exec(restDescription);
if (transition) {
const isNormalForm = PRICE_NORMAL_RE.test(transition[0]);
const finalPrice = priceRangeDisplay(
isNormalForm ? (transition[1] ?? "") : (transition[2] ?? ""),
);
const usualPrice = priceRangeDisplay(
isNormalForm ? (transition[2] ?? "") : (transition[1] ?? ""),
);
if (!sub) sub = main === finalPrice ? `通常${usualPrice}` : finalPrice;
restDescription = removeTransition(restDescription, transition);
}
restDescription = stripSameDeals(restDescription, [main, sub]);
// A rate in the notes under a plain price in the title is kept as
// the smaller line.
if (!sub && /^[\d,]+円〜?$/.test(main)) {
const noteDeal = findDeal(restDescription);
if (noteDeal && dealPercent(noteDeal.display) !== null) {
sub = noteDeal.display;
restDescription = removeRange(
restDescription,
noteDeal.start,
noteDeal.end,
);
}
}
} else {
// No deal in the title: take it from the notes.
const transition =
PRICE_TRANSITION_RE.exec(restDescription) ??
PRICE_NORMAL_RE.exec(restDescription);
if (transition) {
const isNormalForm = PRICE_NORMAL_RE.test(transition[0]);
const finalPrice = priceRangeDisplay(
isNormalForm ? (transition[1] ?? "") : (transition[2] ?? ""),
);
const usualPrice = priceRangeDisplay(
isNormalForm ? (transition[2] ?? "") : (transition[1] ?? ""),
);
main = finalPrice;
sub = `通常${usualPrice}`;
restDescription = removeTransition(restDescription, transition);
// A rate stated with the price replaces the usual-price line.
const noteDeal = findDeal(restDescription);
if (noteDeal && dealPercent(noteDeal.display) !== null) {
sub = noteDeal.display;
restDescription = removeRange(
restDescription,
noteDeal.start,
noteDeal.end,
);
}
} else {
const noteDeal = findDeal(restDescription);
if (noteDeal) {
main = noteDeal.display;
restDescription = removeRange(
restDescription,
noteDeal.start,
noteDeal.end,
);
const second = findDeal(restDescription);
if (second) {
if (!sameDeal(main, second.display)) sub = second.display;
restDescription = removeRange(
restDescription,
second.start,
second.end,
);
}
}
}
}
return {
main,
sub,
title: cleanLeftover(restTitle),
description: cleanLeftover(restDescription),
};
}

// Every card (all tabs and the map tab's list) uses the same three
// areas at fixed proportions of the card width — logo 20%, information
// 48%, price/discount 26%, with 3% gaps — so the information area never
// changes width with the length of the price, and the rows do not look
// zigzag. The price area is always reserved, even when empty.
const CARD_GRID_CLASS =
"grid grid-cols-[20fr_48fr_26fr] items-start gap-x-[3%]";

// Font size that fits `text` on one line inside the price area: capped
// in rem, and shrunk in container-query units (cqw = 1% of the price
// area's width) when the text is long. Widths are estimated in em:
// full-width characters count 1, digits 0.56, capitals 0.72, % 0.9.
function fitPriceFontSize(
text: string,
maxRem: number,
minRem: number,
): string {
let units = 0;
for (const char of text) {
if (char === " ") units += 0.32;
else if (char === "%" || char === "％") units += 0.98;
else if (/[0-9]/.test(char)) units += 0.64;
else if (/[A-Z]/.test(char)) units += 0.8;
else if (char === "," || char === "." || char === "・") units += 0.34;
else if (char.codePointAt(0)! > 0xff) units += 1.02;
else units += 0.6;
}
const cqw = units > 0 ? 92 / units : 92;
// Never shrink below a readable floor: text too long for one line at
// that size wraps to a second line instead (no nowrap on the element).
return `clamp(${minRem}rem, ${cqw.toFixed(2)}cqw, ${maxRem}rem)`;
}

// The undo bar after リストから外す (map tab) or このセールを非表示
// (sale tab); only the most recent removal can be undone from the bar.
type UndoAction =
| { kind: "exclude"; store: string }
| { kind: "hide"; store: string; title: string };

export function App() {
const queryClient = useQueryClient();
const [ui, setUi] = useState<UiSettings>(loadUiSettings);
const [drawerOpen, setDrawerOpen] = useState(false);
// Settings sections all start closed; none is open on first open.
const [drawerSection, setDrawerSection] = useState<string>("");
const [tutorialReopened, setTutorialReopened] = useState(false);
const [category, setCategory] = useState<Category>("sale");
const [showMap, setShowMap] = useState(false);
const [keyword, setKeyword] = useState("");
const [failedImages, setFailedImages] = useState<ReadonlySet<number>>(new Set());
const [notice, setNotice] = useState("");
const [openItem, setOpenItem] = useState<{ id: number; side: RevealSide } | null>(null);
const [undo, setUndo] = useState<UndoAction | null>(null);

const query = useQuery({
queryKey: ["edition"],
queryFn: () => api.getEdition({}),
refetchInterval: (q) => (q.state.data?.status.running ? 15000 : false),
});
const data = query.data;
const settings = data?.settings;
const edition = data?.edition ?? null;

useEffect(() => {
try {
localStorage.setItem(STORAGE_KEY, JSON.stringify(ui));
} catch {
// Storage full (large background image): keep the in-memory setting.
}
const root = document.documentElement;
root.style.setProperty("--font-scale", String(ui.fontPercent / 100));
if (ui.themeMode === "system") {
root.removeAttribute("data-theme");
} else {
root.setAttribute("data-theme", ui.themeMode);
}
}, [ui]);

const invalidate = () => {
queryClient.invalidateQueries({ queryKey: ["edition"] });
queryClient.invalidateQueries({ queryKey: ["candidate-map"] });
};

// The static fallback map image is rebuilt in the background after
// リストから外す / 戻す / a radius change: the server only clears the
// stale image and returns at once (rebuilding it inline took about
// five seconds and blocked the tap). Calls are debounced and
// coalesced so removing several stores in a row rebuilds once, from
// the final excluded list.
const fallbackTimer = useRef<number | null>(null);
const fallbackRunning = useRef(false);
const fallbackQueued = useRef(false);
const scheduleFallbackRegen = () => {
if (fallbackRunning.current) {
fallbackQueued.current = true;
return;
}
if (fallbackTimer.current !== null) {
window.clearTimeout(fallbackTimer.current);
}
fallbackTimer.current = window.setTimeout(() => {
fallbackTimer.current = null;
fallbackRunning.current = true;
api
.regenerateMapFallback({})
.catch(() => undefined)
.finally(() => {
fallbackRunning.current = false;
queryClient.invalidateQueries({ queryKey: ["candidate-map"] });
if (fallbackQueued.current) {
fallbackQueued.current = false;
scheduleFallbackRegen();
}
});
}, 600);
};
useEffect(
() => () => {
if (fallbackTimer.current !== null) {
window.clearTimeout(fallbackTimer.current);
}
},
[],
);

const updateSettings = useMutation({
mutationFn: (args: { place: string; radiusKm: number }) => api.updateSettings(args),
onSuccess: () => {
setNotice("場所と距離を保存しました。");
scheduleFallbackRegen();
},
onError: (error) => setNotice(error instanceof Error ? error.message : "保存できませんでした。"),
onSettled: invalidate,
});

const completeTutorial = useMutation({
mutationFn: (args: { place: string; radiusKm: number }) => api.completeTutorial(args),
onSuccess: () => {
setTutorialReopened(false);
setNotice("場所と距離を保存しました。");
},
onError: (error) => setNotice(error instanceof Error ? error.message : "保存できませんでした。"),
onSettled: invalidate,
});

const excludeStore = useMutation({
mutationFn: (store: string) => api.excludeStore({ store }),
// Optimistic: the item, the map pin/list row, and the footer entry
// update on tap; the server answer only confirms (or rolls back).
onMutate: async (store) => {
await Promise.all([
queryClient.cancelQueries({ queryKey: ["edition"] }),
queryClient.cancelQueries({ queryKey: ["candidate-map"] }),
]);
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
const prevMap = queryClient.getQueryData<CandidateMapData>(["candidate-map"]);
queryClient.setQueryData<EditionData>(["edition"], (prev) =>
prev
? {
...prev,
excludedStores: prev.excludedStores.includes(store)
? prev.excludedStores
: [...prev.excludedStores, store],
edition: prev.edition
? {
...prev.edition,
items: prev.edition.items.filter(
(item) => !isExcludedStoreName(item.store, store),
),
}
: null,
}
: prev,
);
queryClient.setQueryData<CandidateMapData>(["candidate-map"], (prev) =>
prev
? {
...prev,
// The stored static image still shows the removed pin.
fallbackImageUrl: null,
candidates: prev.candidates.filter(
(candidate) => !isExcludedStoreName(candidate.store, store),
),
}
: prev,
);
setOpenItem(null);
setUndo({ kind: "exclude", store });
return { prevEdition, prevMap };
},
onSuccess: () => scheduleFallbackRegen(),
onError: (error, store, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
if (context?.prevMap) {
queryClient.setQueryData(["candidate-map"], context.prevMap);
}
setUndo((current) =>
current?.kind === "exclude" && current.store === store ? null : current,
);
setNotice(error instanceof Error ? error.message : "リストから外せませんでした。");
},
onSettled: invalidate,
});

const restoreStore = useMutation({
mutationFn: (store: string) => api.restoreStore({ store }),
onMutate: async (store) => {
await Promise.all([
queryClient.cancelQueries({ queryKey: ["edition"] }),
queryClient.cancelQueries({ queryKey: ["candidate-map"] }),
]);
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
const prevMap = queryClient.getQueryData<CandidateMapData>(["candidate-map"]);
queryClient.setQueryData<EditionData>(["edition"], (prev) =>
prev
? {
...prev,
excludedStores: prev.excludedStores.filter((name) => name !== store),
}
: prev,
);
queryClient.setQueryData<CandidateMapData>(["candidate-map"], (prev) =>
prev ? { ...prev, fallbackImageUrl: null } : prev,
);
setUndo((current) =>
current?.kind === "exclude" && current.store === store ? null : current,
);
return { prevEdition, prevMap };
},
onSuccess: (result) => {
setNotice(`「${result.store}」を戻しました。`);
scheduleFallbackRegen();
},
onError: (error, _store, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
if (context?.prevMap) {
queryClient.setQueryData(["candidate-map"], context.prevMap);
}
setNotice(error instanceof Error ? error.message : "戻せませんでした。");
},
onSettled: invalidate,
});

type HideSaleArgs = { store: string; title: string; detail: string };
const hideSale = useMutation({
mutationFn: (args: HideSaleArgs) => api.hideSale(args),
// Optimistic: only this sale item disappears; the store stays on the
// watch list and its other sales remain. The footer entry appears at
// once so it can be restored from there.
onMutate: async (args) => {
await queryClient.cancelQueries({ queryKey: ["edition"] });
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
queryClient.setQueryData<EditionData>(["edition"], (prev) =>
prev
? {
...prev,
hiddenSales: [
...prev.hiddenSales.filter(
(row) => !(row.store === args.store && row.title === args.title),
),
{ store: args.store, title: args.title, detail: args.detail },
],
edition: prev.edition
? {
...prev.edition,
items: prev.edition.items.filter(
(item) =>
!(
item.category === "sale" &&
item.store === args.store &&
item.title === args.title
),
),
}
: null,
}
: prev,
);
setOpenItem(null);
setUndo({ kind: "hide", store: args.store, title: args.title });
return { prevEdition };
},
onError: (error, args, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
setUndo((current) =>
current?.kind === "hide" &&
current.store === args.store &&
current.title === args.title
? null
: current,
);
setNotice(
error instanceof Error ? error.message : "セールを非表示にできませんでした。",
);
},
onSettled: invalidate,
});

const restoreHiddenSale = useMutation({
mutationFn: (args: { store: string; title: string }) =>
api.restoreHiddenSale(args),
onMutate: async (args) => {
await queryClient.cancelQueries({ queryKey: ["edition"] });
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
queryClient.setQueryData<EditionData>(["edition"], (prev) =>
prev
? {
...prev,
hiddenSales: prev.hiddenSales.filter(
(row) => !(row.store === args.store && row.title === args.title),
),
}
: prev,
);
setUndo((current) =>
current?.kind === "hide" &&
current.store === args.store &&
current.title === args.title
? null
: current,
);
return { prevEdition };
},
onSuccess: (_result, args) => {
setNotice(`「${args.store}」のセールを戻しました。`);
},
onError: (error, _args, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
setNotice(error instanceof Error ? error.message : "戻せませんでした。");
},
onSettled: invalidate,
});

type PinArgs = {
category: Category | "map";
store: string;
title: string;
pinned: boolean;
};
const setPinned = useMutation({
mutationFn: (args: PinArgs) => api.setPinned(args),
// Optimistic: the card moves to the top (or back to its original
// position) on tap; the server answer only confirms (or rolls back).
onMutate: async (args) => {
await Promise.all([
queryClient.cancelQueries({ queryKey: ["edition"] }),
queryClient.cancelQueries({ queryKey: ["candidate-map"] }),
]);
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
const prevMap = queryClient.getQueryData<CandidateMapData>(["candidate-map"]);
queryClient.setQueryData<EditionData>(["edition"], (prev) => {
if (!prev) return prev;
const rest = prev.pinnedItems.filter(
(item) =>
pinKey(item.category, item.store, item.title) !==
pinKey(args.category, args.store, args.title),
);
return {
...prev,
pinnedItems: args.pinned
? [
...rest,
{ category: args.category, store: args.store, title: args.title },
]
: rest,
};
});
if (args.category === "map") {
queryClient.setQueryData<CandidateMapData>(["candidate-map"], (prev) =>
prev
? {
...prev,
pinnedStores: args.pinned
? prev.pinnedStores.includes(args.store)
? prev.pinnedStores
: [...prev.pinnedStores, args.store]
: prev.pinnedStores.filter((name) => name !== args.store),
}
: prev,
);
}
setOpenItem(null);
return { prevEdition, prevMap };
},
onError: (error, _args, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
if (context?.prevMap) {
queryClient.setQueryData(["candidate-map"], context.prevMap);
}
setNotice(
error instanceof Error ? error.message : "ピン留めできませんでした。",
);
},
onSettled: invalidate,
});

const place = settings?.place ?? "磐田駅";
const radiusKm = settings?.radiusKm ?? 5;
const conditionChanged =
edition !== null && (edition.place !== place || edition.radiusKm !== radiusKm);
const showTutorial = Boolean(data) && (tutorialReopened || settings?.tutorialDone === false);

useEffect(() => {
setOpenItem(null);
}, [category, keyword]);

useEffect(() => {
if (openItem === null) return;
const onPointerDown = (event: PointerEvent) => {
const target = event.target as Element | null;
if (!target?.closest(`[data-swipe-row="${openItem.id}"]`)) {
setOpenItem(null);
}
};
document.addEventListener("pointerdown", onPointerDown);
return () => document.removeEventListener("pointerdown", onPointerDown);
}, [openItem]);

useEffect(() => {
if (openItem === null) return;
const onScroll = () => setOpenItem(null);
window.addEventListener("scroll", onScroll, { passive: true });
return () => window.removeEventListener("scroll", onScroll);
}, [openItem]);

useEffect(() => {
if (!undo) return;
const timer = setTimeout(() => setUndo(null), 12000);
return () => clearTimeout(timer);
}, [undo]);

const pinnedKeys = useMemo(
() =>
new Set(
(data?.pinnedItems ?? []).map((item) =>
pinKey(item.category, item.store, item.title),
),
),
[data],
);
const isPinnedItem = (item: Item) =>
pinnedKeys.has(pinKey(item.category, item.store, item.title));

const filtered = useMemo(() => {
if (!edition) return [];
const kw = keyword.trim().toLowerCase();
const matched = edition.items
.filter((item) => {
if (item.category !== category) return false;
// 新店はオープン日から1ヶ月間だけ表示する。
if (
item.category === "new_store" &&
!isNewStoreVisible(item, edition.dateIso)
) {
return false;
}
if (kw) {
const haystack = `${item.store} ${item.title} ${item.detail}`.toLowerCase();
if (!haystack.includes(kw)) return false;
}
return true;
})
.map((item) => {
// オープン前の新店は予告バッジで表示する。
if (item.category !== "new_store" || item.isPreview) return item;
const opening = newStoreOpeningDate(item.detail, edition.dateIso);
const editionTime = new Date(`${edition.dateIso}T00:00:00`).getTime();
return opening !== null && opening > editionTime
? { ...item, isPreview: true }
: item;
});
// セール is ordered by ending soonest (unknown end dates last,
// original order kept within the same end date). Other tabs keep
// their original order.
const ordered =
category === "sale"
? [...matched].sort((a, b) => {
const endA = itemEndDate(a.detail, edition.dateIso);
const endB = itemEndDate(b.detail, edition.dateIso);
if (endA === null && endB === null) return 0;
if (endA === null) return 1;
if (endB === null) return -1;
return endA - endB;
})
: matched;
// Pinned items stay fixed at the top; unpinning returns an item
// to its position in the order above.
return [
...ordered.filter((item) => isPinnedItem(item)),
...ordered.filter((item) => !isPinnedItem(item)),
];
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [edition, category, keyword, pinnedKeys]);

const backgroundCss =
ui.background === "none"
? null
: (BACKGROUND_PRESETS.find((p) => p.id === ui.background)?.css ??
`url("${ui.background}") center / cover no-repeat`);

const openDrawer = () => {
setDrawerSection("");
setDrawerOpen(true);
};

return (
<div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
<SafeAreaTopScrim backgroundColor="#ffd400" />
{backgroundCss && (
<div aria-hidden className="fixed inset-0" style={{ background: backgroundCss }}>
<div className="absolute inset-0 bg-[var(--veil)]" />
</div>
)}
{/* 案5「黄色ポップ」: カード状にせず、画面の端まで広がる黄色の帯。
ダークモードや背景画像でも黄色地に黒文字のまま。下端は斜めに切り、
drop-shadow で黒い縁を付ける。模様は文字の邪魔にならない濃さ。 */}
<header className="relative bg-[#ffd400] text-[#1a1a1a] [clip-path:polygon(0_0,100%_0,100%_calc(100%-8px),0_100%)] [filter:drop-shadow(0_3px_0_#1a1a1a)]">
<div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
<span className="absolute -right-2 top-6 rotate-12 text-[5rem] font-black leading-none text-black/10">
%
</span>
<span className="absolute left-[46%] top-1 h-2.5 w-2.5 rounded-full bg-white/50" />
<span className="absolute left-[58%] top-9 h-2 w-2 rounded-full bg-[#e0311e]/25" />
<span className="absolute left-[70%] top-3 h-3 w-3 rounded-full bg-[#0031d8]/20" />
<span className="absolute bottom-3 left-[38%] h-2 w-2 rounded-full bg-[#e0311e]/25" />
<span className="absolute bottom-5 left-[64%] h-2.5 w-2.5 rotate-45 bg-white/50" />
<span className="absolute left-[82%] top-12 h-2 w-2 rotate-45 bg-[#0031d8]/20" />
<span className="absolute bottom-2 left-[6%] h-2 w-2 rounded-full bg-white/50" />
</div>
<div className="relative mx-auto w-full max-w-3xl px-4 pb-5 pt-3">
<div className="flex items-center justify-between gap-2">
<h1 className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 pt-1">
<span className="whitespace-nowrap text-[clamp(1.35rem,5.5vw,2.1rem)] font-black leading-[1.25] tracking-tight">
近所の
<span className="text-[1.14em] text-[#e0311e] [text-shadow:2px_2px_0_#ffffff]">
オトク
</span>
情報
</span>
{edition && (
<span className="inline-block shrink-0 -rotate-3 whitespace-nowrap rounded-md border-2 border-[#1a1a1a] bg-white px-2 py-0 text-[clamp(0.85rem,3.8vw,1rem)] font-black leading-[1.5] shadow-[2px_2px_0_#1a1a1a]">
{edition.dateLabel}
</span>
)}
</h1>
<button
type="button"
aria-label="設定を開く"
onClick={() => openDrawer()}
className="-mr-1 flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full border-2 border-[#1a1a1a] bg-white/60 text-[#1a1a1a] shadow-[2px_2px_0_#1a1a1a] hover:bg-white [&_svg]:size-6"
>
<Settings aria-hidden />
</button>
</div>
<div className="mt-0.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
<p className="inline-block max-w-full break-words rounded-full bg-[#1a1a1a] px-4 py-1.5 text-sm font-bold leading-[1.5] text-[#ffd400] [overflow-wrap:anywhere]">
{place}から半径{radiusKm}km
</p>
</div>
</div>
</header>
<div
className={`relative mx-auto w-full max-w-3xl px-4 ${undo ? "pb-32" : "pb-10"}`}
>
{notice && (
<p role="status" className="mt-3 text-sm leading-[1.5]">
{notice}
</p>
)}
{conditionChanged && edition && (
<p
role="status"
className="mt-3 rounded-[var(--radius)] bg-[var(--warn-bg)] px-3 py-2 text-base font-bold leading-[1.5] text-[var(--warn-text)]"
>
条件が変わりました。表示中は{edition.place}から半径{edition.radiusKm}
kmの情報です。次回の更新で新しい条件の情報に変わります。
</p>
)}

<main>
{query.isPending && <p className="py-10 text-base">読み込み中…</p>}
{query.isError && (
<div className="py-10">
<p className="text-base font-bold">読み込めませんでした。</p>
<Button className="mt-3" onClick={() => query.refetch()}>
再試行
</Button>
</div>
)}
{data && (
<div className="mt-4">
<TabsList label="カテゴリ">
{CATEGORIES.map((c) => (
<TabsTrigger
key={c.key}
active={!showMap && category === c.key}
onClick={() => {
setCategory(c.key);
setShowMap(false);
}}
>
{c.label}
</TabsTrigger>
))}
<TabsTrigger active={showMap} onClick={() => setShowMap(true)}>
地図
</TabsTrigger>
</TabsList>
</div>
)}
{data && showMap && (
<CandidateMap
themeMode={ui.themeMode}
onExclude={(store) => excludeStore.mutate(store)}
onTogglePin={(store, pinned) =>
setPinned.mutate({ category: "map", store, title: "", pinned })
}
onFallbackMissing={scheduleFallbackRegen}
/>
)}
{data && !showMap && !edition && (
<div className="py-10">
<p className="text-base">まだ情報がありません。毎朝の自動更新で情報が入ります。</p>
</div>
)}
{edition && !showMap && (
<>
<div className="mt-3">
<div className="relative w-full">
<Search
aria-hidden
className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-[var(--dim)]"
/>
<Input
aria-label="店名・内容で検索"
placeholder="店名・内容で検索"
value={keyword}
onChange={(event) => setKeyword(event.target.value)}
className="pl-10"
/>
</div>
</div>

{filtered.length === 0 ? (
<div className="py-10">
<p className="text-base">
{CATEGORIES.find((c) => c.key === category)?.label ?? ""}
の中で、条件に合う項目がありません。
</p>
{keyword.trim() && (
<Button
variant="outline"
className="mt-3"
onClick={() => setKeyword("")}
>
絞り込みを解除
</Button>
)}
</div>
) : (
CATEGORIES.filter((c) => category === c.key).map((c) => {
const items = filtered;
return (
<section key={c.key} aria-label={c.label} className="mt-3">
<ul className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
{items.map((item) => (
<SwipeRow
key={item.id}
item={item}
open={openItem?.id === item.id ? openItem.side : null}
onOpenChange={(side) =>
setOpenItem(side ? { id: item.id, side } : null)
}
onHideSale={() =>
hideSale.mutate({
store: item.store,
title: item.title,
detail: item.detail,
})
}
pinnedToTop={isPinnedItem(item)}
onTogglePin={() =>
setPinned.mutate({
category: item.category,
store: item.store,
title: item.title,
pinned: !isPinnedItem(item),
})
}
failed={failedImages.has(item.id)}
onFail={() =>
setFailedImages((prev) => new Set(prev).add(item.id))
}
/>
))}
</ul>
</section>
);
})
)}

</>
)}
</main>

{/* Footer under the セール tab: the sales hidden with
このセールを非表示, each restorable from here. The store itself
stays on the watch list. */}
{data && !showMap && category === "sale" && (
<footer aria-label="非表示にしたセール" className="mt-8">
<h2 className="text-base font-bold leading-[1.5]">
非表示にしたセール（{data.hiddenSales.length}件）
</h2>
{data.hiddenSales.length === 0 ? (
<p className="mt-1 text-base leading-[1.7] text-[var(--dim)]">
非表示にしたセールはありません。セールを左にフリックして「このセールを非表示」を押すと、ここに入ります。お店は監視リストに残ります。
</p>
) : (
<ul className="mt-1 divide-y divide-[var(--border)] border-y border-[var(--border)]">
{data.hiddenSales.map((row) => (
<li
key={`${row.store}\u0000${row.title}`}
className="flex min-h-11 items-center gap-2 px-1 py-1"
>
<span className="min-w-0 flex-1">
<span className="block break-words text-base font-bold leading-[1.5]">
{row.store}
</span>
{(row.title || row.detail) && (
<span className="block break-words text-sm leading-[1.5] text-[var(--dim)]">
{row.title || row.detail}
</span>
)}
</span>
<Button
variant="outline"
size="sm"
aria-label={`${row.store}のセール${row.title ? `「${row.title}」` : ""}を戻す`}
onClick={() =>
restoreHiddenSale.mutate({ store: row.store, title: row.title })
}
>
戻す
</Button>
</li>
))}
</ul>
)}
</footer>
)}

{/* Footer under the 地図 tab: the stores removed with
リストから外す, same contents as 設定の「リストから外したお店」,
each restorable from here. イベント / 新店 have no footer. */}
{data && showMap && (
<footer aria-label="リストから外したお店" className="mt-8">
<h2 className="text-base font-bold leading-[1.5]">
リストから外したお店（{data.excludedStores.length}件）
</h2>
{data.excludedStores.length === 0 ? (
<p className="mt-1 text-base leading-[1.7] text-[var(--dim)]">
リストから外したお店はありません。「地図」タブの一覧で「リストから外す」ボタンを押すと、ここに入ります。
</p>
) : (
<ul className="mt-1 divide-y divide-[var(--border)] border-y border-[var(--border)]">
{data.excludedStores.map((store) => (
<li
key={store}
className="flex min-h-11 items-center gap-2 px-1 py-1"
>
<span className="min-w-0 flex-1 break-words text-base leading-[1.5]">
{store}
</span>
<Button
variant="outline"
size="sm"
aria-label={`${store}をリストに戻す`}
onClick={() => restoreStore.mutate(store)}
>
戻す
</Button>
</li>
))}
</ul>
)}
</footer>
)}
</div>

{undo && (
<div
role="status"
className="fixed inset-x-4 bottom-safe-offset-4 z-50 mx-auto flex max-w-lg items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 shadow-xl"
>
<p className="min-w-0 flex-1 break-words text-base font-bold leading-[1.5]">
{undo.kind === "exclude"
? `「${undo.store}」をリストから外しました`
: `「${undo.store}」のセールを非表示にしました`}
</p>
<Button
size="sm"
disabled={restoreStore.isPending || restoreHiddenSale.isPending}
onClick={() =>
undo.kind === "exclude"
? restoreStore.mutate(undo.store)
: restoreHiddenSale.mutate({ store: undo.store, title: undo.title })
}
>
取り消し
</Button>
<Button
variant="ghost"
size="icon"
aria-label="閉じる"
onClick={() => setUndo(null)}
>
<X aria-hidden />
</Button>
</div>
)}

<SettingsDrawer
open={drawerOpen}
onOpenChange={setDrawerOpen}
section={drawerSection}
onSectionChange={setDrawerSection}
ui={ui}
onUiChange={setUi}
place={place}
radiusKm={radiusKm}
onSavePlace={(p, r) => updateSettings.mutate({ place: p, radiusKm: r })}
savingPlace={updateSettings.isPending}
onReopenTutorial={() => {
setDrawerOpen(false);
setTutorialReopened(true);
}}
onNotice={setNotice}
excludedStores={data?.excludedStores ?? []}
onRestoreStore={(store) => restoreStore.mutate(store)}
/>

{showTutorial && settings && (
<Tutorial
initialPlace={tutorialReopened ? place : "磐田駅"}
initialRadiusKm={tutorialReopened ? radiusKm : 5}
reopened={tutorialReopened}
saving={completeTutorial.isPending}
onStart={(p, r) => completeTutorial.mutate({ place: p, radiusKm: r })}
onSkip={() => {
if (tutorialReopened) {
setTutorialReopened(false);
} else {
completeTutorial.mutate({ place: "磐田駅", radiusKm: 5 });
}
}}
/>
)}
</div>
);
}

const SWIPE_BUTTON_WIDTH = 112;
// Second stage (direct execution, skipping the button tap) starts only
// once the swipe passes half the card width. Up to half — however fast
// the flick — releasing leaves the button showing instead. Speed never
// executes on its own; only distance past half the card does.
const SWIPE_EXECUTE_FRACTION = 0.5;

type RevealSide = "left" | "pin";

// Shared two-stage swipe row: a flick up to half the card width (or
// ArrowLeft/ArrowRight) reveals the action button to tap; swiping past
// half the card width executes the action directly on release.
// Flicking left is the left action when the row
// has one (only セール cards: このセールを非表示）; flicking right is
// ピン留め on every tab. Hiding a sale leaves an undo bar;
// pinning shows no notification (the same swipe unpins).
// Button colors sit
// midway between pale and strong, with dark readable text. A pinned
// row is marked by a blue band on the card's left edge plus a pin icon
// by the store name, not a badge. イベント / 新店 cards and the map
// tab's watch-list rows have no left action: they can be pinned but
// never hidden or removed by flicking (the map rows carry an
// always-visible リストから外す button instead).
function SwipeReveal({
rowId,
store,
open,
onOpenChange,
canLeftAction = false,
leftLabel,
leftAriaLabel,
leftWidth = SWIPE_BUTTON_WIDTH,
onLeftAction,
pinnedToTop,
onTogglePin,
mainControlRef,
children,
}: {
rowId: string | number;
store: string;
open: RevealSide | null;
onOpenChange: (open: RevealSide | null) => void;
canLeftAction?: boolean;
leftLabel?: string;
leftAriaLabel?: string;
leftWidth?: number;
onLeftAction?: () => void;
pinnedToTop: boolean;
onTogglePin: () => void;
mainControlRef: RefObject<HTMLElement | null>;
children: ReactNode;
}) {
const targetOffset = (side: RevealSide | null) =>
side === "left" ? leftWidth : side === "pin" ? -SWIPE_BUTTON_WIDTH : 0;
const contentRef = useRef<HTMLDivElement>(null);
const buttonRef = useRef<HTMLButtonElement>(null);
// Current reveal amount in px (0 = closed, +leftWidth = left action
// open, -SWIPE_BUTTON_WIDTH = ピン留め open). Kept in
// a ref and written straight to the DOM so the card tracks the
// finger 1:1 with no React re-render in between.
const offsetRef = useRef(targetOffset(open));
// Unresisted drag position, for the large-flick execute threshold:
// past the button width the card itself only follows with resistance,
// so the finger's real travel is tracked separately.
const rawRef = useRef(targetOffset(open));
// Card width, measured from the row itself, for the half-width execute
// threshold. Refreshed on pointer down and on every render, so a
// rotation or resize between gestures is picked up.
const rowWidthRef = useRef(0);
const executeThreshold = () =>
rowWidthRef.current > 0
? rowWidthRef.current * SWIPE_EXECUTE_FRACTION
: Number.POSITIVE_INFINITY;
const openRef = useRef(open);
openRef.current = open;
const frameRef = useRef<number | null>(null);
const gesture = useRef<{
pointerId: number;
startX: number;
startY: number;
startOffset: number;
locked: boolean;
dead: boolean;
moved: number;
samples: Array<{ t: number; offset: number }>;
} | null>(null);
const suppressClick = useRef(false);
const keyboardOpen = useRef(false);
// The revealed button is only in the DOM while the row is
// revealing/open, so there is no invisible control when closed.
// Keyboard users open the row with ArrowLeft / ArrowRight on the
// item link, then Tab to the button (it takes focus on open).
const [revealedSide, setRevealedSide] = useState<RevealSide | null>(open);
const revealedRef = useRef<RevealSide | null>(open);
// Set when this row's own gesture flips `open`, so the effect below does
// not restart the spring without the release velocity.
const selfChange = useRef(false);

const render = (offset: number) => {
offsetRef.current = offset;
if (offset === 0) rawRef.current = 0;
// A few px of spring overshoot past closed must not flash the
// other side's button, so the side only switches beyond 4px.
const side: RevealSide | null =
offset > 4 ? "left" : offset < -4 ? "pin" : null;
if (side && side !== revealedRef.current) {
revealedRef.current = side;
setRevealedSide(side);
} else if (offset === 0 && revealedRef.current && !gesture.current?.locked) {
revealedRef.current = null;
setRevealedSide(null);
}
const content = contentRef.current;
if (content) {
if (content.clientWidth > 0) rowWidthRef.current = content.clientWidth;
content.style.transform = `translate3d(${-offset}px, 0, 0)`;
}
const button = buttonRef.current;
if (button) {
// Revealed by clipping at its fixed width, so its text never
// stretches. Dragged past that width, the button expands to fill
// the revealed space and deepens in color once the swipe passes
// half the card width, so releasing there visibly means
// "execute now" rather than "show the button".
if (revealedRef.current === "pin") {
const hidden = Math.max(0, SWIPE_BUTTON_WIDTH + offset);
button.style.width = `${Math.max(SWIPE_BUTTON_WIDTH, -offset)}px`;
button.style.clipPath = `inset(0 ${hidden}px 0 0)`;
button.style.visibility = offset < 0 ? "visible" : "hidden";
const executing = rawRef.current < -executeThreshold();
button.style.backgroundColor = executing ? "#7aa2f0" : "";
button.style.color = executing ? "#0b2566" : "";
} else {
const hidden = Math.max(0, leftWidth - offset);
button.style.width = `${Math.max(leftWidth, offset)}px`;
button.style.clipPath = `inset(0 0 0 ${hidden}px)`;
button.style.visibility = offset > 0 ? "visible" : "hidden";
const executing = rawRef.current > executeThreshold();
button.style.backgroundColor = executing ? "#e5736b" : "";
button.style.color = executing ? "#5f0f08" : "";
}
}
};

const stopAnimation = () => {
if (frameRef.current !== null) {
cancelAnimationFrame(frameRef.current);
frameRef.current = null;
}
};

// Critically damped spring toward the target, starting from the release
// velocity: fast flicks carry through, slow releases settle gently,
// with no overshoot bounce.
const springTo = (target: number, initialVelocity: number) => {
stopAnimation();
if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
render(target);
return;
}
let position = offsetRef.current;
let velocity = initialVelocity; // px per second, + = opening
let last = performance.now();
const stiffness = 300;
const damping = 2 * Math.sqrt(stiffness) * 0.92;
const step = (now: number) => {
const dt = Math.min(0.032, Math.max(0.001, (now - last) / 1000));
last = now;
const acceleration = -stiffness * (position - target) - damping * velocity;
velocity += acceleration * dt;
position += velocity * dt;
if (Math.abs(position - target) < 0.5 && Math.abs(velocity) < 12) {
frameRef.current = null;
render(target);
return;
}
render(position);
frameRef.current = requestAnimationFrame(step);
};
frameRef.current = requestAnimationFrame(step);
};

// Animate when open state changes from outside the gesture (another row
// opened, tap elsewhere, keyboard focus).
const firstRender = useRef(true);
useEffect(() => {
if (firstRender.current) {
firstRender.current = false;
render(targetOffset(open));
return;
}
if (selfChange.current) {
selfChange.current = false;
return;
}
if (!gesture.current?.locked) {
springTo(targetOffset(open), 0);
}
 // eslint-disable-next-line react-hooks/exhaustive-deps
}, [open]);

useEffect(() => stopAnimation, []);

useEffect(() => {
if (revealedSide) {
render(offsetRef.current);
if (keyboardOpen.current) {
keyboardOpen.current = false;
buttonRef.current?.focus();
}
}
 // eslint-disable-next-line react-hooks/exhaustive-deps
}, [revealedSide]);

const releaseVelocity = (samples: Array<{ t: number; offset: number }>) => {
const now = performance.now();
const recent = samples.filter((s) => now - s.t <= 90);
const first = recent[0];
const lastSample = recent[recent.length - 1];
if (!first || !lastSample || lastSample.t - first.t < 8) return 0;
return ((lastSample.offset - first.offset) / (lastSample.t - first.t)) * 1000;
};

const endGesture = () => {
const current = gesture.current;
gesture.current = null;
if (!current?.locked) return;
if (current.moved > 6) suppressClick.current = true;
const velocity = releaseVelocity(current.samples);
// Project where the flick is heading; a light flick opens, a slow
// drag back closes, regardless of the exact release position.
const projected = offsetRef.current + velocity * 0.16;
// Second stage: swiping past half the card width executes directly
// instead of leaving the button open. Judged only by the swipe's real
// travel (rawRef) — never by flick speed or projected travel, so a
// fast short flick still stops at the button stage. Only from closed
// or from the same side open, so a big flick that closes one side
// never fires the other side's action. The undo bar covers mistaken
// hides.
const threshold = executeThreshold();
const executeLeft =
canLeftAction && current.startOffset >= 0 && rawRef.current > threshold;
const executePin = current.startOffset <= 0 && rawRef.current < -threshold;
if (executeLeft || executePin) {
selfChange.current = true;
onOpenChange(null);
springTo(0, 0);
if (executeLeft) {
onLeftAction?.();
} else {
onTogglePin();
}
return;
}
const nextOpen: RevealSide | null =
canLeftAction && projected > leftWidth / 2
? "left"
: projected < -SWIPE_BUTTON_WIDTH / 2
? "pin"
: null;
if (nextOpen !== openRef.current) {
selfChange.current = true;
onOpenChange(nextOpen);
}
springTo(targetOffset(nextOpen), velocity);
};

return (
<li data-swipe-row={rowId} className="relative overflow-hidden">
{revealedSide === "left" && canLeftAction && (
<button
ref={buttonRef}
type="button"
aria-label={leftAriaLabel ?? leftLabel}
onClick={() => onLeftAction?.()}
onFocus={() => {
if (openRef.current !== "left") onOpenChange("left");
}}
onKeyDown={(event) => {
if (event.key === "Escape" || event.key === "ArrowRight") {
event.preventDefault();
onOpenChange(null);
mainControlRef.current?.focus();
}
}}
className="absolute inset-y-0 right-0 flex items-center justify-center bg-[#f6c1bb] px-2 text-center text-base font-bold leading-[1.5] text-[#7a1710]"
style={{ width: leftWidth, clipPath: `inset(0 0 0 ${leftWidth}px)` }}
>
{leftLabel}
</button>
)}
{revealedSide === "pin" && (
<button
ref={buttonRef}
type="button"
aria-label={
pinnedToTop ? `ピン留めを外す：${store}` : `ピン留めする：${store}`
}
aria-pressed={pinnedToTop}
onClick={() => {
onOpenChange(null);
onTogglePin();
}}
onFocus={() => {
if (openRef.current !== "pin") onOpenChange("pin");
}}
onKeyDown={(event) => {
if (event.key === "Escape" || event.key === "ArrowLeft") {
event.preventDefault();
onOpenChange(null);
mainControlRef.current?.focus();
}
}}
className="absolute inset-y-0 left-0 flex items-center justify-center gap-1 bg-[#bcd2fb] px-2 text-base font-bold leading-[1.5] text-[#173a8f]"
style={{ width: SWIPE_BUTTON_WIDTH, clipPath: `inset(0 ${SWIPE_BUTTON_WIDTH}px 0 0)` }}
>
<Pin aria-hidden className="size-5 shrink-0" />
{pinnedToTop ? "ピン留めを外す" : "ピン留め"}
</button>
)}
<div
ref={contentRef}
className="relative touch-pan-y select-none will-change-transform"
onKeyDown={(event) => {
if (event.key === "ArrowLeft") {
if (openRef.current === "pin") {
event.preventDefault();
onOpenChange(null);
} else if (!openRef.current && canLeftAction) {
event.preventDefault();
keyboardOpen.current = true;
onOpenChange("left");
}
} else if (event.key === "ArrowRight") {
if (openRef.current === "left") {
event.preventDefault();
onOpenChange(null);
} else if (!openRef.current) {
event.preventDefault();
keyboardOpen.current = true;
onOpenChange("pin");
}
}
}}
onPointerDown={(event) => {
if (event.pointerType === "mouse" && event.button !== 0) return;
stopAnimation();
if (event.currentTarget.clientWidth > 0) {
rowWidthRef.current = event.currentTarget.clientWidth;
}
gesture.current = {
pointerId: event.pointerId,
startX: event.clientX,
startY: event.clientY,
startOffset: offsetRef.current,
locked: false,
dead: false,
moved: 0,
samples: [{ t: performance.now(), offset: offsetRef.current }],
};
rawRef.current = offsetRef.current;
}}
onPointerMove={(event) => {
const current = gesture.current;
if (!current || current.pointerId !== event.pointerId || current.dead) return;
const dx = event.clientX - current.startX;
const dy = event.clientY - current.startY;
if (!current.locked) {
if (Math.abs(dx) > 3 && Math.abs(dx) > Math.abs(dy)) {
current.locked = true;
try {
event.currentTarget.setPointerCapture(event.pointerId);
} catch {
// Pointer capture is best-effort; the gesture still tracks.
}
} else if (Math.abs(dy) > 3 && Math.abs(dy) >= Math.abs(dx)) {
// Vertical intent: hand the gesture to page scrolling.
current.dead = true;
return;
} else {
return;
}
}
current.moved = Math.max(current.moved, Math.abs(dx));
// 1:1 with the finger up to the execute threshold (half the card
// width), so the card itself visibly reaches the halfway stage;
// gentle resistance beyond it so it never feels stuck or jumps.
const raw = current.startOffset - dx;
rawRef.current = raw;
const threshold = executeThreshold();
// Travel range: -threshold (ピン留め) to +threshold (left action),
// or only to 0 when this row has no left action （イベント / 新店 /
// 地図）. On a very narrow card the button width can exceed the
// threshold; the button still reveals 1:1 to its full width.
const maxOffset = canLeftAction ? Math.max(leftWidth, threshold) : 0;
const minOffset = -Math.max(SWIPE_BUTTON_WIDTH, threshold);
const resisted =
raw > maxOffset
? maxOffset + (raw - maxOffset) * 0.32
: raw < minOffset
? minOffset + (raw - minOffset) * 0.32
: raw;
current.samples.push({ t: performance.now(), offset: resisted });
if (current.samples.length > 24) current.samples.shift();
render(resisted);
}}
onPointerUp={endGesture}
onPointerCancel={endGesture}
onClickCapture={(event) => {
if (suppressClick.current) {
suppressClick.current = false;
event.preventDefault();
event.stopPropagation();
return;
}
if (openRef.current) {
event.preventDefault();
event.stopPropagation();
onOpenChange(null);
}
}}
>
{pinnedToTop && (
<span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 z-10 w-1 bg-[#7aa2f0]" />
)}
{children}
</div>
</li>
);
}

function SwipeRow({
item,
open,
onOpenChange,
onHideSale,
pinnedToTop,
onTogglePin,
failed,
onFail,
}: {
item: Item;
open: RevealSide | null;
onOpenChange: (open: RevealSide | null) => void;
onHideSale: () => void;
pinnedToTop: boolean;
onTogglePin: () => void;
failed: boolean;
onFail: () => void;
}) {
const linkRef = useRef<HTMLAnchorElement>(null);
const [copyState, setCopyState] = useState<"idle" | "done" | "failed">("idle");
const copyTimer = useRef<number | null>(null);
useEffect(
() => () => {
if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
},
[],
);
const copyCoupon = async () => {
if (!item.couponCode) return;
let ok = false;
try {
await navigator.clipboard.writeText(item.couponCode);
ok = true;
} catch {
try {
const area = document.createElement("textarea");
area.value = item.couponCode;
area.style.position = "fixed";
area.style.opacity = "0";
document.body.appendChild(area);
area.select();
ok = document.execCommand("copy");
area.remove();
} catch {
ok = false;
}
}
setCopyState(ok ? "done" : "failed");
if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
copyTimer.current = window.setTimeout(() => setCopyState("idle"), 2500);
};
const { period, description } = parseDetail(item.detail);
const deal = extractDeal(item.title, description);
const urgency = periodUrgency(item.detail);
// Only a period ending today or tomorrow becomes a colored pill;
// every other period is plain bold text.
const periodClass =
urgency === "today"
? "inline-block max-w-full break-words rounded-full border border-[#e0311e]/50 bg-[#ffd9d2] px-3 py-0.5 text-base font-black leading-[1.5] tabular-nums text-[#8f1d12] [overflow-wrap:anywhere]"
: urgency === "tomorrow"
? "inline-block max-w-full break-words rounded-full border border-[#d9a400]/60 bg-[#ffec99] px-3 py-0.5 text-base font-black leading-[1.5] tabular-nums text-[#5c4300] [overflow-wrap:anywhere]"
: "inline-block max-w-full break-words text-base font-bold leading-[1.5] tabular-nums [overflow-wrap:anywhere]";

// このセールを非表示 (left flick) is only for セール items: it hides
// that one sale and the store stays on the watch list. イベント and
// 新店 items cannot be hidden or removed: no left flick, no button,
// no ArrowLeft reveal. Removing a store from the list （リストから
// 外す） is only on the map tab, as an always-visible button.
// ピン留め (right flick) works on every tab.
const canHide = item.category === "sale";

const card = (
<>
<a
ref={linkRef}
href={item.url}
target="_blank"
rel="noreferrer"
draggable={false}
className={`${CARD_GRID_CLASS} min-w-0 flex-1 px-1 pt-3 ${item.couponCode ? "pb-1.5" : "pb-3"}`}
>
<ItemThumbnail item={item} failed={failed} onFail={onFail} />
<span className="min-w-0">
{/* Store / content / period / notes, all starting at the same
left edge. The price or discount sits large on the right and is
taken out of the content, so it is never shown twice. Empty rows
are skipped, so an item without notes ends at the period. */}
<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
<span className="min-w-0 break-words text-base font-bold leading-[1.5] [overflow-wrap:anywhere]">
{item.store}
</span>
{pinnedToTop && (
<>
<Pin aria-hidden className="size-4 shrink-0 text-[#2f4a9e]" />
<span className="sr-only">ピン留め中</span>
</>
)}
</span>
{deal.title && (
<span className="mt-0.5 block break-words text-base leading-[1.5] [overflow-wrap:anywhere]">
{deal.title}
</span>
)}
{(period.length > 0 || item.isPreview || item.isNew) && (
<span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
{period.length > 0 && (
<span
className={periodClass}
>
{period.map((segment, index) => (
<span key={index}>
{segment}
{index < period.length - 1 && "・"}
</span>
))}
{urgency && (
<span className="sr-only">
{urgency === "today" ? "（本日終了）" : "（明日終了）"}
</span>
)}
</span>
)}
{item.isNew && <Badge variant="ok">新着</Badge>}
{item.isPreview && <Badge variant="secondary">予告</Badge>}
</span>
)}
{deal.description && (
<span className="mt-1 block break-words text-sm leading-[1.5] text-[var(--dim)] [overflow-wrap:anywhere]">
<HighlightedText text={deal.description} />
</span>
)}
</span>
{/* Price/discount area: fixed proportion, right-aligned, always
reserved so the information area keeps its width. Long text wraps
at a readable size instead of shrinking or widening the area. */}
<span
className="min-w-0 pt-0.5 text-right"
style={{ containerType: "inline-size" }}
>
{deal.main && (
<span
className="block break-words font-black leading-[1.15] tabular-nums text-[var(--danger)] [overflow-wrap:anywhere]"
style={{ fontSize: fitPriceFontSize(deal.main, 1.9, 1.05) }}
>
{deal.main}
</span>
)}
{deal.sub && (
<span
className="mt-0.5 block break-words font-bold leading-[1.4] tabular-nums text-[var(--dim)] [overflow-wrap:anywhere]"
style={{ fontSize: fitPriceFontSize(deal.sub, 1, 0.85) }}
>
{deal.sub}
</span>
)}
<span className="sr-only">
{canHide
? "左矢印キーで「このセールを非表示」、右矢印キーで「ピン留め」ボタンを表示できます"
: "右矢印キーで「ピン留め」ボタンを表示できます"}
</span>
</span>
</a>
{item.couponCode && (
<div className="pb-3 pl-[calc(23%+0.25rem)] pr-1">
<button
type="button"
aria-label={`${item.store}のクーポンコード ${item.couponCode} をコピー`}
onClick={copyCoupon}
className="inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-[var(--radius)] border border-dashed border-[var(--border-strong)] bg-[var(--surface-alt)] px-3 py-1 text-left"
>
<span className="text-sm font-bold leading-[1.5] text-[var(--dim)]">
クーポンコード
</span>
<span className="break-all text-base font-bold leading-[1.5] tracking-wide">
{item.couponCode}
</span>
<span
role="status"
className="inline-flex items-center gap-1 text-sm font-bold leading-[1.5] text-[var(--link)]"
>
{copyState === "done" ? (
<>
<Check aria-hidden className="size-4" />
コピーしました
</>
) : copyState === "failed" ? (
"コピーできませんでした"
) : (
<>
<Copy aria-hidden className="size-4" />
コピー
</>
)}
</span>
</button>
</div>
)}
</>
);

return (
<SwipeReveal
rowId={item.id}
store={item.store}
open={open}
onOpenChange={onOpenChange}
canLeftAction={canHide}
leftLabel="このセールを非表示"
leftAriaLabel={`このセールを非表示：${item.store}${item.title ? `「${item.title}」` : ""}`}
leftWidth={144}
onLeftAction={onHideSale}
pinnedToTop={pinnedToTop}
onTogglePin={onTogglePin}
mainControlRef={linkRef}
>
{card}
</SwipeReveal>
);
}

function ItemThumbnail({
item,
failed,
onFail,
}: {
item: Item;
failed: boolean;
onFail: () => void;
}) {
if (item.imageUrl && !failed) {
return (
<img
src={item.imageUrl}
alt={item.store}
loading="lazy"
draggable={false}
onError={onFail}
className="aspect-[21/17] w-full min-w-0 rounded-[var(--radius)] border border-[var(--border)] bg-white object-contain"
/>
);
}
const initial = Array.from(item.store.trim())[0] ?? "";
return (
<span
aria-hidden
className="flex aspect-[21/17] w-full min-w-0 items-center justify-center rounded-[var(--radius)] border border-[var(--border)] bg-[var(--accent-soft)] text-[var(--accent)]"
>
<span className="text-2xl font-bold leading-none">{initial}</span>
</span>
);
}

function PlaceFields({
place,
radiusKm,
onPlaceChange,
onRadiusChange,
idPrefix,
}: {
place: string;
radiusKm: number;
onPlaceChange: (place: string) => void;
onRadiusChange: (radiusKm: number) => void;
idPrefix: string;
}) {
return (
<div>
<label htmlFor={`${idPrefix}-place`} className="block text-base font-bold leading-[1.5]">
場所（駅名・地名・住所）
</label>
<Input
id={`${idPrefix}-place`}
value={place}
maxLength={100}
onChange={(event) => onPlaceChange(event.target.value)}
placeholder="例：磐田駅、浜松駅"
className="mt-1"
/>
<label htmlFor={`${idPrefix}-radius`} className="mt-4 block text-base font-bold leading-[1.5]">
距離：半径{radiusKm}km
</label>
<Slider
id={`${idPrefix}-radius`}
aria-label="半径（km）"
min={1}
max={20}
step={1}
value={radiusKm}
onValueChange={onRadiusChange}
/>
<div aria-hidden className="flex justify-between text-sm text-[var(--dim)]">
<span>1km</span>
<span>20km</span>
</div>
<p role="status" className="mt-2 text-base font-bold leading-[1.5]">
{place.trim() || "場所未入力"}から半径{radiusKm}km
</p>
</div>
);
}

function Tutorial({
initialPlace,
initialRadiusKm,
reopened,
saving,
onStart,
onSkip,
}: {
initialPlace: string;
initialRadiusKm: number;
reopened: boolean;
saving: boolean;
onStart: (place: string, radiusKm: number) => void;
onSkip: () => void;
}) {
const [place, setPlace] = useState(initialPlace);
const [radiusKm, setRadiusKm] = useState(initialRadiusKm);
const [error, setError] = useState("");
return (
<div className="fixed inset-0 z-[60] flex items-end justify-center bg-[var(--overlay)] p-4 pb-safe sm:items-center">
<div
role="dialog"
aria-modal="true"
aria-label="チュートリアル"
className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-xl bg-[var(--surface)] p-5 text-[var(--text)] shadow-xl"
>
<h2 className="text-xl font-bold leading-[1.5]">近所のオトク情報の場所と距離</h2>
<p className="mt-3 text-base leading-[1.7]">
選んだ場所から選んだ半径以内のお得情報（セール・イベント・新店）を、毎朝更新して表示します。セールは割引率25%以上のものだけを載せ、公式X（旧Twitter）のクーポンやキャンペーンも含みます。まだ始まっていない予告も、内容に合うカテゴリに「予告」バッジ付きで入ります。
</p>
<div className="mt-4">
<PlaceFields
idPrefix="tutorial"
place={place}
radiusKm={radiusKm}
onPlaceChange={setPlace}
onRadiusChange={setRadiusKm}
/>
</div>
{error && (
<p role="alert" className="mt-2 text-base font-bold text-[var(--warn-text)]">
{error}
</p>
)}
<p className="mt-3 text-base leading-[1.7]">
項目を右にフリックすると「ピン留め」ボタンが出て、タップでそのタブの一覧の先頭に固定できます。カードの半分を超えて右にフリックすると、そのままピン留めされます（半分まではボタン表示です）。もう一度同じ操作で外すと元の位置に戻ります。ピン留めは保存され、自動更新で一覧が入れ替わっても、同じお店・同じ内容の項目があれば先頭に残ります。「セール」タブでは、左にフリックして「このセールを非表示」ボタンをタップするか、カードの半分を超えて左にフリックすると、そのセールだけを消せます（半分まではボタン表示です）。お店は監視リストに残り、非表示にしたセールは画面下の「非表示にしたセール」から戻せます。お店自体をリストから外すのは「地図」タブだけで、一覧の「リストから外す」ボタンで外せます。外したお店は「地図」タブの画面下の「リストから外したお店」か、設定の「リストから外したお店」から戻せます（「イベント」と「新店」では非表示もリストから外すこともできません）。セールは終了が近い順、「地図」タブのお店の一覧は、選んだ場所から近い順とジャンル別（ジャンルの中は近い順）を切り替えられます。新店はオープン前は予告で表示し、オープン日から1ヶ月間表示します。監視しているお店（監視リスト）は「地図」タブで、場所を中心に半径の円とピンを表示します。
</p>
<p className="mt-3 text-base leading-[1.7]">あとから設定で変えられます。</p>
<div className="mt-5 flex flex-col gap-2">
<Button
disabled={saving}
onClick={() => {
if (!place.trim()) {
setError("場所を入力してください。");
return;
}
onStart(place.trim(), radiusKm);
}}
>
この条件で始める
</Button>
<Button variant="outline" disabled={saving} onClick={onSkip}>
{reopened ? "閉じる" : "初期値のまま始める"}
</Button>
</div>
</div>
</div>
);
}

function DrawerRow({
icon,
label,
expanded,
onToggle,
children,
}: {
icon: React.ReactNode;
label: string;
expanded: boolean;
onToggle: () => void;
children?: React.ReactNode;
}) {
return (
<div className="border-b border-[var(--border)]">
<button
type="button"
aria-expanded={children ? expanded : undefined}
onClick={onToggle}
className="flex min-h-11 w-full items-center gap-3 px-4 py-3 text-left text-base font-bold leading-[1.5] hover:bg-[var(--surface-alt)] [&_svg]:size-5 [&_svg]:shrink-0"
>
{icon}
<span className="min-w-0 flex-1">{label}</span>
</button>
{children && expanded && <div className="px-4 pb-4">{children}</div>}
</div>
);
}

function SettingsDrawer({
open,
onOpenChange,
section,
onSectionChange,
ui,
onUiChange,
place,
radiusKm,
onSavePlace,
savingPlace,
onReopenTutorial,
onNotice,
excludedStores,
onRestoreStore,
}: {
open: boolean;
onOpenChange: (open: boolean) => void;
section: string;
onSectionChange: (section: string) => void;
ui: UiSettings;
onUiChange: (ui: UiSettings) => void;
place: string;
radiusKm: number;
onSavePlace: (place: string, radiusKm: number) => void;
savingPlace: boolean;
onReopenTutorial: () => void;
onNotice: (notice: string) => void;
excludedStores: string[];
onRestoreStore: (store: string) => void;
}) {
const [draftPlace, setDraftPlace] = useState(place);
const [draftRadius, setDraftRadius] = useState(radiusKm);
const [placeError, setPlaceError] = useState("");
const fileRef = useRef<HTMLInputElement>(null);

useEffect(() => {
if (open) {
setDraftPlace(place);
setDraftRadius(radiusKm);
setPlaceError("");
}
}, [open, place, radiusKm]);

const toggle = (key: string) => onSectionChange(section === key ? "" : key);

const onUpload = (event: ChangeEvent<HTMLInputElement>) => {
const file = event.target.files?.[0];
event.target.value = "";
if (!file) return;
const url = URL.createObjectURL(file);
const image = new Image();
image.onload = () => {
URL.revokeObjectURL(url);
const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
const canvas = document.createElement("canvas");
canvas.width = Math.max(1, Math.round(image.width * scale));
canvas.height = Math.max(1, Math.round(image.height * scale));
const context = canvas.getContext("2d");
if (!context) return;
context.drawImage(image, 0, 0, canvas.width, canvas.height);
const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
try {
localStorage.setItem(
STORAGE_KEY,
JSON.stringify({ ...ui, background: dataUrl }),
);
onUiChange({ ...ui, background: dataUrl });
onNotice("背景画像を設定しました。");
} catch {
onNotice("背景画像を保存できませんでした。別の画像で試してください。");
}
};
image.onerror = () => {
URL.revokeObjectURL(url);
onNotice("画像を読み込めませんでした。");
};
image.src = url;
};

return (
<Sheet open={open} onOpenChange={onOpenChange} title="設定">
<nav aria-label="設定">
<DrawerRow
icon={<MapPin aria-hidden />}
label="場所と距離"
expanded={section === "place"}
onToggle={() => toggle("place")}
>
<PlaceFields
idPrefix="settings"
place={draftPlace}
radiusKm={draftRadius}
onPlaceChange={setDraftPlace}
onRadiusChange={setDraftRadius}
/>
{placeError && (
<p role="alert" className="mt-2 text-base font-bold text-[var(--warn-text)]">
{placeError}
</p>
)}
<Button
className="mt-3 w-full"
disabled={savingPlace}
onClick={() => {
if (!draftPlace.trim()) {
setPlaceError("場所を入力してください。");
return;
}
onSavePlace(draftPlace.trim(), draftRadius);
}}
>
保存
</Button>
</DrawerRow>

<DrawerRow
icon={<Type aria-hidden />}
label="フォントサイズ"
expanded={section === "font"}
onToggle={() => toggle("font")}
>
<label htmlFor="font-size-slider" className="block text-base font-bold leading-[1.5]">
{ui.fontPercent}%
</label>
<Slider
id="font-size-slider"
aria-label="フォントサイズ（%）"
min={50}
max={150}
step={5}
value={ui.fontPercent}
onValueChange={(value) => onUiChange({ ...ui, fontPercent: value })}
/>
<div aria-hidden className="flex justify-between text-sm text-[var(--dim)]">
<span>50%</span>
<span>150%</span>
</div>
</DrawerRow>

<DrawerRow
icon={<Moon aria-hidden />}
label="ダークモード"
expanded={section === "theme"}
onToggle={() => toggle("theme")}
>
<div role="radiogroup" aria-label="ダークモード" className="flex flex-col">
{(
[
{ value: "light", label: "ライト" },
{ value: "dark", label: "ダーク" },
{ value: "system", label: "端末に合わせる" },
] as Array<{ value: ThemeMode; label: string }>
).map((option) => (
<label
key={option.value}
className="flex min-h-11 cursor-pointer items-center gap-3 text-base leading-[1.5]"
>
<input
type="radio"
name="theme-mode"
value={option.value}
checked={ui.themeMode === option.value}
onChange={() => onUiChange({ ...ui, themeMode: option.value })}
className="size-5 shrink-0 accent-[var(--accent)]"
/>
{option.label}
</label>
))}
</div>
</DrawerRow>

<DrawerRow
icon={<ImageIcon aria-hidden />}
label="背景画像"
expanded={section === "background"}
onToggle={() => toggle("background")}
>
<div className="flex flex-wrap gap-2">
<Button
variant={ui.background === "none" ? "default" : "outline"}
size="sm"
aria-pressed={ui.background === "none"}
onClick={() => onUiChange({ ...ui, background: "none" })}
>
なし
</Button>
{BACKGROUND_PRESETS.map((preset) => (
<button
key={preset.id}
type="button"
aria-label={`背景候補：${preset.label}`}
aria-pressed={ui.background === preset.id}
onClick={() => onUiChange({ ...ui, background: preset.id })}
className={cn(
"h-11 w-14 rounded-[var(--radius)] border-2",
ui.background === preset.id
? "border-[var(--accent)]"
: "border-[var(--border-strong)]",
)}
style={{ background: preset.css }}
/>
))}
</div>
<input
ref={fileRef}
type="file"
accept="image/*"
aria-label="背景画像をアップロード"
className="sr-only"
onChange={onUpload}
/>
<Button
variant="outline"
className="mt-3 w-full"
onClick={() => fileRef.current?.click()}
>
画像をアップロード
</Button>
</DrawerRow>

<DrawerRow
icon={<Ban aria-hidden />}
label={`リストから外したお店（${excludedStores.length}件）`}
expanded={section === "excluded"}
onToggle={() => toggle("excluded")}
>
{excludedStores.length === 0 ? (
<p className="text-base leading-[1.7]">
リストから外したお店はありません。「地図」タブの一覧で「リストから外す」ボタンを押すと、ここに入ります。
</p>
) : (
<ul className="flex flex-col">
{excludedStores.map((store) => (
<li
key={store}
className="flex min-h-11 items-center gap-2 border-b border-[var(--border)] py-1 last:border-b-0"
>
<span className="min-w-0 flex-1 break-words text-base leading-[1.5]">
{store}
</span>
<Button
variant="outline"
size="sm"
aria-label={`${store}を戻す`}
onClick={() => onRestoreStore(store)}
>
戻す
</Button>
</li>
))}
</ul>
)}
</DrawerRow>

<DrawerRow
icon={<BookOpen aria-hidden />}
label="チュートリアルをもう一度見る"
expanded={false}
onToggle={onReopenTutorial}
/>

<DrawerRow
icon={<RotateCcw aria-hidden />}
label="初期値に戻す"
expanded={section === "reset"}
onToggle={() => toggle("reset")}
>
<p className="text-base leading-[1.7]">
フォントサイズ80%、ダークモードは端末に合わせる、背景画像なしに戻します。
</p>
<Button
variant="outline"
className="mt-3 w-full"
onClick={() => {
onUiChange(DEFAULT_UI);
onNotice("設定を初期値に戻しました。");
}}
>
初期値に戻す
</Button>
</DrawerRow>
</nav>
</Sheet>
);
}

// 監視リストの地図表示。中心は保存された場所、円は保存された半径。
// ピンは座標が保存された候補だけ。座標が確認できていない店は
// 「地図なし」として一覧に残し、件数も明示する。
function circleOverlay(centerLat: number, centerLng: number, radiusKm: number) {
const points: Array<[number, number]> = [];
const latRad = (centerLat * Math.PI) / 180;
for (let i = 0; i <= 72; i += 1) {
const angle = (i / 72) * Math.PI * 2;
const dLat = ((radiusKm * Math.cos(angle)) / 6371) * (180 / Math.PI);
const dLng =
((radiusKm * Math.sin(angle)) / (6371 * Math.cos(latRad))) *
(180 / Math.PI);
points.push([centerLng + dLng, centerLat + dLat]);
}
return [
{
id: "radius-circle",
data: {
type: "FeatureCollection",
features: [
{
type: "Feature",
properties: { kind: "circle" },
geometry: { type: "Polygon", coordinates: [points] },
},
],
},
layers: [
{
id: "radius-circle-fill",
type: "fill",
source: "radius-circle",
filter: ["==", ["get", "kind"], "circle"],
paint: { "fill-color": "#e0311e", "fill-opacity": 0.08 },
},
{
id: "radius-circle-line",
type: "line",
source: "radius-circle",
filter: ["==", ["get", "kind"], "circle"],
paint: { "line-color": "#e0311e", "line-width": 2 },
},
],
},
];
}


// Store names appear only once the map is zoomed in far enough that
// they stop covering it (the initial view fits the whole radius,
// around zoom 12 for 5km). Below that, pins alone are shown; the
// symbol layer thins colliding labels when they do appear.
const STORE_LABEL_MIN_ZOOM = 14;

function storeLabelOverlay(
pinned: Array<{ store: string; lat: number; lng: number }>,
dark: boolean,
) {
return [
{
id: "store-labels",
data: {
type: "FeatureCollection",
features: pinned.map((candidate, index) => ({
type: "Feature",
properties: { label: candidate.store, index },
geometry: {
type: "Point",
coordinates: [candidate.lng, candidate.lat],
},
})),
},
layers: [
{
id: "store-labels-text",
type: "symbol",
source: "store-labels",
minzoom: STORE_LABEL_MIN_ZOOM,
layout: {
"text-field": ["get", "label"],
"text-font": ["Optimistic-SemiBold", "NotoSans-Kurrent-Regular"],
"text-size": 12,
"text-anchor": "top",
"text-offset": [0, 0.7],
"text-max-width": 8,
"text-allow-overlap": false,
"text-optional": true,
"symbol-sort-key": ["get", "index"],
},
paint: {
"text-color": dark ? "#ffffff" : "#1c2b33",
"text-halo-color": dark ? "#1a1a1a" : "#ffffff",
"text-halo-width": 1.75,
},
},
],
},
];
}

function escapeHtmlAttr(value: string): string {
return value
.replace(/&/g, "&amp;")
.replace(/</g, "&lt;")
.replace(/>/g, "&gt;")
.replace(/"/g, "&quot;");
}

// Pins are HTML markers so the center point can sit in the topmost
// layer: it is the last marker, above every store pin and above the
// store-name labels, instead of hiding under their text. The marker
// anchor is its bottom edge, so each marker is translated down by
// half its height to center it on its coordinates.
function pinMarkerHtml(label: string, selected: boolean): string {
const size = selected ? 20 : 15;
return `<div title="${escapeHtmlAttr(label)}" style="width:28px;height:28px;transform:translateY(14px);display:flex;align-items:center;justify-content:center;cursor:pointer"><div style="width:${size}px;height:${size}px;border-radius:50%;background:${selected ? "#1d4ed8" : "#0064e0"};border:${selected ? 3 : 2}px solid #ffffff;box-shadow:0 1px 4px rgba(0,0,0,0.45)"></div></div>`;
}

function centerMarkerHtml(label: string): string {
return `<div title="${escapeHtmlAttr(label)}" style="width:36px;height:36px;transform:translateY(18px);display:flex;align-items:center;justify-content:center;cursor:pointer"><div style="width:30px;height:30px;border-radius:50%;background:rgba(224,49,30,0.18);border:3px solid #e0311e;display:flex;align-items:center;justify-content:center"><div style="width:14px;height:14px;border-radius:50%;background:#e0311e;border:3px solid #ffffff;box-shadow:0 1px 4px rgba(0,0,0,0.5)"></div></div></div>`;
}

// Mall tenants share the facility coordinates, so their pins stack
// into one invisible pile. Stores at the same or nearby coordinates
// (within about 60m) form one cluster marker showing the count;
// tapping it spreads the member pins in rings around the facility
// point and lists the tenants, so every store stays reachable.
// Store-name labels keep appearing only after zooming in, and only
// for pins that are actually separate on the map.
type PinnedCandidate = Candidate & { lat: number; lng: number };
type PinGroup = {
key: string;
lat: number;
lng: number;
members: PinnedCandidate[];
};

function groupPinned(pinned: PinnedCandidate[]): PinGroup[] {
const groups: PinGroup[] = [];
for (const candidate of pinned) {
const group = groups.find((entry) => {
const dLat = (entry.lat - candidate.lat) * 111320;
const dLng =
(entry.lng - candidate.lng) *
111320 *
Math.cos((candidate.lat * Math.PI) / 180);
return dLat * dLat + dLng * dLng <= 60 * 60;
});
if (group) {
group.members.push(candidate);
} else {
groups.push({
key: `${candidate.lat.toFixed(5)},${candidate.lng.toFixed(5)}`,
lat: candidate.lat,
lng: candidate.lng,
members: [candidate],
});
}
}
return groups;
}

function clusterMarkerHtml(
count: number,
label: string,
selected: boolean,
): string {
const size = count >= 50 ? 44 : count >= 10 ? 38 : 32;
return `<div title="${escapeHtmlAttr(label)}" style="width:48px;height:48px;transform:translateY(24px);display:flex;align-items:center;justify-content:center;cursor:pointer"><div style="width:${size}px;height:${size}px;border-radius:50%;background:${selected ? "#1d4ed8" : "#0064e0"};border:3px solid #ffffff;box-shadow:0 1px 5px rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;color:#ffffff;font-size:15px;font-weight:700;line-height:1">${count}</div></div>`;
}

/** Ring positions around a cluster point, one per member. */
function spreadPositions(
group: PinGroup,
): Array<{ candidate: PinnedCandidate; lat: number; lng: number }> {
const positions: Array<{
candidate: PinnedCandidate;
lat: number;
lng: number;
}> = [];
let index = 0;
let ring = 1;
while (index < group.members.length) {
const radiusM = 110 * ring;
const capacity = Math.max(6, Math.floor((2 * Math.PI * radiusM) / 95));
const inRing = Math.min(capacity, group.members.length - index);
for (let i = 0; i < inRing; i += 1) {
const candidate = group.members[index];
if (!candidate) break;
const angle = (i / inRing) * Math.PI * 2 + ring * 0.35;
const dLat = (Math.cos(angle) * radiusM) / 111320;
const dLng =
(Math.sin(angle) * radiusM) /
(111320 * Math.cos((group.lat * Math.PI) / 180));
positions.push({
candidate,
lat: group.lat + dLat,
lng: group.lng + dLng,
});
index += 1;
}
ring += 1;
}
return positions;
}

// Same logo size as the deal cards (ItemThumbnail), so the map tab's
// list has the same shape as the other tabs.
function CandidateThumbnail({ candidate }: { candidate: Candidate }) {
const [failed, setFailed] = useState(false);
if (candidate.imageUrl && !failed) {
return (
<img
src={candidate.imageUrl}
alt={candidate.store}
loading="lazy"
draggable={false}
onError={() => setFailed(true)}
className="aspect-[21/17] w-full min-w-0 rounded-[var(--radius)] border border-[var(--border)] bg-white object-contain"
/>
);
}
const initial = Array.from(candidate.store.trim())[0] ?? "";
return (
<span
aria-hidden
className="flex aspect-[21/17] w-full min-w-0 items-center justify-center rounded-[var(--radius)] border border-[var(--border)] bg-[var(--accent-soft)] text-[var(--accent)]"
>
<span className="text-2xl font-bold leading-none">{initial}</span>
</span>
);
}

// Watch-list row in the same shape as a deal card: logo on the left at
// the same size, store / genre / address starting at the same left
// edge, and the right area (where a deal card puts its price) holds
// the 地図なし badge and the always-visible リストから外す button.
// Removing a store from the list is this button, not a swipe action;
// the only flick here is right for ピン留め, as on every tab.
function CandidateRow({
candidate,
selected,
open,
onOpenChange,
onSelect,
onExclude,
pinnedToTop,
onTogglePin,
}: {
candidate: Candidate;
selected: boolean;
open: RevealSide | null;
onOpenChange: (open: RevealSide | null) => void;
onSelect: () => void;
onExclude: (store: string) => void;
pinnedToTop: boolean;
onTogglePin: () => void;
}) {
const buttonRef = useRef<HTMLButtonElement>(null);
const hasCoords = candidate.lat !== null && candidate.lng !== null;
return (
<SwipeReveal
rowId={candidate.store}
store={candidate.store}
open={open}
onOpenChange={onOpenChange}
pinnedToTop={pinnedToTop}
onTogglePin={onTogglePin}
mainControlRef={buttonRef}
>
<div
className={cn(
CARD_GRID_CLASS,
"w-full min-w-0 px-1 py-3",
selected && "bg-[var(--accent-soft)]",
)}
>
<button
ref={buttonRef}
type="button"
aria-pressed={selected}
aria-label={`お店を選ぶ：${candidate.store}`}
onClick={onSelect}
className="col-span-2 grid min-w-0 grid-cols-[20fr_48fr] items-start gap-x-[4.4%] text-left"
>
<CandidateThumbnail candidate={candidate} />
<span className="min-w-0">
<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
<span className="min-w-0 break-words text-base font-bold leading-[1.5] [overflow-wrap:anywhere]">
{candidate.store}
</span>
{pinnedToTop && (
<>
<Pin aria-hidden className="size-4 shrink-0 text-[#2f4a9e]" />
<span className="sr-only">ピン留め中</span>
</>
)}
</span>
<span className="mt-0.5 block break-words text-base leading-[1.5] [overflow-wrap:anywhere]">
{candidate.genre}
</span>
{candidate.address && (
<span className="mt-1 block break-words text-sm leading-[1.5] text-[var(--dim)] [overflow-wrap:anywhere]">
{candidate.address}
</span>
)}
<span className="sr-only">
右矢印キーで「ピン留め」ボタンを表示できます
</span>
</span>
</button>
{/* Same fixed-proportion right area as a deal card's price area,
always reserved so the information area keeps its width. */}
<span className="flex min-w-0 flex-col items-stretch gap-2 pt-0.5">
{!hasCoords && (
<span className="text-right">
<Badge>地図なし</Badge>
</span>
)}
<button
type="button"
aria-label={`リストから外す：${candidate.store}`}
onClick={() => onExclude(candidate.store)}
className="min-h-11 w-full min-w-0 break-words rounded-[var(--radius)] border border-[var(--danger)] bg-[var(--surface)] px-1 py-1 text-center text-sm font-bold leading-[1.4] text-[var(--danger)]"
>
リストから外す
</button>
</span>
</div>
</SwipeReveal>
);
}

function CandidateMap({
themeMode,
onExclude,
onTogglePin,
onFallbackMissing,
}: {
themeMode: ThemeMode;
onExclude: (store: string) => void;
onTogglePin: (store: string, pinned: boolean) => void;
onFallbackMissing: () => void;
}) {
const query = useQuery({
queryKey: ["candidate-map"],
queryFn: () => api.getCandidateMap({}),
});
const [genre, setGenre] = useState<string>("all");
// List order: nearest first overall, or grouped by genre (nearest
// first inside each genre).
const [listOrder, setListOrder] = useState<"near" | "genre">("near");
const [selectedStore, setSelectedStore] = useState<string | null>(null);
const [openCandidate, setOpenCandidate] = useState<{
store: string;
side: RevealSide;
} | null>(null);
const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
const [mapUnavailable, setMapUnavailable] = useState(false);
const [systemDark, setSystemDark] = useState(
() =>
typeof window !== "undefined" &&
window.matchMedia("(prefers-color-scheme: dark)").matches,
);
useEffect(() => {
const media = window.matchMedia("(prefers-color-scheme: dark)");
const onChange = () => setSystemDark(media.matches);
media.addEventListener("change", onChange);
return () => media.removeEventListener("change", onChange);
}, []);
const dark = themeMode === "dark" || (themeMode === "system" && systemDark);

const data = query.data;

// If the static fallback image was cleared (リストから外す / 戻す /
// radius change, or the page closed before the background rebuild
// finished), ask for one rebuild. Guarded so a failed rebuild does
// not loop; the guard resets once an image is stored again.
const fallbackRequested = useRef(false);
useEffect(() => {
if (!data) return;
if (data.fallbackImageUrl) {
fallbackRequested.current = false;
return;
}
if (
data.centerLat !== null &&
data.centerLng !== null &&
!fallbackRequested.current
) {
fallbackRequested.current = true;
onFallbackMissing();
}
}, [data, onFallbackMissing]);

// Same as the deal list: tapping elsewhere or scrolling closes the
// revealed ピン留め button.
useEffect(() => {
if (openCandidate === null) return;
const onPointerDown = (event: PointerEvent) => {
const target = event.target as Element | null;
const row = target?.closest("[data-swipe-row]");
if (!row || row.getAttribute("data-swipe-row") !== openCandidate.store) {
setOpenCandidate(null);
}
};
const onScroll = () => setOpenCandidate(null);
document.addEventListener("pointerdown", onPointerDown);
window.addEventListener("scroll", onScroll, { passive: true });
return () => {
document.removeEventListener("pointerdown", onPointerDown);
window.removeEventListener("scroll", onScroll);
};
}, [openCandidate]);
const candidates = useMemo(() => data?.candidates ?? [], [data]);
const genres = useMemo(() => {
const counts = new Map<string, number>();
for (const candidate of candidates) {
counts.set(candidate.genre, (counts.get(candidate.genre) ?? 0) + 1);
}
return [...counts.entries()];
}, [candidates]);
const pinnedStores = useMemo(
() => new Set(data?.pinnedStores ?? []),
[data],
);
// Squared distance from the center place (the distance itself is not
// shown); stores without coordinates sort last.
const distance2 = (candidate: Candidate): number => {
const centerLat = data?.centerLat ?? null;
const centerLng = data?.centerLng ?? null;
if (
centerLat === null ||
centerLng === null ||
candidate.lat === null ||
candidate.lng === null
) {
return Number.POSITIVE_INFINITY;
}
const dx =
(candidate.lng - centerLng) * Math.cos((centerLat * Math.PI) / 180);
const dy = candidate.lat - centerLat;
return dx * dx + dy * dy;
};
const filtered = useMemo(() => {
const matched =
genre === "all"
? candidates
: candidates.filter((candidate) => candidate.genre === genre);
// Nearest first; pinned stores stay fixed at the top.
// eslint-disable-next-line react-hooks/exhaustive-deps
const byDistance = [...matched].sort((a, b) => {
const da = distance2(a);
const db = distance2(b);
return da === db ? 0 : da - db;
});
return [
...byDistance.filter((candidate) => pinnedStores.has(candidate.store)),
...byDistance.filter((candidate) => !pinnedStores.has(candidate.store)),
];
}, [candidates, genre, data, pinnedStores]);
// ジャンル別: grouped by genre, nearest first inside each genre
// (pinned stores at the top of their genre). Groups themselves are
// ordered by their nearest store.
const genreGroups = useMemo(() => {
const byGenre = new Map<string, Candidate[]>();
for (const candidate of filtered) {
const members = byGenre.get(candidate.genre);
if (members) {
members.push(candidate);
} else {
byGenre.set(candidate.genre, [candidate]);
}
}
return [...byGenre.entries()]
.map(([name, members]) => ({
name,
members: [...members].sort((a, b) => {
const pinA = pinnedStores.has(a.store) ? 0 : 1;
const pinB = pinnedStores.has(b.store) ? 0 : 1;
if (pinA !== pinB) return pinA - pinB;
const da = distance2(a);
const db = distance2(b);
return da === db ? 0 : da - db;
}),
nearest: Math.min(...members.map((member) => distance2(member))),
}))
.sort((a, b) => (a.nearest === b.nearest ? 0 : a.nearest - b.nearest));
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [filtered, pinnedStores, data]);
const pinned = useMemo(
() =>
filtered.filter(
(candidate): candidate is Candidate & { lat: number; lng: number } =>
candidate.lat !== null && candidate.lng !== null,
),
[filtered],
);
const unpinned = useMemo(
() => filtered.filter((candidate) => candidate.lat === null || candidate.lng === null),
[filtered],
);
const selected =
filtered.find((candidate) => candidate.store === selectedStore) ?? null;
const groups = useMemo(() => groupPinned(pinned), [pinned]);
const expandedGroup =
groups.find(
(group) => group.key === expandedGroupKey && group.members.length > 1,
) ?? null;
const mapPlaces = useMemo(() => {
const places: Array<{
label: string;
lat: number;
lng: number;
kind: "store" | "cluster";
store: string | null;
groupKey: string;
count: number;
}> = [];
for (const group of groups) {
if (group.members.length === 1) {
const only = group.members[0];
if (only) {
places.push({
label: only.store,
lat: only.lat,
lng: only.lng,
kind: "store",
store: only.store,
groupKey: group.key,
count: 1,
});
}
} else if (expandedGroup && group.key === expandedGroup.key) {
for (const position of spreadPositions(group)) {
places.push({
label: position.candidate.store,
lat: position.lat,
lng: position.lng,
kind: "store",
store: position.candidate.store,
groupKey: group.key,
count: 1,
});
}
} else {
places.push({
label: `この場所のお店${group.members.length}件（タップで分かれて表示）`,
lat: group.lat,
lng: group.lng,
kind: "cluster",
store: null,
groupKey: group.key,
count: group.members.length,
});
}
}
return places;
}, [groups, expandedGroup]);
const selectedIndex = selected
? mapPlaces.findIndex((place) => place.store === selected.store)
: -1;
const labelPoints = useMemo(
() =>
mapPlaces
.filter((place) => place.kind === "store")
.map((place) => ({
store: place.label,
lat: place.lat,
lng: place.lng,
})),
[mapPlaces],
);

const centerLat = data?.centerLat ?? null;
const centerLng = data?.centerLng ?? null;
const radiusKm = data?.radiusKm ?? 5;
const overlays = useMemo(
() =>
centerLat !== null && centerLng !== null
? [
...circleOverlay(centerLat, centerLng, radiusKm),
...storeLabelOverlay(labelPoints, dark),
]
: [],
[centerLat, centerLng, radiusKm, labelPoints, dark],
);
const zoom =
centerLat !== null
? Math.max(
3,
Math.min(
16,
Math.log2(
(156543.03392 *
Math.cos((centerLat * Math.PI) / 180) *
340) /
(radiusKm * 2 * 1000),
),
),
)
: 12;

if (query.isPending) {
return <p className="py-10 text-base">読み込み中…</p>;
}
if (query.isError || !data) {
return (
<div className="py-10">
<p className="text-base font-bold">地図を読み込めませんでした。</p>
<Button className="mt-3" onClick={() => query.refetch()}>
再試行
</Button>
</div>
);
}
if (candidates.length === 0) {
return (
<p className="py-10 text-base">
監視リストがまだありません。毎朝の自動更新で作られます。
</p>
);
}

const conditionChanged =
data.candidatePlace !== null && data.candidatePlace !== data.place;

const renderCandidateRow = (candidate: Candidate) => {
const isSelected = candidate.store === selectedStore;
const pinnedToTop = pinnedStores.has(candidate.store);
return (
<CandidateRow
key={candidate.store}
candidate={candidate}
selected={isSelected}
open={
openCandidate?.store === candidate.store ? openCandidate.side : null
}
onOpenChange={(side) =>
setOpenCandidate(side ? { store: candidate.store, side } : null)
}
onSelect={() => setSelectedStore(isSelected ? null : candidate.store)}
onExclude={(store) => {
setOpenCandidate(null);
if (selectedStore === store) setSelectedStore(null);
onExclude(store);
}}
pinnedToTop={pinnedToTop}
onTogglePin={() => {
setOpenCandidate(null);
onTogglePin(candidate.store, !pinnedToTop);
}}
/>
);
};

return (
<section aria-label="監視リストの地図" className="mt-3">
<p className="text-base font-bold leading-[1.5]">
{data.candidatePlace ?? data.place}から半径{radiusKm}kmの監視リスト
{candidates.length}件
</p>
{conditionChanged && (
<p
role="status"
className="mt-2 rounded-[var(--radius)] bg-[var(--warn-bg)] px-3 py-2 text-base font-bold leading-[1.5] text-[var(--warn-text)]"
>
場所が変わりました。表示中は{data.candidatePlace}
の監視リストです。次回の更新で新しい場所のリストに変わります。
</p>
)}

<div className="mt-3 flex items-center gap-2">
<label htmlFor="candidate-genre" className="shrink-0 text-base font-bold leading-[1.5]">
業種
</label>
<select
id="candidate-genre"
value={genre}
onChange={(event) => {
setGenre(event.target.value);
setSelectedStore(null);
setExpandedGroupKey(null);
}}
className="min-h-11 min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1 text-base leading-[1.5] text-[var(--text)]"
>
<option value="all">すべて（{candidates.length}件）</option>
{genres.map(([name, count]) => (
<option key={name} value={name}>
{name}（{count}件）
</option>
))}
</select>
</div>

{centerLat === null || centerLng === null ? (
<p className="mt-3 text-base leading-[1.7]">
中心の場所の座標が確認できていないため、地図を表示できません。下の一覧で確認してください。
</p>
) : mapUnavailable ? (
<div className="mt-3">
<p className="text-base leading-[1.7]">
地図を表示できないため、監視リスト全体の静止画を表示しています。絞り込みは下の一覧に効きます。
</p>
{data.fallbackImageUrl && (
<>
<img
src={data.fallbackImageUrl}
alt={`${data.candidatePlace ?? data.place}から半径${radiusKm}kmの監視リストの地図`}
width={800}
height={600}
className="mt-2 h-auto w-full rounded-[var(--radius)] border border-[var(--border)]"
/>
<a
href="https://www.facebook.com/maps/attribution_terms"
target="_blank"
rel="noopener noreferrer"
className="mt-1 block text-sm leading-[1.5] text-[var(--dim)] underline"
>
© OpenStreetMap contributors, Map Data Legal Notices
</a>
</>
)}
</div>
) : (
<div className="mt-3 overflow-hidden rounded-[var(--radius)] border border-[var(--border)]">
<MapViewer
places={[
...mapPlaces.map((place) => ({
label: place.label,
lat: place.lat,
lng: place.lng,
})),
{
label: `${data.candidatePlace ?? data.place}（中心）`,
lat: centerLat,
lng: centerLng,
},
]}
marker={(place, index, selected) => {
if (index === mapPlaces.length) return centerMarkerHtml(place.label);
const entry = mapPlaces[index];
if (entry && entry.kind === "cluster") {
return clusterMarkerHtml(entry.count, place.label, selected);
}
return pinMarkerHtml(place.label, selected);
}}
overlays={overlays}
baseStyle={dark ? "dark" : "light"}
center={{ lat: centerLat, lng: centerLng }}
zoom={zoom}
selectedIndex={selectedIndex >= 0 ? selectedIndex : null}
onSelectPlace={(index) => {
if (index === null || index >= mapPlaces.length) {
setSelectedStore(null);
return;
}
const entry = mapPlaces[index];
if (!entry) return;
if (entry.kind === "cluster") {
setExpandedGroupKey(entry.groupKey);
setSelectedStore(null);
} else {
setSelectedStore(entry.store);
}
}}
onUnavailable={() => setMapUnavailable(true)}
className="h-[26rem] w-full"
/>
</div>
)}
{expandedGroup && !mapUnavailable && (
<div className="mt-3 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2">
<div className="flex items-center gap-2">
<p className="min-w-0 flex-1 text-base font-bold leading-[1.5]">
この場所のお店{expandedGroup.members.length}件
</p>
<button
type="button"
onClick={() => setExpandedGroupKey(null)}
className="min-h-11 shrink-0 rounded-[var(--radius)] border border-[var(--border-strong)] px-3 text-sm font-bold leading-[1.5]"
>
まとめる
</button>
</div>
<p className="text-sm leading-[1.5] text-[var(--dim)]">
ピンは見分けやすいよう周りに広げて表示しています。お店をタップすると詳細が出ます。
</p>
<ul className="mt-1 divide-y divide-[var(--border)]">
{expandedGroup.members.map((candidate) => (
<li key={candidate.store}>
<button
type="button"
aria-label={`お店を選ぶ：${candidate.store}`}
onClick={() => setSelectedStore(candidate.store)}
className={`${CARD_GRID_CLASS} min-h-11 w-full px-1 py-3 text-left`}
>
<CandidateThumbnail candidate={candidate} />
<span className="min-w-0">
<span className="block break-words text-base font-bold leading-[1.5] [overflow-wrap:anywhere]">
{candidate.store}
</span>
<span className="mt-0.5 block break-words text-base leading-[1.5] [overflow-wrap:anywhere]">
{candidate.genre}
</span>
{candidate.address && (
<span className="mt-1 block break-words text-sm leading-[1.5] text-[var(--dim)] [overflow-wrap:anywhere]">
{candidate.address}
</span>
)}
</span>
<span aria-hidden className="min-w-0" />
</button>
</li>
))}
</ul>
</div>
)}

{selected && (
<div className="mt-3 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-3">
<div className={CARD_GRID_CLASS}>
<CandidateThumbnail candidate={selected} />
<div className="min-w-0">
<p className="break-words text-base font-bold leading-[1.5] [overflow-wrap:anywhere]">
{selected.store}
</p>
<p className="mt-0.5 break-words text-base leading-[1.5] [overflow-wrap:anywhere]">
{selected.genre}
</p>
{selected.address && (
<p className="mt-1 break-words text-sm leading-[1.5] text-[var(--dim)] [overflow-wrap:anywhere]">
{selected.address}
</p>
)}
{(selected.lat === null || selected.lng === null) && (
<p className="mt-1">
<Badge>地図なし</Badge>
<span className="ml-2 text-sm font-bold leading-[1.5] text-[var(--warn-text)]">
座標が確認できていないため地図に出ていません
</span>
</p>
)}
</div>
<div className="flex min-w-0 flex-col gap-2">
<button
type="button"
aria-label={
pinnedStores.has(selected.store)
? `ピン留めを外す：${selected.store}`
: `ピン留めする：${selected.store}`
}
aria-pressed={pinnedStores.has(selected.store)}
onClick={() =>
onTogglePin(selected.store, !pinnedStores.has(selected.store))
}
className="flex min-h-11 w-full min-w-0 items-center justify-center gap-1 break-words rounded-[var(--radius)] bg-[#0031d8] px-1 text-base font-bold leading-[1.4] text-white"
>
<Pin aria-hidden className="size-5 shrink-0" />
{pinnedStores.has(selected.store) ? "ピン留めを外す" : "ピン留め"}
</button>
<button
type="button"
aria-label={`リストから外す：${selected.store}`}
onClick={() => {
setSelectedStore(null);
setOpenCandidate(null);
onExclude(selected.store);
}}
className="min-h-11 w-full min-w-0 break-words rounded-[var(--radius)] bg-[#c62828] px-1 text-base font-bold leading-[1.4] text-white"
>
リストから外す
</button>
</div>
</div>
{selected.url && (
<a
href={selected.url}
target="_blank"
rel="noreferrer"
className="mt-1 inline-flex min-h-11 items-center pl-[calc(23%+0.25rem)] text-base font-bold leading-[1.5] text-[var(--link)] underline"
>
お店のページを開く
</a>
)}
</div>
)}

<div className="mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
<h3 className="text-base font-bold leading-[1.5]">
お店の一覧
{listOrder === "genre"
? "（ジャンル別）"
: data.centerLat !== null && data.centerLng !== null
? "（近い順）"
: ""}
</h3>
<div
role="group"
aria-label="お店の一覧の並び順"
className="flex overflow-hidden rounded-[var(--radius)] border border-[var(--border-strong)]"
>
{(
[
{ value: "near", label: "近い順" },
{ value: "genre", label: "ジャンル別" },
] as const
).map((option) => (
<button
key={option.value}
type="button"
aria-pressed={listOrder === option.value}
onClick={() => {
setListOrder(option.value);
setOpenCandidate(null);
}}
className={cn(
"min-h-11 px-3 text-sm font-bold leading-[1.5]",
listOrder === option.value
? "bg-[var(--accent)] text-[var(--on-accent)]"
: "bg-[var(--surface)] text-[var(--text)]",
)}
>
{option.label}
</button>
))}
</div>
</div>
{listOrder === "genre" ? (
genreGroups.map((group) => (
<section key={group.name} aria-label={group.name} className="mt-3">
<h4 className="text-base font-bold leading-[1.5]">
{group.name}（{group.members.length}件）
</h4>
<ul className="mt-1 divide-y divide-[var(--border)] border-y border-[var(--border)]">
{group.members.map(renderCandidateRow)}
</ul>
</section>
))
) : (
<ul className="mt-2 divide-y divide-[var(--border)] border-y border-[var(--border)]">
{filtered.map(renderCandidateRow)}
</ul>
)}
{unpinned.length > 0 && (
<p className="mt-2 text-sm leading-[1.5] text-[var(--dim)]">
「地図なし」は座標が確認できていないお店です（{unpinned.length}件）。
</p>
)}
</section>
);
}
