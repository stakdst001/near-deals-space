// Result of the 2026-12-13 watchlist rebuild for 磐田駅から半径5km
// with the new method, in order:
// 1. Chain-first: national chains and Shizuoka local chains checked
//    per chain (official store search / 「チェーン名 磐田市」 search).
//    Convenience stores and gas stations, which the old genre search
//    had only a few of, were confirmed branch by branch.
// 2. OpenStreetMap Overpass API (center 34.71076783, 137.85155098,
//    radius 5000m, shop / amenity / leisure tags with name):
//    74 stores fetched.
// 3. Facility tenant lists (ららぽーと磐田 162, アピタ磐田 46,
//    イオンタウン磐田 20; see tenantSweep.ts) and flyer aggregators
//    (トクバイ磐田市掲載店舗 20件, Shufoo) for supermarkets and
//    drugstores.
// 4. Chain-only / daily-use-genre judgment, radius judged by
//    geocoded address distance from the center, and verification
//    against the previously missed set （エブリィビッグデー（ビッグ
//    富士）, バロー, マックスバリュ, 無印良品, ガソリンスタンド,
//    炭焼きレストランさわやか, ミスタードーナツ): all 7 present.
// Additions below: 75 stores (chain route 56, flyer route 16,
// OSM route 3) on top of the 281 after the tenant sweep.
// applyWatchlistRebuild merges them once (matched by store name)
// and records the route counts in the search log. Like
// tenantSweep.ts, this is the record of one rebuild for one
// condition; other places re-run the method in the morning refresh.

export const WATCHLIST_REBUILD_CONDITION = { place: "磐田駅", radiusKm: 5 };

export const WATCHLIST_REBUILD_SEARCH_LOG = [
  { keyword: "セブン-イレブン 磐田市", checkedCount: 17 },
  { keyword: "ファミリーマート 磐田市", checkedCount: 19 },
  { keyword: "ローソン 磐田市", checkedCount: 10 },
  { keyword: "ENEOS 磐田市", checkedCount: 6 },
  { keyword: "apollostation 磐田市", checkedCount: 5 },
  { keyword: "コスモ石油 磐田市", checkedCount: 2 },
  { keyword: "ジョイフル 磐田市", checkedCount: 2 },
  { keyword: "リンガーハット 磐田市", checkedCount: 1 },
  { keyword: "牛角 磐田市", checkedCount: 1 },
  { keyword: "ジョリーパスタ 磐田市", checkedCount: 1 },
  { keyword: "あかのれん 磐田市", checkedCount: 2 },
  { keyword: "セカンドストリート 磐田市", checkedCount: 1 },
  { keyword: "バロー 磐田市", checkedCount: 1 },
  { keyword: "ベイシア 磐田市", checkedCount: 1 },
  { keyword: "食鮮館タイヨー 磐田市", checkedCount: 1 },
  { keyword: "クスリのアオキ 磐田市", checkedCount: 1 },
  { keyword: "杏林堂薬局 磐田市", checkedCount: 6 },
  { keyword: "OpenStreetMap Overpass 半径5km", checkedCount: 74 },
  { keyword: "トクバイ 磐田市 掲載店舗", checkedCount: 20 },
];

export interface WatchlistRebuildAddition {
  store: string;
  genre: string;
  address: string | null;
  lat: number;
  lng: number;
}

