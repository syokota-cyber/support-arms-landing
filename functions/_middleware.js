/**
 * Cloudflare Pages Functions のミドルウェア（すべてのリクエストの前に動く）
 *
 * 社内確認用のプレビュー環境（*.support-arms-landing.pages.dev）にだけ Basic 認証をかける。
 * 本番（support-arm.com など）は何もせずそのまま通す。
 *
 * パスワードはコードに置かない（このリポジトリは公開）。「ID:パスワード」の SHA-256 だけを置き、
 * 推測できない長さのパスワードにしてある。変えるときは、Cloudflare → Pages → 設定 → 変数（プレビュー）に
 * PREVIEW_AUTH_SHA256（新しい「ID:パスワード」の SHA-256、16進数）を設定すればコードの変更は要らない。
 *   echo -n 'ID:パスワード' | shasum -a 256
 */

import { isPreviewHost } from './_lib/preview.js';

const DEFAULT_AUTH_SHA256 = 'cb848ebcce52241e7be49057217884e4452c8639cb8fa28d48fa9f3a16871036';

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function credentialHash(header) {
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header || '');
  if (!m) return '';
  try {
    const pair = new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
    return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pair)));
  } catch {
    return '';
  }
}

/** 長さの同じ16進数どうしを、一致した位置で時間が変わらないように比べる */
function sameHex(a, b) {
  if (a.length !== b.length || !a.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const unauthorized = () => new Response('社内確認用のページです。IDとパスワードを入力してください。', {
  status: 401,
  headers: {
    'WWW-Authenticate': 'Basic realm="Iwashiro preview", charset="UTF-8"',
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  },
});

export async function onRequest({ request, env, next }) {
  if (!isPreviewHost(new URL(request.url).hostname)) return next();

  const expected = String(env.PREVIEW_AUTH_SHA256 || DEFAULT_AUTH_SHA256).trim().toLowerCase();
  if (!sameHex(await credentialHash(request.headers.get('Authorization')), expected)) return unauthorized();

  const res = await next();
  const out = new Response(res.body, res);
  out.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return out;
}
