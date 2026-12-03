/**
 * Web見積 マスタ（表示名・選択肢・社内ルール）
 *
 * ⚠️ 金額はここに書かない。このファイルはブラウザにも配信されるため。
 *    価格表は管理画面（/quote/admin/）から登録し、Cloudflare KV に保存される。
 *    未登録のときの初期値は functions/_lib/default-prices.js（サーバー専用・非公開）。
 *
 * 画面（scripts/quote/app.js）とサーバー（functions/）で共用するため、DOMに依存するコードを書かないこと。
 */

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
  // 請求書に重ねる社印（角印）。⚠️ いまは「見本」入りのダミー。本物に差し替えるときは
  // 公開フォルダに置くと誰でも取得できる点に注意（偽の請求書への悪用対策を社内で決めてから）
  seal: '/assets/images/products/quote/seal_dummy.svg',
  // 適格請求書発行事業者 登録番号・支払条件・振込先・振込期限は価格表（管理画面）で設定する
};

/** 業種・職種（LPの問い合わせフォームと同じ選択肢） */
export const JOB_ROLES = ['現場作業者', '現場設備担当者', '工場管理者・責任者', '設備会社', '代理店', 'その他'];

/** 見積書の用途（営業が優先順位を付けるために聞く） */
export const QUOTE_PURPOSES = ['社内稟議用', '他社と比較検討中', '発注予定'];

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

/** オプションフード */
export const HOODS = {
  none: { label: 'なし' },
  sus: { label: 'ステンレス製フード' },
  alu: { label: 'アルミ製フード' },
};

/** 支柱（壁取付型を壁から離して使う場合） */
export const POLE = {
  label: '支柱（アンカー固定）',
  availableFor: ['wall'],
};

/** 配送エリア（運賃・出張費は価格表で設定） */
export const ZONES = {
  hokkaido: { label: '北海道' },
  tohoku: { label: '東北' },
  kanto: { label: '関東' },
  shinetsu: { label: '信越' },
  hokuriku: { label: '北陸' },
  chubu: { label: '中部' },
  kansai: { label: '関西' },
  chugoku: { label: '中国' },
  shikoku: { label: '四国' },
  kyushu: { label: '九州' },
  okinawa: { label: '沖縄' },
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
