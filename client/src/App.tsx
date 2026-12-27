import {
useEffect,
useMemo,
useRef,
useState,
type ChangeEvent,
type CSSProperties,
type PointerEvent as ReactPointerEvent,
type ReactNode,
type RefObject,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { MapViewer } from "@hatch/space-sdk/map";
import {
ChevronDown,
Image as ImageIcon,
ListChecks,
MapPin,
Minus,
Moon,
Percent,
Pin,
Plus,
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
import { formatDisplayText, formatDisplayWording } from "./displayText";

type EditionData = ApiResponse<typeof api, "getEdition">;
type Item = NonNullable<EditionData["edition"]>["items"][number];
type Category = Item["category"];
type ThemeMode = "light" | "dark" | "system";

// Pin identity: category + store + title, the same key the server
// stores, so a pin survives the edition being replaced each morning.
function pinKey(category: string, store: string, title: string): string {
return `${category}\u0000${store}\u0000${title}`;
}

// label names the category in hide/footer wording （この新店を非表示,
// 非表示にした新店）; tabLabel is the tab's display name only.
const CATEGORIES: Array<{ key: Category; label: string; tabLabel: string }> = [
{ key: "sale", label: "セール", tabLabel: "セール" },
{ key: "event", label: "イベント", tabLabel: "イベント" },
{ key: "new_store", label: "新店", tabLabel: "新店 / 閉店" },
];

function categoryLabel(category: Category): string {
return CATEGORIES.find((c) => c.key === category)?.label ?? "";
}

// Left-flick hide label per tab: このセールを非表示 /
// このイベントを非表示 / この新店を非表示.
function hideLabel(category: Category): string {
return `この${categoryLabel(category)}を非表示`;
}

// The second left-flick button, on the セール tab only: hides the whole store.
const HIDE_STORE_LABEL = "このお店を表示しない";

// Same store as the one switched to このお店を表示しない: the exact
// store name, or that name with a parenthetical note appended. This
// mirrors the server's matching, so another branch of the same
// chain is never hidden with it.
function isSameStore(store: string, hiddenStore: string): boolean {
return (
store === hiddenStore ||
store.startsWith(`${hiddenStore}（`) ||
store.startsWith(`${hiddenStore}(`)
);
}

interface LatLng {
lat: number;
lng: number;
}

// Default center: 磐田駅. The center is picked by tapping the map in
// settings (or the tutorial); the place name is a free label for it.
const DEFAULT_CENTER: LatLng = { lat: 34.71076783, lng: 137.85155098 };

// Web Mercator pixel math for the map picker. MapViewer reports pin
// clicks only, never the tapped coordinate or the panned center, so
// the picker owns the view state (center + zoom) and converts taps,
// drags, and pinches itself; the basemap is rendered at a committed
// center/zoom and shifted with a CSS transform in between.
function mercatorPx(point: LatLng, zoom: number): { x: number; y: number } {
const world = 256 * 2 ** zoom;
const latRad = (point.lat * Math.PI) / 180;
return {
x: ((point.lng + 180) / 360) * world,
y:
((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) /
2) *
world,
};
}

function latLngFromMercatorPx(
px: { x: number; y: number },
zoom: number,
): LatLng {
const world = 256 * 2 ** zoom;
const lng = (px.x / world) * 360 - 180;
const n = Math.PI - (2 * Math.PI * px.y) / world;
const lat = (180 / Math.PI) * Math.atan(Math.sinh(n));
return {
lat: Math.max(-85, Math.min(85, lat)),
lng: Math.max(-180, Math.min(180, lng)),
};
}

/** Pixel offset of `to` seen from `from` at `zoom` (x east, y south). */
function pxOffset(from: LatLng, to: LatLng, zoom: number) {
const a = mercatorPx(from, zoom);
const b = mercatorPx(to, zoom);
return { x: b.x - a.x, y: b.y - a.y };
}

/** The coordinate `dxPx` east and `dyPx` south of `center` at `zoom`. */
function offsetLatLng(
center: LatLng,
dxPx: number,
dyPx: number,
zoom: number,
): LatLng {
const px = mercatorPx(center, zoom);
return latLngFromMercatorPx({ x: px.x + dxPx, y: px.y + dyPx }, zoom);
}

function metersPerPixel(lat: number, zoom: number): number {
return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

function distanceMeters(a: LatLng, b: LatLng): number {
const dx =
(b.lng - a.lng) *
111320 *
Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
const dy = (b.lat - a.lat) * 110540;
return Math.hypot(dx, dy);
}

function useDarkMode(themeMode: ThemeMode): boolean {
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
return themeMode === "dark" || (themeMode === "system" && systemDark);
}

const STORAGE_KEY = "deals-ui-settings";

interface UiSettings {
fontPercent: number;
themeMode: ThemeMode;
background: string; // "none" | preset id | data URL
// Bumped when the theme default changes: settings saved before the
// bump carry no (or an older) version, so loadUiSettings applies the
// new default once instead of keeping the previously saved mode.
// Choices made after that carry the current version and persist.
themeDefaultVersion: number;
}

const THEME_DEFAULT_VERSION = 1;

const DEFAULT_UI: UiSettings = {
fontPercent: 80,
themeMode: "system",
background: "none",
themeDefaultVersion: THEME_DEFAULT_VERSION,
};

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
// The default is 端末に合わせる ("system"). Settings saved before
// that became the default have no themeDefaultVersion, so their
// saved mode is replaced by the default once; a mode chosen after
// that is saved with the current version and kept.
themeMode:
parsed.themeDefaultVersion === THEME_DEFAULT_VERSION &&
(parsed.themeMode === "light" || parsed.themeMode === "dark" || parsed.themeMode === "system")
? parsed.themeMode
: DEFAULT_UI.themeMode,
background: typeof parsed.background === "string" ? parsed.background : "none",
themeDefaultVersion: THEME_DEFAULT_VERSION,
};
} catch {
return DEFAULT_UI;
}
}

// detail is one line of "・"-separated segments, e.g.
// "12/2〜12/13・お値段そのまま50%増量・明日終了". The state words in it
// (明日終了 / 本日開催 etc.) stay in the stored data; for display they are
// removed from the text, and 本日終了 instead appears as a
// small round badge holding only that word under the logo (see
// periodUrgency). 明日終了 has no badge (abolished 2026-12-18); the word
// stays in the stored data for the ending-date reading. The period and
// notes never go inside the badge.
// The date/period segments are split out onto their own line.
const BADGE_SEGMENT_RE =
/(?:本日開催中|本日開催|今日開催|明日開催|明後日開催|明日終了|明後日終了|本日終了|今日終了|本日開始|今日開始)(?:予定)?/g;

// Whether the period ends today, from the state words in detail. This
// only picks the small red 本日終了 badge under the logo; the period
// text itself stays plain bold. 明日終了 gets no badge.
function periodUrgency(detail: string): "today" | null {
if (/(?:今日|本日)(?:終了|まで)/.test(detail)) return "today";
return null;
}
const DATE_RE =
/(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d{1,4}\/\d{1,2}(?:\/\d{1,2})?/;

function isPeriodSegment(segment: string, prevWasPeriod: boolean): boolean {
if (/^開催中/.test(segment)) return true;
// A sale whose end date could not be confirmed is listed with the
// period shown as 終了日不明 (e.g. "12/16〜終了日不明"); that
// segment is the period line, not a note.
if (segment.includes("終了日不明")) return true;
if (/^(今日|明日|明後日)(まで|から|オープン|開店|閉店)/.test(segment))
return true;
if (/^\d{1,2}:\d{2}/.test(segment)) return true;
if (/^[〜～~\-－–—]\d{1,2}(?:\/\d{1,2}|:\d{2}|日|まで|（|\(|$)/.test(segment))
return true;
// End day alone, e.g. "31日まで" as the whole period.
if (/^\d{1,2}日まで/.test(segment)) return true;
// Continuation day, e.g. the "13" in "12/12・13" or the "31日まで"
// after "12月1日・31日まで".
if (
prevWasPeriod &&
/^\d{1,2}日?(?:まで|から)?(?:（[^）]*）)?$/.test(segment)
)
return true;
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
// The distance to the store （約○km) is not shown; the address
// stays. Stored details still carry it (the radius check uses
// it), so it is dropped here, whether it is its own segment or
// trails the address in the same segment.
const cleaned = segment
.replace(/(?:^|[・、\s])約[\d,]+(?:\.\d+)?\s*km(?=$|[・、\s）)])/g, "")
.replace(/^[・、。！!\s]+|[・、。！!\s]+$/g, "")
.trim();
if (cleaned) description.push(cleaned);
prevWasPeriod = false;
}
}
return { period, description: description.join("・") };
}

// Dates in the period segments, in written order. The セール tab's
// ending-soonest order uses the latest of them (so 発券…・引換… and
// クーポン利用〜… count to their last usable day); the イベント and
// 新店 orders use the same dates. A yearless date is interpreted
// against the edition date (or the previous date in the period), so
// 1/9 in a December edition means next January. The abbreviated end
// day that omits the month — "12月1日〜31日", "12/1〜31",
// "12月12日・13日", "2027年1月5日〜11日" — inherits the previous
// date's year and month; as a range end ("〜3日" after 12月28日) a
// day earlier than the start day means the next month. Without this
// the end day was dropped and items sorted by their start date, so
// a sale ending today sank below sales ending weeks later. State
// words （本日終了 / 明日終了 / 明後日終了） count when no date is
// written. Null end when unknown （開催中（終了日未発表）など）;
// those items go last.
function parsePeriodDates(detail: string, editionDate: Date): number[] {
const { period } = parseDetail(detail);
const text = period.join("・");
const dates: number[] = [];
let prev: Date | null = null;
const validDate = (year: number, month: number, day: number): Date | null => {
if (month < 1 || month > 12 || day < 1 || day > 31) return null;
const date = new Date(year, month - 1, day);
return date.getFullYear() === year &&
date.getMonth() === month - 1 &&
date.getDate() === day
? date
: null;
};
const push = (date: Date | null) => {
if (!date) return;
dates.push(date.getTime());
prev = date;
};
// Full dates: 2027年1月11日 / 1月11日 / 2027/1/11 / 1/11.
// Abbreviated day after a range or list separator: 〜31日 / 〜31 /
// ・13日 / 、13日 / と13日 (a bare number after と is not a day).
// The lookahead keeps times （〜15:00, 〜15時）, prices, percents,
// and counts （・2回） from being read as a day. An end day alone at
// the start ("31日まで") is read against the edition month.
const tokenRe =
/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日|(?:(\d{4})\/)?(\d{1,2})\/(\d{1,2})|([〜～~\-－–—]|から|より|・|、|,|と)\s*(\d{1,2})日|([〜～~\-－–—]|から|より|・|、|,)\s*(\d{1,2})(?![0-9:：時分円%％/月日回個])|^\s*(\d{1,2})日(?=まで)/g;
for (const match of text.matchAll(tokenRe)) {
const abbrevDayText = match[8] ?? match[10] ?? match[11];
if (abbrevDayText !== undefined) {
const day = Number(abbrevDayText);
const base: Date = prev ?? editionDate;
const separator = match[7] ?? match[9];
const isRangeEnd =
match[11] !== undefined ||
(separator !== undefined &&
/[〜～~\-－–—]|から|より/.test(separator));
let year = base.getFullYear();
let month = base.getMonth() + 1;
if (isRangeEnd && day < base.getDate()) {
month += 1;
if (month > 12) {
month = 1;
year += 1;
}
}
push(validDate(year, month, day));
continue;
}
const explicitYear = match[1] ?? match[4];
const month = Number(match[2] ?? match[5]);
const day = Number(match[3] ?? match[6]);
if (explicitYear) {
push(validDate(Number(explicitYear), month, day));
continue;
}
// Pick the year that puts the date closest to the previous date
// in the period, or to the edition date for the first one: a
// yearless 1月3日 after 12月28日 is next January, not last.
const anchor: Date = prev ?? editionDate;
let best: Date | null = null;
for (const year of [
anchor.getFullYear() - 1,
anchor.getFullYear(),
anchor.getFullYear() + 1,
]) {
const candidate = validDate(year, month, day);
if (
candidate &&
(!best ||
Math.abs(candidate.getTime() - anchor.getTime()) <
Math.abs(best.getTime() - anchor.getTime()))
) {
best = candidate;
}
}
push(best);
}
return dates;
}

