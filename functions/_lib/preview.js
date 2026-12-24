/**
 * 社内確認用のプレビュー環境（Cloudflare Pages のプレビュー URL）だけの設定
 *
 * プレビューの URL は https://<ブランチ名 or デプロイID>.support-arms-landing.pages.dev。
 * 本番（support-arm.com・support-arms-landing.pages.dev）はここに当たらないので、本番の動きは変わらない。
 *   - functions/_middleware.js … Basic 認証（ID・パスワード）をかける
 *   - previewEnv()             … ダッシュボードでプレビュー用の値を設定していなくても、Web見積を試せるようにする
 */

export const PREVIEW_HOST_SUFFIX = '.support-arms-landing.pages.dev';

export const isPreviewHost = (hostname) => typeof hostname === 'string' && hostname.endsWith(PREVIEW_HOST_SUFFIX);

/** Cloudflare 公式の Turnstile テスト用秘密鍵（常に合格。scripts/quote/config.js のテスト用サイトキーと対） */
export const TURNSTILE_TEST_SECRET = '1x0000000000000000000000000000000AA';

/**
 * プレビューでは、未設定の値を安全な既定値で補う。
 *   - Turnstile の秘密鍵が無ければテスト用を使う（Basic 認証の内側なので問題ない）
 *   - メール送信の鍵（RESEND_API_KEY）が無ければ、メール・スプレッドシート・ポータルへは送らない（送信予定の内容を画面に返す）
 * プレビュー用にダッシュボードで値を設定すれば、そちらが優先される。
 */
export function previewEnv(env, request) {
  if (!isPreviewHost(new URL(request.url).hostname)) return env;
  return {
    ...env,
    TURNSTILE_SECRET_KEY: env.TURNSTILE_SECRET_KEY || TURNSTILE_TEST_SECRET,
    QUOTE_MAIL_DRY_RUN: env.RESEND_API_KEY ? env.QUOTE_MAIL_DRY_RUN : '1',
  };
}
