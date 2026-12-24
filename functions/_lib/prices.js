/**
 * 価格表の読み書き（Cloudflare KV）
 *
 * KV のバインディング名は PRICE_STORE（Pages → Settings → Bindings で KV namespace を割り当てる）。
 *   prices:current            … いま使っている価格表 { table, meta }
 *   prices:history:<版番号>   … 保存した版ごとの控え（メタデータに保存日時・メモ）。新しい順に最大 HISTORY_LIMIT 件
 * KV が未設定、または一度も保存していないときは default-prices.js を使う。
 */

import { DEFAULT_PRICES } from './default-prices.js';
import { validatePriceTable, fillMissing } from '../../scripts/quote/price-table.js';

const CURRENT_KEY = 'prices:current';
const HISTORY_PREFIX = 'prices:history:';
export const HISTORY_LIMIT = 30;

/** 版番号：保存日時（日本時間）＋乱数。文字列の並びがそのまま時系列になる */
const newVersion = (now = Date.now()) => {
  const d = new Date(now + 9 * 60 * 60 * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
};

/** いま使う価格表。壊れた値が入っていても見積が止まらないよう、検証に通らなければ初期値に戻す */
export async function loadPrices(env) {
  if (!env.PRICE_STORE) return { table: DEFAULT_PRICES, meta: null, source: 'default' };
  try {
    const saved = await env.PRICE_STORE.get(CURRENT_KEY, 'json');
    // あとから増やした項目（振込先など）が無い、以前に保存した価格表は初期値で補う
    const table = fillMissing(saved?.table, DEFAULT_PRICES);
    if (table && validatePriceTable(table).length === 0) {
      return { table, meta: saved.meta, source: 'kv' };
    }
    if (saved) console.error('prices:current が不正なため初期値を使います');
  } catch (e) {
    console.error('KV read error:', e);
  }
  return { table: DEFAULT_PRICES, meta: null, source: 'default' };
}

/** 価格表を保存して本番に反映する（呼び出し側で検証済みのもの） */
export async function savePrices(env, table, note = '') {
  const meta = { version: newVersion(), savedAt: new Date().toISOString(), note: String(note).slice(0, 200) };
  await env.PRICE_STORE.put(`${HISTORY_PREFIX}${meta.version}`, JSON.stringify({ table, meta }), { metadata: meta });
  await env.PRICE_STORE.put(CURRENT_KEY, JSON.stringify({ table, meta }));
  // 古い控えを間引く
  const history = await listHistory(env);
  for (const old of history.slice(HISTORY_LIMIT)) {
    await env.PRICE_STORE.delete(`${HISTORY_PREFIX}${old.version}`);
  }
  return meta;
}

/** 保存した版の一覧（新しい順） */
export async function listHistory(env) {
  if (!env.PRICE_STORE) return [];
  const keys = [];
  let cursor;
  do {
    const res = await env.PRICE_STORE.list({ prefix: HISTORY_PREFIX, cursor });
    keys.push(...res.keys);
    cursor = res.list_complete ? undefined : res.cursor;
  } while (cursor);
  return keys
    .map((k) => k.metadata || { version: k.name.slice(HISTORY_PREFIX.length) })
    .sort((a, b) => (a.version < b.version ? 1 : -1));
}

export async function loadVersion(env, version) {
  if (!env.PRICE_STORE || !/^[\w-]{1,40}$/.test(version)) return null;
  const saved = await env.PRICE_STORE.get(`${HISTORY_PREFIX}${version}`, 'json');
  return saved && { ...saved, table: fillMissing(saved.table, DEFAULT_PRICES) };
}
