// 実行: node --test tests/
// 価格表（CSV・検証）と管理API（/api/admin/prices）、KV の価格表が見積に使われること
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import {
  PRICE_ROWS, TEMPLATE_HEADER, tableToCsv, csvToTable, rowsToTable, validatePriceTable, diffTables,
  parseValue, parseRate, applyRate, formatValue, getAt, templateSheets, fillSheets, FILL_HEADER, fillMissing,
} from '../scripts/quote/price-table.js';
import { writeXlsx, readXlsx } from '../scripts/quote/xlsx.js';

const inflate = async (data) => new Uint8Array(inflateRawSync(data));
import { DEFAULT_PRICES } from '../functions/_lib/default-prices.js';
import { onRequestGet, onRequestPut } from '../functions/api/admin/prices.js';
import { onRequestPost as pricePost } from '../functions/api/quote-price.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const TOKEN = 'test-admin-token-0123456789';

/** Cloudflare KV の最低限の偽物 */
function fakeKV() {
  const store = new Map();
  return {
    store,
    async get(key, type) {
      const v = store.get(key);
      if (!v) return null;
      return type === 'json' ? JSON.parse(v.value) : v.value;
    },
    async put(key, value, opts = {}) { store.set(key, { value, metadata: opts.metadata }); },
    async delete(key) { store.delete(key); },
    async list({ prefix }) {
      const keys = [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([name, v]) => ({ name, metadata: v.metadata }));
      return { keys, list_complete: true };
    },
  };
}

const req = (method, { token = TOKEN, body, query = '' } = {}) => new Request(`https://support-arm.com/api/admin/prices${query}`, {
  method,
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});

test('初期価格表は検証に通り、雛形CSVをそのまま読み戻すと変更なしになる', () => {
  assert.deepEqual(validatePriceTable(DEFAULT_PRICES), []);
  const csv = tableToCsv(DEFAULT_PRICES);
  assert.equal(csv.split('\r\n')[0], TEMPLATE_HEADER.join(','));
  assert.equal(csv.trim().split('\r\n').length, PRICE_ROWS.length + 1);
  const { table, errors } = csvToTable(csv, DEFAULT_PRICES);
  assert.deepEqual(errors, []);
  assert.deepEqual(diffTables(DEFAULT_PRICES, table), []);
});

/** 雛形CSVの、あるコードの行の「新しい価格」「改定率」を書き換える */
const setCells = (csv, code, { value, rate } = {}) => csv.replace(new RegExp(`^(${code.replace(/\./g, '\\.')},(?:[^,]*,){3})[^,]*,[^,]*,`, 'm'),
  (_, head) => `${head}${value ?? ''},${rate ?? ''},`);

test('価格改定：変える行だけ入力・改定率・「別途」・並べ替え・メモ列・コード列なしでも読める', () => {
  let csv = tableToCsv(DEFAULT_PRICES);
  csv = setCells(csv, 'arm.SAK150', { value: '"¥330,000"' });
  csv = setCells(csv, 'install.wall', { rate: '3%' });           // 25,000 → 25,750 → 100円単位で 25,800
  csv = setCells(csv, 'hood.sus.200', { rate: '0.05' });         // Excel の 5%（0.05）→ 42,000
  csv = setCells(csv, 'travel.kanto', { value: '別途' });
  csv = setCells(csv, 'arm.SAT100', { value: '360000', rate: '10' }); // 両方あれば新しい価格を使う
  const [header, ...rows] = csv.trim().split('\r\n');
  // 行を逆順に・メモを書き込み・SAT200 の行はコードを消して項目名で見分けさせる
  const edited = rows.reverse().map((l) => {
    if (l.startsWith('arm.SAT200,')) return l.replace(/^arm\.SAT200,/, ',').replace(/,,,([^,]*),$/, ',380000,,$1,値上げ');
    return l;
  });
  const { table, errors } = csvToTable(`\uFEFF${[header, ...edited].join('\n')}\n`, DEFAULT_PRICES);
  assert.deepEqual(errors, []);
  assert.equal(table.arms.SAK150, 330000);
  assert.equal(table.install.wall, 25800);
  assert.equal(table.hoods.sus[200], 42000);
  assert.equal(table.travel.kanto, null);
  assert.equal(table.arms.SAT100, 360000);
  assert.equal(table.arms.SAT200, 380000);
  assert.equal(diffTables(DEFAULT_PRICES, table).length, 6);
  assert.equal(applyRate(25000, parseRate('+3').value), 25800);
  assert.equal(parseRate('-2%').value, -0.02);
});