function itemEndDate(detail: string, editionDateIso: string): number | null {
const editionDate = new Date(`${editionDateIso}T00:00:00`);
if (Number.isNaN(editionDate.getTime())) return null;
// 終了日不明: the end date is unknown even though the start date
// is written, so the item sorts last instead of by its start date.
if (detail.includes("終了日不明")) return null;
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

// How far an item's date is from the edition date, for the イベント
// （開催日が近い順） and 新店 （オープン日が近い順） orders. An event
// whose period covers the edition date is being held that day, so its
// distance is 0; otherwise the nearest date in its period counts.
// State words （本日開催 / 明日開催 / 今日オープンなど） count when no
// numeric date is written. Null when the date is unknown; those items
// go last.
function eventDateDistance(
detail: string,
editionDateIso: string,
): number | null {
const editionDate = new Date(`${editionDateIso}T00:00:00`);
if (Number.isNaN(editionDate.getTime())) return null;
const dates = parsePeriodDates(detail, editionDate);
if (dates.length > 0) {
const editionTime = editionDate.getTime();
if (editionTime >= Math.min(...dates) && editionTime <= Math.max(...dates)) {
return 0;
}
return Math.min(...dates.map((date) => Math.abs(date - editionTime)));
}
const dayMs = 24 * 60 * 60 * 1000;
if (/(?:本日|今日)開催|開催中/.test(detail)) return 0;
if (/明日開催/.test(detail)) return dayMs;
if (/明後日開催/.test(detail)) return 2 * dayMs;
return null;
}

function newStoreDateDistance(
detail: string,
editionDateIso: string,
): number | null {
const editionDate = new Date(`${editionDateIso}T00:00:00`);
if (Number.isNaN(editionDate.getTime())) return null;
const opening = newStoreOpeningDate(detail, editionDateIso);
if (opening !== null) return Math.abs(opening - editionDate.getTime());
const dayMs = 24 * 60 * 60 * 1000;
if (/(?:本日|今日)(?:オープン|開店)/.test(detail)) return 0;
if (/明日(?:オープン|開店)/.test(detail)) return dayMs;
if (/明後日(?:オープン|開店)/.test(detail)) return 2 * dayMs;
return null;
}

// Also used for the 非表示にした新店 footer: a hidden new store
// disappears from that list on the same schedule (one month after
// opening; a closing store the day after its closing date), so an
// expired item cannot be restored into a list it no longer belongs
// to. Hidden sales and events expire by their end date instead
// (see hiddenItemEndDate below).
function isNewStoreVisible(
item: Pick<Item, "title" | "detail">,
editionDateIso: string,
): boolean {
const opening = newStoreOpeningDate(item.detail, editionDateIso);
if (opening === null) return true;
const editionDate = new Date(`${editionDateIso}T00:00:00`);
// 閉店 items (title contains 閉店） show until the closing date,
// which is the first date in detail; new stores show for one
// month from opening.
if (item.title.includes("閉店")) {
return editionDate.getTime() <= opening;
}
const limit = new Date(opening);
limit.setMonth(limit.getMonth() + 1);
return editionDate.getTime() <= limit.getTime();
}

// End date of a hidden sale / event, for the 非表示にしたセール /
// 非表示にしたイベント footers: once the edition date passes it,
// the item leaves the footer too, so an ended item cannot be
// restored into a list it no longer belongs to. The dates are read
// against the day the item was hidden (createdAt, in Asia/Tokyo),
// not the edition date: a yearless period then keeps the year it
// had when the user hid it (a 1月10日 event hidden in December is
// next January, and stays expired after that January instead of
// reading as the following January), and state words （本日終了 /
// 明日開催など) count from the hiding day. Of the year readings
// around the hiding day, the one whose period contains that day —
// or comes closest to it — is the item the user saw; ties go to
// the hiding year itself, because the same month/day period one
// year earlier also "contains" the shifted hiding day and reading
// that one expired a sale still inside its period (12/7〜12/20
// hidden on 12/16 read as the previous year's 12/20). The latest
// date in the period is the end, so 発券…・引換… counts to its
// last usable day. Null when no end date can be read （開催中
// （終了日未発表）など); those items stay in the footer.
function hiddenItemEndDate(
row: { detail: string; createdAt: string },
editionDateIso: string,
): number | null {
const hiddenAt = new Date(row.createdAt);
let anchor: Date;
if (Number.isNaN(hiddenAt.getTime())) {
anchor = new Date(`${editionDateIso}T00:00:00`);
} else {
const parts = new Intl.DateTimeFormat("en-CA", {
timeZone: "Asia/Tokyo",
year: "numeric",
month: "2-digit",
day: "2-digit",
}).formatToParts(hiddenAt);
const part = (type: string) =>
Number(parts.find((p) => p.type === type)?.value);
anchor = new Date(part("year"), part("month") - 1, part("day"));
}
if (Number.isNaN(anchor.getTime())) return null;
let best: { end: number; distance: number } | null = null;
// Hiding year first: on a tie (the period contains the hiding
// day in more than one year reading) the earliest reading tried
// wins, so it must be the year the user actually hid the item.
for (const yearOffset of [0, 1, -1]) {
const shifted = new Date(
anchor.getFullYear() + yearOffset,
anchor.getMonth(),
anchor.getDate(),
);
const dates = parsePeriodDates(row.detail, shifted);
if (dates.length === 0) continue;
const start = Math.min(...dates);
const end = Math.max(...dates);
const anchorTime = anchor.getTime();
const distance =
anchorTime >= start && anchorTime <= end
? 0
: Math.min(Math.abs(anchorTime - start), Math.abs(anchorTime - end));
if (!best || distance < best.distance) best = { end, distance };
}
if (best) return best.end;
const dayMs = 24 * 60 * 60 * 1000;
if (/(?:今日|本日)(?:終了|まで|開催)/.test(row.detail))
return anchor.getTime();
if (/明日(?:終了|まで|開催)/.test(row.detail))
return anchor.getTime() + dayMs;
if (/明後日(?:終了|まで|開催)/.test(row.detail))
return anchor.getTime() + 2 * dayMs;
return null;
}

// お得さを示す数字・表現（50%増量、30%OFF、半額、3割引き、
// 1個買うと1個もらえる、無料など）を文の中で強調する。
// 文そのものは変えないので、数字が二重に表示されることはない。
const DEAL_PATTERN =
"(?:\\d+(?:\\.\\d+)?\\s*[%％](?:増量|引き|引|OFF|off|オフ|還元|割引)?|最大半額|半額|\\d+割(?:引き|引|off)?|[\\d,]+円(?:引き|引|off)|\\d+個買うと\\d+個もらえる|(?:\\d+(?:か月|ヶ月|ヵ月|カ月))?無料)";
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
// the title has none, out of the notes, and then out of the period
// segments) and shown large on the right of the card. It is removed
// from where it was found, so the content row never repeats it. A
// complementary figure (the final price under a rate, the usual price
// under a final price, a second rate) becomes the smaller line under
// it.
const PRICE_TRANSITION_RE =
/([\d,]+円(?:〜[\d,]+円)?)\s*(?:→|から)\s*([\d,]+円(?:〜[\d,]+円)?)/;
const PRICE_NORMAL_RE = /([\d,]+円)（(?:平常|通常)([\d,]+円)）/;
const DEAL_EXPR_RE =
/(?:最大|約)?\d+(?:\.\d+)?\s*[%％](?:以上)?(?:増量|引き|引|OFF|off|オフ|還元|割引)?|ウルトラ半額祭|最大半額|半額祭|半額|\d+割(?:引き|引|増量)?|(?:ポイント)?\d+(?:\.\d+)?倍|[\d,]+円(?:引き|引|OFF|off|オフ)|\d+個買うと\d+個もらえる|\d+箱購入で\d+箱無料|\d+箱で\d+箱無料|入場無料|入館無料|(?:最大)?\d+(?:か月|ヶ月|ヵ月|カ月)無料|無料|[\d,]+円〜?/;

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
// Discount wording always reads "off" on the right side:
// 40%オフ / 最大50%OFF / 実質50%引き / 150円引き -> 40%off /
// 最大50%off / 実質50%off / 150円off.
return formatDisplayWording(compact);
}

// Display form of a deal match: a rate stated as 実質50%引 keeps
// the 実質 and reads 実質50%off on the right side.
function dealDisplay(text: string, raw: string, start: number): string {
const display = normalizeDeal(raw);
const hasJisshitsu = text.slice(Math.max(0, start - 2), start) === "実質";
if (!hasJisshitsu) return display;
return `実質${display}`;
}

function findDeal(text: string): DealMatch | null {
const match = DEAL_EXPR_RE.exec(text);
if (!match) return null;
return {
display: dealDisplay(text, match[0], match.index),
start: match.index,
end: match.index + match[0].length,
};
}

// First discount-rate expression in the text (percent, 半額, 割,
// 倍, 無料), skipping plain prices such as a 500円以上 condition
// that happens to come first.
function findRateDeal(text: string): DealMatch | null {
const re = new RegExp(DEAL_EXPR_RE.source, "g");
for (const match of text.matchAll(re)) {
const display = dealDisplay(text, match[0], match.index);
if (/^[\d,]+円〜?$/.test(display)) continue;
return {
display,
start: match.index,
end: match.index + match[0].length,
};
}
return null;
}

function removeRange(text: string, start: number, end: number): string {
return text.slice(0, start) + text.slice(end);
}

// Remove a deal expression taken to the right side, together with a
// 実質 directly before it （実質50%引 leaves no dangling 実質）.
function removeDeal(text: string, match: DealMatch): string {
const start =
text.slice(Math.max(0, match.start - 2), match.start) === "実質"
? match.start - 2
: match.start;
return removeRange(text, start, match.end);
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
/** Period segments with any deal expression taken out to the right side. */
period: string[];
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
const start =
text.slice(Math.max(0, match.index - 2), match.index) === "実質"
? match.index - 2
: match.index;
result += text.slice(last, start);
last = match.index + match[0].length;
}
}
return result + text.slice(last);
}

