// Store logos found by searching 「店名 ロゴ」 (2026-12-12).
// Official-site logos were preferred where a fetchable raster existed
// (キラット official site, 札幌みその operator, GU/ユニクロ/chocoZAP
// shopping-mall shop guides, ビジョンケア キクチ tenant guide);
// otherwise a clear logo image whose store name was visually verified
// on a contact sheet. Sale announcements, product and food photos are
// never used here. Every URL was preflight-fetched (200, image type)
// before being recorded; the server copies the bytes into ctx.blobs,
// so the page never renders these remote URLs directly.
//
// Icons are unified on store logos: signage/storefront photos are
// never used. Logos render object-contain on white with their wasted
// margin trimmed at save time. Stores with no confirmed logo
// (軽トラ市, たい焼き屋 八, ヘアーサロンひだまり, 磐田市新造形創造館,
// アミューズ豊田, 幸麻辣湯, 磐田駅前北口多目的広場) are deliberately
// absent and render the initial-letter fallback instead of another
// store's logo or a photo.

export interface StoreLogo {
  url: string;
  kind: "logo";
}

const logo = (url: string): StoreLogo => ({ url, kind: "logo" });

/** Keyed by chain/store name; branch variants match by prefix. */
export const STORE_LOGOS: Record<string, StoreLogo> = {
  "スシロー": logo(
    "https://storage.googleapis.com/jorudan-news/imgs/PT000778A000049164-2.png",
  ),
  "かつや": logo("https://aasg.jp/2026_images/slide_banner/banner06.png"),
  "アピタ磐田店 1階キラット": logo(
    "https://jkirat.co.jp/wp-content/themes/apartment/image/logo.png",
  ),
  "キラット": logo(
    "https://jkirat.co.jp/wp-content/themes/apartment/image/logo.png",
  ),
  "ファミリーマート": logo(
    "https://cfc.or.jp/wp-content/uploads/2018/09/familymart-1.jpg",
  ),
  "ローソン": logo(
    "https://d1hgy2xupih0te.cloudfront.net/uploaded_image_public_image_f18a9cb4-ed72-45db-b308-dbdcef53aed4.jpeg",
  ),
  "セブン-イレブン": logo(
    "https://www.athome.co.jp/image_files/path/mfFvNCIUKQyaIl_tkpQ9Jg==?width=572&height=418&margin=false",
  ),
  "ココス": logo(
    "https://livedoor.blogimg.jp/gamesoku051/imgs/9/1/917b6da7.png",
  ),
  "札幌みその": logo(
    "https://www.grandcuisine.co.jp/media/uqxQjOLepPli75mUeKY1Dftsdxogwk2niH3Sw8Q4.png",
  ),
  "マクドナルド": logo(
    "https://livedoor.blogimg.jp/junkaimatome/imgs/6/3/6383eb58.png",
  ),
  "しゃぶ葉": logo(
    "https://smt.docomo.ne.jp/portal/dpoint/img/999999_208885_326680.png",
  ),
  "ユニクロ": logo(
    "https://www.alpark.jp/theme/alpark/files/shop/ID00014311-20260123_170721-logo.jpg",
  ),
  "GU": logo(
    "https://image-cdn.aeonmall.jp/uploads/e4bb36ce-c3c3-4775-8540-8e99c71e6daa.png",
  ),
  "ビジョンケア キクチ": logo(
    "https://www.donki.com/shared/img//store/st_tenant/7626/2021010616099451791.png",
  ),
  "洋服の青山": logo(
    "https://dvgggj7yvagun.cloudfront.net/portal/dpoint/img/999999_7855_898722.png",
  ),
  "ガスト": logo(
    "https://storage3.zentaku.or.jp/prod/013/238214/regsys/6985876777/surround/6985876777_899b26af1a.jpg",
  ),
  "すかいらーくグループ": logo(
    "https://amo-web.co.jp/delivery/wp-content/uploads/2024/07/skylark-logo2024.png",
  ),
  "出前館": logo(
    "https://www.lenn.co.jp/wp-content/uploads/2018/06/demaekan.png",
  ),
  "ABC-MART": logo(
    "https://www.mooneyes.co.jp/events/26/hcs/kyosan/abc.png",
  ),
  "ミラフィットネス": logo(
    "https://www.seiko-co.com/assets/img/soft/sponsor/sponsor_top_%E3%83%9F%E3%83%A9%E3%83%95%E3%82%A3%E3%83%83%E3%83%88%E3%83%8D%E3%82%B9.png",
  ),
  "chocoZAP": logo(
    "https://canalcity.co.jp/theme/canalcity/files/shop/chocozap.png",
  ),
  "ドミノ・ピザ": logo(
    "https://livedoor.blogimg.jp/love120331/imgs/c/6/c64db0d1.png",
  ),
  "磐田FMSTAGE": logo(
    "https://images.iflyer.tv/bh_600/bw_600/1_3fdtn2mcxx3o49t9vttok.jpg",
  ),
  "RODEO CROWNS WIDE BOWL": logo(
    "https://mitsui-shopping-park.com/resize/1000_1000/lalaport/numazu/shopguide/1510377/image1.jpg",
  ),
  "ドン・キホーテ": logo(
    "https://ohashi-hill.com/cms/wp-content/uploads/2025/04/190123donki.jpg",
  ),
  "アピタ": logo(
    "https://www.athome.co.jp/image_files/path/ALr3z13Rc4fFMEavDEPkuQ==.jpeg?width=386&height=386&margin=true&color=252,253,255",
  ),
  "Measis": logo(
    "https://image-cdn.aeonmall.jp/uploads/ab7b39ad-a0d7-47b7-8e8c-04ea8e6ec3ba.jpg",
  ),
  "中央コンタクト": logo(
    "https://image-cdn.aeonmall.jp/uploads/e0fca994-e6de-496f-989f-74b52b35b56b.png",
  ),
  "ヴィレッジヴァンガード": logo(
    "https://wingbay-otaru.co.jp/wp-content/uploads/2025/05/villagevanguard_logo-100-360x360.jpg",
  ),
  "ジュビロ磐田": logo(
    "https://cloud.qualitia.com/uploads/case/logo/logo_jubilo-iwata.png",
  ),
  "ヤマハ発動機": logo(
    "https://kimthanh.online/wp-content/uploads/2022/05/378-3781913_yamaha-logo-2-circle-477x500.jpg",
  ),
  "おもしろエンジンラボ": logo(
    "https://global.yamaha-motor.com/jp/showroom/kids/engine-labo/20th-anniversary/img/mv_01.png",
  ),
  "ららぽーと": logo(
    "https://mitsui-shopping-park.com/lalaport/common/image/common/og-lalaport.jpg",
  ),
  "OUTSIDE THE BOX": logo(
    "https://opa-cms-production.s3.ap-northeast-1.amazonaws.com/shop/2043_logo_a4db3cb667d1402221b95a074ee472b028556906_thumb.jpg",
  ),
};

/**
 * Logo for a store name as shown on an item. Exact match first, then
 * the longest chain-name prefix (「セブン-イレブン 磐田ジュビロード店」
 * and 「ミラフィットネス磐田鳥之瀬店」 both match their chain).
 * Short ASCII keys (GU) require a separator so unrelated names that
 * merely start with those letters never match.
 */
export function logoForStore(store: string): StoreLogo | null {
  const exact = STORE_LOGOS[store];
  if (exact) return exact;
  let best: { key: string; value: StoreLogo } | null = null;
  for (const [key, value] of Object.entries(STORE_LOGOS)) {
    if (!store.startsWith(key)) continue;
    if (/^[A-Za-z]{1,3}$/.test(key)) {
      const next = store.charAt(key.length);
      if (next !== " " && next !== "　" && next !== "（") continue;
    }
    if (!best || key.length > best.key.length) best = { key, value };
  }
  return best?.value ?? null;
}