test('以前の雛形に残っているアルミ製フードの行は読み飛ばす', () => {
  const csv = `${tableToCsv(DEFAULT_PRICES).trimEnd()}\r\nhood.alu.150,フード,アルミ製フード φ150用,17000,15000,,\r\n`;
  const { table, errors } = csvToTable(csv, DEFAULT_PRICES);
  assert.deepEqual(errors, []);
  assert.equal(table.hoods.alu, undefined);
});

test('以前の形のCSV（「値」列に全項目）も読める', () => {
  const rows = [['コード', '区分', '項目', '値'], ...PRICE_ROWS.map((r) => [r.code, r.group, r.label, formatValue(r, getAt(DEFAULT_PRICES, r.path))])];
  const { table, errors } = rowsToTable(rows, DEFAULT_PRICES);
  assert.deepEqual(errors, []);
  assert.deepEqual(diffTables(DEFAULT_PRICES, table), []);
  // 全項目の形で行が足りなければ指摘する
  assert.ok(rowsToTable(rows.slice(0, 5), DEFAULT_PRICES).errors.some((e) => e.message === 'この行がありません'));
});

test('入力ミスは行ごとに分かりやすく指摘する', () => {
  let csv = tableToCsv(DEFAULT_PRICES);
  csv = setCells(csv, 'setting.provisional', { value: 'はい' });
  csv = setCells(csv, 'arm.SAK100', { value: '別途' });     // 本体は別途にできない
  csv = setCells(csv, 'travel.okinawa', { rate: '3' });     // 今「別途」の項目に改定率
  csv = setCells(csv, 'pole', { rate: 'たくさん' });
  csv += ',謎,謎の項目,,1000,,,\r\n';                           // 何の項目か分からない行
  csv += 'arm.SAK150,本体,重複,,1,,,\r\n';                      // 同じ項目が2回
  const { errors } = csvToTable(csv, DEFAULT_PRICES);
  const codes = errors.map((e) => e.code);
  for (const c of ['setting.provisional', 'arm.SAK100', 'travel.okinawa', 'pole', 'arm.SAK150']) assert.ok(codes.includes(c), c);
  assert.ok(errors.some((e) => e.message.startsWith('どの項目か分かりません')));
  assert.ok(parseValue(PRICE_ROWS.find((r) => r.code === 'setting.invoice_reg_no'), 'T123').error.includes('13桁'));
  assert.equal(parseValue(PRICE_ROWS.find((r) => r.code === 'setting.invoice_reg_no'), 'なし').value, '');
  // 片方だけ別途の運賃は検証で指摘される
  const t = clone(DEFAULT_PRICES);
  t.shipping.kanto = { base: 5000, perExtra: null };
  assert.equal(validatePriceTable(t)[0].code, 'ship.kanto.base');
});

