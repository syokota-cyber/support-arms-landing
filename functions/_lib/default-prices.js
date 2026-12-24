/**
 * 価格表の初期値（サーバー専用。functions/ 配下はブラウザに配信されない）
 *
 * 管理画面（/quote/admin/）から価格表を登録すると、以後は Cloudflare KV の値が使われ、
 * このファイルは使われなくなる。KV が未設定・未登録のときだけの予備。
 * 形は scripts/quote/price-table.js の説明を参照。金額は税抜・円、null は「別途お見積り」。
 */
export const DEFAULT_PRICES = {
  // 本体とステンレスフードは仕様一覧PDF（2026/12/24付）の正式価格。
  // 出張費・取付費・振込先が仮のままなので、「テスト版」の表示は残す
  provisional: true,
  arms: { SAK100: 430000, SAK150: 430000, SAK200: 430000, SAT100: 480000, SAT150: 480000, SAT200: 480000 },
  hoods: {
    sus: { 100: 36000, 150: 38000, 200: 40000 },
  },
  pole: null,
  // 運賃は全国「別途お見積り」（仕様一覧PDFの「輸送費 別途」と同じ）
  shipping: {
    hokkaido: { base: null, perExtra: null },
    tohoku: { base: null, perExtra: null },
    kanto: { base: null, perExtra: null },
    shinetsu: { base: null, perExtra: null },
    hokuriku: { base: null, perExtra: null },
    chubu: { base: null, perExtra: null },
    kansai: { base: null, perExtra: null },
    chugoku: { base: null, perExtra: null },
    shikoku: { base: null, perExtra: null },
    kyushu: { base: null, perExtra: null },
    okinawa: { base: null, perExtra: null },
  },
  travel: {
    hokkaido: 70000, tohoku: 50000, kanto: 20000, shinetsu: 40000, hokuriku: 40000, chubu: 40000,
    kansai: 50000, chugoku: 70000, shikoku: 70000, kyushu: 70000, okinawa: null,
  },
  install: { wall: 25000, ceiling: 35000 },
  paymentTerms: '前払い（銀行振込）',
  invoiceRegNo: '',
  // 請求書の振込先（ダミー）。管理画面の「請求書の記載」で正式な口座に差し替える
  bank: { name: '○○銀行', branch: '○○支店', type: '普通', number: '0000000', holder: 'イワシロコウギヨウ（カ' },
  paymentDueDays: 30, // 見積の有効期限（QUOTE_VALID_DAYS）と同じ
};
