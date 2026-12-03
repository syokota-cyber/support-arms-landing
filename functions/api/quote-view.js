/**
 * Cloudflare Pages Function: 再表示リンク（/quote/?t=<トークン>）の内容（/api/quote-view?t=<トークン>）
 *
 * 控えメールのリンクを開いたときに、保存した見積・注文を返す（functions/_lib/quote-store.js）。
 * リンクを知っている方に帳票（会社名・ご担当者名などを含む）を見せる仕組みなので、
 * トークンは推測できない乱数にしてあり、検索エンジンにも載せない。
 */

import { loadRecord } from '../_lib/quote-store.js';
import { quoteExpiry, dateBefore } from '../../scripts/quote/pricing.js';
import { todayJST } from './quote.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  },
});

export async function onRequestGet({ request, env }) {
  const token = new URL(request.url).searchParams.get('t') || '';
  const rec = await loadRecord(env, token);
  if (!rec) {
    return json({ success: false, error: 'お見積りが見つかりませんでした。リンクの有効期間（発行から180日）が過ぎたか、URLが正しくない可能性があります。' }, 404);
  }
  const expiry = quoteExpiry(rec.issued);
  return json({
    success: true,
    token: rec.token,
    quoteNo: rec.quoteNo,
    issued: rec.issued,
    state: rec.state,
    quote: rec.quote,
    terms: rec.terms,
    order: rec.order || null,
    expiry,
    expired: dateBefore(expiry, todayJST()),
  });
}
