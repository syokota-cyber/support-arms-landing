/**
 * Cloudflare Pages Function: カートの金額計算（/api/quote-price）
 *
 * 価格表はサーバーにしか置かないので、カートに入れた構成の金額だけをここで計算して返す。
 * 個人情報は受け取らない。返すのは「いまのカート」の明細・合計と、行ごとの金額だけ
 * （価格表の全体は返さない）。
 */

import { calculateQuote, itemUnitPrice } from '../../scripts/quote/pricing.js';
import { loadPrices } from '../_lib/prices.js';
import { sanitize, isValidItem, cleanItem } from '../_lib/quote-input.js';
import { todayJST } from './quote.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ success: false, error: '送信内容を読み取れませんでした。' }, 400);
  }
  const raw = Array.isArray(body.items) ? body.items.slice(0, 20) : [];
  const state = sanitize({ ...body, items: raw }, todayJST());
  const { table: P } = await loadPrices(env);

  return json({
    success: true,
    provisional: P.provisional,
    quote: calculateQuote(state, P),
    // カートの行ごとの金額（送られてきた順。読めない行は null）
    itemAmounts: raw.map((it) => (isValidItem(it) ? itemUnitPrice(cleanItem(it), P) * cleanItem(it).qty : null)),
  });
}
