/**
 * Cloudflare Pages Function: 価格表の管理（/api/admin/prices）
 *
 *   GET                     … いまの価格表・保存元・履歴の一覧
 *   GET ?version=<版番号>    … 指定した版の価格表（「この版に戻す」の確認用）
 *   PUT  { table, note }    … 価格表を検証して保存し、本番に即反映
 *
 * すべて Authorization: Bearer <ADMIN_TOKEN> が必要（functions/_lib/admin-auth.js）。
 */

import { requireAdmin, adminJson as json } from '../../_lib/admin-auth.js';
import { loadPrices, savePrices, listHistory, loadVersion } from '../../_lib/prices.js';
import { validatePriceTable, PRICE_ROWS, getAt } from '../../../scripts/quote/price-table.js';

/** 価格表から、定義にある項目だけを取り出して作り直す（余計なキーを保存しない） */
function pick(table) {
  const out = {};
  for (const row of PRICE_ROWS) {
    let o = out;
    for (const k of row.path.slice(0, -1)) o = o[k] ??= {};
    o[row.path.at(-1)] = getAt(table, row.path) ?? null;
  }
  return out;
}

export async function onRequestGet({ request, env }) {
  const denied = requireAdmin(request, env);
  if (denied) return denied;

  const version = new URL(request.url).searchParams.get('version');
  if (version) {
    const saved = await loadVersion(env, version);
    return saved ? json({ success: true, ...saved }, 200) : json({ success: false, error: 'その版は見つかりません。' }, 404);
  }
  const current = await loadPrices(env);
  return json({
    success: true,
    table: current.table,
    meta: current.meta,
    source: current.source, // 'kv'＝管理画面で登録した価格表 / 'default'＝初期値
    storage: !!env.PRICE_STORE,
    history: await listHistory(env),
  }, 200);
}

export async function onRequestPut({ request, env }) {
  const denied = requireAdmin(request, env);
  if (denied) return denied;
  if (!env.PRICE_STORE) {
    return json({ success: false, error: '保存先（KV：PRICE_STORE）がサーバーに設定されていません。' }, 503);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ success: false, error: '送信内容を読み取れませんでした。' }, 400);
  }
  const table = pick(body.table || {});
  const errors = validatePriceTable(table);
  if (errors.length) return json({ success: false, error: '価格表に直すところがあります。', errors }, 400);

  const meta = await savePrices(env, table, typeof body.note === 'string' ? body.note.trim() : '');
  console.log('価格表を更新しました:', meta.version, meta.note);
  return json({ success: true, meta }, 200);
}