test('Excel雛形（.xlsx）を書き出し、Excelで編集・保存したファイルを読み込める', async (t) => {
  const bytes = writeXlsx(templateSheets(DEFAULT_PRICES, { exportedAt: '2026/12/1', sourceLabel: '初期値' }));
  // 自分で書いた雛形をそのまま読む
  const sheets = await readXlsx(bytes, inflate);
  assert.deepEqual(sheets.map((s) => s.name), ['価格表', '使い方']);
  const same = rowsToTable(sheets[0].rows, DEFAULT_PRICES);
  assert.deepEqual(same.errors, []);
  assert.deepEqual(diffTables(DEFAULT_PRICES, same.table), []);

  // Excel で保存した状態（圧縮・共有文字列・数値セル）を openpyxl で再現する
  const dir = mkdtempSync(join(tmpdir(), 'xlsx-'));
  const src = join(dir, 'template.xlsx');
  const out = join(dir, 'edited.xlsx');
  writeFileSync(src, bytes);
  const py = spawnSync('python3', ['-c', `
import openpyxl, sys
wb = openpyxl.load_workbook(sys.argv[1])
ws = wb['価格表']
for row in ws.iter_rows(min_row=5):
    code = row[0].value
    if code == 'arm.SAK150': row[4].value = 345000
    if code == 'install.ceiling': row[5].value = 0.1      # 10%（Excel のパーセント表示）
    if code == 'travel.okinawa': row[4].value = 90000
    if code == 'setting.provisional': row[4].value = 0
    if code == 'setting.invoice_reg_no': row[4].value = 'T1234567890123'
    if code == 'arm.SAT150': row[4].value = '=D%d*1.02' % row[0].row   # 計算式（値はキャッシュされない）
wb.save(sys.argv[2])
`, src, out]);
  if (py.status !== 0) {
    t.skip('python3 / openpyxl が無いので、Excel 保存の再現は省略');
    return;
  }
  const edited = await readXlsx(new Uint8Array(readFileSync(out)), inflate);
  const { table, errors } = rowsToTable(edited.find((s) => s.name === '価格表').rows, DEFAULT_PRICES);
  assert.deepEqual(errors, []);
  assert.equal(table.arms.SAK150, 345000);
  assert.equal(table.install.ceiling, 38500);
  assert.equal(table.travel.okinawa, 90000);
  assert.equal(table.provisional, false);
  assert.equal(table.invoiceRegNo, 'T1234567890123');
  // openpyxl は計算結果を保存しないので、式のセルは空＝変更なし（Excel で保存すれば計算結果が入る）
  assert.equal(table.arms.SAT150, DEFAULT_PRICES.arms.SAT150);
});

test('記入用シート：ダミー価格を載せず、空欄は「未記入」として取り込ませない。全部記入すれば読める', async (t) => {
  const sheets = fillSheets({ exportedAt: '2026/12/1' });
  assert.deepEqual(sheets.map((s) => s.name), ['価格記入', '使い方', 'エリアと都道府県']);
  const bytes = writeXlsx(sheets);
  const read = await readXlsx(bytes, inflate);
  const rows = read[0].rows;
  const headerAt = rows.findIndex((r) => r[0] === 'No.');
  assert.deepEqual(rows[headerAt], FILL_HEADER);
  const dataRows = rows.slice(headerAt + 1);
  assert.equal(dataRows.length, PRICE_ROWS.filter((r) => !r.adminOnly).length);
  // 今の価格は載っていない
  assert.ok(!JSON.stringify(rows).includes(String(DEFAULT_PRICES.arms.SAK150)));
  assert.ok(dataRows.every((r) => !r[4]), '記入欄は空欄');
  assert.ok(dataRows.every((r) => r[3]), 'すべての行に説明がある');

  // そのまま読み込むと「未記入」で止まる（登録番号は任意なので指摘しない）
  const blank = rowsToTable(rows, DEFAULT_PRICES);
  assert.equal(blank.errors[0].label, '未記入');
  assert.equal(blank.errors.filter((e) => e.message === '未記入です').length, dataRows.length - 1);

  // openpyxl（Excel 保存の再現）で全項目を記入
  const dir = mkdtempSync(join(tmpdir(), 'fill-'));
  const src = join(dir, 'fill.xlsx');
  const out = join(dir, 'filled.xlsx');
  writeFileSync(src, bytes);
  const py = spawnSync('python3', ['-c', `
import openpyxl, sys
wb = openpyxl.load_workbook(sys.argv[1]); ws = wb['価格記入']
ws['B3'] = '営業部 山田'; ws['D3'] = '2026/12/10'
for row in ws.iter_rows(min_row=6):
    code = row[7].value
    if not code: continue
    if code.startswith('arm.SAK'): row[4].value = 298000
    elif code.startswith('arm.SAT'): row[4].value = 328000
    elif code.startswith('hood.'): row[4].value = '15,000'
    elif code == 'pole': row[4].value = '別途'
    elif code.startswith('ship.okinawa') or code == 'travel.okinawa': row[4].value = '別途'
    elif code.endswith('.base'): row[4].value = 6000
    elif code.endswith('.extra'): row[4].value = 0
    elif code.startswith('travel.'): row[4].value = 30000
    elif code.startswith('install.'): row[4].value = 20000
    elif code == 'setting.payment_terms': row[4].value = '前払い 銀行振込'
    elif code == 'setting.bank_name': row[4].value = 'さくら銀行'
    elif code == 'setting.bank_branch': row[4].value = '蒲田支店'
    elif code == 'setting.bank_type': row[4].value = '普通預金'
    elif code == 'setting.bank_number': row[4].value = 12345  # Excel で数値になり先頭の0が消えた
    elif code == 'setting.bank_holder': row[4].value = 'イワシロコウギヨウ（カ'
    elif code == 'setting.payment_due_days': row[4].value = 14
    # 登録番号は空欄のまま（任意）
wb.save(sys.argv[2])
`, src, out]);
  if (py.status !== 0) {
    t.skip('python3 / openpyxl が無いので、Excel 保存の再現は省略');
    return;
  }
  const filled = await readXlsx(new Uint8Array(readFileSync(out)), inflate);
  const { table, errors } = rowsToTable(filled.find((s) => s.name === '価格記入').rows, DEFAULT_PRICES);
  assert.deepEqual(errors, []);
  assert.equal(table.arms.SAK100, 298000);
  assert.equal(table.arms.SAT200, 328000);
  assert.equal(table.hoods.sus[150], 15000);
  assert.equal(table.pole, null);
  assert.deepEqual(table.shipping.okinawa, { base: null, perExtra: null });
  assert.deepEqual(table.shipping.kanto, { base: 6000, perExtra: 0 });
  assert.equal(table.paymentTerms, '前払い 銀行振込');
  assert.deepEqual(table.bank, { name: 'さくら銀行', branch: '蒲田支店', type: '普通', number: '0012345', holder: 'イワシロコウギヨウ（カ' });
  assert.equal(table.paymentDueDays, 14);
  assert.equal(table.invoiceRegNo, '');
  assert.equal(table.provisional, DEFAULT_PRICES.provisional, '仮価格かどうかは管理画面で決める');
});

