/**
 * 管理用APIの認証（X-Admin-Token: <ADMIN_TOKEN>。Authorization: Bearer <ADMIN_TOKEN> も受け付ける）
 *
 * 管理画面は X-Admin-Token で送る。プレビュー環境では Authorization 欄を Basic 認証（ID・パスワード）が
 * 使っているため、合言葉まで Authorization で送ると Basic 認証が上書きされて入口で弾かれてしまう。
 *
 * ADMIN_TOKEN は Cloudflare Pages の環境変数（暗号化）に、推測できない長い文字列で設定する。
 * 未設定のときは管理APIを一切受け付けない（設定漏れで誰でも書き換えられる状態にしない）。
 * さらに守りを固めるなら Cloudflare Access で /quote/admin/* と /api/admin/* を社内メールに限定する。
 */

const enc = new TextEncoder();

/** 文字列を一定時間で比べる（一致するまでの時間差から推測されないように） */
function safeEqual(a, b) {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const json = (body, status) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

/** 認証に通らなければエラーの Response を、通れば null を返す */
export function requireAdmin(request, env) {
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 16) {
    console.error('ADMIN_TOKEN is not set (or too short)');
    return json({ success: false, error: '管理用の合言葉（ADMIN_TOKEN）がサーバーに設定されていません。' }, 503);
  }
  const header = request.headers.get('Authorization') || '';
  const token = request.headers.get('X-Admin-Token') || (header.startsWith('Bearer ') ? header.slice(7) : '');
  if (!token || !safeEqual(token, env.ADMIN_TOKEN)) {
    return json({ success: false, error: '合言葉が違います。' }, 401);
  }
  return null;
}

export { json as adminJson };
