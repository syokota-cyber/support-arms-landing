/**
 * Web見積の公開設定（秘密の値は置かないこと。秘密鍵は Cloudflare の環境変数へ）
 */

/**
 * Cloudflare Turnstile のサイトキー（公開してよい値）。
 * 今は Cloudflare 公式のテスト用キー（常に合格）。本番公開前に、Cloudflare ダッシュボード →
 * Turnstile でウィジェットを作成して発行されたサイトキーに差し替える。
 * 対になる秘密鍵は環境変数 TURNSTILE_SECRET_KEY に設定する。
 * （本番の秘密鍵はテスト用キーのトークンを不合格にするので、差し替え忘れても素通りはしない）
 */
export const TURNSTILE_SITE_KEY = '1x00000000000000000000AA';