test('管理APIは合言葉がないと使えない', async () => {
  const env = { PRICE_STORE: fakeKV(), ADMIN_TOKEN: TOKEN };
  assert.equal((await onRequestGet({ request: req('GET', { token: '' }), env })).status, 401);
  assert.equal((await onRequestGet({ request: req('GET', { token: 'wrong-token-xxxxxxxxxx' }), env })).status, 401);
  assert.equal((await onRequestPut({ request: req('PUT', { token: 'nope', body: { table: DEFAULT_PRICES } }), env })).status, 401);
  // サーバー側に合言葉が未設定なら、誰も使えない
  assert.equal((await onRequestGet({ request: req('GET'), env: { PRICE_STORE: fakeKV() } })).status, 503);
});

test('合言葉は X-Admin-Token 欄でも送れる（プレビューでは Authorization 欄を Basic 認証が使うため）', async () => {
  const env = { PRICE_STORE: fakeKV(), ADMIN_TOKEN: TOKEN };
  const viaHeader = (token) => new Request('https://feature-web-quote.support-arms-landing.pages.dev/api/admin/prices', {
    headers: { Authorization: 'Basic aWQ6cGFzcw==', 'X-Admin-Token': token },
  });
  assert.equal((await onRequestGet({ request: viaHeader(TOKEN), env })).status, 200);
  assert.equal((await onRequestGet({ request: viaHeader('wrong-token-xxxxxxxxxx'), env })).status, 401);
});

