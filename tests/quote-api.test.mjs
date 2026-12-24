// 実行: node --test tests/
// functions/api/quote.js の見積書発行。外部通信（Turnstile / Resend / GAS / WP）は偽物に差し替える
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost, nextQuoteNo, todayJST } from '../functions/api/quote.js';
import { DEFAULT_PRICES } from '../functions/_lib/default-prices.js';
import { paymentDue } from '../scripts/quote/pricing.js';
import { onRequestGet as onViewGet } from '../functions/api/quote-view.js';

/** 運賃に金額が入っている価格表（初期値は全国「別途お見積り」なので、注文の流れはこの価格表で確かめる） */
const P = { ...DEFAULT_PRICES, shipping: { ...DEFAULT_PRICES.shipping, kansai: { base: 8000, perExtra: 4000 } } };

const ENV = {
  PRICE_STORE: { get: async () => ({ table: P, meta: {} }) },
  TURNSTILE_SECRET_KEY: 'secret',
  RESEND_API_KEY: 're_test',
  GAS_WEBHOOK_URL: 'https://gas.example/exec',
  WP_INGEST_SECRET: 'wp',
  WP_DL_SECRET: 'dl',
};

const body = (o = {}) => ({
  turnstileToken: 'token-ok',
  items: [{ mount: 'wall', diameter: 150, hood: 'sus', pole: false, qty: 2, price: 1 }],
  delivery: { prefecture: '大阪府', method: 'ship', remote: false },
  install: { mode: 'self' },
  timing: { kind: 'asap' },
  customer: {
    company: '株式会社テスト', dept: '生産技術部', name: '山田 太郎', email: 'yamada@example.co.jp',
    tel: '03-0000-0000', jobRole: '設備会社', purpose: '社内稟議用', remarks: '3か所に設置予定',
    address: '〒530-0001 大阪府大阪市北区梅田1-1-1', deliveryAddress: '大阪府堺市堺区1-2-3 第2工場',
  },
  attachRef: true,
  ...o,
});

let calls;
let fail;
const realFetch = globalThis.fetch;

beforeEach(() => {
  calls = [];
  fail = {};
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const rec = { url: u, body: init.body };
    calls.push(rec);
    if (u.includes('turnstile')) {
      const token = init.body.get('response');
      return Response.json({ success: token === 'token-ok' && !fail.turnstile });
    }
    if (u.includes('resend.com')) {
      const mail = JSON.parse(init.body);
      rec.mail = mail;
      const isAdmin = mail.to[0] === 'customer@iwashiro.co.jp';
      if ((isAdmin && fail.admin) || (!isAdmin && fail.customer)) return new Response('ng', { status: 500 });
      return Response.json({ id: 'x' });
    }
    return Response.json({ success: true });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const post = (b, env = ENV) => onRequestPost({
  env,
  request: new Request('https://support-arm.com/api/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1' },
    body: JSON.stringify(b),
  }),
});
const mails = () => calls.filter((c) => c.mail).map((c) => c.mail);

