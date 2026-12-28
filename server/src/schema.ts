// Drizzle schema for this space: configurable center place + radius,
// and the latest daily edition of deals for that condition
// (one edition row + its items). A refresh replaces the whole edition.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Single row (id = 1): the center place and radius the user chose. */
export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  /** User-chosen name for the center place, e.g. "磐田駅" or "自宅". */
  place: text("place").notNull(),
  radiusKm: integer("radius_km").notNull(),
  /** 割引率の下限（%）: 0-90 in steps of 5, default 20. The morning refresh lists only candidates whose effective discount rate is at or above this value; changing it does not change the current edition. */
  discountThresholdPercent: integer("discount_threshold_percent")
    .notNull()
    .default(20),
  /** Center coordinates picked on the map in settings; null only for legacy rows whose center was never resolved. */
  centerLat: real("center_lat"),
  centerLng: real("center_lng"),
  /** 1 once the first-run tutorial has been completed or skipped. */
  tutorialDone: integer("tutorial_done").notNull().default(0),
});

export const editions = sqliteTable("editions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Display date, e.g. "12/12（土）". */
  dateLabel: text("date_label").notNull(),
  /** Edition date in Asia/Tokyo, "YYYY-MM-DD". */
  dateIso: text("date_iso").notNull(),
  /** Condition this edition was gathered for; may differ from settings. */
  place: text("place").notNull(),
  radiusKm: integer("radius_km").notNull(),
  /** Center coordinates this edition was gathered for; null for editions stored before coordinates were saved. */
  centerLat: real("center_lat"),
  centerLng: real("center_lng"),
  /** JSON array of note strings, shown under the list. */
  notes: text("notes").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const dealItems = sqliteTable("deal_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  editionId: integer("edition_id").notNull(),
  category: text("category", {
    enum: ["sale", "event", "new_store"],
  }).notNull(),
  /** 1 for a preview item (future sale/opening/closing/event) shown with a 予告 badge inside its category. */
  isPreview: integer("is_preview").notNull().default(0),
  /** 1 when the same store+title was not in the previous day's edition (新着 badge). Computed at save time; 0 when there is no previous edition to compare. */
  isNew: integer("is_new").notNull().default(0),
  /** 1 when the sale is limited to this one store （当該店舗限定）: the card headline then shows 「セール内容や商品【店舗名】」. Chain-wide / nationwide campaigns (including 一部店舗を除く) stay 0 and show no store name. Judged from the source at save time. */
  isStoreLimited: integer("is_store_limited").notNull().default(0),
  store: text("store").notNull(),
  /** May be empty when the source line has no separate title. */
  title: text("title").notNull(),
  /** Period / price / place line, verbatim from the source. */
  detail: text("detail").notNull(),
  /** Source link; every item must have one. */
  url: text("url").notNull(),
  /** Source image URL the thumbnail was fetched from, if any. */
  imageUrl: text("image_url"),
  /** Owned thumbnail bytes in ctx.blobs; null renders the initial-letter fallback. */
  imageBlobKey: text("image_blob_key"),
  /** "logo" renders contain-on-white (never cropped); "photo" is a storefront/sign photo rendered cover. */
  imageKind: text("image_kind", { enum: ["logo", "photo"] })
    .notNull()
    .default("photo"),
  sortOrder: integer("sort_order").notNull(),
});

/**
 * Stores the user switched to このお店を表示しない (the second
 * left-flick button on the セール tab only; formerly the 調べない toggle):
 * every item of that one store is hidden and refreshes do not list
 * it again. The unit is the single store named here (branch
 * included); other branches of the same chain are unaffected.
 * Restored from the 表示しないお店 list below 非表示にしたセール, which deletes
 * the row.
 */
