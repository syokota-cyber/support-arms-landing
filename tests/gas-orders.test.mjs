// gas/Code.gs（スプレッドシートへの記録と、Web注文の状態管理）を、Google のサービスを置き換えて確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const CODE = readFileSync(new URL('../gas/Code.gs', import.meta.url), 'utf8');
const JST = 9 * 60 * 60 * 1000;

// 日本時間の書式（Code.gs が使うものだけ）
function formatDate(date, _tz, fmt) {
  const d = new Date(date.getTime() + JST);
  const p = (n) => String(n).padStart(2, '0');
  const ymd = `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}`;
  if (fmt === 'u') return String(d.getUTCDay() || 7);
  if (fmt === 'yyyy/MM/dd') return ymd;
  return `${ymd} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

class Sheet {
  constructor(name, rows = []) { this.name = name; this.rows = rows.map((r) => [...r]); this.validations = {}; this.bold = []; }
  getName() { return this.name; }
  getSheetId() { return 123; }
  getLastRow() { return this.rows.length; }
  getLastColumn() { return Math.max(0, ...this.rows.map((r) => r.length)); }
  appendRow(row) { this.rows.push([...row]); }
  setFrozenRows() {}
  getDataRange() { return this.getRange(1, 1, this.getLastRow(), this.getLastColumn()); }
  getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
}

class Range {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
  cell(i, j) { return this.sheet.rows[this.r - 1 + i]?.[this.c - 1 + j] ?? ''; }
  getValues() { return Array.from({ length: this.nr }, (_, i) => Array.from({ length: this.nc }, (_, j) => this.cell(i, j))); }
  getValue() { return this.cell(0, 0); }
  setValues(v) {
    v.forEach((row, i) => row.forEach((x, j) => {
      const R = this.r - 1 + i;
      while (this.sheet.rows.length <= R) this.sheet.rows.push([]);
      this.sheet.rows[R][this.c - 1 + j] = x;
    }));
    return this;
  }
  setValue(x) { return this.setValues([[x]]); }
  setFontWeight(w) { this.sheet.bold.push([this.r, this.c, this.nc, w]); return this; }
  setDataValidation(rule) { this.sheet.validations[`${this.r},${this.c}`] = rule; return this; }
  getSheet() { return this.sheet; }
  getRow() { return this.r; }
  getColumn() { return this.c; }
  getNumRows() { return this.nr; }
  getNumColumns() { return this.nc; }
}

/** Code.gs を読み込む。now は「今」（Date）、sheets は既存のシート */
function load({ now = new Date('2026-12-04T00:30:00Z'), sheets = [] } = {}) {
  const book = new Map(sheets.map((s) => [s.name, s]));
  const mails = [];
  const ss = {
    getSheetByName: (n) => book.get(n) || null,
    insertSheet: (n) => { const s = new Sheet(n); book.set(n, s); return s; },
    getUrl: () => 'https://docs.google.com/spreadsheets/d/TEST/edit',
  };
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(now.getTime()); }
    static [Symbol.hasInstance](v) { return v instanceof RealDate; }
  }
  const ctx = vm.createContext({
    Date: FixedDate,
    Utilities: { formatDate },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      newDataValidation: () => {
        const rule = {};
        const b = {
          requireValueInList: (list) => { rule.list = list; return b; },
          setAllowInvalid: (x) => { rule.allowInvalid = x; return b; },
          build: () => rule,
        };
        return b;
      },
    },
    ContentService: { createTextOutput: (s) => ({ setMimeType: () => JSON.parse(s) }), MimeType: { JSON: 'json' } },
    MailApp: { sendEmail: (m) => mails.push(m) },
  });
  const api = vm.runInContext(`${CODE}\n;({ doPost, doGet, onEdit, remindOrders, ordersToRemind_, reminderMail_, QUOTE_HEADERS })`, ctx);
  const post = (data) => api.doPost({ postData: { contents: JSON.stringify(data) } });
  return { ...api, post, book, mails };
}

const quotePayload = (over = {}) => ({
  type: 'quote', quote_no: 'W261204-4APW', company: '株式会社サンプル', name: '山田 太郎', email: 'yamada@example.com', phone: '03-0000-0000',
  units: 3, subtotal: 1185000, total: 1303500, kind: '見積書', auto_reply_sent: 'sent', ...over,
});
const col = (h) => ['タイムスタンプ', '見積番号', '再発行', '会社名', '部署', 'お名前', 'メールアドレス', '電話番号',
  '業種・職種', '見積書の用途', '明細', '台数', '小計（税抜）', '合計（税込）', '別途見積', '10台以上',
  '納入先', '納入方法', '取付', '納品希望時期', 'ご要望', '参考資料', '自動返信', '発行種別', '請求番号', '振込期限', '所在地', '納入先住所',
  '状態', '注文書受領日', '入金確認日', '出荷日', '社内メモ'].indexOf(h);

test('注文の行は「注文書待ち」から始まり、状態の欄が選択肢になる', () => {
  const g = load();
  assert.deepEqual(g.post(quotePayload({ kind: '注文書・請求書', invoice_no: 'I261204-4APW', payment_due: '2027年1月3日' })), { success: true });
  const ws = g.book.get('Web見積');
  assert.equal(ws.rows[0].length, 33);
  assert.equal(ws.rows[0][col('状態')], '状態');
  assert.equal(ws.rows[1][col('状態')], '注文書待ち');
  assert.equal(ws.rows[1][col('請求番号')], 'I261204-4APW');
  assert.equal(ws.rows[1][col('タイムスタンプ')], '2026/12/04 09:30:00');
  const rule = ws.validations[`2,${col('状態') + 1}`];
  assert.deepEqual([...rule.list], ['注文書待ち', '注文書受領', '入金確認済み', '出荷済み', 'キャンセル']);
  assert.equal(rule.allowInvalid, false);
});

test('見積書だけの行は「見積のみ」で、選択肢は付けない', () => {
  const g = load();
  g.post(quotePayload());
  const ws = g.book.get('Web見積');
  assert.equal(ws.rows[1][col('状態')], '見積のみ');
  assert.deepEqual(ws.validations, {});
});

test('既存のシートに足りない見出しだけを書き足し、手で直した見出しとデータは変えない', () => {
  const old = col('納入先住所') + 1; // 28列までの古いシート
  const headers = Array.from({ length: old }, (_, i) => (i === 1 ? '見積番号（手で変更）' : `見出し${i}`));
  const ws = new Sheet('Web見積', [headers, Array.from({ length: old }, (_, i) => `古い${i}`)]);
  const g = load({ sheets: [ws] });
  g.post(quotePayload());
  assert.equal(ws.rows[0][1], '見積番号（手で変更）');
  assert.deepEqual(ws.rows[0].slice(old), ['状態', '注文書受領日', '入金確認日', '出荷日', '社内メモ']);
  assert.equal(ws.rows[1][0], '古い0');
  assert.equal(ws.rows.length, 3);
});

test('公式サイトの「送信経路」の見出しも、無ければ書き足す（データは前から入っていても）', () => {
  const ws = new Sheet('公式サイト', [
    ['受信日時', '会社名', 'お名前', 'メールアドレス', '電話番号', 'ご相談内容', '詳細', '送信元ページ', '自動返信'],
    ['2026/08/01', 'A社', 'a', 'a@example.com', '', '', '', '', '✅ 送信済', 'チャットボット'],
  ]);
  const g = load({ sheets: [ws] });
  g.post({ type: 'contact', site: 'official', company: 'B社', auto_reply_sent: 'skipped' });
  assert.equal(ws.rows[0][9], '送信経路');
  assert.equal(ws.rows[2][8], 'ー 対象外（営業・提案）');
  assert.equal(ws.rows[2][9], '通常フォーム');
});

test('ほかの振り分け（資料DL・アンケート・サポートアーム問い合わせ）と doGet はこれまでどおり', () => {
  const g = load();
  g.post({ type: 'dl_lead', site: 'support-arm', document: 'カタログ', answers: { 用途: ['溶接', '研磨'] } });
  g.post({ type: 'survey', job_role: '製造' });
  g.post({ type: 'contact', site: 'support-arm', company: 'C社', auto_reply_sent: 'sent' });
  assert.equal(g.book.get('資料DL').rows[1][4], '用途: 溶接、研磨');
  assert.equal(g.book.get('アンケート回答').rows.length, 2);
  assert.equal(g.book.get('サポートアーム問い合わせ').rows[1][8], '✅ 送信済');
  const res = g.doGet();
  assert.equal(res.success, true);
  assert.match(res.version, /^2026-12-04/);
});

// お知らせの対象を選ぶ
const H = [];
function sheetWith(rows) {
  const g = load();
  g.post(quotePayload());
  const ws = g.book.get('Web見積');
  H.splice(0, H.length, ...ws.rows[0]);
  return rows.map((o) => {
    const r = Array(33).fill('');
    for (const [k, v] of Object.entries(o)) r[col(k)] = v;
    return r;
  });
}
const order = (over) => ({ 発行種別: '注文書・請求書', 見積番号: 'W1', 会社名: 'A社', お名前: '山田', 電話番号: '03', '合計（税込）': 100000, 請求番号: 'I1', ...over });

test('注文書待ちが7日以上・振込期限まで3日以内（過ぎたものも）を選び、済んだものとキャンセルは選ばない', () => {
  const rows = sheetWith([
    order({ 見積番号: 'A', タイムスタンプ: '2026/11/26 10:00:00', 状態: '注文書待ち', 振込期限: '2026年12月26日' }), // 8日 → 注文書待ち
    order({ 見積番号: 'B', タイムスタンプ: '2026/11/28 10:00:00', 状態: '注文書待ち', 振込期限: '2026年12月28日' }), // 6日 → 対象外
    order({ 見積番号: 'C', タイムスタンプ: new Date('2026-11-06T01:00:00Z'), 状態: '注文書受領', 振込期限: '2026年12月6日' }), // あと2日
    order({ 見積番号: 'D', タイムスタンプ: '2026/11/01 10:00:00', 状態: '注文書受領', 振込期限: '2026年12月1日' }), // 3日過ぎ
    order({ 見積番号: 'E', タイムスタンプ: '2026/11/01 10:00:00', 状態: '入金確認済み', 振込期限: '2026年12月1日' }),
    order({ 見積番号: 'F', タイムスタンプ: '2026/11/01 10:00:00', 状態: 'キャンセル', 振込期限: '2026年12月1日' }),
    order({ 見積番号: 'G', タイムスタンプ: '2026/11/01 10:00:00', 状態: '注文書受領', 振込期限: '2026年12月1日', 入金確認日: '2026/11/30' }),
    { 発行種別: '見積書', 見積番号: 'H', タイムスタンプ: '2026/11/01 10:00:00', 状態: '見積のみ' },
  ]);
  const g = load();
  const found = JSON.parse(JSON.stringify(g.ordersToRemind_(H, rows, { y: 2026, m: 12, d: 4 })));
  assert.deepEqual(found.formWaiting.map((o) => [o.quoteNo, o.days, o.row]), [['A', 8, 2]]);
  assert.deepEqual(found.paymentDue.map((o) => [o.quoteNo, o.left]), [['C', 2], ['D', -3]]);
});

test('見出しが足りない古いシートでは何も選ばない（間違った列を読まない）', () => {
  const g = load();
  assert.deepEqual(JSON.parse(JSON.stringify(g.ordersToRemind_(['タイムスタンプ', '見積番号'], [['2026/01/01', 'A']], { y: 2026, m: 12, d: 4 }))),
    { formWaiting: [], paymentDue: [] });
});

test('お知らせのメールには件数・見積番号・期限・シートの行が入る', () => {
  const g = load();
  const mail = g.reminderMail_({
    formWaiting: [{ row: 2, quoteNo: 'A', company: 'A社', name: '山田', tel: '03', total: 1303500, issued: { y: 2026, m: 11, d: 26 }, days: 8 }],
    paymentDue: [{ row: 5, quoteNo: 'D', invoiceNo: 'I-D', company: 'D社', name: '佐藤', tel: '', total: 50000, status: '注文書受領', due: { y: 2026, m: 12, d: 1 }, left: -3 }],
  }, 'https://sheet');
  assert.equal(mail.subject, '【サポートアーム】Web注文の確認が必要です（2件）');
  assert.match(mail.body, /・A　A社　山田様（03）　¥1,303,500/);
  assert.match(mail.body, /発行日 2026年11月26日（8日前）／シートの2行目/);
  assert.match(mail.body, /振込期限 2026年12月1日（3日過ぎています）／状態: 注文書受領／シートの5行目/);
  assert.match(mail.body, /シート: https:\/\/sheet/);
});

test('毎朝のお知らせ：平日は対象があれば customer@ に1通、土日と対象なしは送らない', () => {
  const rows = sheetWith([order({ タイムスタンプ: '2026/11/20 10:00:00', 状態: '注文書待ち', 振込期限: '2026年12月20日' })]);
  const mk = (now, data) => load({ now, sheets: [new Sheet('Web見積', [H, ...data])] });
  const fri = mk(new Date('2026-12-04T00:30:00Z'), rows); // 金曜 9:30
  fri.remindOrders();
  assert.equal(fri.mails.length, 1);
  assert.equal(fri.mails[0].to, 'customer@iwashiro.co.jp');
  assert.match(fri.mails[0].body, /#gid=123/);
  const sat = mk(new Date('2026-12-05T00:30:00Z'), rows);
  sat.remindOrders();
  assert.equal(sat.mails.length, 0);
  const none = mk(new Date('2026-12-04T00:30:00Z'), []);
  none.remindOrders();
  assert.equal(none.mails.length, 0);
});

test('状態を選ぶと、対応する日付の欄が空なら今日が入る（入っていれば変えない・ほかの列やシートは無視）', () => {
  const g = load();
  g.post(quotePayload({ kind: '注文書・請求書' }));
  g.post(quotePayload({ kind: '注文書・請求書' }));
  const ws = g.book.get('Web見積');
  const edit = (row, c, value, sheet = ws) => g.onEdit({ range: sheet.getRange(row, c + 1), value });
  ws.rows[2][col('入金確認日')] = '2026/12/01';
  edit(2, col('状態'), '注文書受領');
  edit(3, col('状態'), '入金確認済み');
  edit(2, col('社内メモ'), '出荷済み');
  assert.equal(ws.rows[1][col('注文書受領日')], '2026/12/04');
  assert.equal(ws.rows[2][col('入金確認日')], '2026/12/01');
  assert.equal(ws.rows[1][col('出荷日')], '');
  const other = new Sheet('公式サイト', [['状態'], ['']]);
  g.onEdit({ range: other.getRange(2, 1), value: '注文書受領' });
  assert.deepEqual(other.rows[1], ['']);
});