test('発行成功：お客様へ控え、customer@ へ通知と控え、GAS・WPへ記録', async () => {
  const res = await post(body());
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.success, true);
  assert.match(data.quoteNo, /^W\d{6}-[A-Z2-9]{4}$/);

  // 金額はブラウザから届いた値（price: 1）ではなく、サーバーで計算し直したもの
  const expected = (P.arms.SAK150 + P.hoods.sus[150]) * 2 + P.shipping.kansai.base + P.shipping.kansai.perExtra;
  assert.equal(data.quote.subtotal, expected);

  const [customer, admin] = mails();
  // 1通目：お客様（お礼＋控え＋営業から連絡する場合がある旨）
  assert.deepEqual(customer.to, ['yamada@example.co.jp']);
  assert.match(customer.subject, new RegExp(`お見積書の控え（見積番号 ${data.quoteNo}）`));
  assert.match(customer.text, /誠にありがとうございます/);
  assert.match(customer.text, /弊社営業より直接ご連絡させていただく場合があります/);
  assert.match(customer.text, /お見積金額（税込）：¥/);
  assert.match(customer.text, /3か所に設置予定/);
  // 2通目：customer@（明細＋自動返信の成否と写し。返信先はお客様）
  assert.deepEqual(admin.to, ['customer@iwashiro.co.jp']);
  assert.equal(admin.reply_to, 'yamada@example.co.jp');
  assert.match(admin.subject, new RegExp(`Web見積発行 ${data.quoteNo} - 株式会社テスト様（計2台`));
  assert.match(admin.text, /■ 業種・職種: 設備会社/);
  assert.match(admin.text, /■ 見積書の用途: 社内稟議用/);
  assert.match(admin.text, /✅ 自動返信メール：送信済み/);
  assert.match(admin.text, /以下、お客様へ送信した自動返信メールの写し/);
  assert.ok(admin.text.includes(customer.text), '自動返信の写しが付いている');

  // 「見積書を発行する」は見積書だけ。注文書・請求書は出さず、「注文書・請求書を発行する」を案内する
  assert.equal(data.kind, 'quote');
  assert.equal(data.invoice, null);
  assert.match(customer.text, /お見積書を発行いたしました/);
  assert.match(customer.text, /「注文書・請求書を発行する」ボタンから、注文書・請求書を発行できます/);
  assert.ok(!customer.text.includes('請求番号') && !customer.text.includes('振込先'));
  assert.match(admin.text, /■ 発行した帳票: 見積書\n/);
  assert.ok(!admin.subject.includes('注文書'));

  const gas = calls.find((c) => c.url === ENV.GAS_WEBHOOK_URL);
  assert.equal(JSON.parse(gas.body).type, 'quote');
  assert.equal(JSON.parse(gas.body).quote_no, data.quoteNo);
  assert.equal(JSON.parse(gas.body).kind, '見積書');
  assert.equal(JSON.parse(gas.body).invoice_no, '');
  const wp = calls.find((c) => c.url.includes('iwashiro/v1/contact'));
  assert.equal(JSON.parse(wp.body).inquiry_type, 'Web見積');
  // 統計「資料DL」タブ：個人情報は送らない
  const dl = JSON.parse(calls.find((c) => c.url.includes('/dl-lead')).body);
  assert.equal(dl.document, 'Web見積書（PDF）');
  assert.equal(dl.job_role, '設備会社');
  assert.equal(dl.answers['見積書の用途'], '社内稟議用');
  assert.deepEqual(dl.answers['構成'], ['SAK150×2']);
  assert.ok(!JSON.stringify(dl).includes('yamada') && !JSON.stringify(dl).includes('株式会社テスト'), '会社名・メールは含めない');
});

test('「注文書・請求書を発行する」：見積書・注文書・請求書を発行。請求番号は見積番号に対応し、振込期限・振込先をメールにも記載', async () => {
  const data = await (await post(body({ kind: 'order' }))).json();
  assert.equal(data.success, true);
  assert.equal(data.kind, 'order');
  assert.equal(data.invoice.no, `INV-${data.quoteNo}`);
  assert.deepEqual(data.invoice.due, paymentDue(data.issued, P.paymentDueDays));
  assert.deepEqual(data.terms.bank, P.bank);
  const [customer, admin] = mails();
  assert.match(customer.subject, /注文書・請求書の控え/);
  assert.match(customer.text, /お見積書・注文書・請求書を発行いたしました/);
  assert.match(customer.text, /「注文書」にご記入・ご捺印のうえ/);
  assert.ok(customer.text.includes(`請求番号：${data.invoice.no}`));
  assert.ok(customer.text.includes(`振込先：${P.bank.name} ${P.bank.branch} ${P.bank.type} ${P.bank.number}`));
  assert.match(customer.text, /振込先はダミーです/, '仮価格のあいだはダミーの口座だと明記');
  assert.match(admin.subject, /【注文書発行】.*Web注文書発行/);
  assert.match(admin.text, new RegExp(`■ 発行した帳票: 見積書・注文書・請求書（請求番号 ${data.invoice.no}`));
  assert.match(admin.text, /押印済みの注文書の到着と、振込期限までの入金を確認/);
  assert.match(admin.text, /■ 所在地: 〒530-0001 大阪府大阪市北区梅田1-1-1/);
  assert.match(admin.text, /■ 納入先住所: 大阪府堺市堺区1-2-3 第2工場/);
  assert.match(admin.text, /■ 見積書の用途: 注文（注文書・請求書）/, '注文では用途を聞かず、記録上は「注文」');
  const gas = JSON.parse(calls.find((c) => c.url === ENV.GAS_WEBHOOK_URL).body);
  assert.equal(gas.kind, '注文書・請求書');
  assert.equal(gas.invoice_no, data.invoice.no);
  assert.match(gas.payment_due, /^\d{4}年\d{1,2}月\d{1,2}日$/);
  assert.equal(gas.delivery_address, '大阪府堺市堺区1-2-3 第2工場');
  assert.equal(JSON.parse(calls.find((c) => c.url.includes('/dl-lead')).body).document, 'Web注文書・請求書（PDF）');
});

