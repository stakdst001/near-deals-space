// Drizzle schema for this space: configurable center place + radius,
// and the latest daily edition of deals for that condition
// (one edition row + its items). A refresh replaces the whole edition.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Single row (id = 1): the center place and radius the user chose. */
export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  /** Center place name as entered, e.g. "磐田駅". */
  place: text("place").notNull(),
  radiusKm: integer("radius_km").notNull(),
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
  /** Coupon code for this deal when the source publishes one; null renders nothing. Tap-to-copy in the UI. */
  couponCode: text("coupon_code"),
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

/** Stores the user removed with リストから外す; their items are hidden and excluded from refreshes. */
export const excludedStores = sqliteTable("excluded_stores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Store name as shown on the item (branch name included when present). */
  store: text("store").notNull().unique(),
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
 * Sale items hidden with このセールを非表示 (left flick on the セール
 * tab). Keyed by store + title, so the same sale stays hidden when the
 * morning refresh replaces the edition; the store itself stays on the
 * watch list and its other sales still show. Restoring from the sale
 * tab's footer deletes the row. Detail is kept for the footer listing.
 */
export const hiddenSales = sqliteTable("hidden_sales", {
  id: integer("id").primaryKey({ autoIncrement: true }),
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
  /** Genre used in the enumeration, e.g. スーパー / 飲食 / ガソリンスタンド. */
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
