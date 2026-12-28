// Store logos found by searching 「店名 ロゴ」 (2026-12-12; candidate
// watch-list chains added 2026-12-13, each visually verified on a
// contact sheet; signage/storefront photos and other brands rejected).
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
// アミューズ豊田, 幸麻辣湯, 磐田駅前北口多目的広場, ワークピア磐田)
// are deliberately absent and render the initial-letter fallback
// instead of another store's logo or a photo. ワークピア磐田 was
// searched 2026-12-16 (「ワークピア磐田 ロゴ」「ワークピア磐田
// はじまりのオフィス」 image search plus its official site): only
// exterior/interior photos were found, no logo, so it stays
// unconfirmed. 幸麻辣湯 was re-checked 2026-12-16
// (「幸麻辣湯 ロゴ」「サチマーラータン ロゴ」 image search plus a web
// search for an official site): the chain's only official presence
// found is Instagram, and every image found was a signage, menu, or
// food photo, so it stays unconfirmed and renders the fallback.
//
// Same operator, different store names get separate entries with
// each name's own logo (松屋 and 松のや, split 2026-12-16). A
// combined key such as 「松屋・松のや」 never prefix-matches a branch
// name like 「松のや 磐田岩井店」, which is why those items rendered
// the initial-letter fallback.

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
  // Added 2026-12-16 for the new-store check (「店名 ロゴ」 image
  // search, visually verified, preflight-fetched 200 image):
  // カーコンビニ倶楽部, パルモ葬祭 (official site), 出雲殿互助会,
  // BRILLANT CAETLA (AEON MALL shop guide), auショップ.
  "カーコンビニ倶楽部": logo(
    "https://oil.yoshii-co.com/wpadm/wp-content/uploads/2022/03/carcom-1024x280.png",
  ),
  "パルモ葬祭": logo(
    "https://palmo-sosai.jp/userfiles/images/crematory/logo_image.jpg?3e6c89f9",
  ),
  "出雲殿互助会": logo(
    "https://www.iwata-seaside-dreamfes.jp/_next/image?url=%2F_next%2Fstatic%2Fmedia%2Flogo_sponsor_s14.ffac2245.jpg&w=1080&q=75",
  ),
  "BRILLANT CAETLA": logo(
    "https://en.aeonmall.global/_next/image?url=https%3A%2F%2F4ltg152e5bckmge3.public.blob.vercel-storage.com%2Fassets%2Fimages%2Fnagoyanoritakegarden%2Fshops%2Fimg-shops_163_logo.png&w=750&q=75",
  ),
  "auショップ": logo(
    "https://umie.jp/files/shops/49775262560cc274e7aa80/1200x750_logo.png",
  ),
  "イオンタウン": logo("https://www.aeontown.co.jp/assets-common/images/ogp.png"),
  "マックスバリュ": logo("https://www.aeontown.co.jp/chuzai/uploads/images/resized/500x0/aeontown/000074/000074/5f241214.jpg"),
  "ユーコープ": logo("https://image.en-gage.net/image/logo/513001/logo_0000513817.jpg"),
  "フードマーケット マム": logo("https://tsunagukai.or.jp/userfiles/images/d2d98ec1da14e99361ab2ed581c4db19.png"),
  "ピアゴ": logo("https://image.keyaki.niftylifestyle.co.jp/property-raw-ielove/iel000227_206472/iel000227_206472_336_10007096_1.jpg"),
  "業務スーパー": logo("https://media.aupay.wallet.auone.jp/lp/campaign/202608_iwategentei/images/cp-logo-gyomusuper.png"),
  "遠鉄ストア": logo("https://baito.mynavi.jp/img/uploaded/b2/b8/5062934companyBrand.jpeg"),
  "Aコープ": logo("https://play-lh.googleusercontent.com/yylzMmgEd6v6fNUQw5iaVEwnNq9-1SDWJ6KnD5lpcuoxSfBfuAriSDShixHLrPRs_XUY"),
  "アミカ": logo("https://image.homes.jp/smallimg/image.php?file=https%3A%2F%2Fcdn-lambda-img.cloud.ielove.jp%2Fcommon%2Fimage%2Fspot%2F328f0be9%2Fspot_9005231_1_132000_132000.jpg%3Ft%3D20260823162837&width=568&height=426"),
  "ドラッグストアコスモス": logo("https://screen.rakuten.co.jp/digitalflyer/inc/img/logo_cosmospc.png"),
  "杏林堂薬局": logo("https://lh3.googleusercontent.com/p/AF1QipOTWlTonqx9Kp1JkSkNN7T1WIci3jRAgxZYZA_z=s1600-w800-k-no"),
  "スギ薬局": logo("https://storage.googleapis.com/beautytree-36185.appspot.com/brand/LINE%E3%83%A1%E3%83%8B%E3%83%A5%E3%83%BC%E7%94%BB%E5%83%8F%20(9)-jhksxzda.png"),
  "クリエイト薬局": logo("https://d2l91jtvo396gr.cloudfront.net/storeimg/brand/kmbp0043/creat_sd_logo.jpg"),
  "マツモトキヨシ": logo("https://j-travel.net/shop_images/logo_matsumotokiyoshi.jpg"),
  "ウエルシア薬局": logo("https://www.aeontown.co.jp/chuzai/uploads/images/resized/622x0/aeontown/000082/000082/05fb9601.gif"),
  "カワチ薬品": logo("https://smt.docomo.ne.jp/portal/dpoint/img/999999_399028_399029.png"),
  "ミニストップ": logo("https://livedoor.blogimg.jp/news23vip/imgs/d/d/dddc8b2c-s.png"),
  "しまむら": logo("https://zatsuneta.com/img/10518a4_02.jpg"),
  "西松屋": logo("https://www.dr-sc.com/nirasaki/shopguide/nishimatsuya/images/logo.png"),
  "ワークマンプラス": logo("https://www.navita.co.jp/files/topics/119053_ext_38_0.jpg"),
  "AOKI": logo("https://blca.jp/nav_images/NaviOutlet/25064-i-bfd857e0f4073f5cb925d1f9e79f76abf3fcb21f.jpg"),
  "無印良品": logo("https://design-plus.storage.googleapis.com/wp-content/uploads/2026/03/24015714/20260306_062651-1-600x309.jpg"),
  "セリア": logo("https://sapporofactory.jp/theme/sf/files/shop/172_logo.jpg"),
  "DAISO": logo("https://howhere.jp/wp-content/uploads/2026/09/logo-2-scaled.jpg"),
  "キャンドゥ": logo("https://www.aeontown.co.jp/chuzai/uploads/images/resized/500x0/aeontown/000096/000096/e2df7152.png"),
  "ゴルフ5": logo("https://play-lh.googleusercontent.com/XccYQOlvwP48k6PLVwdmxTUXqjNI40Qmy4jabA5A5spyXd1fomBf5Uh9QM1aUk2VnJs=w480-h960"),
  "ノジマ": logo("https://cdn-ak-scissors.b.st-hatena.com/image/square/ef365741a93bd0c8c42b4e92e4641edbbb9f7bb5/height=288;version=1;width=512/https%3A%2F%2Fwww.nojima.co.jp%2Fimg%2Fapp-icon-logo.png"),
  "ヤマダ電機": logo("https://screen.rakuten.co.jp/digitalflyer/inc/img/logo_yamada.png"),
  "エディオン": logo("https://booost-ai.com/hubfs/shiro_edi.jpg"),
  "ケーズデンキ": logo("https://www.smart-code.jp/assets/img/shoplist/shops_logo/logo375.png"),
  "ジャンボエンチョー": logo("https://www.quocard.com/files_thumbnail/co/individual/store/quocard/homecenter/encho.jpg/1080.jpg"),
  "カインズ": logo("https://is3-ssl.mzstatic.com/image/thumb/Purple112/v4/17/68/6c/17686ccf-3535-45d3-a877-0c847f0a589c/AppIcon-1x_U007emarketing-0-7-0-85-220.png/512x512bb.jpg"),
  "スーパービバホーム": logo("https://harvestwalk.com/manage/wp-content/uploads/2025/06/Super_VivaHome_logo.jpg"),
  "DCM": logo("https://www.aeontown.co.jp/chuzai/uploads/images/resized/500x0/aeontown/000074/000074/b53abaa1.jpg"),
  "ケンタッキーフライドチキン": logo("https://www.aeontown.co.jp/chuzai/uploads/images/resized/500x0/aeontown/000096/000096/f4e032c4.png"),
  "モスバーガー": logo("https://kosodate-s3-bucket.s3.ap-northeast-1.amazonaws.com/image/23379/YBqGQwabj99MNfyxccNMPChAcG1Nf1LqyHveyavF.jpg"),
  "バーガーキング": logo("https://livedoor.blogimg.jp/imotakonannkinn/imgs/a/2/a2f89171.jpg"),
  "ミスタードーナツ": logo(
    "https://www.donki.com/shared/img//store/st_tenant/8213/2022050316515543141.jpg",
  ),
  "すき家": logo("https://tokicco.net/wp-content/uploads/2023/04/TSK_logo_2024-16.png"),
  "吉野家": logo("https://shopping.c.yimg.jp/lib/gifteeegift/250606-giftee_logo.jpg"),
  // 松屋 and 松のや are separate brands of the same operator; each
  // gets its own logo (「店名 ロゴ」 search 2026-12-16, visually
  // verified: 松屋 brand mark, 松のや brand mark on white).
  "松屋": logo("https://sozainavi.com/wp-content/uploads/2019/10/matsuya-600x400.jpg"),
  "松のや": logo("https://livedoor.blogimg.jp/novq/imgs/8/6/86163148.jpg"),
  "CoCo壱番屋": logo("https://prototype.chi-value.com/wp-content/uploads/2021/06/%E3%82%AB%E3%83%AC%E3%83%BC%E3%83%8F%E3%82%A6%E3%82%B9CoCo%E5%A3%B1%E7%95%AA%E5%B1%8B.jpg"),
  "丸亀製麺": logo("https://pbs.twimg.com/media/FiotrzaaUAEip5G.jpg"),
  "サイゼリヤ": logo("https://image-cdn.baitoru.com/images_job_BS/22813/saizeriya_logo.jpg"),
  "びっくりドンキー": logo("https://issg.co.jp/wp-content/uploads/2025/11/logo-bikkuri-donkey.png"),
  "炭焼きレストランさわやか": logo("https://img.gakujo.ne.jp/re-katsu.jp/career/manage/publication/img/recruit/00064678/recruit_fileUpload6.jpg"),
  "焼肉きんぐ": logo("https://www.aeontown.co.jp/chuzai/uploads/images/resized/500x0/aeontown/001154/001154/d15c8929.jpg"),
  "安楽亭": logo("https://salix-travel.com/wp-content/themes/salixtravel/assets/img/top/logo5.jpg"),
  "和食麺処サガミ": logo("https://cdn.senkyowari.site/images/239831a1-5adf-4bf5-9dc8-2482490ad4b7.jpg"),
  "和食さと": logo("https://site-images.hp.admin.can-ly.com/images/cms/managed/directories/9/20260121142656%E5%92%8C%E9%A3%9F%E3%81%95%E3%81%A8_OGP%E7%94%BB%E5%83%8F%20%281%29.png"),
  "はま寿司": logo("https://j7p.jp/wp-content/uploads/2025/12/teikyo_kaitenzushi_71.jpg"),
  "かっぱ寿司": logo("https://loco-pctr.c.yimg.jp/BgIFgYJGVIVv8u0nVJvw8Do6lT0RttpIrK4JEupfug5AOUDdK1EdiTDNrgYHWHWjvtOn2GwLbfO7ELU0SavZqfhRhQ3zm6NO7IAfymRLYOx_J5kQwNXwbpHwZ0fOr8hFmRzH-0KWhVFoWttiK2Lv-jcKeIIc5KgvsW8rZSfrDMy9iJz5_bUN_SU-3-bq0PFMpmqPkPmekyrUPgUg1NUsGA=="),
  "五味八珍": logo("https://www.may-one.co.jp/wp-content/uploads/2026/06/6be70c5b952d60c19dd9d5e24ab9f971-1.jpg"),
  "スターバックス": logo("https://livedoor.blogimg.jp/hatima/imgs/2/1/21f9a159-s.jpg"),
  "コメダ珈琲店": logo("https://livedoor.blogimg.jp/aniotanews/imgs/2/2/22de70cd.jpg"),
  "りらくる": logo("https://cdn.99play.app/uploads/cd/6b/com.riracle.mypage/images/icon.png"),
  "asian relaxation villa": logo("https://image.en-gage.net/image/logo/429001/logo_0000429812.jpg"),
  "藤接骨院": logo("https://yt3.googleusercontent.com/ijpKf4WDJnI6qio9G3w7I6jf6eyVBIhVr-Hv3Q2B6mrv7S5Bz4LaZc6ltG8f-x02LjjdET7_uQ=s900-c-k-c0x00ffffff-no-rj"),
  "フィットイージー": logo("https://shops.fiteasy.jp/assets/img/lp/autumn2025/logo.png"),
  "カーブス": logo("https://storage.ivalue.jp/897c44e0-fd24-414d-91ce-a8c80e012b27/1a15bb2119aa7cdc4300968f0b095cb3.png"),
  "ホリデイスポーツクラブ": logo("https://www.to-sho.net/buisiness/images/hsc_logo_2013_01.png"),
  "ホットヨガLAVA": logo("https://kasuga.acrossmall.jp/_system/wp-content/uploads/2020/09/lava_1.png"),
  "TOHOシネマズ": logo("https://www.cinemacafe.net/imgs/zoom/808775.png"),
  "コート・ダジュール": logo("https://pbs.twimg.com/profile_images/987173049077121024/ETNSj7G1.jpg"),
  "namco": logo("https://www.yim.co.jp/files/shops/189200670262f35a5e4f5a1/1200x750_logo.png"),
  "アピナ": logo("https://play-lh.googleusercontent.com/jAzUbQru6qic12DXRNSomHurWwPOtl8QDvMgoYOCjqXQGFMuyGmnYwyoB7QQTybwQbXL"),
  "ホワイト急便": logo("https://play-lh.googleusercontent.com/XjGqHdQjsH1aiCOqHiw1c-6KzI4HjyZfaYGOw5pV7rdskXQFAPO5G0l5iThGuxugTVI"),
  "浜松白洋舎": logo("https://h-hakuyosha.com/wp-content/uploads/2026/09/ogp-default.png"),
  "スタジオマリオ": logo("https://s3.ap-northeast-1.amazonaws.com/images.claris-b.com/production/image/3321/8346/L9fmVKJUKFEIua2bHE7pDk4gpLlw6D2h3sw1y6ud.jpg.webp"),
  "ビバペッツ": logo("https://couponifier.com/images/stores/store_804e5a4d0ae48418faf75e96409468cc.jpg"),
  "ENEOS": logo("https://1000logos.net/wp-content/uploads/2022/07/Eneos-logo-500x281.jpg"),
  "コスモ石油": logo("https://dpoint.docomo.ne.jp/enq/guide/image/top/shop_231113-05.png"),
  "オートバックス": logo("https://d2j6dbq0eux0bg.cloudfront.net/images/39441053/3416448028.jpg"),
  "イエローハット": logo("https://guidable-jobs.s3.amazonaws.com/uploads/company/image/2922/%E3%82%B9%E3%82%AF%E3%83%AA%E3%83%BC%E3%83%B3%E3%82%B7%E3%83%A7%E3%83%83%E3%83%88_2025-02-27_163840.png"),
  "ゲオ": logo("https://images.microcms-assets.io/assets/127e63d8119e4b3a83e33a1f3692938a/1b4095eda02d48ceb6047362bea3f060/case_geo.png"),
  "BOOKOFF": logo("https://livedoor.blogimg.jp/rock1963roll/imgs/c/9/c9998e86.jpg"),
  "おたからや": logo("https://risemall.jp/wp-content/uploads/2024/03/otakaraya.png"),
  // Commercial-facility tenants added by the 2026-12-13 tenant-list
  // sweep whose facility page has no logo image; found by 「店名 ロゴ」
  // search and visually verified (storefront photos and other brands
  // rejected: ドンク→DUNKIN', ABstore, クイックカットBB, シャツプラザ).
  "H&M": logo("https://unimo-chiharadai.com/wp-content/uploads/2025/11/hm.jpg"),
  "JINS": logo("https://www.termina.info/files/store/50_1.jpg"),
  "カルディコーヒーファーム": logo("https://nowkore.net/wp-content/uploads/2023/04/kal.jpg"),
  "タワーレコード": logo("https://opa-cms-production.s3.ap-northeast-1.amazonaws.com/shop/6902_logo_b5dc2d64c3c83ea52e7db27a90b552e92de165c1_thumb.jpg"),
  "築地銀だこ": logo("https://www.gindaco.com/ogp.png"),
  "サンマルクカフェ": logo("https://mitsui-shopping-park.com/resize/1000_1000/lalaport/ebina/shopguide/1056582/image1.jpg"),
  "タリーズコーヒー": logo("https://thumbnail.image.rakuten.co.jp/@0_mall/tullyscoffee-official/logo/logo1.jpg"),
  "島村楽器": logo("https://www.ati-koriyama.net/cms/wp-content/uploads/2025/03/shimamura_logo_2.jpg"),
  "靴下屋": logo("https://mitsui-shopping-park.com/lalat-kawaguchi/shopguide/3019928/image1.jpg"),
  "niko and...": logo("https://fashion-coccinelle.com/wp-content/uploads/2020/06/2020-06-15_21h09_02.png"),
  "ラフィネ": logo("https://konohamall.com/files/shop/115/shop_logo.png"),
  "鎌倉パスタ": logo("https://mitsui-shopping-park.com/resize/720_720/lalaport/numazu/shopguide/1376159/image1.jpg"),
  "串家物語": logo("https://mitsui-shopping-park.com/resize/1000_1000/divercity-tokyo/shopguide/2078814/image1.png"),
  "創作オムライス・洋食 ポムの樹": logo("https://opa-cms-production.s3.ap-northeast-1.amazonaws.com/shop/1215_logo_2fcb9a56fde5a0cc7fc9e47f73aff15aa52bc5b8_thumb.jpg"),
  "こども写真城 スタジオアリス": logo("https://scouter.oidema-jp.com/wp-content/uploads/2026/05/stock-thumbnails/stock-logo-2305-%E3%82%B9%E3%82%BF%E3%82%B8%E3%82%AA%E3%82%A2%E3%83%AA%E3%82%B9-1024x538.webp"),
  "SUPER SPORTS XEBIO": logo("https://www.utsunomiya-marathon.com/wp-content/uploads/2024/09/%E3%82%BC%E3%83%93%E3%82%AA%E3%82%B9%E3%83%9D%E3%83%BC%E3%83%84%E3%82%A8%E3%82%AF%E3%82%B9%E3%83%97%E3%83%AC%E3%82%B9_page-0001.jpg"),
  "coen": logo("https://cdn.informaconnect.com/platform/files/public/cspdn/main/articles/coen_logo_2018.jpg"),
  "BREEZE": logo("https://logodix.com/logo/1837738.jpg"),
  "MARY QUANT": logo("https://shop.d-kintetsu.co.jp/contents/siblings/ran/img_logo/maryquant_logo.jpg"),
  "ストーンマーケット": logo("https://image-cdn.aeonmall.jp/uploads/4c7f7404-7964-4811-a476-18bb55f5d88a.png"),
  "しゃぶ菜": logo("https://image-cdn.aeonmall.jp/uploads/73b31024-36ba-438a-a6ea-8397805f6953.jpg"),
  "近江ちゃんぽん亭": logo("https://dreamfoods.co.jp/wp/wp-content/uploads/2025/02/logo-1.png"),
  "アース ミュージック＆エコロジー": logo("https://mitsui-shopping-park.com/lalaport/numazu/shopguide/1376205/image1_2.jpg"),
  "一刻魁堂": logo("https://jafnavi.jp/images/2311/ph00188906.jpg"),
  // Chains added by the 2026-12-13 watchlist rebuild (chain / OSM /
  // flyer routes); 「店名 ロゴ」 search, visually verified.
  "食鮮館タイヨー": logo("https://jp.review.visa.com/dam/VCOM/regional/ap/japan/homepage/images/pay-with-visa/contactless/contactless-syokusenkan-logo-800x450.jpg"),
  "クスリのアオキ": logo("https://lp.hubble-docs.com/wp-content/uploads/2023/03/103_kusuri-aoki.jpg"),
  "ジョイフル": logo("https://imgproxy.jobtalk.jp/company_logo/4029/4029.jpg"),
  "リンガーハット": logo("https://ngs-kenjinkai.com/wp-content/uploads/2023/03/RingerHut-1024x299.jpg"),
  "ジョリーパスタ": logo("https://up.gc-img.net/post_img/2021/02/XYjFjEcGhEt95J1_gWCEi_21.jpeg"),
  "あかのれん": logo("https://www.aeontown.co.jp/chuzai/uploads/images/resized/500x0/aeontown/000115/000115/7c1bdaa8.png"),
  "シュープラザ": logo("https://www.chiyodagrp.co.jp/shoeplaza/images/shoeplaza_ogp_base.png"),
  "セカンドストリート": logo("https://ginzaparis.com/wp/wp-content/uploads/2026/01/2ndstreet.jpg"),
  "THREEPPY": logo("https://girls-award.com/wp-content/themes/2026ss/images/info/brand/THREEPPY.png"),
  "サン・ヴェルジェ": logo("https://sunverger.com/wp/wp-content/uploads/2022/04/cta_sunverger.jpg"),
  // Added 2026-12-16: ステーキのあさくま was listed with no image
  // and no logo record (the search-and-record step was skipped).
  // 「ステーキのあさくま ロゴ」 image search, visually verified;
  // the operator テンポスホールディングス site's logo banner,
  // preflight-fetched 200 image/png with a cross-origin referer.
  "ステーキのあさくま": logo(
    "https://www.tenpos.co.jp/img/ir/bnr_logo-asakuma.png",
  ),
  "あさくま": logo("https://www.tenpos.co.jp/img/ir/bnr_logo-asakuma.png"),
  // Added 2026-12-18: ピザーラ was listed imageless although
  // storeLogos held a Wikimedia logo URL — its fetch failed at
  // save time and nothing flagged it. The current official logo
  // (operator フォーシーズ' SVG is not a fetchable raster; this
  // PNG is the same lockup on PayPay's official shop page),
  // visually verified and preflight-fetched 200 image/png with a
  // cross-origin referer. スマートクール likewise had no logo
  // record; this is the official ららぽーと磐田 branch site's
  // header logo, visually verified and preflight-fetched.
  "ピザーラ": logo("https://image.paypay.ne.jp/page/shop/images/pizzala.png"),
  "スマートクール": logo(
    "https://smartcool-iwata.com/wp-content/themes/smartcool-triple/images/common/new_logo2_pc.png",
  ),
  // Added 2026-12-19: both were listed with an empty image.
  // 「店名 ロゴ」 image search, visually verified, preflight-fetched
  // 200 image with a cross-origin referer. THE SHOP TK is the
  // commercial-facility tenant-guide logo (the operator WORLD's own
  // logo file is the same brand's stacked wordmark); Tokyo Glass
  // Company is the さんすて福山 shop-guide logo, and the Iwata store
  // is the "-gallery-" format named in the logo
  // (ららぽーと磐田 shop news names it Tokyo Glass Company -gallery-).
  "THE SHOP TK": logo(
    "https://www.donki.com/shared/img//store/st_tenant/7711/2021021216131089791.jpg",
  ),
  "Tokyo Glass Company": logo(
    "https://sun-ste.com/images/shop/1615525900/1615525900_1.jpg",
  ),
  // Added 2026-12-28: both were listed on the sale tab with no
  // icon. Sale items are chain stores, so a logo exists and is
  // searched for until found (official site, commercial-facility
  // shop page, official SNS, official press release, operator, in
  // that order). がブリチキン。 official site
  // (https://gabuchiki.com/) was checked first; its only raster
  // logo is the 70px app icon with no store name, so the
  // commercial-facility tenant logo (アリオ川口 shop page, the
  // からあげ、定食、丼 format matching the ららぽーと磐田 branch)
  // is used. エクシアホワイトニング: the operator site
  // (https://ecxia-inc.com/) was checked first and has no
  // fetchable raster logo; this is the ecxia white branch site's
  // header logo. Both found by 「店名 ロゴ」 image search,
  // visually verified, and preflight-fetched 200 image/png with a
  // cross-origin referer.
  "がブリチキン。": logo(
    "https://kawaguchi.ario.jp/app/17/img//tenant/1700000125/logo_gaburi_s.png",
  ),
  "がブリチキン": logo(
    "https://kawaguchi.ario.jp/app/17/img//tenant/1700000125/logo_gaburi_s.png",
  ),
  "エクシアホワイトニング": logo(
    "https://ecxiawhite-kmamarine.com/wp-content/uploads/2025/02/logo.png",
  ),
};

/**
 * Logo for a store name as shown on an item. Exact match first, then
 * the longest chain-name prefix (「セブン-イレブン 磐田ジュビロード店」
 * and 「ミラフィットネス磐田鳥之瀬店」 both match their chain).
 * Short ASCII keys (GU, DCM) must not be followed by another ASCII
 * letter or digit, so unrelated names that merely start with those
 * letters never match; a separator or Japanese branch text is fine
 * (「GU アピタ磐田店」, 「DCM豊田町店」).
 */
export function logoForStore(store: string): StoreLogo | null {
  const exact = STORE_LOGOS[store];
  if (exact) return exact;
  let best: { key: string; value: StoreLogo } | null = null;
  for (const [key, value] of Object.entries(STORE_LOGOS)) {
    if (!store.startsWith(key)) continue;
    if (/^[A-Za-z]{1,3}$/.test(key)) {
      const next = store.charAt(key.length);
      if (/[A-Za-z0-9]/.test(next)) continue;
    }
    if (!best || key.length > best.key.length) best = { key, value };
  }
  return best?.value ?? null;
}