export const excludedStores = sqliteTable("excluded_stores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Store name as shown on the item (branch name included when present). */
  store: text("store").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Stores the user switched to 調べる with the per-store toggle
 * (or a genre's まとめて調べる). This explicit choice wins over
 * the genre default, so a store in a genre other than 飲食・買い物
 * stays 調べる across refreshes, while a newly found store with no
 * row here follows its genre's default.
 */
export const includedStores = sqliteTable("included_stores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Store name as shown on the item (branch name included when present). */
  store: text("store").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Legacy genre headings switched to 調べない in bulk before the
 * per-store toggle existed. No new rows are written: bulk switches
 * now record each current store in excluded_stores/included_stores.
 * A row here still makes its heading's stores 調べない unless the
 * user switched a store to 調べる (included_stores wins).
 */
export const excludedGenres = sqliteTable("excluded_genres", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Heading name from the ジャンル一覧 (server/src/genres.ts). */
  genre: text("genre").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Items pinned to the top of their tab with ピン留め (right flick).
 * Keyed by category + store + title (title is "" for map-tab stores),
 * so a pin survives the morning refresh replacing the whole edition:
 * when the same store and content appear again, the item stays pinned
 * at the top. Unpinning deletes the row and the item returns to its
 * original position.
 */
export const pinnedItems = sqliteTable("pinned_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  category: text("category", {
    enum: ["sale", "event", "new_store", "map"],
  }).notNull(),
  store: text("store").notNull(),
  title: text("title").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Items hidden with このセールを非表示 / このイベントを非表示 /
 * この新店を非表示 (left flick on each tab). Keyed by category + store
 * + title, so the same item stays hidden when the morning refresh
 * replaces the edition; the store itself stays on the watch list and
 * its other items still show. Restoring from the tab's footer deletes
 * the row. Detail is kept for the footer listing. Rows stored before
 * events and new stores could be hidden are sales (the default).
 */
export const hiddenSales = sqliteTable("hidden_sales", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  category: text("category", {
    enum: ["sale", "event", "new_store"],
  })
    .notNull()
    .default("sale"),
  store: text("store").notNull(),
  title: text("title").notNull().default(""),
  detail: text("detail").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** Single row (id = 1): condition and date of the last full candidate enumeration. */
export const candidateMeta = sqliteTable("candidate_meta", {
  id: integer("id").primaryKey(),
  place: text("place").notNull(),
  radiusKm: integer("radius_km").notNull(),
  /** Date (Asia/Tokyo, YYYY-MM-DD) of the last full genre-by-genre enumeration. Daily diff updates keep this date. */
  enumeratedDateIso: text("enumerated_date_iso").notNull(),
  /** Coordinates of the center place, resolved once and carried forward; null until resolved. The map centers here and draws the radius circle. */
  centerLat: real("center_lat"),
  centerLng: real("center_lng"),
  /** Owned static map image (all pins + radius circle) shown when the interactive map cannot run; regenerated when candidates or exclusions change. */
  fallbackImageBlobKey: text("fallback_image_blob_key"),
  /** JSON array of {keyword, checkedCount}: every search word actually used in the last full enumeration and how many results were checked for it, kept with the candidate list so the enumeration can be verified later. Null until recorded. */
  searchLog: text("search_log"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Saved candidate chain stores (including local chains; no independently
 * owned stores or public facilities, which are new-store-only or out of
 * scope) for the current place+radius,
 * built by genre-by-genre enumeration and reused every morning.
 * Rebuilt when the condition changes or about weekly; daily runs
 * only apply new/closed/relocated diffs.
 */
export const candidateStores = sqliteTable("candidate_stores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Store/facility name, branch name included when known. */
  store: text("store").notNull(),
  /** Hiragana reading of the full store name (kanji and digit names read out, katakana converted to hiragana); the map tab's ジャンル別 list sorts alphabet names (starting with a Latin letter, no reading needed, null here) first in alphabetical order and the rest by this reading in gojuuon order. Every non-alphabet store is completed before it is saved or returned, so null on such a row is legacy only and is filled all at once by fillStoreReadings. */
  reading: text("reading"),
  /** Trade name from the ジャンル一覧 (109 trades), e.g. スーパー/生鮮 / アパレル / レストラン. The map tab groups stores under the trade's heading （飲食, 買い物, …). */
  genre: text("genre").notNull(),
  address: text("address"),
  /** Coordinates resolved from the address, saved so they are not re-fetched daily; null renders in the unmapped list instead of a pin. */
  lat: real("lat"),
  lng: real("lng"),
  /** Official store page or listing URL, when known. */
  url: text("url"),
  /** Source logo URL the thumbnail was fetched from, if any. */
  imageUrl: text("image_url"),
  /** Owned logo bytes in ctx.blobs; null renders the initial-letter fallback. */
  imageBlobKey: text("image_blob_key"),
  sortOrder: integer("sort_order").notNull(),
});

/**
 * Store-list build state per genre heading (11 rows, one per
 * heading in GENRE_BUILD_ORDER). The list is built genre by genre:
 * 飲食 and 買い物 first, then the remaining headings in order,
 * one genre after another. Web searches run one at a time with
 * at least searchIntervalSec seconds between them (5 normally,
 * 10 when resuming after a search rate limit stopped a run);
 * the whole build takes about 3 hours. Status is 未作成
 * (pending) / 作成中 (in_progress) / 作成済み (done); progress
 * holds where the work stopped (methods and search words done,
 * next step) so a stopped run resumes from there. boosted is
 * 1 when the user switched the genre ON midway, moving it ahead
 * of the order. conditionKey is the center+radius the state
 * belongs to; a different key means the place/radius changed and
 * the build starts over from 飲食 and 買い物 (existing store rows
 * are kept, never deleted). Building the list is separate from
 * investigating deals: an OFF genre's deals are not checked, but
 * its list build still proceeds.
 */
export const genreBuildStates = sqliteTable("genre_build_states", {
  genre: text("genre").primaryKey(),
  status: text("status", { enum: ["pending", "in_progress", "done"] })
    .notNull()
    .default("pending"),
  /** Where the build stopped / what remains, in words; null before starting. */
  progress: text("progress"),
  /** 1 when the user switched this genre ON midway (moved ahead). */
  boosted: integer("boosted").notNull().default(0),
  /** Minimum seconds between web searches for this genre: 5, or 10 after a rate-limit stop. */
  searchIntervalSec: integer("search_interval_sec").notNull().default(5),
  /** Center+radius this state belongs to, "lat,lng,radiusKm". */
  conditionKey: text("condition_key").notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Single row (id = 1): the news-centered sale-watch state as JSON —
 * the セール確認対象チェーン list (past >=20% discounts with
 * calculations, repeat reasons, campaign-page URLs, founding/opening
 * year-months), sale candidates awaiting judgment, weekly/monthly
 * check remainders, unchecked scope, the previous condition (center,
 * radius, target municipalities), the nationwide and regional patrol
 * lists with entrance URLs (the regional list is rebuilt when the
 * combination of target municipalities changes), official logos per
 * store name and unconfirmed logos, match candidates (event date, start time, competition, matchup, venue name/address, distance, spectating evidence, entrance, checked time; merged on date + start time + competition + matchup + venue), candidates still unconfirmed or
 * unjudged, unopened headlines and failed entrances carried to the
 * next run (read through getWatchState view="carryover" by kind),
 * and per-refresh records (opened entrance URLs, checked time,
 * every candidate extracted before filtering with its judgment
 * 掲載する/掲載しない/未確認/未判定, per-entrance
 * headline/opened/unopened/reason-recorded counts and the unopened
 * list, failed entrances with consecutive failure counts,
 * previous-vs-current resolved/remaining/new counts, candidate
 * tallies, keywords with returned/checked counts, unchecked
 * entrances, sources, rejected items with reasons, and
 * incomplete-save reasons with the rejected mismatches).
 * Written by the morning refresh agent through saveWatchState.
 * The latest record's candidate breakdown is read back through
 * getWatchState view=candidateBreakdown (judgment filter, paged);
 * unconfirmedCandidates and unjudgedCandidates are derived from that
 * record's 未確認 and 未判定 candidates so the lists, breakdown, and
 * tallies always agree. saveWatchState rejects a record whose
 * headline counts, unopened list, unconfirmed/unjudged records,
 * previous carryover, declared candidate tallies, or per-entrance /
 * per-candidate record items do not reconcile; the same mismatch
 * rejected twice may then be saved incomplete (complete false),
 * with the missing item names kept for the review condition. The
 * state also holds the opening ratio (openingRatio 2対1/1対1) and
 * fetch-time allocation (allocationShare 通常/60%側) with their
 * switch history, and the one-time migration record
 * (migrationDone / migrationIncomplete) for unopened headlines
 * whose detail URL could not be re-fetched. Unopened-headline
 * identity is entrance + normalized detail URL + headline date
 * (or entrance + headline + date without a detail URL), merged
 * duplicates carry their count, and resolved/remaining/new/
 * disappeared counts (per kind and per entrance) are read through
 * getRefreshLog.
 */
export const watchState = sqliteTable("watch_state", {
  id: integer("id").primaryKey(),
  state: text("state").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Append-only log of every refresh attempt, one row per stage, never
 * overwritten or deleted: 開始 (recorded by the space when it wakes
 * the refresh worker, with the worker's real task_id), the worker's
 * own progress stages recorded through recordRefreshProgress
 * （担当開始 / 進捗 with the entrance name in reason / 判定保存前 /
 * 判定保存後 / 版保存前 / 失敗 with its reason), and the
 * space-recorded 判定保存成功 (saveWatchState succeeded), 版保存成功
 * (replaceEdition succeeded), ゲート不通過 (replaceEdition rejected
 * the edition because that date's candidate breakdown was not
 * saved), and 再実行開始 (refreshDeals called with
 * source="watchdog" actually started a new refresh). A refresh
 * counts as running while the latest row is under 30 minutes old
 * and its stage is neither 失敗 nor 版保存成功, so a
 * worker that vanishes mid-run leaves its last stage and time here
 * instead of no record at all. Read through getRefreshLog.
 */
export const refreshLog = sqliteTable("refresh_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Stage name, e.g. 開始 / 担当開始 / 進捗 / 判定保存成功 / 版保存成功 / ゲート不通過 / 再実行開始 / 失敗. */
  stage: text("stage").notNull(),
  /** Reason or what was missing, when there is one. */
  reason: text("reason"),
  /** The refresh worker's real task_id, when known (never the fixed string "pending"). */
  taskId: text("task_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