test('見積書だけ発行した内容をそのまま注文するときは、見積番号を変えない（内容を変えたら版数を上げる）', async () => {
  const total = (await (await post(body())).json()).quote.total;
  const same = await (await post(body({ kind: 'order', prevQuoteNo: 'W261201-ABCD', keepQuoteNo: true, prevTotal: total }))).json();
  assert.equal(same.quoteNo, 'W261201-ABCD');
  assert.equal(same.revised, false);
  assert.equal(same.invoice.no, 'INV-W261201-ABCD');
  // 間に価格が改定されて金額が変わっていたら、同じ番号にしない
  const repriced = await (await post(body({ kind: 'order', prevQuoteNo: 'W261201-ABCD', keepQuoteNo: true, prevTotal: total - 1000 }))).json();
  assert.equal(repriced.quoteNo, 'W261201-ABCD-2');
  const changed = await (await post(body({ kind: 'order', prevQuoteNo: 'W261201-ABCD' }))).json();
  assert.equal(changed.quoteNo, 'W261201-ABCD-2');
  // 見積書だけのときは keepQuoteNo を付けても番号を使い回さない
  const quote = await (await post(body({ prevQuoteNo: 'W261201-ABCD', keepQuoteNo: true }))).json();
  assert.equal(quote.quoteNo, 'W261201-ABCD-2');
});

test('10台以上・別途見積は件名で分かるようにする。注文は受け付けない', async () => {
  const items = [{ mount: 'wall', diameter: 150, hood: 'none', pole: true, qty: 10 }];
  await post(body({ items }));
  const admin = mails()[1];
  assert.match(admin.subject, /【10台以上・要連絡】【別途見積あり】/);
  assert.match(admin.text, /合計10台/);

  calls = [];
  const res = await post(body({ items, kind: 'order' }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Webからはご注文いただけません/);
  const pending = await post(body({ kind: 'order', items: [{ mount: 'wall', diameter: 150, hood: 'none', pole: true, qty: 1 }] }));
  assert.equal(pending.status, 400);
  assert.equal(mails().length, 0, 'メールは送らない');
});

test('初期価格（運賃は別途）：配送の見積は発行でき、注文は受け付けない。工場引取りなら注文できる', async () => {
  const env = { ...ENV, PRICE_STORE: undefined };
  const q = await (await post(body(), env)).json();
  assert.equal(q.success, true);
  assert.equal(q.quote.hasPending, true);
  assert.match(mails()[0].text, /別途お見積り/);
  assert.equal((await post(body({ kind: 'order' }), env)).status, 400);
  const pickup = await post(body({ kind: 'order', delivery: { prefecture: '大阪府', method: 'pickup', remote: false } }), env);
  assert.equal(pickup.status, 200);
});

test('アルミ製フードは受け付けない。以前の見積のリンクからの注文は、案内を出して止める', async () => {
  assert.equal((await post(body({ items: [{ ...body().items[0], hood: 'alu' }] }))).status, 400);
  const kv = fakeKV();
  const env = { ...ENV, QUOTE_STORE: kv };
  const q = await (await post(body(), env)).json();
  const rec = JSON.parse(kv.store.get(`quote:${q.token}`).value);
  rec.state.items[0].hood = 'alu';
  kv.store.set(`quote:${q.token}`, { value: JSON.stringify(rec), opts: {} });
  const res = await post(body({ kind: 'order', token: q.token }), env);
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /現在取り扱いのないオプション/);
});

test('再発行は版数を上げ、件名に【再発行】', async () => {
  const res = await post(body({ prevQuoteNo: 'W261201-ABCD' }));
  const data = await res.json();
  assert.equal(data.quoteNo, 'W261201-ABCD-2');
  assert.match(mails()[1].subject, /【再発行】/);
  assert.equal(nextQuoteNo('W261201-ABCD-2', todayJST(), [0, 0, 0, 0]).quoteNo, 'W261201-ABCD-3');
  assert.equal(nextQuoteNo('いたずら', todayJST(), [0, 1, 2, 3]).revised, false);
});

test('Turnstile 未設定・失敗・トークンなしは受け付けない（メールは送らない）', async () => {
  assert.equal((await post(body(), { ...ENV, TURNSTILE_SECRET_KEY: '' })).status, 500);
  assert.equal((await post(body({ turnstileToken: 'bad' }))).status, 403);
  assert.equal((await post(body({ turnstileToken: '' }))).status, 403);
  assert.equal(mails().length, 0);
});

