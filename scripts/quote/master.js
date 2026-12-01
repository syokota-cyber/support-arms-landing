/**
 * Web見積 料金マスタ
 *
 * ⚠️ 現在の金額はすべて【仮価格】です（フェーズ1のUI検証用）。
 *    正式価格が決まったら、このファイルの数値だけを差し替えてください。
 *    差し替え後に PROVISIONAL を false にすると、画面・帳票の「仮価格」表示が消えます。
 *
 * 金額はすべて税抜・円。null は「別途お見積り」を意味します。
 * このファイルは画面（scripts/quote/app.js）と、フェーズ2以降のサーバー
 * （functions/api/*.js）で共用する前提のため、DOMに依存するコードを書かないこと。
 */

export const PROVISIONAL = true;

export const TAX_RATE = 0.1;

/** 見積の有効期限（発行日からの日数） */
export const QUOTE_VALID_DAYS = 30;

/** 標準納期（受注から出荷まで・日数）。仕様一覧の「1.5ヶ月」相当 */
export const STANDARD_LEAD_DAYS = 45;

/** この台数以上は、Web見積に加えて電話・フォームでの直接相談をお願いする */
export const CONSULT_UNITS = 10;

/** 発行元（帳票に印字） */
export const ISSUER = {
  name: '岩代工業株式会社',
  dept: '営業部',
  postal: '〒146-0093',
  address: '東京都大田区矢口2丁目6番7号',
  tel: '03-3756-1511',
  fax: '03-3750-2865',
  email: 'customer@iwashiro.co.jp',
  /** 適格請求書発行事業者 登録番号（例: T1234567890123）。空なら帳票に出さない */
  invoiceRegNo: '',
};

/** 支払条件（帳票に印字）。正式決定までは「別途協議」 */
export const PAYMENT_TERMS = '別途協議';

/** 取付タイプ */
export const MOUNTS = {
  wall: {
    label: '壁取付型',
    series: 'SAK',
    summary: '水平 左右各90°／全長 約1,485mm／本体 約14kg',
  },
  ceiling: {
    label: '天井取付型',
    series: 'SAT',
    summary: '水平360°／全長 約1,697mm／本体 約16kg',
  },
};

/** 対応ダクト径（呼称）。フード寸法は仕様一覧より D×d */
export const DIAMETERS = {
  100: { label: 'φ100', hoodSize: 'D=φ100×d=φ200' },
  150: { label: 'φ150', hoodSize: 'D=φ150×d=φ250' },
  200: { label: 'φ200', hoodSize: 'D=φ200×d=φ300' },
};

/** 本体単価（税抜）。キーは型式。ダクト径によらず取付タイプごとに同額 */
export const ARM_PRICES = {
  SAK100: 320000,
  SAK150: 320000,
  SAK200: 320000,
  SAT100: 350000,
  SAT150: 350000,
  SAT200: 350000,
};

/** オプションフード（仮） */
export const HOODS = {
  none: { label: 'なし', prices: null },
  sus: { label: 'ステンレス製フード', prices: { 100: 18000, 150: 22000, 200: 26000 } },
  alu: { label: 'アルミ製フード', prices: { 100: 14000, 150: 17000, 200: 20000 } },
};

/** 支柱（壁取付型を壁から離して使う場合）。仕様決定後の別途見積 */
export const POLE = {
  label: '支柱（アンカー固定）',
  price: null,
  availableFor: ['wall'],
};

/**
 * 配送エリア（仮）
 * 送料 = base（1台目）+ perExtra ×（2台目以降の台数）
 * base が null のエリアは別途お見積り
 */
export const ZONES = {
  hokkaido: { label: '北海道', base: 12000, perExtra: 6000, travel: 70000 },
  tohoku: { label: '東北', base: 8000, perExtra: 4000, travel: 50000 },
  kanto: { label: '関東', base: 5000, perExtra: 2500, travel: 20000 },
  shinetsu: { label: '信越', base: 7000, perExtra: 3500, travel: 40000 },
  hokuriku: { label: '北陸', base: 7000, perExtra: 3500, travel: 40000 },
  chubu: { label: '中部', base: 7000, perExtra: 3500, travel: 40000 },
  kansai: { label: '関西', base: 8000, perExtra: 4000, travel: 50000 },
  chugoku: { label: '中国', base: 9000, perExtra: 4500, travel: 70000 },
  shikoku: { label: '四国', base: 9000, perExtra: 4500, travel: 70000 },
  kyushu: { label: '九州', base: 10000, perExtra: 5000, travel: 70000 },
  okinawa: { label: '沖縄', base: null, perExtra: null, travel: null },
};

/** 都道府県 → 配送エリア（JIS順） */
export const PREFECTURES = [
  ['北海道', 'hokkaido'],
  ['青森県', 'tohoku'], ['岩手県', 'tohoku'], ['宮城県', 'tohoku'],
  ['秋田県', 'tohoku'], ['山形県', 'tohoku'], ['福島県', 'tohoku'],
  ['茨城県', 'kanto'], ['栃木県', 'kanto'], ['群馬県', 'kanto'], ['埼玉県', 'kanto'],
  ['千葉県', 'kanto'], ['東京都', 'kanto'], ['神奈川県', 'kanto'],
  ['新潟県', 'shinetsu'],
  ['富山県', 'hokuriku'], ['石川県', 'hokuriku'], ['福井県', 'hokuriku'],
  ['山梨県', 'kanto'], ['長野県', 'shinetsu'],
  ['岐阜県', 'chubu'], ['静岡県', 'chubu'], ['愛知県', 'chubu'], ['三重県', 'chubu'],
  ['滋賀県', 'kansai'], ['京都府', 'kansai'], ['大阪府', 'kansai'], ['兵庫県', 'kansai'],
  ['奈良県', 'kansai'], ['和歌山県', 'kansai'],
  ['鳥取県', 'chugoku'], ['島根県', 'chugoku'], ['岡山県', 'chugoku'],
  ['広島県', 'chugoku'], ['山口県', 'chugoku'],
  ['徳島県', 'shikoku'], ['香川県', 'shikoku'], ['愛媛県', 'shikoku'], ['高知県', 'shikoku'],
  ['福岡県', 'kyushu'], ['佐賀県', 'kyushu'], ['長崎県', 'kyushu'], ['熊本県', 'kyushu'],
  ['大分県', 'kyushu'], ['宮崎県', 'kyushu'], ['鹿児島県', 'kyushu'],
  ['沖縄県', 'okinawa'],
];

/**
 * 取付工事（仮）
 * 取付費 = 出張費（エリア別 ZONES[].travel）+ 1台あたり作業費 × 台数
 */
export const INSTALL = {
  perUnit: { wall: 25000, ceiling: 35000 },
};