function extractDeal(
title: string,
description: string,
period: string[],
): DealDisplay {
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
restTitle = removeDeal(restTitle, titleDeal);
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
restTitle = removeDeal(restTitle, second);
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
// A rate stated in the notes （実質50%引 under a もう1個無料
// title, 約28%引 under a 150円引き title) moves to the smaller
// line on the right; a discount rate never stays in the notes.
if (!sub) {
const noteDeal = findRateDeal(restDescription);
if (noteDeal && !sameDeal(main, noteDeal.display)) {
sub = noteDeal.display;
restDescription = removeDeal(restDescription, noteDeal);
restDescription = stripSameDeals(restDescription, [main, sub]);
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
restDescription = removeDeal(restDescription, noteDeal);
}
} else {
const noteDeal = findDeal(restDescription);
if (noteDeal) {
main = noteDeal.display;
restDescription = removeDeal(restDescription, noteDeal);
const second = findDeal(restDescription);
if (second) {
if (!sameDeal(main, second.display)) sub = second.display;
restDescription = removeDeal(restDescription, second);
}
}
}
}
// A deal expression can also sit inside a period segment
// （引換12月17日〜30日、実質50%引）: the segment is classified as
// period by its date, so the title/notes search above never sees
// it and the right side stayed empty. Take it from the period too —
// as the main figure when nothing else was found, as the smaller
// line when it differs, and drop restatements — so the period text
// never repeats what the right side shows. A plain price in the
// period （500円以上などの条件） is not a deal and stays.
const restPeriod = period.map((segment) => {
let rest = segment;
for (;;) {
const re = new RegExp(DEAL_EXPR_RE.source, "g");
let found: DealMatch | null = null;
for (const match of rest.matchAll(re)) {
const display = dealDisplay(rest, match[0], match.index);
if (/^[\d,]+円〜?$/.test(display)) continue;
found = {
display,
start: match.index,
end: match.index + match[0].length,
};
break;
}
if (!found) break;
if (!main) main = found.display;
else if (!sub && !sameDeal(main, found.display)) sub = found.display;
else if (
!sameDeal(main, found.display) &&
!(sub && sameDeal(sub, found.display))
) {
// A third, different figure stays in the period text.
break;
}
rest = removeDeal(rest, found);
}
// Only dangling separators go; a period ending in まで keeps its
// で (cleanLeftover would strip it).
return rest.replace(/[・、\s]+$/, "").trim();
}).filter(Boolean);
// プライチ with no rate stated anywhere still names the deal
// (buy one, get one free), so the right side is never empty for it.
if (!main && /プライチ/.test(`${title} ${description} ${period.join("・")}`)) {
main = "プライチ";
}
// Clean each notes segment on its own, so a figure taken to the
// right side leaves no meaningless fragment behind: a lone 等
// (from コート等5990円→3990円), a dangling 上限 / 次回 / 実質,
// a symbol-only piece, or a bare price the right side already
// shows never renders as its own notes row.
const FRAGMENT_SEGMENTS = new Set([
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
const cleanedDescription = restDescription
.split("・")
.map((segment) =>
cleanLeftover(segment)
.replace(/→$/, "")
.replace(/[、\s]*(?:次回|実質|上限|対象品)$/, "")
.trim(),
)
.filter(
(segment) =>
segment.length > 1 &&
!FRAGMENT_SEGMENTS.has(segment) &&
/[\p{L}\p{N}]/u.test(segment) &&
!/^[\d,]+円〜?$/.test(segment) &&
!/^.{1,3}等$/.test(segment),
)
.join("・");
// The headline gets the same treatment: no dangling 以下 /
// 対象品が / （上限） after the deal figures are lifted out.
const cleanedTitle = cleanLeftover(restTitle)
.replace(/（上限）/g, "")
.replace(/\s*(?:対象品が|以下)$/, "")
.trim();
return {
main,
sub,
title: cleanedTitle,
description: cleanedDescription,
period: restPeriod,
};
}

// Every card on the three tabs uses the same three
// areas at fixed proportions of the card width — logo 18%, information
// 50%, price/discount 26%, with 3% gaps — so the information area never
// changes width with the length of the price, and the rows do not look
// zigzag. The price area is always reserved, even when empty. The
// logo column and the text column are independent: the badges stack
// directly under the logo （予告 / 本日終了）
// beside the period lines, instead of waiting below the whole
// information area and leaving an empty row beside the last badge
// (the セブン-イレブン card, whose long period pushed 本日終了
// below the address with nothing to its right). The notes and the
// address are separate rows, each spanning the information and
// price columns (extending under the discount, so they wrap less),
// sitting at the card's bottom edge with the address last, so when
// the badge stack is the taller side the address lines up beside
// the last badge rather than leaving its right side empty.
// The logo box is square. The outer grid is logo 18% + text 79%
// with a 3% gap; the text column's inner grid splits its 79% into
// information 50% and price 26% of the card (gap 3% of the card =
// 3.8% of the text column).
const CARD_GRID_CLASS = "grid grid-cols-[18fr_79fr] gap-x-[3%]";

// Font size that fits `text` on one line inside the price area: capped
// in rem, and shrunk in container-query units (cqw = 1% of the price
// area's width) when the text is long. Widths are estimated in em:
// full-width characters count 1, digits 0.56, capitals 0.72, % 0.9.
function fitPriceFontSize(
text: string,
maxRem: number,
minPx: number,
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
// The floor is in px, not rem: at a large font-size setting a rem
// floor would force short prices like 50%増量 to wrap an orphan
// character, while the container-relative size still fits one line
// at a readable size. Text too long even at the floor wraps to a
// second line instead (no nowrap on the element).
return `clamp(${minPx}px, ${cqw.toFixed(2)}cqw, ${maxRem}rem)`;
}

// The undo bar after a left-flick removal on the セール / イベント /
// 新店 tabs: hiding one item （このセールを非表示 etc.) or hiding
// the whole store （このお店を表示しない）. Only the most recent
// removal can be undone from the bar, and the bar's message names
// what was hidden (store, and the item for a single-item hide) so
// the 取り消し button's effect is clear. A hidden store can also be
// restored later from the 表示しないお店 list below 非表示にしたセール.
type UndoAction =
| {
kind: "hide";
category: Category;
store: string;
title: string;
}
| {
kind: "hideStore";
store: string;
};

export function App() {
const queryClient = useQueryClient();
const [ui, setUi] = useState<UiSettings>(loadUiSettings);
const [drawerOpen, setDrawerOpen] = useState(false);
// Settings sections all start closed; none is open on first open.
const [drawerSection, setDrawerSection] = useState<string>("");
const [category, setCategory] = useState<Category>("sale");
const [keyword, setKeyword] = useState("");
const [failedImages, setFailedImages] = useState<ReadonlySet<number>>(new Set());
// No success notifications anywhere on the page (「戻しました。」
// etc.): the changed list itself is the confirmation, the same
// handling as the 場所と距離 save result, which stays inside the
// settings drawer. Only failures are shown, here at the top of the
// list; drawer and tutorial failures show inside those surfaces.
const [errorMessage, setErrorMessage] = useState("");
// Save result for 場所と距離, shown inside the settings drawer (not
// as a page notice). seq distinguishes consecutive saves.
const [placeSaveMessage, setPlaceSaveMessage] = useState<{
seq: number;
text: string;
error: boolean;
} | null>(null);
// Failure of the 割引率の下限 save, shown inside its settings section.
const [thresholdSaveError, setThresholdSaveError] = useState("");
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
};

const updateSettings = useMutation({
mutationFn: (args: {
place: string;
radiusKm: number;
centerLat: number;
centerLng: number;
}) => api.updateSettings(args),
onSuccess: () => {
setPlaceSaveMessage((prev) => ({
seq: (prev?.seq ?? 0) + 1,
text: "場所と距離を保存しました。",
error: false,
}));
},
onError: (error) =>
setPlaceSaveMessage((prev) => ({
seq: (prev?.seq ?? 0) + 1,
text: error instanceof Error ? error.message : "保存できませんでした。",
error: true,
})),
onSettled: invalidate,
});

const updateThreshold = useMutation({
mutationFn: (args: {
place: string;
radiusKm: number;
centerLat: number;
centerLng: number;
discountThresholdPercent: number;
}) => api.updateSettings(args),
onSuccess: () => setThresholdSaveError(""),
onError: (error) =>
setThresholdSaveError(
error instanceof Error ? error.message : "保存できませんでした。",
),
onSettled: invalidate,
});

const completeTutorial = useMutation({
mutationFn: (args: {
place: string;
radiusKm: number;
centerLat: number;
centerLng: number;
}) => api.completeTutorial(args),
onSettled: invalidate,
});

type HideItemArgs = {
category: Category;
store: string;
title: string;
detail: string;
};
const hideItem = useMutation({
mutationFn: (args: HideItemArgs) => api.hideItem(args),
// Optimistic: only this item disappears; the store stays on the
// watch list and its other items remain. The footer entry appears at
// once so it can be restored from there.
onMutate: async (args) => {
await queryClient.cancelQueries({ queryKey: ["edition"] });
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
queryClient.setQueryData<EditionData>(["edition"], (prev) =>
prev
? {
...prev,
hiddenItems: [
...prev.hiddenItems.filter(
(row) =>
!(
row.category === args.category &&
row.store === args.store &&
row.title === args.title
),
),
{
category: args.category,
store: args.store,
title: args.title,
detail: args.detail,
createdAt: new Date().toISOString(),
},
],
edition: prev.edition
? {
...prev.edition,
items: prev.edition.items.filter(
(item) =>
!(
item.category === args.category &&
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
setUndo({
kind: "hide",
category: args.category,
store: args.store,
title: args.title,
});
return { prevEdition };
},
onError: (error, args, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
setUndo((current) =>
current?.kind === "hide" &&
current.category === args.category &&
current.store === args.store &&
current.title === args.title
? null
: current,
);
setErrorMessage(
error instanceof Error
? error.message
: `${categoryLabel(args.category)}を非表示にできませんでした。`,
);
},
onSettled: invalidate,
});

const restoreHiddenItem = useMutation({
mutationFn: (args: { category: Category; store: string; title: string }) =>
api.restoreHiddenItem(args),
onMutate: async (args) => {
await queryClient.cancelQueries({ queryKey: ["edition"] });
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
queryClient.setQueryData<EditionData>(["edition"], (prev) =>
prev
? {
...prev,
hiddenItems: prev.hiddenItems.filter(
(row) =>
!(
row.category === args.category &&
row.store === args.store &&
row.title === args.title
),
),
}
: prev,
);
setUndo((current) =>
current?.kind === "hide" &&
current.category === args.category &&
current.store === args.store &&
current.title === args.title
? null
: current,
);
return { prevEdition };
},
onError: (error, _args, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
setErrorMessage(error instanceof Error ? error.message : "戻せませんでした。");
},
onSettled: invalidate,
});

const hideStore = useMutation({
mutationFn: (args: { store: string }) => api.hideStore(args),
// Optimistic: every item of that one store disappears from all
// tabs at once; other branches of the same chain stay. The store
// joins the 表示しないお店 list below 非表示にしたセール, where it can be
// restored, and the undo bar names the store that was hidden.
onMutate: async (args) => {
await queryClient.cancelQueries({ queryKey: ["edition"] });
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
queryClient.setQueryData<EditionData>(["edition"], (prev) =>
prev
? {
...prev,
excludedStores: prev.excludedStores.includes(args.store)
? prev.excludedStores
: [...prev.excludedStores, args.store],
edition: prev.edition
? {
...prev.edition,
items: prev.edition.items.filter(
(item) => !isSameStore(item.store, args.store),
),
}
: null,
}
: prev,
);
setOpenItem(null);
setUndo({ kind: "hideStore", store: args.store });
return { prevEdition };
},
onError: (error, args, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
setUndo((current) =>
current?.kind === "hideStore" && current.store === args.store
? null
: current,
);
setErrorMessage(
error instanceof Error
? error.message
: `「${args.store}」を表示しないようにできませんでした。`,
);
},
onSettled: invalidate,
});

const restoreHiddenStore = useMutation({
mutationFn: (args: { store: string }) => api.restoreHiddenStore(args),
// Optimistic: the store leaves the 表示しないお店 list at once;
// its items come back with the refetch on settle (they stayed in
// the stored edition, only filtered out).
onMutate: async (args) => {
await queryClient.cancelQueries({ queryKey: ["edition"] });
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
queryClient.setQueryData<EditionData>(["edition"], (prev) =>
prev
? {
...prev,
excludedStores: prev.excludedStores.filter(
(store) => store !== args.store,
),
}
: prev,
);
setUndo((current) =>
current?.kind === "hideStore" && current.store === args.store
? null
: current,
);
return { prevEdition };
},
onError: (error, args, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
setErrorMessage(
error instanceof Error
? error.message
: `「${args.store}」を戻せませんでした。`,
);
},
onSettled: invalidate,
});

type PinArgs = {
category: Category;
store: string;
title: string;
pinned: boolean;
};
const setPinned = useMutation({
mutationFn: (args: PinArgs) => api.setPinned(args),
// Optimistic: the card moves to the top (or back to its original
// position) on tap; the server answer only confirms (or rolls back).
onMutate: async (args) => {
await queryClient.cancelQueries({ queryKey: ["edition"] });
const prevEdition = queryClient.getQueryData<EditionData>(["edition"]);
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
setOpenItem(null);
return { prevEdition };
},
onError: (error, _args, context) => {
if (context?.prevEdition) {
queryClient.setQueryData(["edition"], context.prevEdition);
}
setErrorMessage(
error instanceof Error ? error.message : "ピン留めできませんでした。",
);
},
onSettled: invalidate,
});

const place = settings?.place ?? "磐田駅";
const radiusKm = settings?.radiusKm ?? 5;
const discountThresholdPercent = settings?.discountThresholdPercent ?? 20;
const centerLat = settings?.centerLat ?? DEFAULT_CENTER.lat;
const centerLng = settings?.centerLng ?? DEFAULT_CENTER.lng;
const conditionChanged =
edition !== null &&
(edition.place !== place ||
edition.radiusKm !== radiusKm ||
(edition.centerLat !== null &&
edition.centerLng !== null &&
distanceMeters(
{ lat: edition.centerLat, lng: edition.centerLng },
{ lat: centerLat, lng: centerLng },
) > 50));
const showTutorial = Boolean(data) && settings?.tutorialDone === false;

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
if (!errorMessage) return;
const timer = setTimeout(() => setErrorMessage(""), 10000);
return () => clearTimeout(timer);
}, [errorMessage]);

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

// Hidden items shown in the tab footer. A hidden new store expires
// on the same schedule as the main list (one month after opening;
// a closing store the day after its closing date) and then leaves
// the 非表示にした新店 list too. A hidden sale / event leaves its
// footer once the edition date passes its end date; when no end
// date can be read it stays. Within the window every hidden item
// stays and 戻す brings it back. 表示しないお店 is unaffected.
const visibleHiddenItems = (data?.hiddenItems ?? []).filter((row) => {
if (!edition) return true;
if (row.category === "new_store")
return isNewStoreVisible(row, edition.dateIso);
const end = hiddenItemEndDate(row, edition.dateIso);
if (end === null) return true;
return new Date(`${edition.dateIso}T00:00:00`).getTime() <= end;
});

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
const haystack =
`${item.store} ${item.title} ${item.detail} ${formatDisplayText(item.title, edition.dateIso)} ${formatDisplayText(item.detail, edition.dateIso)}`.toLowerCase();
if (!haystack.includes(kw)) return false;
}
return true;
})
.map((item) => {
// オープン前の新店は予告バッジで表示する。
if (
item.category !== "new_store" ||
item.isPreview ||
item.title.includes("閉店")
)
return item;
const opening = newStoreOpeningDate(item.detail, edition.dateIso);
const editionTime = new Date(`${edition.dateIso}T00:00:00`).getTime();
return opening !== null && opening > editionTime
? { ...item, isPreview: true }
: item;
});
// セール is ordered by ending soonest, イベント by how close the
// event date is to the edition date, and 新店 by how close the
// opening date is. Unknown dates go last, and the original order is
// kept within the same date.
const ordered = [...matched].sort((a, b) => {
if (category === "sale") {
const endA = itemEndDate(a.detail, edition.dateIso);
const endB = itemEndDate(b.detail, edition.dateIso);
if (endA === null && endB === null) return 0;
if (endA === null) return 1;
if (endB === null) return -1;
return endA - endB;
}
const distance =
category === "event" ? eventDateDistance : newStoreDateDistance;
const distanceA = distance(a.detail, edition.dateIso);
const distanceB = distance(b.detail, edition.dateIso);
if (distanceA === null && distanceB === null) return 0;
if (distanceA === null) return 1;
if (distanceB === null) return -1;
return distanceA - distanceB;
});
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
<div
className="min-h-screen bg-[var(--bg)] text-[var(--text)]"
style={
backgroundCss
? ({ "--card-bg": "color-mix(in srgb, var(--bg) 80%, transparent)" } as CSSProperties)
: undefined
}
>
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
近くの
<span className="mx-[0.09em] inline-block -rotate-2 text-[1.5em] font-black leading-none tracking-normal text-[#e0311e] [text-shadow:3px_3px_0_#ffffff,-1px_-1px_0_#ffffff,1px_-1px_0_#ffffff,-1px_1px_0_#ffffff]">
お得
</span>
情報
</span>
{edition && (
<span className="inline-block shrink-0 -rotate-3 whitespace-nowrap rounded-md border-2 border-[#1a1a1a] bg-white px-2 py-0 text-[clamp(0.85rem,3.8vw,1rem)] font-black leading-[1.5] shadow-[2px_2px_0_#1a1a1a]">
{formatDisplayText(edition.dateLabel, edition.dateIso)}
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
設定：{place}から半径{radiusKm}km
</p>
</div>
</div>
</header>
<div
className={`relative mx-auto w-full max-w-3xl px-4 ${undo ? "pb-32" : "pb-10"}`}
>
{errorMessage && (
<p
role="alert"
className="mt-3 rounded-[var(--radius)] bg-[var(--warn-bg)] px-3 py-2 text-base font-bold leading-[1.5] text-[var(--warn-text)]"
>
{formatDisplayText(errorMessage, edition?.dateIso)}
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
active={category === c.key}
onClick={() => setCategory(c.key)}
>
{c.tabLabel}
</TabsTrigger>
))}
</TabsList>
</div>
)}
{data && !edition && (
<div className="py-10">
<p className="text-base">まだ情報がありません。</p>
</div>
)}
{edition && (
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
className="pl-10 pr-12"
/>
{keyword && (
<button
type="button"
aria-label="検索をクリア"
onClick={() => setKeyword("")}
className="absolute right-1 top-1/2 flex h-[44px] w-[44px] -translate-y-1/2 items-center justify-center rounded-full text-[var(--dim)] [&_svg]:size-5"
>
<X aria-hidden />
</button>
)}
</div>
</div>

{filtered.length === 0 ? (
<div className="py-10">
<p className="text-base">
条件に合う項目がありません。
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
<section key={c.key} aria-label={c.tabLabel} className="mt-3">
<ul className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
{items.map((item) => (
<SwipeRow
key={item.id}
item={item}
editionDateIso={edition.dateIso}
open={openItem?.id === item.id ? openItem.side : null}
onOpenChange={(side) =>
setOpenItem(side ? { id: item.id, side } : null)
}
onHideItem={() =>
hideItem.mutate({
category: item.category,
store: item.store,
title: item.title,
detail: item.detail,
})
}
onHideStore={() => hideStore.mutate({ store: item.store })}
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

{/* Footers under each of the セール / イベント / 新店 tabs: first
the items hidden one by one on that tab （非表示にしたセール etc.),
then, below it, the stores hidden whole （このお店を表示しない） as
表示しないお店. Both are restorable from here. */}
{data && (
<>
<footer
aria-label={`非表示にした${categoryLabel(category)}`}
className="mt-8"
>
<h2 className="text-base font-bold leading-[1.5]">
非表示にした{categoryLabel(category)}
</h2>
{visibleHiddenItems.filter((row) => row.category === category)
.length === 0 ? (
<p className="mt-1 text-base leading-[1.7] text-[var(--dim)]">
なし
</p>
) : (
<ul className="mt-1 divide-y divide-[var(--border)] border-y border-[var(--border)]">
{visibleHiddenItems
.filter((row) => row.category === category)
.map((row) => (
<li
key={`${row.category}\u0000${row.store}\u0000${row.title}`}
className="flex min-h-[max(2.75rem,44px)] items-center gap-2 px-1 py-1"
>
<span className="min-w-0 flex-1">
<span className="block break-words text-base font-bold leading-[1.5]">
{formatDisplayText(row.store, edition?.dateIso)}
</span>
{(row.title || row.detail) && (
<span className="block break-words text-sm leading-[1.5] text-[var(--dim)]">
{/* 明日終了 has no badge and is not shown as text either;
the stored detail keeps the word for the expiry reading. */}
{formatDisplayText(
row.title ||
row.detail.replace(/・?明日終了/g, ""),
edition?.dateIso,
)}
</span>
)}
</span>
<Button
variant="outline"
size="sm"
aria-label={`${formatDisplayText(row.store, edition?.dateIso)}の${categoryLabel(row.category)}${row.title ? `「${formatDisplayText(row.title, edition?.dateIso)}」` : ""}を戻す`}
onClick={() =>
restoreHiddenItem.mutate({
category: row.category,
store: row.store,
title: row.title,
})
}
>
戻す
</Button>
</li>
))}
</ul>
)}
</footer>

<section aria-label="表示しないお店" className="mt-8">
<h2 className="text-base font-bold leading-[1.5]">表示しないお店</h2>
{data.excludedStores.length === 0 ? (
<p className="mt-1 text-base leading-[1.7] text-[var(--dim)]">
なし
</p>
) : (
<ul className="mt-1 divide-y divide-[var(--border)] border-y border-[var(--border)]">
{data.excludedStores.map((store) => (
<li
key={store}
className="flex min-h-[max(2.75rem,44px)] items-center gap-2 px-1 py-1"
>
<span className="min-w-0 flex-1 break-words text-base font-bold leading-[1.5]">
{formatDisplayText(store, edition?.dateIso)}
</span>
<Button
variant="outline"
size="sm"
aria-label={`「${formatDisplayText(store, edition?.dateIso)}」を戻す`}
disabled={restoreHiddenStore.isPending}
onClick={() => restoreHiddenStore.mutate({ store })}
>
戻す
</Button>
</li>
))}
</ul>
)}
</section>
</>
)}

</div>

{/* Undo bar after a left-flick removal: the message names what
was hidden — the store, and for a single item its title too — so
what 取り消し will undo is clear. */}
{undo && (
<div
role="status"
className="fixed right-4 bottom-safe-offset-4 left-4 z-50 flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] py-1.5 pr-1.5 pl-4 shadow-xl sm:left-auto sm:max-w-md"
>
<span className="min-w-0 flex-1 text-sm leading-[1.5]">
{undo.kind === "hideStore"
? `「${formatDisplayText(undo.store, edition?.dateIso)}」を表示しないようにしました。`
: `「${formatDisplayText(undo.store, edition?.dateIso)}」の${categoryLabel(undo.category)}${undo.title ? `「${formatDisplayText(undo.title, edition?.dateIso)}」` : ""}を非表示にしました。`}
</span>
<Button
size="sm"
aria-label={
undo.kind === "hideStore"
? `「${formatDisplayText(undo.store, edition?.dateIso)}」を表示しないようにしたのを取り消し`
: `「${formatDisplayText(undo.store, edition?.dateIso)}」の${categoryLabel(undo.category)}${undo.title ? `「${formatDisplayText(undo.title, edition?.dateIso)}」` : ""}を非表示にしたのを取り消し`
}
disabled={restoreHiddenItem.isPending || restoreHiddenStore.isPending}
onClick={() => {
if (undo.kind === "hideStore") {
restoreHiddenStore.mutate({ store: undo.store });
} else {
restoreHiddenItem.mutate({
category: undo.category,
store: undo.store,
title: undo.title,
});
}
}}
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
discountThresholdPercent={discountThresholdPercent}
onSaveThreshold={(value) =>
updateThreshold.mutate({
place,
radiusKm,
centerLat,
centerLng,
discountThresholdPercent: value,
})
}
savingThreshold={updateThreshold.isPending}
thresholdSaveError={thresholdSaveError}
centerLat={centerLat}
centerLng={centerLng}
onSavePlace={(p, r, center) =>
updateSettings.mutate({
place: p,
radiusKm: r,
centerLat: center.lat,
centerLng: center.lng,
})
}
savingPlace={updateSettings.isPending}
placeSaveMessage={placeSaveMessage}
/>

{showTutorial && settings && (
<Tutorial
initialPlace="磐田駅"
initialRadiusKm={5}
initialCenter={DEFAULT_CENTER}
themeMode={ui.themeMode}
saving={completeTutorial.isPending}
saveError={
completeTutorial.error
? completeTutorial.error instanceof Error
? completeTutorial.error.message
: "保存できませんでした。"
: ""
}
onStart={(p, r, center) =>
completeTutorial.mutate({
place: p,
radiusKm: r,
centerLat: center.lat,
centerLng: center.lng,
})
}
onSkip={() =>
completeTutorial.mutate({
place: "磐田駅",
radiusKm: 5,
centerLat: DEFAULT_CENTER.lat,
centerLng: DEFAULT_CENTER.lng,
})
}
/>
)}
</div>
);
}

const SWIPE_BUTTON_WIDTH = 112;
// Each of the two left-flick buttons （このセールを非表示 and
// このお店を表示しない） is this wide, with its label wrapped over
// two lines, so the pair reveals 224px on a phone.
const LEFT_BUTTON_WIDTH = 112;
// Two-stage swipe: the first flick only reveals the action buttons
// (the card stops at the buttons' width however far or fast the
// finger travels in that drag, so one big flick never executes).
// Execution takes a second, separate swipe in the same direction
// from the revealed state — or a tap on a button itself. The
// second swipe executes once the card has travelled this share of
// the row's width: the general full-swipe standard is half to 60%
// of the row width, and 60% is used because a shorter fixed
// distance past the button (the old button width + 80px) executed
// too easily and landed at a different share of the row for each
// button width. On the left the two buttons together are already
// wider than 60% of a phone row, so there the execution point is
// also at least 64px past the revealed width: releasing at the
// revealed position must never execute.
const SWIPE_EXECUTE_RATIO = 0.6;
// How far past the button width the card may travel during that
// second swipe, so the button visibly expands before release. On
// wide rows the travel cap extends past the execution point (see
// maxTravel) so the execution point stays reachable.
const SWIPE_MAX_EXTRA = 176;

type RevealSide = "left" | "pin";

// Pinned marker by the content: the same Pin icon as before,
// white on a bright blue circle with only the thinnest white edge.
// The badge is enlarged by the edge's width so the blue part keeps
// its original size.
function PinnedBadge() {
return (
<>
<span
aria-hidden
className="flex size-[calc(1.5rem+2px)] shrink-0 items-center justify-center rounded-full border border-white bg-[#4f83f1]"
>
<Pin aria-hidden fill="currentColor" className="size-4 shrink-0 text-white" />
</span>
<span className="sr-only">ピン留め中</span>
</>
);
}

// Shared swipe row, two stages: a flick (or ArrowLeft/ArrowRight)
// reveals the action buttons, and an action runs only on tapping
// a button or on a second, separate flick in the same direction
// from the revealed state. A single large flick never executes —
// in the first drag the card stops at the buttons' width however
// far the finger travels. One drag opens only the side it first
// heads to (or the side already open): reversing mid-drag closes
// back to rest and stops there, so the opposite action can only be
// opened by a new drag after release.
// Flicking left reveals このセールを非表示 (per tab) next to the
// card, and on the セール tab only, このお店を表示しない beyond it
// (the イベント / 新店 tabs pass no store action, so the item-hide
// button stands alone). The second left flick executes
// the item hide, as before — that button is the one that expands
// and darkens as the card travels — while hiding the whole store,
// the broader action, runs only on tapping its button. Flicking
// right is ピン留め. Either hide leaves an undo bar naming what
// was hidden; pinning shows no notification (the same swipe
// unpins). Button colors sit midway between pale and strong, with
// dark readable text; the store button is a deeper red than the
// item button. A pinned row is marked by a blue band on the
// card's left edge plus a white pin on a blue circle by the store
// name.
function SwipeReveal({
rowId,
store,
open,
onOpenChange,
canLeftAction = false,
leftLabel,
leftAriaLabel,
leftWidth = LEFT_BUTTON_WIDTH,
onLeftAction,
leftStoreAriaLabel,
onLeftStoreAction,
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
leftStoreAriaLabel?: string;
onLeftStoreAction?: () => void;
pinnedToTop: boolean;
onTogglePin: () => void;
mainControlRef: RefObject<HTMLElement | null>;
children: ReactNode;
}) {
// Total width the first left flick reveals: the item button plus,
// when present, the store button beyond it.
const leftTotalWidth =
leftWidth + (onLeftStoreAction ? LEFT_BUTTON_WIDTH : 0);
const targetOffset = (side: RevealSide | null) =>
side === "left" ? leftTotalWidth : side === "pin" ? -SWIPE_BUTTON_WIDTH : 0;
const contentRef = useRef<HTMLDivElement>(null);
const leftActionsRef = useRef<HTMLDivElement>(null);
const leftButtonRef = useRef<HTMLButtonElement>(null);
const leftStoreButtonRef = useRef<HTMLButtonElement>(null);
const pinButtonRef = useRef<HTMLButtonElement>(null);
// Card travel (from closed) at which releasing the second swipe
// executes: 60% of the row width, measured live so it follows the
// actual card width on any screen. The fallback only covers a
// not-yet-mounted row, which no gesture can start on.
const executeDistance = () => {
const rowWidth = contentRef.current?.clientWidth ?? 0;
return rowWidth > 0 ? rowWidth * SWIPE_EXECUTE_RATIO : SWIPE_BUTTON_WIDTH * 2;
};
// The left execution point (which runs the item hide): 60% of the
// row, but always past the two revealed buttons, so a second drag
// that barely moves from the revealed position cannot execute.
const leftExecuteDistance = () =>
Math.max(executeDistance(), leftTotalWidth + 64);
// Furthest the card may travel in the second swipe: the usual cap
// past the button width, extended past the execution point on wide
// rows so the armed state is visible before release there too.
const maxTravel = (buttonWidth: number) =>
Math.max(buttonWidth + SWIPE_MAX_EXTRA, executeDistance() + 64);
// Offset at mount, used only for the first paint's inline styles so an
// initially-open row does not flash closed. Kept in state (never
// updated) so React never rewrites these styles afterwards: from then
// on render() below owns them through direct DOM writes.
const [initialOffset] = useState(() => targetOffset(open));
// Current reveal amount in px (0 = closed, +leftTotalWidth = left actions
// open, -SWIPE_BUTTON_WIDTH = ピン留め open). Kept in
// a ref and written straight to the DOM so the card tracks the
// finger 1:1 with no React re-render in between.
const offsetRef = useRef(targetOffset(open));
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
// True when this drag started with a side already revealed: only
// such a drag (the second stage) may travel past the button width
// and execute on release. A drag from closed can only reveal.
startedOpen: boolean;
// The only side this drag may open: the side already open at
// pointer down, or the side of the first horizontal movement
// from closed. Null until that first movement decides it.
side: RevealSide | null;
samples: Array<{ t: number; offset: number }>;
} | null>(null);
const suppressClick = useRef(false);
const keyboardOpen = useRef(false);
// All action buttons stay mounted for the row's whole life and are
// shown/hidden purely by render()'s synchronous DOM writes (clip +
// visibility), in the same frame as the card's transform. Mounting a
// button mid-drag instead left it fully clipped for one frame (the
// exposed strip flashed the page background), and crossing from one
// side to the other briefly styled the old side's button with the new
// side's clip, painting a stray strip across the card. While closed
// or on the other side a button is inert, aria-hidden, out of the tab
// order, and visibility:hidden, so there is still no invisible
// control. Keyboard users open the row with ArrowLeft / ArrowRight on
// the item link; focus lands on the first button of that side (the
// item hide on the left), and Tab or ArrowLeft reaches the store
// button.
// revealedSide therefore only drives that accessibility state, never
// what is painted.
const [revealedSide, setRevealedSide] = useState<RevealSide | null>(open);
const revealedRef = useRef<RevealSide | null>(open);
// Set when this row's own gesture flips `open`, so the effect below does
// not restart the spring without the release velocity.
const selfChange = useRef(false);

const render = (offset: number) => {
offsetRef.current = offset;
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
// Snap the painted offset to whole device pixels. A fractional
// translate rasterizes the card's text between pixels, which reads
// as a doubled/ghosted glyph for that frame; snapping the transform
// and both buttons' clips to the same grid also keeps the card edge
// exactly against the revealed button, with no hairline seam. The
// physics (offsetRef, samples, thresholds) keeps the exact value.
const dpr = window.devicePixelRatio || 1;
const painted = Math.round(offset * dpr) / dpr;
const content = contentRef.current;
if (content) {
content.style.transform = `translate3d(${-painted}px, 0, 0)`;
}
// Both sides are restyled on every frame from the offset's sign
// alone, synchronously with the transform above, so the revealed
// strip always shows the correct buttons in the same frame the card
// moves — including the frame the drag crosses from one side to the
// other. Revealed by clipping at the fixed width, so text never
// stretches. In the first drag the card stops at that width
// however far the finger travels; only a second drag from the
// revealed state travels further. On the left that expansion goes
// to the item button next to the card (the store button keeps its
// width), and the item button darkens once past the execution
// distance, so releasing there visibly runs the item hide — never
// the store hide, which is tap-only.
const executeAt = executeDistance();
const pinButton = pinButtonRef.current;
if (pinButton) {
const hidden = Math.max(0, SWIPE_BUTTON_WIDTH + painted);
pinButton.style.width = `${Math.max(SWIPE_BUTTON_WIDTH, -painted)}px`;
pinButton.style.clipPath = `inset(0 ${hidden}px 0 0)`;
pinButton.style.visibility = painted < 0 ? "visible" : "hidden";
const armed = painted <= -executeAt;
pinButton.style.backgroundColor = armed ? "#1d4ed8" : "";
pinButton.style.color = armed ? "#ffffff" : "";
}
const leftActions = leftActionsRef.current;
if (leftActions) {
const hidden = Math.max(0, leftTotalWidth - painted);
leftActions.style.width = `${Math.max(leftTotalWidth, painted)}px`;
leftActions.style.clipPath = `inset(0 0 0 ${hidden}px)`;
leftActions.style.visibility = painted > 0 ? "visible" : "hidden";
}
const leftButton = leftButtonRef.current;
if (leftButton) {
const armed = painted >= leftExecuteDistance();
leftButton.style.backgroundColor = armed ? "#b42318" : "";
leftButton.style.color = armed ? "#ffffff" : "";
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
// A spring that starts and ends on the same side (including closed)
// stays on that side and within the button width: release momentum
// must not carry the card past closed into the opposite action, or
// past the cap the drag itself obeyed.
const negativeSide = position < 0 || target < 0;
const positiveSide = position > 0 || target > 0;
// A spring starting past the button width is a second-stage drag
// settling back to the revealed button, so its bound extends to
// the second stage's travel; otherwise momentum stops at the
// button width as before.
const lowerBound =
negativeSide && !positiveSide
? position < -SWIPE_BUTTON_WIDTH
? -maxTravel(SWIPE_BUTTON_WIDTH)
: -SWIPE_BUTTON_WIDTH
: positiveSide && !negativeSide
? 0
: null;
const upperBound =
negativeSide && !positiveSide
? 0
: positiveSide && !negativeSide
? position > leftTotalWidth
? maxTravel(leftTotalWidth)
: canLeftAction
? leftTotalWidth
: 0
: null;
const stiffness = 300;
const damping = 2 * Math.sqrt(stiffness) * 0.92;
const step = (now: number) => {
const dt = Math.min(0.032, Math.max(0.001, (now - last) / 1000));
last = now;
const acceleration = -stiffness * (position - target) - damping * velocity;
velocity += acceleration * dt;
position += velocity * dt;
if (lowerBound !== null && upperBound !== null) {
const clamped = Math.min(upperBound, Math.max(lowerBound, position));
if (clamped !== position && clamped === target) {
frameRef.current = null;
render(target);
return;
}
position = clamped;
}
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
if (keyboardOpen.current) {
keyboardOpen.current = false;
(revealedSide === "left" ? leftButtonRef : pinButtonRef).current?.focus();
}
} else if (
document.activeElement === leftButtonRef.current ||
document.activeElement === leftStoreButtonRef.current ||
document.activeElement === pinButtonRef.current
) {
// Closed while its button held focus (tap elsewhere, another row
// opened): drop focus rather than leave it on an inert control.
(document.activeElement as HTMLElement).blur();
}
}, [revealedSide]);

const releaseVelocity = (samples: Array<{ t: number; offset: number }>) => {
const now = performance.now();
const recent = samples.filter((s) => now - s.t <= 90);
const first = recent[0];
const lastSample = recent[recent.length - 1];
if (!first || !lastSample || lastSample.t - first.t < 8) return 0;
return ((lastSample.offset - first.offset) / (lastSample.t - first.t)) * 1000;
};

const endGesture = (event: ReactPointerEvent) => {
const current = gesture.current;
if (!current || current.pointerId !== event.pointerId) return;
gesture.current = null;
if (!current.locked) return;
if (current.moved > 6) suppressClick.current = true;
// Second stage: this drag started with the buttons already
// revealed and travelled to the execution distance (60% of the
// row width, and on the left also past the two revealed buttons),
// so releasing executes — on the left, the item hide, the same as
// tapping that button; the store hide never runs from a swipe. A
// drag from closed can never reach here (it stops at the buttons'
// width), however large or fast the flick.
const executeAt = executeDistance();
if (
current.startedOpen &&
((current.side === "pin" && offsetRef.current <= -executeAt) ||
(canLeftAction &&
current.side === "left" &&
offsetRef.current >= leftExecuteDistance()))
) {
if (current.side === "pin") {
onOpenChange(null);
onTogglePin();
} else {
onLeftAction?.();
}
return;
}
const velocity = releaseVelocity(current.samples);
// Project where the flick is heading; a light flick opens, a slow
// drag back closes, regardless of the exact release position.
const projected = offsetRef.current + velocity * 0.16;
// Only the drag's locked side may stay open; the opposite side
// needs a fresh drag after release.
const nextOpen: RevealSide | null =
canLeftAction && current.side === "left" && projected > leftTotalWidth / 2
? "left"
: current.side === "pin" && projected < -SWIPE_BUTTON_WIDTH / 2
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
{canLeftAction && (
<div
ref={leftActionsRef}
className="absolute inset-y-0 right-0 flex"
style={{
width: leftTotalWidth,
clipPath: `inset(0 0 0 ${Math.max(0, leftTotalWidth - initialOffset)}px)`,
visibility: initialOffset > 0 ? "visible" : "hidden",
}}
>
{/* Item hide next to the card (order-2): the button a second
left swipe expands and executes. It comes first in the DOM so
keyboard focus lands on it when the row opens, then Tab reaches
the store button. Labels wrap after を over two lines. */}
<button
ref={leftButtonRef}
type="button"
inert={revealedSide !== "left"}
aria-hidden={revealedSide !== "left"}
tabIndex={revealedSide === "left" ? 0 : -1}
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
} else if (event.key === "ArrowLeft" && onLeftStoreAction) {
event.preventDefault();
leftStoreButtonRef.current?.focus();
}
}}
className="order-2 flex min-w-0 flex-1 items-center justify-center whitespace-pre-line bg-[#f6c1bb] px-2 text-center text-base font-bold leading-[1.5] text-[#7a1710]"
>
{leftLabel?.replace("を", "を\n")}
</button>
{onLeftStoreAction && (
<button
ref={leftStoreButtonRef}
type="button"
inert={revealedSide !== "left"}
aria-hidden={revealedSide !== "left"}
tabIndex={revealedSide === "left" ? 0 : -1}
aria-label={leftStoreAriaLabel ?? HIDE_STORE_LABEL}
onClick={() => onLeftStoreAction()}
onFocus={() => {
if (openRef.current !== "left") onOpenChange("left");
}}
onKeyDown={(event) => {
if (event.key === "Escape") {
event.preventDefault();
onOpenChange(null);
mainControlRef.current?.focus();
} else if (event.key === "ArrowRight") {
event.preventDefault();
leftButtonRef.current?.focus();
}
}}
style={{ width: LEFT_BUTTON_WIDTH }}
className="order-1 flex shrink-0 items-center justify-center whitespace-pre-line bg-[#e8a49c] px-2 text-center text-base font-bold leading-[1.5] text-[#5c0f08]"
>
{HIDE_STORE_LABEL.replace("を", "を\n")}
</button>
)}
</div>
)}
<button
ref={pinButtonRef}
type="button"
inert={revealedSide !== "pin"}
aria-hidden={revealedSide !== "pin"}
tabIndex={revealedSide === "pin" ? 0 : -1}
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
style={{
width: SWIPE_BUTTON_WIDTH,
clipPath: `inset(0 ${Math.max(0, SWIPE_BUTTON_WIDTH + initialOffset)}px 0 0)`,
visibility: initialOffset < 0 ? "visible" : "hidden",
}}
>
<Pin aria-hidden className="size-5 shrink-0" />
{pinnedToTop ? "ピン留めを外す" : "ピン留め"}
</button>
{/* Opaque background: the card must occlude the action buttons
behind it. Transparent, a button showed through the card's empty
areas whenever the two overlapped for a frame, putting card text
over the button color. */}
<div
ref={contentRef}
className="relative touch-pan-y select-none bg-[var(--card-bg,var(--bg))] will-change-transform [-webkit-touch-callout:none]"
style={{ transform: `translate3d(${-initialOffset}px, 0, 0)` }}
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
if (!event.isPrimary || gesture.current) return;
if (event.pointerType === "mouse" && event.button !== 0) return;
// A click suppressed by the previous gesture has fired by now;
// clear any leftover so this tap is not swallowed (pointercancel
// ends a gesture with no click following it).
suppressClick.current = false;
stopAnimation();
gesture.current = {
pointerId: event.pointerId,
startX: event.clientX,
startY: event.clientY,
startOffset: offsetRef.current,
locked: false,
dead: false,
moved: 0,
startedOpen: openRef.current !== null,
// Starting with a side open locks the drag to that side: it can
// close, but cannot continue into the opposite action.
side: offsetRef.current > 0 ? "left" : offsetRef.current < 0 ? "pin" : null,
samples: [{ t: performance.now(), offset: offsetRef.current }],
};
}}
onPointerMove={(event) => {
const current = gesture.current;
if (!current || current.pointerId !== event.pointerId || current.dead) return;
const dx = event.clientX - current.startX;
const dy = event.clientY - current.startY;
if (!current.locked) {
// A flick is rarely perfectly horizontal: a clearly sideways
// move locks the swipe even when it also drifts vertically, and
// only a clearly vertical move hands the gesture to scrolling.
if (Math.abs(dx) > 4 && Math.abs(dx) > Math.abs(dy) * 0.8) {
current.locked = true;
// From closed, the first horizontal direction decides the only
// side this drag may open (dx > 0 moves the card right, opening
// ピン留め; dx < 0 moves it left, opening the left action).
if (!current.side) current.side = dx > 0 ? "pin" : "left";
try {
event.currentTarget.setPointerCapture(event.pointerId);
} catch {
// Pointer capture is best-effort; the gesture still tracks.
}
} else if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.4) {
// Vertical intent: hand the gesture to page scrolling.
current.dead = true;
return;
} else {
return;
}
}
current.moved = Math.max(current.moved, Math.abs(dx));
// The card follows the finger 1:1 within the locked side and
// stops at closed when reversing, never crossing into the
// opposite action during this drag. Past the button width it may
// travel only in the second stage (this drag started with the
// button revealed); a first drag from closed stops at the button
// width however far the finger goes, so it cannot execute.
const raw = current.startOffset - dx;
const pinCap = current.startedOpen
? maxTravel(SWIPE_BUTTON_WIDTH)
: SWIPE_BUTTON_WIDTH;
const leftCap = !canLeftAction
? 0
: current.startedOpen
? maxTravel(leftTotalWidth)
: leftTotalWidth;
const capped =
current.side === "pin"
? Math.min(0, Math.max(-pinCap, raw))
: Math.max(0, Math.min(leftCap, raw));
current.samples.push({ t: performance.now(), offset: capped });
if (current.samples.length > 24) current.samples.shift();
render(capped);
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
{/* Pinned band: 1.5x the original w-1. Cards pad pl-3, so a
gap remains between the band and the logo. */}
{pinnedToTop && (
<span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 z-10 w-1.5 bg-[#7aa2f0]" />
)}
{children}
</div>
</li>
);
}

// Split the card's description into its address and its notes, shown
// on separate rows (notes above, address at the bottom edge). The
// address is the segment naming a municipality with a house number
// （磐田市国府台23-47); everything else is notes. A note trailing
// the address after 、 in the same segment moves to the notes row.
// No address segment: everything is notes and no map link is shown.
function splitAddressNotes(description: string): {
address: string | null;
notes: string;
} {
const segments = description.split("・").filter(Boolean);
const addressIndex = segments.findIndex((segment) =>
/(?:市|区|町|村)[^・]*\d/.test(segment),
);
if (addressIndex < 0) return { address: null, notes: description };
const addressSegment = segments[addressIndex] ?? "";
const [addressPart = "", ...noteParts] = addressSegment.split("、");
const notes = [
...segments.slice(0, addressIndex),
...noteParts,
...segments.slice(addressIndex + 1),
]
.filter(Boolean)
.join("・");
return { address: addressPart.trim() || null, notes };
}

function SwipeRow({
item,
editionDateIso,
open,
onOpenChange,
onHideItem,
onHideStore,
pinnedToTop,
onTogglePin,
failed,
onFail,
}: {
item: Item;
editionDateIso: string;
open: RevealSide | null;
onOpenChange: (open: RevealSide | null) => void;
onHideItem: () => void;
onHideStore: () => void;
pinnedToTop: boolean;
onTogglePin: () => void;
failed: boolean;
onFail: () => void;
}) {
const linkRef = useRef<HTMLAnchorElement>(null);
// Display wording: dates as month/day (year kept when stored)
// and discount wording as "off", in the content, period, and
// notes alike. The stored title/detail are unchanged, so hide /
// pin keys and the expiry reading keep using the stored text.
const displayTitle = formatDisplayText(item.title, editionDateIso);
const displayDetail = formatDisplayText(item.detail, editionDateIso);
const displayStore = formatDisplayText(item.store, editionDateIso);
const { period, description } = parseDetail(displayDetail);
const deal = extractDeal(displayTitle, description, period);
const urgency = periodUrgency(item.detail);
// The period itself is always plain bold text, however long it is.
// Ending today is shown only by a small round badge
// holding just 「本日終了」, stacked below the logo
// (with 予告); the period and notes never go
// inside the badge (a long period wrapped into a big pink oval when
// the whole period was the pill).
const periodClass =
"inline-block max-w-full break-words text-base font-bold leading-[1.5] tabular-nums [overflow-wrap:anywhere]";
const urgencyBadgeClass =
"inline-flex w-full shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-[#e0311e]/50 bg-[#ffd9d2] py-0.5 text-xs font-bold leading-[1.5] text-[#8f1d12]";
// Store-limited sales （当該店舗限定） name the store in the headline:
// 「セール内容や商品【店舗名】」. Sale and event items otherwise show
// no store name (the logo identifies the chain). New-store items
// (closings included) show the store name itself in bold and no
// content line: store, opening/closing date, and address only.
// The stored title never carries the store name.
const isNewStore = item.category === "new_store";
const headline = isNewStore
? displayStore
: item.isStoreLimited && !deal.title.includes(`【${displayStore}】`)
? `${deal.title.trim()}【${displayStore}】`
: deal.title;

// The left flick reveals このセールを非表示 (per tab) on every tab:
// it hides only that one item — restorable from the tab's footer,
// and what a second left flick executes. On the セール tab only, a
// second button このお店を表示しない sits beyond it: it hides that
// one store's items on all tabs and keeps it out of the morning
// refresh, restorable from the 表示しないお店 list below
// 非表示にしたセール. The イベント and 新店 tabs show the item-hide
// button alone. ピン留め is the right flick.
const canHideStore = item.category === "sale";

const isClosing =
item.category === "new_store" && item.title.includes("閉店");
// Notes and address on separate rows; tapping the address opens
// Google Maps for that store at that address, while tapping
// anywhere else on the card opens the source link.
const { address, notes: rawNotes } = splitAddressNotes(deal.description);
// New-store cards carry no content or notes: store, date, address.
const notes = isNewStore ? "" : rawNotes;
const mapsUrl = address
? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${item.store} ${address}`)}`
: null;
const card = (
<div
className={`${CARD_GRID_CLASS} relative min-w-0 flex-1 pl-3 pr-1 pt-2 pb-2`}
>
{/* Source link covering the whole card; the content above it is
pointer-events-none except the address link, so tapping the
address opens Google Maps and tapping anywhere else opens the
source. */}
<a
ref={linkRef}
href={item.url}
target="_blank"
rel="noreferrer"
draggable={false}
aria-label={`${displayStore}${displayTitle ? `「${displayTitle}」` : ""}`}
className="absolute inset-0"
/>
{/* Logo column: the square logo with the badges stacked
directly under it, independent of how tall the text column is,
so the badges sit beside the period lines. */}
<span className="pointer-events-none flex min-w-0 flex-col">
<ItemThumbnail item={item} failed={failed} onFail={onFail} />
{/* Badges stack under the logo, not in the period row, so the
period row stays one line: 新着 (items the server flagged as
not in the previous day's edition), 予告, and
本日終了 below the logo, in that order. */}
{(item.isNew || (item.isPreview && !isClosing) || urgency) && (
<span className="mt-1 flex min-w-0 flex-col gap-1">
{/* Inline padding: the badge's rem padding would grow with the
font-size setting and wrap 新着 / 予告 onto two lines at 150%. */}
{item.isNew && (
<Badge
variant="ok"
className="w-full justify-center whitespace-nowrap"
style={{ paddingLeft: 2, paddingRight: 2 }}
>
新着
</Badge>
)}
{item.isPreview && !isClosing && (
<Badge
variant="secondary"
className="w-full justify-center whitespace-nowrap"
style={{ paddingLeft: 2, paddingRight: 2 }}
>
予告
</Badge>
)}
{urgency && (
<span
className={urgencyBadgeClass}
style={{
paddingLeft: 2,
paddingRight: 2,
// Four characters must fit the logo column on one line
// even at the 150% font-size setting.
fontSize: "min(0.875rem, 3.2vw)",
}}
>
本日終了
</span>
)}
</span>
)}
</span>
{/* Text column: information + price on top, notes and address
on separate rows at the bottom edge (see CARD_GRID_CLASS). */}
<span className="pointer-events-none flex min-w-0 flex-col">
<span className="grid grid-cols-[50fr_26fr] items-start gap-x-[3.8%]">
<span className="min-w-0">
{/* Content / period, all starting at the same left edge. Sale
and event cards show no store name (the logo identifies the
store), except a store-limited sale, whose headline ends with
【店舗名】; the sale content / product takes the store name's
former font. New-store cards show the store name in bold with
no content line. The price or discount sits large on the
right and is taken out of the content, so it is never shown
twice. */}
{(headline || pinnedToTop) && (
<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
{headline && (
<span className="min-w-0 break-words text-base font-bold leading-[1.5] [overflow-wrap:anywhere]">
{headline}
</span>
)}
{pinnedToTop && <PinnedBadge />}
</span>
)}
{deal.period.length > 0 && (
<span
className={`${headline || pinnedToTop ? "mt-1 " : ""}flex flex-wrap items-center gap-x-2 gap-y-1`}
>
{deal.period.length > 0 && (
<span
className={periodClass}
>
{deal.period.map((segment, index) => (
<span key={index}>
{segment}
{index < deal.period.length - 1 && "・"}
</span>
))}
</span>
)}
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
{!isNewStore && deal.main && (
<span
className="block break-words font-black leading-[1.15] tabular-nums text-[var(--danger)] [overflow-wrap:anywhere]"
style={{ fontSize: fitPriceFontSize(deal.main, 1.9, 14) }}
>
{deal.main}
</span>
)}
{!isNewStore && deal.sub && (
<span
className="mt-0.5 block break-words font-bold leading-[1.4] tabular-nums text-[var(--dim)] [overflow-wrap:anywhere]"
style={{ fontSize: fitPriceFontSize(deal.sub, 1, 12) }}
>
{deal.sub}
</span>
)}
<span className="sr-only">
{canHideStore
? `左矢印キーで「${hideLabel(item.category)}」と「${HIDE_STORE_LABEL}」、右矢印キーで「ピン留め」ボタンを表示できます`
: `左矢印キーで「${hideLabel(item.category)}」、右矢印キーで「ピン留め」ボタンを表示できます`}
</span>
</span>
</span>
{/* Notes and address on separate rows, each spanning the
information and price columns so they extend under the discount
and wrap less. mt-auto puts the block at the card's bottom edge:
when the logo + badge stack is taller than the text, the address
lines up beside the last badge instead of leaving the space to
its right empty, with the notes row above it. The address row is
a Google Maps link (the one pointer-events-auto part of the
content); the rest of the card opens the source link. */}
{(notes || address) && (
<span className="mt-auto flex min-w-0 flex-col pt-1">
{notes && (
<span className="block min-w-0 break-words text-sm leading-[1.5] text-[var(--dim)] [overflow-wrap:anywhere]">
<HighlightedText text={notes} />
</span>
)}
{address && mapsUrl && (
<a
href={mapsUrl}
target="_blank"
rel="noreferrer"
draggable={false}
aria-label={`${displayStore}の住所をGoogleマップで開く：${address}`}
className="pointer-events-auto relative z-10 flex min-w-0 items-center gap-1 py-0.5 text-sm leading-[1.5] text-[var(--link)]"
>
<MapPin aria-hidden className="size-4 shrink-0" />
<span className="min-w-0 break-words underline underline-offset-2 [overflow-wrap:anywhere]">
{address}
</span>
</a>
)}
</span>
)}
</span>
</div>
);

return (
<SwipeReveal
rowId={item.id}
store={displayStore}
open={open}
onOpenChange={onOpenChange}
canLeftAction
leftLabel={hideLabel(item.category)}
leftAriaLabel={`${hideLabel(item.category)}：${displayStore}${displayTitle ? `「${displayTitle}」` : ""}`}
onLeftAction={onHideItem}
leftStoreAriaLabel={
canHideStore ? `${HIDE_STORE_LABEL}：${displayStore}` : undefined
}
onLeftStoreAction={canHideStore ? onHideStore : undefined}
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
alt=""
loading="lazy"
draggable={false}
onError={onFail}
className="aspect-square w-full min-w-0 rounded-[var(--radius)] border border-[var(--border)] bg-white object-contain"
/>
);
}
const initial = Array.from(item.store.trim())[0] ?? "";
return (
<span
aria-hidden
className="flex aspect-square w-full min-w-0 items-center justify-center rounded-[var(--radius)] border border-[var(--border)] bg-[var(--accent-soft)] text-[var(--accent)]"
>
<span className="text-2xl font-bold leading-none">{initial}</span>
</span>
);
}

// Map picker for the center place: tap the map to choose the center,
// drag to pan, pinch or use the buttons to zoom. The red point is the
// chosen center and the circle is the radius around it. MapViewer
// only reports pin clicks, so taps/drags/pinches are captured on an
// overlay and converted with Mercator math; the basemap renders at a
// committed center/zoom (changing those props remounts it) and is
// shifted/scaled with a CSS transform between commits, so ordinary
// taps and pans never remount or flicker.
function PlaceMapPicker({
pin,
radiusKm,
themeMode,
onPinChange,
}: {
pin: LatLng;
radiusKm: number;
themeMode: ThemeMode;
onPinChange: (pin: LatLng) => void;
}) {
const dark = useDarkMode(themeMode);
const fitZoom = (lat: number, radius: number, sizePx: number) =>
Math.max(
9,
Math.min(
17,
Math.log2(
(156543.03392 * Math.cos((lat * Math.PI) / 180) * sizePx * 0.9) /
(radius * 2000),
),
),
);
const [initialView] = useState(() => ({
center: pin,
zoom: fitZoom(pin.lat, radiusKm, 260),
}));
const [view, setView] = useState(initialView);
const [base, setBase] = useState(initialView);
const [size, setSize] = useState({ width: 288, height: 260 });
const [mapUnavailable, setMapUnavailable] = useState(false);
const containerRef = useRef<HTMLDivElement>(null);
const overlayRef = useRef<HTMLDivElement>(null);
const viewRef = useRef(view);
viewRef.current = view;
const baseRef = useRef(base);
baseRef.current = base;
const sizeRef = useRef(size);
sizeRef.current = size;
const pinRef = useRef(pin);
pinRef.current = pin;
const commitTimer = useRef<number | null>(null);

useEffect(() => {
const node = containerRef.current;
if (!node) return;
const observer = new ResizeObserver(() => {
const rect = node.getBoundingClientRect();
if (rect.width > 0 && rect.height > 0) {
setSize({ width: rect.width, height: rect.height });
}
});
observer.observe(node);
return () => observer.disconnect();
}, []);

// Remount the basemap at the logical view only once the CSS
// transform has drifted far (large pan or zoom), where the oversized
// map would run out of margin or turn blurry.
const maybeCommit = (next: { center: LatLng; zoom: number }) => {
const scale = 2 ** (next.zoom - baseRef.current.zoom);
const shift = pxOffset(next.center, baseRef.current.center, next.zoom);
if (
Math.abs(shift.x) > sizeRef.current.width * 0.35 ||
Math.abs(shift.y) > sizeRef.current.height * 0.35 ||
scale > 1.55 ||
scale < 0.65
) {
setBase(next);
}
};
const scheduleCommit = () => {
if (commitTimer.current !== null) {
window.clearTimeout(commitTimer.current);
}
commitTimer.current = window.setTimeout(() => {
commitTimer.current = null;
maybeCommit(viewRef.current);
}, 500);
};
useEffect(
() => () => {
if (commitTimer.current !== null) {
window.clearTimeout(commitTimer.current);
}
},
[],
);

// Changing the radius refits the view so the whole circle is visible,
// centered on the chosen place. The commit is debounced so dragging
// the slider does not remount the basemap at every step.
const firstRadius = useRef(true);
useEffect(() => {
if (firstRadius.current) {
firstRadius.current = false;
return;
}
const next = {
center: pinRef.current,
zoom: fitZoom(
pinRef.current.lat,
radiusKm,
Math.min(sizeRef.current.width, sizeRef.current.height),
),
};
setView(next);
scheduleCommit();
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [radiusKm]);

const pointersRef = useRef(new Map<number, { x: number; y: number }>());
const gestureRef = useRef<{
startTime: number;
startX: number;
startY: number;
startCenter: LatLng;
startZoom: number;
startDist: number;
startMid: { x: number; y: number };
moved: boolean;
pinching: boolean;
} | null>(null);

const localPoint = (event: ReactPointerEvent) => {
const rect = containerRef.current?.getBoundingClientRect();
return {
x: event.clientX - (rect?.left ?? 0),
y: event.clientY - (rect?.top ?? 0),
};
};

const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
event.currentTarget.setPointerCapture(event.pointerId);
const point = localPoint(event);
pointersRef.current.set(event.pointerId, point);
if (pointersRef.current.size === 1) {
gestureRef.current = {
startTime: Date.now(),
startX: point.x,
startY: point.y,
startCenter: viewRef.current.center,
startZoom: viewRef.current.zoom,
startDist: 0,
startMid: point,
moved: false,
pinching: false,
};
} else if (pointersRef.current.size === 2 && gestureRef.current) {
const [a, b] = [...pointersRef.current.values()];
if (a && b) {
gestureRef.current = {
...gestureRef.current,
startCenter: viewRef.current.center,
startZoom: viewRef.current.zoom,
startDist: Math.hypot(b.x - a.x, b.y - a.y),
startMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
moved: true,
pinching: true,
};
}
}
};

const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
if (!pointersRef.current.has(event.pointerId)) return;
const point = localPoint(event);
pointersRef.current.set(event.pointerId, point);
const gesture = gestureRef.current;
if (!gesture) return;
if (pointersRef.current.size >= 2 && gesture.pinching) {
const [a, b] = [...pointersRef.current.values()];
if (!a || !b || gesture.startDist === 0) return;
const dist = Math.hypot(b.x - a.x, b.y - a.y);
const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
const zoom = Math.max(
8,
Math.min(18, gesture.startZoom + Math.log2(dist / gesture.startDist)),
);
setView({
center: offsetLatLng(
gesture.startCenter,
-(mid.x - gesture.startMid.x),
-(mid.y - gesture.startMid.y),
zoom,
),
zoom,
});
return;
}
const dx = point.x - gesture.startX;
const dy = point.y - gesture.startY;
if (Math.hypot(dx, dy) > 6) gesture.moved = true;
if (gesture.moved) {
setView({
center: offsetLatLng(gesture.startCenter, -dx, -dy, gesture.startZoom),
zoom: gesture.startZoom,
});
}
};

const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
const point = localPoint(event);
const wasTracked = pointersRef.current.delete(event.pointerId);
const gesture = gestureRef.current;
if (!wasTracked || !gesture) return;
if (pointersRef.current.size > 0) {
// One finger of a pinch lifted: keep panning from the remaining
// finger without a jump, and never treat it as a tap.
const [remaining] = [...pointersRef.current.values()];
if (remaining) {
gestureRef.current = {
startTime: Date.now(),
startX: remaining.x,
startY: remaining.y,
startCenter: viewRef.current.center,
startZoom: viewRef.current.zoom,
startDist: 0,
startMid: remaining,
moved: true,
pinching: false,
};
}
return;
}
gestureRef.current = null;
if (
!gesture.moved &&
!gesture.pinching &&
Date.now() - gesture.startTime < 600
) {
// Tap: the tapped point becomes the center place.
onPinChange(
offsetLatLng(
viewRef.current.center,
point.x - sizeRef.current.width / 2,
point.y - sizeRef.current.height / 2,
viewRef.current.zoom,
),
);
return;
}
maybeCommit(viewRef.current);
};

// Wheel zoom (desktop). Non-passive so the drawer does not scroll
// while zooming the map.
useEffect(() => {
const node = overlayRef.current;
if (!node) return;
const onWheel = (event: WheelEvent) => {
event.preventDefault();
const step = event.ctrlKey ? 0.25 : 0.5;
const zoom = Math.max(
8,
Math.min(
18,
viewRef.current.zoom + (event.deltaY < 0 ? step : -step),
),
);
setView({ center: viewRef.current.center, zoom });
scheduleCommit();
};
node.addEventListener("wheel", onWheel, { passive: false });
return () => node.removeEventListener("wheel", onWheel);
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [mapUnavailable]);

const zoomBy = (delta: number) => {
const next = {
center: viewRef.current.center,
zoom: Math.max(8, Math.min(18, viewRef.current.zoom + delta)),
};
setView(next);
maybeCommit(next);
};

const pinPx = pxOffset(view.center, pin, view.zoom);
const pinX = size.width / 2 + pinPx.x;
const pinY = size.height / 2 + pinPx.y;
const circleDiameter =
(radiusKm * 2000) / metersPerPixel(pin.lat, view.zoom);
const scale = 2 ** (view.zoom - base.zoom);
const shift = pxOffset(view.center, base.center, view.zoom);

if (mapUnavailable) {
return (
<div
role="status"
className="flex items-center rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-3"
style={{ height: 260 }}
>
<p className="text-base leading-[1.7]">
地図を表示できません。
</p>
</div>
);
}

return (
<div
ref={containerRef}
role="group"
aria-label="中心の場所を選ぶ地図"
className="relative overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)]"
style={{ height: 260 }}
>
<div
aria-hidden
className="absolute"
style={{
width: "300%",
height: "300%",
left: "-100%",
top: "-100%",
transform: `translate(${shift.x}px, ${shift.y}px) scale(${scale})`,
transformOrigin: "center",
}}
>
<MapViewer
places={[]}
baseStyle={dark ? "dark" : "light"}
center={base.center}
zoom={base.zoom}
onUnavailable={() => setMapUnavailable(true)}
className="h-full w-full"
/>
</div>
{circleDiameter <= 4000 && (
<div
aria-hidden
className="pointer-events-none absolute rounded-full border-2 border-[#e0311e] bg-[#e0311e]/10"
style={{
left: pinX,
top: pinY,
width: circleDiameter,
height: circleDiameter,
transform: "translate(-50%, -50%)",
}}
/>
)}
<div
aria-hidden
className="pointer-events-none absolute flex items-center justify-center rounded-full border-[3px] border-[#e0311e] bg-[#e0311e]/20"
style={{
left: pinX,
top: pinY,
width: 30,
height: 30,
transform: "translate(-50%, -50%)",
}}
>
<span className="block rounded-full border-[3px] border-white bg-[#e0311e] shadow" style={{ width: 14, height: 14 }} />
</div>
{/* Tap/drag/pinch capture. The bottom strip is left uncovered so
the map attribution stays visible and tappable. */}
<div
ref={overlayRef}
role="application"
aria-label="地図（タップで中心の場所を選択、ドラッグで移動、矢印キーで中心を移動）"
tabIndex={0}
className="absolute left-0 right-0 top-0 cursor-grab active:cursor-grabbing"
style={{ bottom: 24, touchAction: "none" }}
onPointerDown={onPointerDown}
onPointerMove={onPointerMove}
onPointerUp={onPointerEnd}
onPointerCancel={onPointerEnd}
onKeyDown={(event) => {
const stepMeters = event.shiftKey ? 1000 : 100;
const dLat = stepMeters / 110540;
const dLng =
stepMeters / (111320 * Math.cos((pin.lat * Math.PI) / 180));
let next: LatLng | null = null;
if (event.key === "ArrowUp") next = { lat: pin.lat + dLat, lng: pin.lng };
if (event.key === "ArrowDown") next = { lat: pin.lat - dLat, lng: pin.lng };
if (event.key === "ArrowLeft") next = { lat: pin.lat, lng: pin.lng - dLng };
if (event.key === "ArrowRight") next = { lat: pin.lat, lng: pin.lng + dLng };
if (next) {
event.preventDefault();
onPinChange(next);
setView({ center: next, zoom: viewRef.current.zoom });
scheduleCommit();
} else if (event.key === "+" || event.key === "=") {
event.preventDefault();
zoomBy(1);
} else if (event.key === "-") {
event.preventDefault();
zoomBy(-1);
}
}}
/>
<button
type="button"
aria-label="選択した場所を中心に表示"
onClick={() => {
const next = { center: pin, zoom: viewRef.current.zoom };
setView(next);
maybeCommit(next);
}}
className="absolute left-2 top-2 flex items-center justify-center rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] shadow"
style={{ width: 44, height: 44 }}
>
<MapPin aria-hidden className="size-5" />
</button>
<div className="absolute right-2 top-2 flex flex-col gap-2">
<button
type="button"
aria-label="地図を拡大"
onClick={() => zoomBy(1)}
className="flex items-center justify-center rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] shadow"
style={{ width: 44, height: 44 }}
>
<Plus aria-hidden className="size-5" />
</button>
<button
type="button"
aria-label="地図を縮小"
onClick={() => zoomBy(-1)}
className="flex items-center justify-center rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] shadow"
style={{ width: 44, height: 44 }}
>
<Minus aria-hidden className="size-5" />
</button>
</div>
</div>
);
}

function PlaceFields({
place,
center,
radiusKm,
themeMode,
onPlaceChange,
onCenterChange,
onRadiusChange,
idPrefix,
}: {
place: string;
center: LatLng;
radiusKm: number;
themeMode: ThemeMode;
onPlaceChange: (place: string) => void;
onCenterChange: (center: LatLng) => void;
onRadiusChange: (radiusKm: number) => void;
idPrefix: string;
}) {
return (
<div>
<label htmlFor={`${idPrefix}-place`} className="block text-base font-bold leading-[1.5]">
場所の名前
</label>
<Input
id={`${idPrefix}-place`}
value={place}
maxLength={100}
onChange={(event) => onPlaceChange(event.target.value)}
placeholder="例：磐田駅、自宅"
className="mt-1"
style={{ fontSize: 16 }}
/>
<p className="mt-4 text-base font-bold leading-[1.5]">中心の場所</p>
<div className="mt-2">
<PlaceMapPicker
pin={center}
radiusKm={radiusKm}
themeMode={themeMode}
onPinChange={onCenterChange}
/>
</div>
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
</div>
);
}

function Tutorial({
initialPlace,
initialRadiusKm,
initialCenter,
themeMode,
saving,
saveError,
onStart,
onSkip,
}: {
initialPlace: string;
initialRadiusKm: number;
initialCenter: LatLng;
themeMode: ThemeMode;
saving: boolean;
saveError: string;
onStart: (place: string, radiusKm: number, center: LatLng) => void;
onSkip: () => void;
}) {
const [place, setPlace] = useState(initialPlace);
const [center, setCenter] = useState(initialCenter);
const [radiusKm, setRadiusKm] = useState(initialRadiusKm);
const [error, setError] = useState("");
// Focus the dialog once on mount. An inline ref callback that focuses
// is re-invoked on every render and would blur the name input (and
// close the keyboard) on each keystroke.
const dialogRef = useRef<HTMLDivElement>(null);
useEffect(() => {
dialogRef.current?.focus();
}, []);
return (
<div className="fixed inset-0 z-[60] flex items-end justify-center bg-[var(--overlay)] p-4 pb-safe sm:items-center">
<div
role="dialog"
aria-modal="true"
aria-label="チュートリアル"
tabIndex={-1}
ref={dialogRef}
className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-xl bg-[var(--surface)] p-5 text-[var(--text)] shadow-xl"
>
<h2 className="text-xl font-bold leading-[1.5]">場所と距離</h2>
<p className="mt-3 text-base leading-[1.7]">
セールは実質20%引き以上です。
</p>
<div className="mt-4">
<PlaceFields
idPrefix="tutorial"
place={place}
center={center}
radiusKm={radiusKm}
themeMode={themeMode}
onPlaceChange={setPlace}
onCenterChange={setCenter}
onRadiusChange={setRadiusKm}
/>
</div>
{(error || saveError) && (
<p role="alert" className="mt-2 text-base font-bold text-[var(--warn-text)]">
{error || saveError}
</p>
)}
<div className="mt-5 flex flex-col gap-2">
<Button
disabled={saving}
onClick={() => {
if (!place.trim()) {
setError("場所の名前を入力してください。");
return;
}
onStart(place.trim(), radiusKm, center);
}}
>
この条件で始める
</Button>
<Button variant="outline" disabled={saving} onClick={onSkip}>
初期値のまま始める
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
{children && (
<ChevronDown
aria-hidden
className={expanded ? "rotate-180 transition-transform" : "transition-transform"}
/>
)}
</button>
{children && expanded && <div className="px-4 pb-4">{children}</div>}
</div>
);
}

// One patrol entrance in the settings 巡回リスト section, grouped
// by the tab it is checked for （セール / イベント / 新店）: its
// name, scope （全国共通 / 地域） and kind / municipality when
// recorded, and its entrance URL as a link that opens in a new tab.
// Discovery-only entries (Instagram account or hashtag, no URL)
// show that text instead; an entry with neither shows URL未記録.
type PatrolEntry = ApiResponse<typeof api, "getPatrolList">["sale"][number];

function PatrolEntryList({
title,
entries,
defaultOpen = false,
}: {
title: string;
entries: PatrolEntry[];
defaultOpen?: boolean;
}) {
// Each group folds and unfolds from its heading, so the long
// lists can be skimmed by group; セール starts open.
const [open, setOpen] = useState(defaultOpen);
return (
<section aria-label={title} className="mt-1 first:mt-0">
<h3>
<button
type="button"
aria-expanded={open}
aria-label={`${title}の巡回リストを${open ? "畳む" : "開く"}`}
onClick={() => setOpen((value) => !value)}
className="flex min-h-11 w-full items-center gap-2 py-2 text-left text-base font-bold leading-[1.5]"
>
<span className="min-w-0 flex-1">
{title}（{entries.length}件）
</span>
<ChevronDown
aria-hidden
className={open ? "size-5 shrink-0 rotate-180 transition-transform" : "size-5 shrink-0 transition-transform"}
/>
</button>
</h3>
{!open ? null : entries.length === 0 ? (
<p className="mt-1 text-base leading-[1.7] text-[var(--dim)]">なし</p>
) : (
<ul className="mt-1 divide-y divide-[var(--border)] border-y border-[var(--border)]">
{entries.map((entry, index) => {
const meta = [
entry.scope === "nationwide" ? "全国共通" : "地域",
entry.kind,
entry.municipality,
]
.filter(Boolean)
.join("・");
const discovery = entry.instagram || entry.hashtag;
const hasUrl = /^https?:\/\//i.test(entry.url);
const content = (
<>
<span className="block break-words text-base font-bold leading-[1.5]">
{formatDisplayText(entry.name)}
</span>
{meta && (
<span className="block break-words text-sm leading-[1.5] text-[var(--dim)]">
{formatDisplayText(meta)}
</span>
)}
{hasUrl ? (
<span className="block break-all text-sm leading-[1.5] text-[var(--link)] underline [overflow-wrap:anywhere]">
{entry.url}
</span>
) : (
<span className="block break-words text-sm leading-[1.5] text-[var(--dim)]">
{discovery ? formatDisplayText(discovery) : "URL未記録"}
</span>
)}
</>
);
return (
<li key={`${entry.name}\u0000${entry.url}\u0000${index}`} className="py-2">
{hasUrl ? (
<a
href={entry.url}
target="_blank"
rel="noreferrer"
aria-label={`${entry.name}を開く`}
className="block"
>
{content}
</a>
) : (
content
)}
</li>
);
})}
</ul>
)}
</section>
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
discountThresholdPercent,
onSaveThreshold,
savingThreshold,
thresholdSaveError,
centerLat,
centerLng,
onSavePlace,
savingPlace,
placeSaveMessage,
}: {
open: boolean;
onOpenChange: (open: boolean) => void;
section: string;
onSectionChange: (section: string) => void;
ui: UiSettings;
onUiChange: (ui: UiSettings) => void;
place: string;
radiusKm: number;
discountThresholdPercent: number;
onSaveThreshold: (value: number) => void;
savingThreshold: boolean;
thresholdSaveError: string;
centerLat: number;
centerLng: number;
onSavePlace: (place: string, radiusKm: number, center: LatLng) => void;
savingPlace: boolean;
placeSaveMessage: { seq: number; text: string; error: boolean } | null;
}) {
const [draftPlace, setDraftPlace] = useState(place);
const [draftCenter, setDraftCenter] = useState<LatLng>({
lat: centerLat,
lng: centerLng,
});
const [draftRadius, setDraftRadius] = useState(radiusKm);
const [draftThreshold, setDraftThreshold] = useState(
discountThresholdPercent,
);
const [placeError, setPlaceError] = useState("");
// Save result shown inside this section; cleared when the drawer
// opens or the draft is edited again.
const [saveMessage, setSaveMessage] = useState<{
text: string;
error: boolean;
} | null>(null);
const fileRef = useRef<HTMLInputElement>(null);
// Background upload failure, shown inside its own section.
const [backgroundError, setBackgroundError] = useState("");
// Patrol lists for the 巡回リスト section, fetched only while that
// section is open; read-only, so opening it changes nothing.
const patrolQuery = useQuery({
queryKey: ["patrolList"],
queryFn: () => api.getPatrolList({}),
enabled: open && section === "patrol",
});

// Reset the draft only when the drawer opens, not when the saved
// values change underneath it (a save would otherwise wipe the
// draft and the save message, and a background update could wipe
// text being typed).
const wasOpen = useRef(false);
useEffect(() => {
if (open && !wasOpen.current) {
setDraftPlace(place);
setDraftCenter({ lat: centerLat, lng: centerLng });
setDraftRadius(radiusKm);
setDraftThreshold(discountThresholdPercent);
setPlaceError("");
setSaveMessage(null);
}
wasOpen.current = open;
}, [open, place, radiusKm, discountThresholdPercent, centerLat, centerLng]);

useEffect(() => {
if (placeSaveMessage) {
setSaveMessage({
text: placeSaveMessage.text,
error: placeSaveMessage.error,
});
}
}, [placeSaveMessage]);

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
context.fillStyle = "#ffffff";
context.fillRect(0, 0, canvas.width, canvas.height);
context.drawImage(image, 0, 0, canvas.width, canvas.height);
const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
try {
localStorage.setItem(
STORAGE_KEY,
JSON.stringify({ ...ui, background: dataUrl }),
);
onUiChange({ ...ui, background: dataUrl });
setBackgroundError("");
} catch {
setBackgroundError("背景画像を保存できませんでした。別の画像で試してください。");
}
};
image.onerror = () => {
URL.revokeObjectURL(url);
setBackgroundError("画像を読み込めませんでした。");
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
center={draftCenter}
radiusKm={draftRadius}
themeMode={ui.themeMode}
onPlaceChange={(value) => {
setDraftPlace(value);
setSaveMessage(null);
}}
onCenterChange={(value) => {
setDraftCenter(value);
setSaveMessage(null);
}}
onRadiusChange={(value) => {
setDraftRadius(value);
setSaveMessage(null);
}}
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
setPlaceError("場所の名前を入力してください。");
return;
}
onSavePlace(draftPlace.trim(), draftRadius, draftCenter);
}}
>
保存
</Button>
{saveMessage && (
<p
role="status"
className={
saveMessage.error
? "mt-2 text-base font-bold leading-[1.5] text-[var(--warn-text)]"
: "mt-2 text-base font-bold leading-[1.5]"
}
>
{saveMessage.text}
</p>
)}
</DrawerRow>

<DrawerRow
icon={<Percent aria-hidden />}
label="割引率の下限"
expanded={section === "threshold"}
onToggle={() => toggle("threshold")}
>
<label
htmlFor="discount-threshold-slider"
className="block text-base font-bold leading-[1.5]"
>
{draftThreshold}%
</label>
<Slider
id="discount-threshold-slider"
aria-label="割引率の下限（%）"
min={0}
max={90}
step={5}
value={draftThreshold}
onValueChange={setDraftThreshold}
/>
<div aria-hidden className="flex justify-between text-sm text-[var(--dim)]">
<span>0%</span>
<span>90%</span>
</div>
<Button
className="mt-3 w-full"
disabled={savingThreshold}
onClick={() => onSaveThreshold(draftThreshold)}
>
保存
</Button>
{thresholdSaveError && (
<p role="alert" className="mt-2 text-base font-bold text-[var(--warn-text)]">
{thresholdSaveError}
</p>
)}
</DrawerRow>

<DrawerRow
icon={<ListChecks aria-hidden />}
label="巡回リスト"
expanded={section === "patrol"}
onToggle={() => toggle("patrol")}
>
{patrolQuery.isPending ? (
<p role="status" className="text-base leading-[1.7] text-[var(--dim)]">
読み込み中…
</p>
) : patrolQuery.isError ? (
<>
<p role="alert" className="text-base font-bold leading-[1.5] text-[var(--warn-text)]">
巡回リストを読み込めませんでした。
</p>
<Button
variant="outline"
className="mt-2 w-full"
onClick={() => patrolQuery.refetch()}
>
再読み込み
</Button>
</>
) : (
<>
<PatrolEntryList title="セール" entries={patrolQuery.data.sale} defaultOpen />
<PatrolEntryList title="イベント" entries={patrolQuery.data.event} />
<PatrolEntryList title="新店" entries={patrolQuery.data.newStore} />
{patrolQuery.data.targetMunicipalities.length > 0 && (
<p className="mt-2 break-words text-sm leading-[1.5] text-[var(--dim)]">
地域の対象：{patrolQuery.data.targetMunicipalities.join("・")}
</p>
)}
</>
)}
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
{backgroundError && (
<p role="alert" className="mt-2 text-base font-bold text-[var(--warn-text)]">
{backgroundError}
</p>
)}
</DrawerRow>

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
}}
>
初期値に戻す
</Button>
</DrawerRow>
</nav>
</Sheet>
);
}