test('保存すると本番の見積（/api/quote-price）にすぐ反映され、履歴から前の版を読める', async () => {
  const kv = fakeKV();
  const env = { PRICE_STORE: kv, ADMIN_TOKEN: TOKEN };

  const before = await (await onRequestGet({ request: req('GET'), env })).json();
  assert.equal(before.source, 'default');

  const next = clone(DEFAULT_PRICES);
  next.arms.SAK150 = 400000;
  next.provisional = false;
  next.extra = 'こっそり足したキー';
  const put = await onRequestPut({ request: req('PUT', { body: { table: next, note: '2027年度価格' } }), env });
  assert.equal(put.status, 200);
  const { meta } = await put.json();

  const after = await (await onRequestGet({ request: req('GET'), env })).json();
  assert.equal(after.source, 'kv');
  assert.equal(after.table.arms.SAK150, 400000);
  assert.equal(after.table.extra, undefined, '定義にないキーは保存しない');
  assert.equal(after.history.length, 1);
  assert.equal(after.history[0].note, '2027年度価格');

  const v = await (await onRequestGet({ request: req('GET', { query: `?version=${meta.version}` }), env })).json();
  assert.equal(v.table.arms.SAK150, 400000);

  // カートの金額計算が新しい価格表を使う
  const priced = await (await pricePost({
    env,
    request: new Request('https://support-arm.com/api/quote-price', {
      method: 'POST',
      body: JSON.stringify({ items: [{ mount: 'wall', diameter: 150, hood: 'none', qty: 2 }], delivery: {}, install: {} }),
    }),
  })).json();
  assert.equal(priced.provisional, false);
  assert.deepEqual(priced.itemAmounts, [800000]);
  assert.equal(priced.quote.subtotal, 800000);
});

test('検証に通らない価格表は保存しない・KV未設定なら保存できない', async () => {
  const env = { PRICE_STORE: fakeKV(), ADMIN_TOKEN: TOKEN };
  const bad = clone(DEFAULT_PRICES);
  bad.arms.SAK100 = null;
  const res = await onRequestPut({ request: req('PUT', { body: { table: bad } }), env });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).errors[0].code, 'arm.SAK100');
  assert.equal(env.PRICE_STORE.store.size, 0);

  const noKv = await onRequestPut({ request: req('PUT', { body: { table: DEFAULT_PRICES } }), env: { ADMIN_TOKEN: TOKEN } });
  assert.equal(noKv.status, 503);
});

test('振込先・振込期限：入力の読み取りと、項目を足す前に保存した価格表の補い', async () => {
  const row = (code) => PRICE_ROWS.find((r) => r.code === code);
  assert.equal(parseValue(row('setting.bank_number'), '０１２３４５６').value, '0123456');
  assert.ok(parseValue(row('setting.bank_number'), '12345678').error);
  assert.ok(parseValue(row('setting.bank_number'), '').error);
  assert.equal(parseValue(row('setting.bank_type'), '当座').value, '当座');
  assert.ok(parseValue(row('setting.bank_type'), '定期').error);
  assert.equal(parseValue(row('setting.payment_due_days'), '30日').value, 30);
  assert.ok(parseValue(row('setting.payment_due_days'), '0').error);
  assert.ok(parseValue(row('setting.payment_due_days'), '120').error);
  assert.ok(parseValue(row('setting.bank_holder'), '').error, '口座名義は必須');

  // 振込先の項目が無い、以前に保存した価格表（正式価格）でも、初期値に戻さずそのまま使う
  const old = clone(DEFAULT_PRICES);
  delete old.bank;
  delete old.paymentDueDays;
  old.arms.SAK100 = 299000;
  assert.ok(validatePriceTable(old).length > 0);
  const filled = fillMissing(old, DEFAULT_PRICES);
  assert.deepEqual(validatePriceTable(filled), []);
  assert.equal(filled.arms.SAK100, 299000);
  assert.deepEqual(filled.bank, DEFAULT_PRICES.bank);

  const kv = fakeKV();
  await kv.put('prices:current', JSON.stringify({ table: old, meta: { version: 'v1' } }));
  await kv.put('prices:history:v1', JSON.stringify({ table: old, meta: { version: 'v1' } }));
  const env = { ADMIN_TOKEN: TOKEN, PRICE_STORE: kv };
  const got = await (await onRequestGet({ request: req('GET'), env })).json();
  assert.equal(got.source, 'kv');
  assert.equal(got.table.arms.SAK100, 299000);
  assert.equal(got.table.paymentDueDays, DEFAULT_PRICES.paymentDueDays);
  const ver = await (await onRequestGet({ request: req('GET', { query: '?version=v1' }), env })).json();
  assert.deepEqual(validatePriceTable(ver.table), [], '履歴から戻すときも補う');
});
