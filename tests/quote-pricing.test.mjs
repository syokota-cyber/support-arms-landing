// 実行: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateQuote, deliveryPeriods, timingLabel, validateForQuote,
  itemUnitPrice, zoneOf, makeQuoteNo, quoteExpiry, normalizeQty,
} from '../scripts/quote/pricing.js';
import { ARM_PRICES, HOODS, ZONES, INSTALL, PREFECTURES } from '../scripts/quote/master.js';

const item = (o = {}) => ({ mount: 'wall', diameter: 150, hood: 'none', pole: false, qty: 1, ...o });

test('全都道府県が配送エリアに対応している', () => {
  assert.equal(PREFECTURES.length, 47);
  for (const [pref, zone] of PREFECTURES) assert.ok(ZONES[zone], `${pref} → ${zone}`);
});

test('本体＋フードの単価', () => {
  assert.equal(itemUnitPrice(item()), ARM_PRICES.SAK150);
  assert.equal(itemUnitPrice(item({ mount: 'ceiling', diameter: 200, hood: 'sus' })),
    ARM_PRICES.SAT200 + HOODS.sus.prices[200]);
});

test('本体・フード・送料・消費税の合計', () => {
  const q = calculateQuote({
    items: [item({ qty: 3, hood: 'alu' })],
    delivery: { prefecture: '東京都', method: 'ship' },
    install: { mode: 'self' },
  });
  const goods = (ARM_PRICES.SAK150 + HOODS.alu.prices[150]) * 3;
  const ship = ZONES.kanto.base + ZONES.kanto.perExtra * 2;
  assert.equal(q.subtotal, goods + ship);
  assert.equal(q.tax, Math.floor((goods + ship) * 0.1));
  assert.equal(q.total, q.subtotal + q.tax);
  assert.equal(q.hasPending, false);
  assert.equal(q.lines.length, 3);
});

test('工場引取りなら運賃の行は出ない', () => {
  const q = calculateQuote({
    items: [item()], delivery: { prefecture: '東京都', method: 'pickup' }, install: { mode: 'self' },
  });
  assert.ok(!q.lines.some((l) => l.name === '運賃'));
});

test('沖縄・離島・支柱・高所作業は別途見積で合計に含めない', () => {
  const okinawa = calculateQuote({
    items: [item({ pole: true })], delivery: { prefecture: '沖縄県', method: 'ship' },
    install: { mode: 'request', highWork: true },
  });
  assert.equal(okinawa.hasPending, true);
  assert.equal(okinawa.subtotal, ARM_PRICES.SAK150 + INSTALL.perUnit.wall);
  for (const name of ['支柱（アンカー固定）', '運賃', '取付工事 出張費', '高所作業']) {
    assert.equal(okinawa.lines.find((l) => l.name === name).amount, null, name);
  }

  const remote = calculateQuote({
    items: [item()], delivery: { prefecture: '東京都', method: 'ship', remote: true }, install: { mode: 'self' },
  });
  assert.equal(remote.lines.find((l) => l.name === '運賃').amount, null);
});

test('支柱は天井取付型には付かない', () => {
  const q = calculateQuote({ items: [item({ mount: 'ceiling', pole: true })], delivery: {}, install: {} });
  assert.ok(!q.lines.some((l) => l.name.startsWith('支柱')));
});

test('取付工事は取付タイプ別の台数で計上する', () => {
  const q = calculateQuote({
    items: [item({ qty: 2 }), item({ mount: 'ceiling', diameter: 200, qty: 1 })],
    delivery: { prefecture: '大阪府', method: 'ship' },
    install: { mode: 'request' },
  });
  assert.equal(q.lines.find((l) => l.name === '取付工事 出張費').amount, ZONES.kansai.travel);
  assert.equal(q.lines.find((l) => l.name === '取付工事費（壁取付型）').amount, INSTALL.perUnit.wall * 2);
  assert.equal(q.lines.find((l) => l.name === '取付工事費（天井取付型）').amount, INSTALL.perUnit.ceiling);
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
  assert.deepEqual(errs.map((e) => e.field), ['items', 'prefecture', 'company', 'name', 'email']);
  assert.deepEqual(validateForQuote({
    items: [item()], delivery: { prefecture: '北海道' },
    customer: { company: 'A社', name: '山田', email: 'a@example.co.jp' },
  }), []);
});

test('合計10台以上は直接相談の案内を出す', () => {
  const nine = calculateQuote({ items: [item({ qty: 5 }), item({ mount: 'ceiling', qty: 4 })], delivery: {}, install: {} });
  assert.equal(nine.units, 9);
  assert.equal(nine.needsConsult, false);
  const ten = calculateQuote({ items: [item({ qty: 5 }), item({ mount: 'ceiling', qty: 5 })], delivery: {}, install: {} });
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