test('入力不足・隠し入力欄・URL入りは受け付けない', async () => {
  const noRole = await post(body({ customer: { ...body().customer, jobRole: '' } }));
  assert.equal(noRole.status, 400);
  assert.match((await noRole.json()).error, /業種・職種/);
  assert.equal((await post(body({ items: [] }))).status, 400);
  assert.equal((await post(body({ website: 'http://spam' }))).status, 400);
  assert.equal((await post(body({ customer: { ...body().customer, remarks: 'https://spam.example' } }))).status, 400);
  assert.equal(mails().length, 0);
});

test('customer@ への通知が失敗したら発行失敗（自動返信の失敗だけなら発行は続ける）', async () => {
  fail.admin = true;
  const res = await post(body());
  assert.equal(res.status, 500);
  assert.equal((await res.json()).success, false);

  fail = { customer: true };
  calls = [];
  const res2 = await post(body());
  assert.equal(res2.status, 200);
  assert.equal((await res2.json()).autoReplySent, false);
  assert.match(mails()[1].text, /⚠️ 自動返信メール：送信に失敗しました/);
});

test('QUOTE_MAIL_DRY_RUN=1 ではメール・GAS・WPを送らず、送る予定の内容を返す', async () => {
  const res = await post(body(), { TURNSTILE_SECRET_KEY: 'secret', QUOTE_MAIL_DRY_RUN: '1' });
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.dryRun, true);
  assert.equal(data.outbox.filter((m) => m.subject).length, 2);
  assert.ok(calls.every((c) => c.url.includes('turnstile')), 'Turnstile 以外には通信しない');
});

test('注文では電話番号・所在地・納入先住所が必須（用途は不要）。納入先は配送先の都道府県と合っていること', async () => {
  const c = body().customer;
  const order = (customer, o = {}) => post(body({ kind: 'order', customer: { ...c, ...customer }, ...o }));
  for (const [customer, msg] of [
    [{ tel: '' }, /電話番号/],
    [{ address: '' }, /所在地/],
    [{ deliveryAddress: '' }, /納入先住所を入力/],
    [{ deliveryAddress: '〒100-0001 東京都千代田区1-1' }, /「大阪府」の住所/],
  ]) {
    const res = await order(customer);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, msg);
  }
  // 郵便番号から書いても、都道府県が合っていればよい。用途は空でもよい
  assert.equal((await order({ deliveryAddress: '〒590-0001 大阪府堺市1-1', purpose: '' })).status, 200);
  // 工場引取り＋お客様取付なら、納入先住所は不要
  assert.equal((await order({ deliveryAddress: '' }, { delivery: { prefecture: '大阪府', method: 'pickup', remote: false } })).status, 200);
  // 見積書だけなら、電話番号・住所は不要（用途は必須）
  assert.equal((await post(body({ customer: { ...c, tel: '', address: '', deliveryAddress: '' } }))).status, 200);
  assert.equal((await post(body({ customer: { ...c, purpose: '' } }))).status, 400);
});

/* ---------- 再表示リンク（QUOTE_STORE） ---------- */

function fakeKV() {
  const store = new Map();
  return {
    store,
    async get(key, type) { const v = store.get(key); return v ? (type === 'json' ? JSON.parse(v.value) : v.value) : null; },
    async put(key, value, opts = {}) { store.set(key, { value, opts }); },
  };
}

