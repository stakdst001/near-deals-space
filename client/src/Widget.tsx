import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { Glance, WidgetFrame, useWidgetSize } from "./widget-kit";
import { widgetId } from "./spaceTarget";
import { formatDisplayText } from "./displayText";

// 明日終了 is not shown anywhere (badge abolished 2026-12-18), so it
// neither picks widget rows nor appears as their detail text.
const URGENT_WORDS = ["本日開催", "明日開催", "今日終了", "本日開始"];

export function Widget() {
const size = useWidgetSize();
const query = useQuery({
queryKey: ["edition"],
queryFn: () => api.getEdition({}),
});
const data = query.data;
const edition = data?.edition ?? null;

if (!edition) {
return (
<WidgetFrame>
<div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
<Glance
label="近くのお得情報"
value="–"
caption={query.isPending ? "読み込み中…" : "まだ情報がありません"}
/>
</div>
</WidgetFrame>
);
}

const urgent = edition.items.filter((item) =>
URGENT_WORDS.some((word) => item.detail.includes(word)),
);
const titleLimit = size === "large" ? 26 : size === "medium" ? 11 : 10;
const rows = (urgent.length > 0 ? urgent : edition.items).slice(0, 6).map((item) => ({
id: String(item.id),
title: (() => {
const store = formatDisplayText(item.store, edition.dateIso);
return store.length > titleLimit
? `${store.slice(0, titleLimit - 1)}…`
: store;
})(),
detail:
URGENT_WORDS.find((word) => item.detail.includes(word)) ??
formatDisplayText(item.detail.replace(/・?明日終了/g, ""), edition.dateIso),
}));

return (
<WidgetFrame>
<div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
<Glance
label="近くのお得情報"
value={formatDisplayText(edition.dateLabel, edition.dateIso).replace(/（.）$/, "")}
caption={
size === "small" || size === "watch" || size === "watch_round"
? `${edition.place}・半径${edition.radiusKm}km`
: `${edition.dateLabel.match(/（(.)）/)?.[1] ?? ""}曜・${edition.place}・半径${edition.radiusKm}km`
}
rows={rows}
/>
</div>
</WidgetFrame>
);
}
