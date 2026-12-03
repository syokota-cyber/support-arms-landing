/**
 * 発行した見積・注文の保存（Cloudflare KV）
 *
 * 控えメールの「再表示リンク」から、別のパソコン・別の方（購買部など）でも同じ帳票を表示し、
 * 同じ見積番号のまま注文書・請求書を発行できるようにするため。
 *
 * KV のバインディング名は QUOTE_STORE（Pages → Settings → Bindings で KV namespace を割り当てる）。
 * 未設定なら保存せず、リンクも付けない（見積・注文の発行はこれまでどおり動く）。
 *
 *   quote:<トークン> … { v, token, createdAt, quoteNo, issued, state, quote, terms, order }
 *     state  … 見積の内容（構成・配送・取付・時期・お客様情報・参考資料の有無）
 *     quote  … 発行時の金額（価格改定後に開いても、発行したときの見積書を表示するため）
 *     order  … 注文書・請求書を発行していれば { quoteNo, issued, customer, quote, terms, invoice }
 *
 * 個人情報を含むので、最後に保存してから RETENTION_DAYS 日で KV が自動で消す。
 * トークンは推測できない乱数（見積番号は日付＋4文字で推測できるので使わない）。
 */

export const RETENTION_DAYS = 180;
const PREFIX = 'quote:';

/** 128ビットの乱数を URL に使える文字列に（22文字） */
export function newToken(bytes = crypto.getRandomValues(new Uint8Array(16))) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const isToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{22}$/.test(t);

export async function loadRecord(env, token) {
  if (!env.QUOTE_STORE || !isToken(token)) return null;
  try {
    return await env.QUOTE_STORE.get(PREFIX + token, 'json');
  } catch (e) {
    console.error('QUOTE_STORE read error:', e);
    return null;
  }
}

/** 保存（失敗しても発行は止めない。保存できたら true） */
export async function saveRecord(env, record) {
  if (!env.QUOTE_STORE) return false;
  try {
    await env.QUOTE_STORE.put(PREFIX + record.token, JSON.stringify(record), {
      expirationTtl: RETENTION_DAYS * 24 * 60 * 60,
    });
    return true;
  } catch (e) {
    console.error('QUOTE_STORE write error:', e);
    return false;
  }
}

/** 再表示リンク（プレビュー環境でも本番でも、届いたリクエストと同じサイトを指す） */
export const viewUrl = (origin, token) => `${origin}/quote/?t=${token}`;
