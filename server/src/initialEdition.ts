// 初期データ: ~/workspace/github/Muse/iwata-deals/latest.md（2026-12-12分）の原文。
// セール36件・イベント9件・新店3件・予告2件、計50件と注記2件。店名・内容・期間・価格・根拠リンクは原文のまま。
// 写真は各店・施設の看板・外観（2026-12-12差し替え）。セール・キャンペーン・商品・料理の画像は使わず、看板・外観が確認できない項目は imageUrl=null（代替アイコン）。
// 予告2件は内容に合うカテゴリへ振り分け、isPreview=true（画面で「予告」バッジ）: ヘアーサロンひだまり=新店、OUTSIDE THE BOX閉店=セール。表示件数はセール37件・イベント9件・新店4件。
export const INITIAL_EDITION = {
  dateLabel: "12/12（土）",
  dateIso: "2026-12-12",
  notes: [
  "新規：出前館「超ゴイゴイヤスー冬祭」ウルトラ半額祭（12/11〜12/21、対象商品50%OFF、PR TIMES公式。磐田駅周辺の配達対象店舗・商品はアプリで確認してください）。majicaカレールー半額クーポンは12/11終了のため掲載終了。スシロー腹一杯まつり・キラット リフォームフェア・かつや年末感謝祭は明日12/13終了。コンビニの次回プライチは12/15ごろ開始予定。",
  "ららぽーと磐田・アピタ磐田店・イオンタウン磐田・号外NET磐田市を公式で直接確認（12/12朝）。閉店のお知らせ新規なし。Tokyo Glass Company「2本目以降50%OFF」は実施期間の記載がないため未掲載。majica半額クーポンは対象店舗一覧で磐田店の実施を確認してください。紙チラシのみ・店頭掲示のみの情報は拾えていない場合があります。"
],
  items: [
  {
    "category": "sale",
    "store": "スシロー 磐田店",
    "title": "腹一杯まつり ネタ50%増量",
    "detail": "12/2〜12/13・明日終了",
    "url": "https://news.mynavi.jp/article/20261202-5459616/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "アピタ磐田店 1階キラット",
    "title": "リフォームフェア",
    "detail": "12/11〜12/13・リングサイズ直し6,600円→1,100円・明日終了",
    "url": "https://www.uny.co.jp/shop/single.php?shop_id=99999199",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "かつや 静岡磐田店",
    "title": "年末感謝祭 人気3品649円",
    "detail": "12/10〜12/13・カツ丼（竹）869円→649円・明日終了",
    "url": "https://gourmet.watch.impress.co.jp/docs/news/2162364.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "ジョージア 1個買うと1個もらえる",
    "detail": "引換12/1〜12/14",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ファミリーマート",
    "title": "1個買うと1個もらえる（12/1発券分）",
    "detail": "引換12/8〜12/14",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ココス 磐田弥藤太島店",
    "title": "Uber Eats対象商品30%OFF",
    "detail": "12/1〜12/14・Uber Eats実施店のみ",
    "url": "https://www.cocos-jpn.co.jp/news/2026/campaign/1201-124648.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ローソン",
    "title": "からあげクン購入で飲料無料券",
    "detail": "発券12/8〜12/14・引換〜12/21",
    "url": "https://www.lawson.co.jp/lab/karaagekun/art/1534204_5304.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "1個買うと1個もらえる（12/8発券分・UCCミルク好きのラテ）",
    "detail": "発券12/8〜12/14・引換12/15〜12/28",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ローソン",
    "title": "1個買うと1個もらえる（12/8発券分）",
    "detail": "発券12/8〜12/14・引換12/15〜12/28",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ファミリーマート",
    "title": "1個買うと1個もらえる（12/8発券分）",
    "detail": "発券12/8〜12/14・引換12/15〜12/21",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "RODEO CROWNS WIDE BOWL ららぽーと磐田店",
    "title": "MEMBERS PRE SALE",
    "detail": "12/11〜12/14・会員ランク別 最大50%OFF",
    "url": "https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3708428.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "マクドナルド 磐田各店",
    "title": "チキンマックナゲット15ピース 特別価格",
    "detail": "11/18〜12/15・740円→490円",
    "url": "https://www.mcdonalds.co.jp/campaign/winter-nuggets/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "1個買うと1個もらえる（11/26発券分）",
    "detail": "引換12/3〜12/16",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "アプリ限定 眠眠打破・強強打破を買うたび半額クーポン",
    "detail": "〜12/16",
    "url": "https://kupomiru.jp/seven-eleven-coupon/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "1個買うと1個もらえる（12/10発券分・理想のトマト／チョコパーキング）",
    "detail": "発券12/10〜12/16・引換12/17〜12/30",
    "url": "https://tokaikensyo.com/sweepstakes/tieup/convenience/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ユニクロ 磐田店",
    "title": "歳末セール第二弾 期間限定価格",
    "detail": "12/11〜12/17・パフテックパーカ 7,990円→5,990円（約25%OFF）",
    "url": "https://www.uniqlo.com/jp/ja/special-feature/flyer/digital-flyer",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "GU アピタ磐田店",
    "title": "期間限定価格",
    "detail": "12/11〜12/17・ヘビーウェイトスウェットジョガーパンツ 2,990円→1,990円（約33%OFF）",
    "url": "https://www.gu-global.com/jp/ja/feature/limited-offers/women",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ビジョンケア キクチ ららぽーと磐田店",
    "title": "度入りサングラスフェア",
    "detail": "11/1〜12/17・8,800円（平常16,500円）",
    "url": "https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3670648.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ドン・キホーテ磐田店／アピタ磐田店",
    "title": "majica半額クーポン 対象袋麺5食パック1点50%引き",
    "detail": "12/11 8:00〜12/18 5:59",
    "url": "http://yoritoku.jp/deals/majica-five-pack-noodles-half-price-20261211/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "アピタ磐田店",
    "title": "GRANDバザール／WALKバザール 一部商品50%OFF",
    "detail": "12/10〜12/20",
    "url": "https://www.uny.co.jp/sp/bazaar/?top_osusume",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "アプリ限定 美色韓茶を買うたび半額クーポン",
    "detail": "12/7〜12/20・クーポン利用〜12/27",
    "url": "https://bg-mania.jp/2026/12/08704343.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "洋服の青山 磐田店",
    "title": "歳末バーゲン 最大半額",
    "detail": "〜12/20・スーツ等対象",
    "url": "https://stores.y-aoyama.jp/detail/80/post/10332448/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "すかいらーくグループ（ガスト磐田上岡田店・しゃぶ葉磐田富士見台店ほか）",
    "title": "半額クーポン祭り",
    "detail": "12/3〜12/21・しゃぶ葉第2弾（生卵・ドリンクバー半額）〜12/16",
    "url": "https://prtimes.jp/main/html/rd/p/000000768.000017486.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "出前館",
    "title": "超ゴイゴイヤスー冬祭 ウルトラ半額祭",
    "detail": "12/11〜12/21・対象商品50%OFF（吉野家・ガスト・ドミノ・ピザ・ココス等）・新規",
    "url": "https://prtimes.jp/main/html/rd/p/000000561.000029254.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "1個買うと1個もらえる（きりっと果実）",
    "detail": "引換12/8〜12/21",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ローソン",
    "title": "1個買うと1個もらえる（12/1発券分）",
    "detail": "引換12/8〜12/21",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "Measis ららぽーと磐田店",
    "title": "TOPARDSキャンペーン 3箱購入で1箱無料",
    "detail": "12/8〜12/22",
    "url": "https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3711560.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "1個買うと1個もらえる（12/3発券分・4企画）",
    "detail": "引換12/10〜12/23",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "1個買うと1個もらえる（12/4発券分・めぐりズム／バブ）",
    "detail": "引換12/11〜12/24",
    "url": "https://set-sale.hatenablog.com/entry/2026/12/08/080805",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "中央コンタクト ららぽーと磐田店",
    "title": "クリスマスキャンペーン",
    "detail": "12/1〜12/25・ファルムスワンデー2箱以上で25%OFF",
    "url": "https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3704975.html",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "中央コンタクト アピタ磐田店1階",
    "title": "クリスマスセール 最大50%OFF",
    "detail": "〜12/25",
    "url": "https://www.uny.co.jp/shop/single.php?shop_id=99999199",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ミラフィットネス磐田鳥之瀬店",
    "title": "12月入会キャンペーン 翌月の月会費＋入会金無料",
    "detail": "〜12/31入会・デイ会員・学割除く",
    "url": "https://mirafitness.jp/news/apcp/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "セブン-イレブン",
    "title": "PayPay連携 スムージー半額クーポン",
    "detail": "12/1〜1/3・700円以上決済で1枚・利用期限1/9",
    "url": "https://paypay.ne.jp/event/seven-eleven-20261101/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "chocoZAP御厨駅前店",
    "title": "オープン記念 月額料金最大2か月無料クーポン",
    "detail": "〜2027/1/20",
    "url": "https://iwata-fukuroi-kakegawa.goguynet.jp/2026/12/08/chocozapmikuriyastation/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "中央コンタクト ららぽーと磐田2F",
    "title": "カラコン2+1",
    "detail": "3箱で1箱無料・開催中",
    "url": "https://jp.sale-events.com/sale/%E3%82%89%E3%82%89%E3%83%97%E3%83%BC%E3%81%A8%E7%A3%90%E7%94%B0-%E4%BA%BA%E6%B0%97%E3%81%AE%E3%82%AB%E3%83%A9%E3%83%BC%E3%82%B3%E3%83%B3%E3%82%BF%E3%82%AF%E3%83%88%E3%83%AC%E3%83%B3%E3%82%BA%E3%82%92%E3%81%8A%E8%B2%B7%E3%81%84%E5%BE%97%E3%81%AB%E3%81%94%E8%B3%BC%E5%85%A5%E3%81%84%E3%81%9F%E3%81%91%E3%82%8B%E3%83%A1%E3%83%A3%E3%83%B3%E3%82%B9%E3%81%A7%E3%81%99-_rWb5J",
    "imageUrl": null
  },
  {
    "category": "sale",
    "store": "ドミノ・ピザ 磐田今之浦店",
    "title": "お持ち帰り半額／デリバリー40%OFF",
    "detail": "開催中（終了日未発表）",
    "url": "https://www.mapion.co.jp/news/release/000000538.000029053/",
    "imageUrl": null
  },
  {
    "category": "event",
    "store": "磐田FMSTAGE",
    "title": "GLASSKNIT pre.\"EMPTY A GLASS!!4\"",
    "detail": "12/12 14:30・本日開催",
    "url": "https://mut.rip/venues/3314/",
    "imageUrl": null
  },
  {
    "category": "event",
    "store": "磐田市新造形創造館",
    "title": "MERRY CHRISTMAS",
    "detail": "12/12・13・マルシェ・ものづくり体験・本日開始",
    "url": "https://www.citydo.com/prf/shizuoka/iwata/event/27807/",
    "imageUrl": null
  },
  {
    "category": "event",
    "store": "ヴィレッジヴァンガード ららぽーと磐田店",
    "title": "冬の催事",
    "detail": "12/4〜12/13",
    "url": "https://mitsui-shopping-park.com/lalaport/iwata/event/",
    "imageUrl": null
  },
  {
    "category": "event",
    "store": "第64回みんなで軽トラ市 いわた☆駅前楽市",
    "title": "",
    "detail": "12/13 9:00〜12:00・ジュビロード・明日開催",
    "url": "https://market.jr-central.co.jp/shinkansen/topics/prefectures/detail/150",
    "imageUrl": null
  },
  {
    "category": "event",
    "store": "ジュビロ磐田 vs アルビレックス新潟",
    "title": "",
    "detail": "12/13 14:00・ヤマハスタジアム・JUBILO CHRISTMAS・明日開催",
    "url": "https://jubilo-iwata.co.jp:443/news/event202611111",
    "imageUrl": null
  },
  {
    "category": "event",
    "store": "磐田FMSTAGE",
    "title": "Snowflake 2nd EP Release Tour",
    "detail": "12/13 18:00・明日開催",
    "url": "https://mut.rip/venues/3314/",
    "imageUrl": null
  },
  {
    "category": "event",
    "store": "おもしろエンジンラボ2026",
    "title": "",
    "detail": "12/13・ヤマハ発動機コミュニケーションプラザ・入場無料・予約不要・明日開催",
    "url": "https://kids-odekake.com/events/",
    "imageUrl": null
  },
  {
    "category": "event",
    "store": "磐田FMSTAGE",
    "title": "OVERDRIVE vol.18",
    "detail": "12/18 18:30",
    "url": "https://mut.rip/venues/3314/",
    "imageUrl": null
  },
  {
    "category": "event",
    "store": "ららぽーと磐田",
    "title": "ドラえもん CHRISTMAS FOR YOU",
    "detail": "11/30〜12/25・スタンプラリー・どこでもドアフォトスポット",
    "url": "https://mitsui-shopping-park.com/lalaport/iwata/event/3663481.html",
    "imageUrl": null
  },
  {
    "category": "new_store",
    "store": "幸麻辣湯 磐田店",
    "title": "新店オープン",
    "detail": "12/11・上岡田923",
    "url": "https://fukuroi-media.shizuoka.jp/archives/2973",
    "imageUrl": null
  },
  {
    "category": "new_store",
    "store": "chocoZAP御厨駅前店",
    "title": "新店オープン",
    "detail": "12/8・御厨駅北口徒歩1分",
    "url": "https://iwata-fukuroi-kakegawa.goguynet.jp/2026/12/08/chocozapmikuriyastation/",
    "imageUrl": null
  },
  {
    "category": "new_store",
    "store": "たい焼き屋 八（はち）",
    "title": "グランドオープン",
    "detail": "12/5・加茂822",
    "url": "https://www.youtube.com/watch?v=_WSfbK6jh8o",
    "imageUrl": null
  },
  {
    "category": "new_store",
    "isPreview": true,
    "store": "ヘアーサロンひだまり イオンタウン磐田",
    "title": "新店オープン",
    "detail": "12/15",
    "url": "https://www.aeontown.co.jp/iwata/news/1071/",
    "imageUrl": null
  },
  {
    "category": "sale",
    "isPreview": true,
    "store": "OUTSIDE THE BOX ららぽーと磐田2F",
    "title": "閉店",
    "detail": "2027/1/11・閉店セール開催中",
    "url": "https://mitsui-shopping-park.com/lalaport/iwata/shopnews/3705693.html",
    "imageUrl": null
  }
],
} as const;
