import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { Glance, WidgetFrame, useWidgetSize } from "./widget-kit";
import { widgetId } from "./spaceTarget";

const URGENT_WORDS = ["本日開催", "明日開催", "明日終了", "今日終了", "本日開始"];

export function Widget() {
const size = useWidgetSize();
const query = useQuery({
queryKey: ["edition"],
queryFn: () => api.getEdition({}),
});
const data = query.data;
const edition = data?.edition ?? null;
const place = data?.settings.place ?? "磐田駅";

if (!edition) {
return (
<WidgetFrame>
<div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
<Glance
label="近所のオトク情報"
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
const rows = (urgent.length > 0 ? urgent : edition.items).slice(0, 6).map((item) => ({
id: String(item.id),
title: item.store,
detail: URGENT_WORDS.find((word) => item.detail.includes(word)) ?? item.detail,
}));

return (
<WidgetFrame>
<div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
<Glance
label="近所のオトク情報"
value={edition.dateLabel.replace(/（.）$/, "")}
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
