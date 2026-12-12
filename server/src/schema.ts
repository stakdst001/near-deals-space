// Drizzle schema for this space: configurable center place + radius,
// and the latest daily edition of deals for that condition
// (one edition row + its items). A refresh replaces the whole edition.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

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

/** Stores the user marked 不要; their items are hidden and excluded from refreshes. */
export const excludedStores = sqliteTable("excluded_stores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Store name as shown on the item (branch name included when present). */
  store: text("store").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
