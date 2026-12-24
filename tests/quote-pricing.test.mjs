// 実行: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateQuote, deliveryPeriods, timingLabel, validateForQuote, validateCart, validateCustomer,
  itemUnitPrice, zoneOf, makeQuoteNo, quoteExpiry, normalizeQty,
  canInvoice, invoiceSkipReason, invoiceNo, paymentDue,
} from '../scripts/quote/pricing.js';
import { ZONES, PREFECTURES, HOODS } from '../scripts/quote/master.js';
import { DEFAULT_PRICES } from '../functions/_lib/default-prices.js';

/** 運賃に金額が入っている価格表（初期値は全国「別途お見積り」。管理画面で金額を登録した場合の確認用） */
const P = { ...DEFAULT_PRICES, shipping: { ...DEFAULT_PRICES.shipping, kanto: { base: 5000, perExtra: 2500 } } };

const calc = (state) => calculateQuote(state, P);

const item = (o = {}) => ({ mount: 'wall', diameter: 150, hood: 'none', pole: false, qty: 1, ...o });

test('全都道府県が配送エリアに対応している', () => {
  assert.equal(PREFECTURES.length, 47);
  for (const [pref, zone] of PREFECTURES) {
    assert.ok(ZONES[zone], `${pref} → ${zone}`);
    assert.ok(P.shipping[zone] && zone in P.travel, `${zone} の運賃・出張費が初期価格表にある`);
  }
});

test('本体とステンレスフードの初期価格は、公開中の仕様一覧PDF（2026/12/24付）と同じ', () => {
  for (const d of [100, 150, 200]) {
    assert.equal(P.arms[`SAK${d}`], 430000);
    assert.equal(P.arms[`SAT${d}`], 480000);
  }
  assert.deepEqual(P.hoods.sus, { 100: 36000, 150: 38000, 200: 40000 });
});

test('本体＋フードの単価', () => {
  assert.equal(itemUnitPrice(item(), P), P.arms.SAK150);
  assert.equal(itemUnitPrice(item({ mount: 'ceiling', diameter: 200, hood: 'sus' }), P),
    P.arms.SAT200 + P.hoods.sus[200]);
});

test('本体・フード・送料・消費税の合計', () => {
  const q = calc({
    items: [item({ qty: 3, hood: 'sus' })],
    delivery: { prefecture: '東京都', method: 'ship' },
    install: { mode: 'self' },
  });
  const goods = (P.arms.SAK150 + P.hoods.sus[150]) * 3;
  const ship = P.shipping.kanto.base + P.shipping.kanto.perExtra * 2;
  assert.equal(q.subtotal, goods + ship);
  assert.equal(q.tax, Math.floor((goods + ship) * 0.1));
  assert.equal(q.total, q.subtotal + q.tax);
  assert.equal(q.hasPending, false);
  assert.equal(q.lines.length, 3);
});

test('初期価格：運賃は全国「別途お見積り」。配送の注文は受けず、工場引取りなら注文できる', () => {
  for (const [prefecture] of PREFECTURES) {
    const q = calculateQuote({ items: [item({ hood: 'sus' })], delivery: { prefecture, method: 'ship' }, install: { mode: 'self' } }, DEFAULT_PRICES);
    assert.equal(q.lines.find((l) => l.name === '運賃').amount, null, prefecture);
    assert.equal(q.subtotal, 468000);
    assert.equal(canInvoice(q), false);
  }
  const pickup = calculateQuote({ items: [item()], delivery: { prefecture: '東京都', method: 'pickup' }, install: { mode: 'self' } }, DEFAULT_PRICES);
  assert.equal(canInvoice(pickup), true);
});

test('フードの選択肢は「なし」とステンレスだけ', () => {
  assert.deepEqual(Object.keys(HOODS), ['none', 'sus']);
});

test('工場引取りなら運賃の行は出ない', () => {
  const q = calc({
    items: [item()], delivery: { prefecture: '東京都', method: 'pickup' }, install: { mode: 'self' },
  });
  assert.ok(!q.lines.some((l) => l.name === '運賃'));
});

test('沖縄・離島・支柱・高所作業は別途見積で合計に含めない', () => {
  const okinawa = calc({
    items: [item({ pole: true })], delivery: { prefecture: '沖縄県', method: 'ship' },
    install: { mode: 'request', highWork: true },
  });
  assert.equal(okinawa.hasPending, true);
  assert.equal(okinawa.subtotal, P.arms.SAK150 + P.install.wall);
  for (const name of ['支柱（アンカー固定）', '運賃', '取付工事 出張費', '高所作業']) {
    assert.equal(okinawa.lines.find((l) => l.name === name).amount, null, name);
  }

  const remote = calc({
    items: [item()], delivery: { prefecture: '東京都', method: 'ship', remote: true }, install: { mode: 'self' },
  });
  assert.equal(remote.lines.find((l) => l.name === '運賃').amount, null);
});

