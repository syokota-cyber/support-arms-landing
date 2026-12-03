import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { onRequest } from '../functions/_middleware.js';
import { previewEnv, isPreviewHost, TURNSTILE_TEST_SECRET } from '../functions/_lib/preview.js';

const PREVIEW = 'https://feature-web-quote.support-arms-landing.pages.dev/quote/';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const basic = (pair) => `Basic ${Buffer.from(pair).toString('base64')}`;
const run = async (url, { auth, env = {}, headers = {} } = {}) => {
  let called = false;
  const res = await onRequest({
    request: new Request(url, { headers: { ...headers, ...(auth ? { Authorization: auth } : {}) } }),
    env,
    next: async () => { called = true; return new Response('ok', { headers: { 'Content-Type': 'text/html' } }); },
  });
  return { res, called };
};

test('本番のアドレスには認証をかけない', async () => {
  for (const u of ['https://support-arm.com/quote/', 'https://www.support-arm.com/', 'https://support-arms-landing.pages.dev/', 'http://localhost:8788/quote/']) {
    const { res, called } = await run(u);
    assert.equal(res.status, 200, u);
    assert.ok(called);
    assert.equal(res.headers.get('X-Robots-Tag'), null);
  }
  assert.equal(isPreviewHost('support-arms-landing.pages.dev'), false);
  assert.equal(isPreviewHost('evil-support-arms-landing.pages.dev'), false);
});

test('プレビューは ID・パスワードが合うときだけ表示し、検索エンジンには載せない', async () => {
  const env = { PREVIEW_AUTH_SHA256: sha('staff:correct-pass') };
  let r = await run(PREVIEW, { env });
  assert.equal(r.res.status, 401);
  assert.equal(r.called, false);
  assert.match(r.res.headers.get('WWW-Authenticate'), /^Basic realm=/);
  r = await run(PREVIEW, { env, auth: basic('staff:wrong') });
  assert.equal(r.res.status, 401);
  r = await run(PREVIEW, { env, auth: 'Basic ###' });
  assert.equal(r.res.status, 401);
  r = await run(PREVIEW, { env, auth: basic('staff:correct-pass') });
  assert.equal(r.res.status, 200);
  assert.equal(r.called, true);
  assert.equal(r.res.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.equal(await r.res.text(), 'ok');
  // 設定が無いときはコードの既定（本物のパスワードはコードに無いので、適当な値では通らない）
  r = await run('https://a0189328.support-arms-landing.pages.dev/', { auth: basic('iwashiro:password') });
  assert.equal(r.res.status, 401);
});

test('プレビューでは Turnstile をテスト鍵にし、メール鍵が無ければ送らない。本番は env のまま', () => {
  const prod = { TURNSTILE_SECRET_KEY: 'real', RESEND_API_KEY: 'k' };
  assert.equal(previewEnv(prod, new Request('https://support-arm.com/api/quote')), prod);
  const kv = { get() {} };
  const p = previewEnv({ QUOTE_STORE: kv }, new Request('https://x.support-arms-landing.pages.dev/api/quote'));
  assert.equal(p.TURNSTILE_SECRET_KEY, TURNSTILE_TEST_SECRET);
  assert.equal(p.QUOTE_MAIL_DRY_RUN, '1');
  assert.equal(p.QUOTE_STORE, kv, 'KV などのバインディングはそのまま');
  const set = previewEnv({ TURNSTILE_SECRET_KEY: 's', RESEND_API_KEY: 'k' }, new Request('https://x.support-arms-landing.pages.dev/api/quote'));
  assert.equal(set.TURNSTILE_SECRET_KEY, 's');
  assert.equal(set.QUOTE_MAIL_DRY_RUN, undefined, 'プレビューにメール鍵を設定すれば実際に送る');
});

test('プレビューの管理画面：ID・パスワードと合言葉（X-Admin-Token）を同時に送れる', async () => {
  const env = { PREVIEW_AUTH_SHA256: sha('staff:correct-pass') };
  const url = 'https://feature-web-quote.support-arms-landing.pages.dev/api/admin/prices';
  const r = await run(url, { env, auth: basic('staff:correct-pass'), headers: { 'X-Admin-Token': 'some-admin-token-123' } });
  assert.equal(r.res.status, 200);
  assert.ok(r.called);
});