test('見積書の発行を保存し、控えメールに再表示リンク。リンクから同じ見積を表示できる（180日で自動削除）', async () => {
  const kv = fakeKV();
  const env = { ...ENV, QUOTE_STORE: kv };
  const data = await (await post(body(), env)).json();
  assert.match(data.token, /^[A-Za-z0-9_-]{22}$/);
  const saved = kv.store.get(`quote:${data.token}`);
  assert.equal(saved.opts.expirationTtl, 180 * 24 * 60 * 60);
  const [customer, admin] = mails();
  const link = `https://support-arm.com/quote/?t=${data.token}`;
  assert.ok(customer.text.includes(link), 'お客様の控えにリンク');
  assert.match(customer.text, /このメールを転送いただくと、同じ見積番号のままご注文いただけます/);
  assert.match(customer.text, /有効期間は発行から180日/);
  assert.ok(admin.text.includes(`■ 帳票の表示: ${link}`));

  const view = await onViewGet({ env, request: new Request(`https://support-arm.com/api/quote-view?t=${data.token}`) });
  assert.equal(view.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  const v = await view.json();
  assert.equal(v.quoteNo, data.quoteNo);
  assert.equal(v.quote.total, data.quote.total);
  assert.equal(v.state.customer.company, '株式会社テスト');
  assert.equal(v.order, null);
  assert.equal(v.expired, false);

  // 知らないトークン・形の違うトークンは 404
  for (const t of ['AAAAAAAAAAAAAAAAAAAAAA', '../x', '']) {
    const r = await onViewGet({ env, request: new Request(`https://support-arm.com/api/quote-view?t=${t}`) });
    assert.equal(r.status, 404);
  }
});

test('リンクから別の方（購買部）が注文：見積番号はそのまま、構成・会社名は保存した見積のもの', async () => {
  const kv = fakeKV();
  const env = { ...ENV, QUOTE_STORE: kv };
  const q = await (await post(body(), env)).json();
  calls = [];
  const buyer = {
    ...body().customer, company: '別の会社', dept: '購買部', name: '鈴木 花子', email: 'suzuki@example.co.jp', tel: '06-1111-2222',
  };
  // 構成を書き換えて送っても、保存した見積の構成で計算する
  const o = await (await post(body({ kind: 'order', token: q.token, customer: buyer, items: [{ mount: 'ceiling', diameter: 200, hood: 'none', pole: false, qty: 1 }] }), env)).json();
  assert.equal(o.success, true);
  assert.equal(o.quoteNo, q.quoteNo);
  assert.equal(o.revised, false);
  assert.equal(o.quote.total, q.quote.total);
  assert.equal(o.token, q.token);
  const [customer, admin] = mails();
  assert.deepEqual(customer.to, ['suzuki@example.co.jp'], '控えは注文した方へ');
  assert.match(customer.text, /^株式会社テスト\n購買部\n鈴木 花子 様/m, '会社名は見積のもの');
  assert.match(admin.text, /再表示リンクからの注文です。見積書の発行時のご担当: 山田 太郎（yamada@example.co.jp）/);
  // 保存した記録に注文が加わり、リンクを開くと注文書・請求書が出る
  const v = await (await onViewGet({ env, request: new Request(`https://support-arm.com/api/quote-view?t=${q.token}`) })).json();
  assert.equal(v.order.quoteNo, q.quoteNo);
  assert.equal(v.order.invoice.no, `INV-${q.quoteNo}`);
  assert.equal(v.order.customer.name, '鈴木 花子');
  assert.equal(v.quote.total, q.quote.total, '見積書は発行時のまま');
});

test('リンクからの注文：価格が改定されていたら版数を上げる。有効期限切れ・見つからないリンクは受け付けない', async () => {
  const kv = fakeKV();
  const env = { ...ENV, QUOTE_STORE: kv };
  const q = await (await post(body(), env)).json();
  const key = `quote:${q.token}`;
  const rec = JSON.parse(kv.store.get(key).value);

  // 見積のときより金額が安かった（＝その後に価格改定があった）ことにする
  kv.store.set(key, { value: JSON.stringify({ ...rec, quote: { ...rec.quote, total: rec.quote.total - 1000 } }), opts: {} });
  const o = await (await post(body({ kind: 'order', token: q.token }), env)).json();
  assert.equal(o.quoteNo, `${q.quoteNo}-2`);
  assert.equal(o.repriced, true);
  assert.match(mails().at(-1).text, /価格が改定されたため/);

  // 有効期限（30日）を過ぎた見積
  kv.store.set(key, { value: JSON.stringify({ ...rec, issued: { y: 2020, m: 1, d: 1 } }), opts: {} });
  const expired = await post(body({ kind: 'order', token: q.token }), env);
  assert.equal(expired.status, 400);
  assert.match((await expired.json()).error, /有効期限（2020年1月31日）を過ぎている/);
  const v = await (await onViewGet({ env, request: new Request(`https://support-arm.com/api/quote-view?t=${q.token}`) })).json();
  assert.equal(v.expired, true);

  const missing = await post(body({ kind: 'order', token: 'AAAAAAAAAAAAAAAAAAAAAA' }), env);
  assert.equal(missing.status, 404);
});

test('QUOTE_STORE が未設定でも発行はできる（リンクは付けない）', async () => {
  const data = await (await post(body())).json();
  assert.equal(data.success, true);
  assert.equal(data.token, null);
  assert.ok(!mails()[0].text.includes('/quote/?t='));
  assert.match(mails()[1].text, /■ 帳票の表示: （再表示リンクなし/);
});