test('支柱は天井取付型には付かない', () => {
  const q = calc({ items: [item({ mount: 'ceiling', pole: true })], delivery: {}, install: {} });
  assert.ok(!q.lines.some((l) => l.name.startsWith('支柱')));
});

test('取付工事は取付タイプ別の台数で計上する', () => {
  const q = calc({
    items: [item({ qty: 2 }), item({ mount: 'ceiling', diameter: 200, qty: 1 })],
    delivery: { prefecture: '大阪府', method: 'ship' },
    install: { mode: 'request' },
  });
  assert.equal(q.lines.find((l) => l.name === '取付工事 出張費').amount, P.travel.kansai);
  assert.equal(q.lines.find((l) => l.name === '取付工事費（壁取付型）').amount, P.install.wall * 2);
  assert.equal(q.lines.find((l) => l.name === '取付工事費（天井取付型）').amount, P.install.ceiling);
});

test('納品希望時期は標準納期（45日）以降から選べる', () => {
  // 2026/12/1 + 45日 = 2027/1/15 → 1月上旬(〜10日)は不可、1月中旬(〜20日)から
  const p = deliveryPeriods({ y: 2026, m: 12, d: 1 }, 3);
  assert.deepEqual(p.map((x) => x.label), ['2027年1月中旬', '2027年1月下旬', '2027年2月上旬']);
  // 月末の下旬は月の日数で判定（2027/2 は28日まで）
  const feb = deliveryPeriods({ y: 2027, m: 1, d: 14 }, 1);
  assert.equal(feb[0].label, '2027年2月下旬');
  assert.match(timingLabel({ kind: 'asap' }, { y: 2026, m: 12, d: 1 }), /2027年1月中旬/);
});

test('入力チェック', () => {
  const errs = validateForQuote({ items: [], delivery: {}, customer: { email: 'x@' } });
  assert.deepEqual(errs.map((e) => e.field), ['items', 'prefecture', 'company', 'name', 'email', 'jobRole', 'purpose']);
  const ok = {
    items: [item()], delivery: { prefecture: '北海道' },
    customer: { company: 'A社', name: '山田', email: 'a@example.co.jp', jobRole: '設備会社', purpose: '社内稟議用' },
  };
  assert.deepEqual(validateForQuote(ok), []);
  assert.deepEqual(validateCart(ok), []);
  // 選択肢にない値・URL・文字数超過ははじく
  assert.deepEqual(validateCustomer({ ...ok.customer, jobRole: '社長' }).map((e) => e.field), ['jobRole']);
  assert.deepEqual(validateCustomer({ ...ok.customer, remarks: '詳細は https://example.com' }).map((e) => e.field), ['remarks']);
  assert.deepEqual(validateCustomer({ ...ok.customer, remarks: 'あ'.repeat(301) }).map((e) => e.field), ['remarks']);
});

test('合計10台以上は直接相談の案内を出す', () => {
  const nine = calc({ items: [item({ qty: 5 }), item({ mount: 'ceiling', qty: 4 })], delivery: {}, install: {} });
  assert.equal(nine.units, 9);
  assert.equal(nine.needsConsult, false);
  const ten = calc({ items: [item({ qty: 5 }), item({ mount: 'ceiling', qty: 5 })], delivery: {}, install: {} });
  assert.equal(ten.needsConsult, true);
  assert.ok(ten.notes.some((n) => n.includes('10台以上')));
});

test('その他のヘルパー', () => {
  assert.equal(zoneOf('存在しない県'), null);
  assert.equal(normalizeQty('abc'), 1);
  assert.equal(normalizeQty(500), 99);
  assert.match(makeQuoteNo({ y: 2026, m: 12, d: 1 }, [0, 1, 2, 3]), /^W261201-ABCD$/);
  assert.deepEqual(quoteExpiry({ y: 2026, m: 12, d: 15 }), { y: 2027, m: 1, d: 14 });
});

test('請求書は金額が確定しているときだけ出す。請求番号は見積番号に対応、振込期限は既定で有効期限と同じ日', () => {
  const base = { delivery: { prefecture: '東京都', method: 'ship', remote: false }, install: { mode: 'self' } };
  assert.equal(canInvoice(calc({ ...base, items: [item({ qty: 2 })] })), true);
  const pending = calc({ ...base, items: [item({ pole: true })] });
  assert.equal(canInvoice(pending), false);
  assert.match(invoiceSkipReason(pending), /別途お見積り/);
  const many = calc({ ...base, items: [item({ qty: 10 })] });
  assert.equal(canInvoice(many), false);
  assert.match(invoiceSkipReason(many), /10台以上/);
  assert.equal(canInvoice(calc({ ...base, items: [] })), false);

  assert.equal(invoiceNo('W261201-ABCD-2'), 'INV-W261201-ABCD-2');
  const issued = { y: 2026, m: 12, d: 15 };
  assert.deepEqual(paymentDue(issued), quoteExpiry(issued));
  assert.deepEqual(paymentDue(issued, 14), { y: 2026, m: 12, d: 29 });
});