export const WATCHLIST_REBUILD_ADDITIONS: WatchlistRebuildAddition[] = [
  {"store": "セブン-イレブン 磐田今之浦店", "genre": "コンビニ", "address": "静岡県磐田市今之浦3-17-2", "lat": 34.720222, "lng": 137.855896},
  {"store": "セブン-イレブン 磐田鳥之瀬店", "genre": "コンビニ", "address": "静岡県磐田市鳥之瀬69", "lat": 34.712318, "lng": 137.861832},
  {"store": "セブン-イレブン 磐田国府台店", "genre": "コンビニ", "address": "静岡県磐田市国府台23-47", "lat": 34.718048, "lng": 137.847488},
  {"store": "セブン-イレブン 磐田小立野店", "genre": "コンビニ", "address": "静岡県磐田市小立野317-1", "lat": 34.725731, "lng": 137.817047},
  {"store": "セブン-イレブン 磐田大久保店", "genre": "コンビニ", "address": "静岡県磐田市大久保475-3", "lat": 34.749634, "lng": 137.853958},
  {"store": "セブン-イレブン 磐田東原店", "genre": "コンビニ", "address": "静岡県磐田市東原304-1", "lat": 34.741734, "lng": 137.845932},
  {"store": "セブン-イレブン 磐田豊島店", "genre": "コンビニ", "address": "静岡県磐田市豊島1354-1", "lat": 34.697289, "lng": 137.841797},
  {"store": "セブン-イレブン 磐田豊田店", "genre": "コンビニ", "address": "静岡県磐田市豊田100-1", "lat": 34.742767, "lng": 137.836166},
  {"store": "セブン-イレブン 磐田高木店", "genre": "コンビニ", "address": "静岡県磐田市高木19-1", "lat": 34.697617, "lng": 137.80838},
  {"store": "セブン-イレブン 磐田小島店", "genre": "コンビニ", "address": "静岡県磐田市小島780-1", "lat": 34.682243, "lng": 137.835236},
  {"store": "セブン-イレブン 磐田堀之内店", "genre": "コンビニ", "address": "静岡県磐田市堀之内1757-1", "lat": 34.686535, "lng": 137.809647},
  {"store": "セブン-イレブン 磐田前野店", "genre": "コンビニ", "address": "静岡県磐田市前野3091-1", "lat": 34.701756, "lng": 137.822205},
  {"store": "セブン-イレブン 磐田森下店", "genre": "コンビニ", "address": "静岡県磐田市森下1008-5", "lat": 34.720482, "lng": 137.821121},
  {"store": "セブン-イレブン 磐田加茂西店", "genre": "コンビニ", "address": "静岡県磐田市加茂1240-1", "lat": 34.738621, "lng": 137.821106},
  {"store": "セブン-イレブン 磐田福田西店", "genre": "コンビニ", "address": "静岡県磐田市福田4451-6", "lat": 34.675629, "lng": 137.878342},
  {"store": "ファミリーマート 磐田富士見店", "genre": "コンビニ", "address": "静岡県磐田市富士見町3-1-23", "lat": 34.734608, "lng": 137.868195},
  {"store": "ファミリーマート 磐田インター店", "genre": "コンビニ", "address": "静岡県磐田市見付1808-18", "lat": 34.744083, "lng": 137.858078},
  {"store": "ファミリーマート 磐田小立野店", "genre": "コンビニ", "address": "静岡県磐田市小立野253", "lat": 34.725117, "lng": 137.818665},
  {"store": "ファミリーマート 磐田岩井原店", "genre": "コンビニ", "address": "静岡県磐田市岩井3184-2", "lat": 34.750652, "lng": 137.873199},
  {"store": "ファミリーマート 磐田東新町店", "genre": "コンビニ", "address": "静岡県磐田市東新町1-1-11", "lat": 34.704708, "lng": 137.884842},
  {"store": "ファミリーマート 西貝塚南店", "genre": "コンビニ", "address": "静岡県磐田市西貝塚559-4", "lat": 34.709309, "lng": 137.863815},
  {"store": "ファミリーマート 磐田明ヶ島店", "genre": "コンビニ", "address": "静岡県磐田市明ヶ島原22-7", "lat": 34.731365, "lng": 137.88385},
  {"store": "ファミリーマート 豊田町弥藤太島店", "genre": "コンビニ", "address": "静岡県磐田市弥藤太島533-1", "lat": 34.725693, "lng": 137.822372},
  {"store": "ファミリーマート 磐田新貝店", "genre": "コンビニ", "address": "静岡県磐田市新貝1-12-3", "lat": 34.7206, "lng": 137.877945},
  {"store": "ファミリーマート 磐田宮之一色店", "genre": "コンビニ", "address": "静岡県磐田市宮之一色8-2", "lat": 34.721088, "lng": 137.826309},
  {"store": "ファミリーマート 磐田新出店", "genre": "コンビニ", "address": "静岡県磐田市新出427-2", "lat": 34.704624, "lng": 137.892014},
  {"store": "ファミリーマート 磐田駅前店", "genre": "コンビニ", "address": "静岡県磐田市中泉627-1", "lat": 34.71006, "lng": 137.852097},
  {"store": "ファミリーマート 磐田駅南口店", "genre": "コンビニ", "address": "静岡県磐田市中泉2270-13", "lat": 34.708305, "lng": 137.852051},
  {"store": "ファミリーマート 磐田立野店", "genre": "コンビニ", "address": "静岡県磐田市立野496-3", "lat": 34.715588, "lng": 137.821564},
  {"store": "ファミリーマート 磐田西貝塚店", "genre": "コンビニ", "address": "静岡県磐田市西貝塚2034-1", "lat": 34.718365, "lng": 137.874908},
  {"store": "ローソン 磐田海老島店", "genre": "コンビニ", "address": "静岡県磐田市海老島705-3", "lat": 34.675934, "lng": 137.824615},
  {"store": "ローソン 磐田豊島店", "genre": "コンビニ", "address": "静岡県磐田市豊島1349-3", "lat": 34.696411, "lng": 137.840897},
  {"store": "ローソン 磐田東原店", "genre": "コンビニ", "address": "静岡県磐田市東原123-5", "lat": 34.738091, "lng": 137.844131},
  {"store": "ローソン 磐田福田店", "genre": "コンビニ", "address": "静岡県磐田市福田2024", "lat": 34.67627, "lng": 137.881943},
  {"store": "ローソン 磐田天竜店", "genre": "コンビニ", "address": "静岡県磐田市天龍397-3", "lat": 34.706619, "lng": 137.842636},
  {"store": "ローソン 磐田本郷店", "genre": "コンビニ", "address": "静岡県磐田市下本郷196", "lat": 34.708019, "lng": 137.820984},
  {"store": "ローソン 磐田高見丘店", "genre": "コンビニ", "address": "静岡県磐田市高見丘456-4", "lat": 34.75209, "lng": 137.845123},
  {"store": "apollostation セルフ磐田上岡田SS", "genre": "ガソリンスタンド", "address": "静岡県磐田市豊島335-1", "lat": 34.703438, "lng": 137.850586},
  {"store": "apollostation セルフ磐田東新町SS", "genre": "ガソリンスタンド", "address": "静岡県磐田市東新町1-2-1", "lat": 34.705112, "lng": 137.885559},
  {"store": "apollostation セルフ磐田西SS", "genre": "ガソリンスタンド", "address": "静岡県磐田市上万能140", "lat": 34.724514, "lng": 137.829926},
  {"store": "apollostation ニュー豊田北SS", "genre": "ガソリンスタンド", "address": "静岡県磐田市加茂1181-1", "lat": 34.737469, "lng": 137.822342},
  {"store": "apollostation フレンドパーク岩井SS", "genre": "ガソリンスタンド", "address": "静岡県磐田市岩井2384-2", "lat": 34.743046, "lng": 137.873703},
  {"store": "ENEOS 磐田中央町SS", "genre": "ガソリンスタンド", "address": "静岡県磐田市中央町88-2", "lat": 34.711899, "lng": 137.847488},
  {"store": "ENEOS 鳥之瀬SS", "genre": "ガソリンスタンド", "address": "静岡県磐田市鳥之瀬76-3", "lat": 34.712624, "lng": 137.862946},
  {"store": "ENEOS セルフ磐田一言SS", "genre": "ガソリンスタンド", "address": "静岡県磐田市一言32", "lat": 34.725399, "lng": 137.832367},
  {"store": "ENEOS 豊田SS", "genre": "ガソリンスタンド", "address": "静岡県磐田市豊田西之島258", "lat": 34.726341, "lng": 137.814789},
  {"store": "コスモ石油 セルフ豊田", "genre": "ガソリンスタンド", "address": "静岡県磐田市上万能400", "lat": 34.724575, "lng": 137.827972},
  {"store": "マックスバリュ 福田店", "genre": "スーパー", "address": "静岡県磐田市福田413-2", "lat": 34.681152, "lng": 137.882629},
  {"store": "食鮮館タイヨー 福田店", "genre": "スーパー", "address": "静岡県磐田市福田中島777-1", "lat": 34.679039, "lng": 137.87561},
  {"store": "杏林堂ドラッグストア 岩井店", "genre": "ドラッグストア", "address": "静岡県磐田市岩井1893-3", "lat": 34.741463, "lng": 137.877518},
  {"store": "杏林堂薬局 豊田小立野店", "genre": "ドラッグストア", "address": "静岡県磐田市小立野220", "lat": 34.726189, "lng": 137.818756},
  {"store": "杏林堂ドラッグストア 豊田駅前店", "genre": "ドラッグストア", "address": "静岡県磐田市立野2024-2", "lat": 34.714413, "lng": 137.819626},
  {"store": "クスリのアオキ 豊田町店", "genre": "ドラッグストア", "address": "静岡県磐田市上本郷1004-6", "lat": 34.711174, "lng": 137.819855},
  {"store": "ドラッグストアコスモス 上岡田店", "genre": "ドラッグストア", "address": "静岡県磐田市上岡田293", "lat": 34.697521, "lng": 137.849045},
  {"store": "ドラッグストアコスモス 西貝塚店", "genre": "ドラッグストア", "address": "静岡県磐田市西貝塚3636-7", "lat": 34.717724, "lng": 137.873215},
  {"store": "ジョイフル 磐田豊田店", "genre": "飲食", "address": "静岡県磐田市下万能413", "lat": 34.71735, "lng": 137.833008},
  {"store": "ジョイフル 磐田福田店", "genre": "飲食", "address": "静岡県磐田市福田1356-1", "lat": 34.674702, "lng": 137.880753},
  {"store": "リンガーハット 静岡磐田店", "genre": "飲食", "address": "静岡県磐田市国府台71-7", "lat": 34.724518, "lng": 137.84613},
  {"store": "牛角 磐田店", "genre": "飲食", "address": "静岡県磐田市鳥之瀬82", "lat": 34.712933, "lng": 137.864044},
  {"store": "ジョリーパスタ 磐田店", "genre": "飲食", "address": "静岡県磐田市今之浦4-17-11", "lat": 34.722412, "lng": 137.858429},
  {"store": "あかのれん 磐田見付店", "genre": "衣料・生活用品", "address": "静岡県磐田市見付1839-21", "lat": 34.736198, "lng": 137.858963},
  {"store": "あかのれん 豊田町店", "genre": "衣料・生活用品", "address": "静岡県磐田市立野2025-15", "lat": 34.714108, "lng": 137.820602},
  {"store": "シュープラザ 磐田店", "genre": "衣料・生活用品", "address": "静岡県磐田市鳥之瀬96", "lat": 34.713528, "lng": 137.866272},
  {"store": "しまむら 福田店", "genre": "衣料・生活用品", "address": "静岡県磐田市福田3120", "lat": 34.677296, "lng": 137.886978},
  {"store": "セカンドストリート 磐田店", "genre": "リユース・買取", "address": "静岡県磐田市豊島315-1", "lat": 34.701382, "lng": 137.850082},
  {"store": "セリア 福田店", "genre": "生活用品・雑貨", "address": "静岡県磐田市福田2407-1", "lat": 34.679371, "lng": 137.888901},
  {"store": "セリア ピアゴ上岡田店", "genre": "生活用品・雑貨", "address": "静岡県磐田市上岡田817-1", "lat": 34.699135, "lng": 137.848801},
  {"store": "キャンドゥ 磐田今之浦店", "genre": "生活用品・雑貨", "address": "静岡県磐田市今之浦", "lat": 34.7190096, "lng": 137.8600902},
  {"store": "DAISO 磐田南店", "genre": "生活用品・雑貨", "address": "静岡県磐田市上岡田1041-1", "lat": 34.699635, "lng": 137.851974},
  {"store": "DAISO ジャンボエンチョー磐田店", "genre": "生活用品・雑貨", "address": "静岡県磐田市西貝塚550-1", "lat": 34.710178, "lng": 137.864456},
  {"store": "THREEPPY バロー磐田店", "genre": "生活用品・雑貨", "address": "静岡県磐田市二之宮1026", "lat": 34.704346, "lng": 137.851517},
  {"store": "ワークマンプラスⅡ 福田店", "genre": "衣料・生活用品", "address": "静岡県磐田市福田中島1606-1", "lat": 34.67453, "lng": 137.87442},
  {"store": "珈琲屋らんぷ 磐田店", "genre": "飲食", "address": null, "lat": 34.73743, "lng": 137.85878},
  {"store": "サン・ヴェルジェ 中泉店", "genre": "飲食", "address": null, "lat": 34.70716, "lng": 137.84793},
  {"store": "遠鉄ストア 池田店", "genre": "スーパー", "address": null, "lat": 34.73834, "lng": 137.8169},
];
