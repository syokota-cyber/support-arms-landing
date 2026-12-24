// 価格表の項目（scripts/quote/price-table.js）とエリア区分を JSON に書き出す（gen-forms.py が読む）
//   node tools/quote-forms/dump-rows.mjs <出力フォルダ>
import { writeFileSync } from 'node:fs';
import { PRICE_ROWS, FILL_HINTS, ZONE_PREFS } from '../../scripts/quote/price-table.js';
import { ZONES } from '../../scripts/quote/master.js';

const out = process.argv[2] || '.';
const rows = PRICE_ROWS.filter((r) => !r.adminOnly)
  .map((r) => ({ code: r.code, group: r.group, label: r.label, desc: r.desc || '', kind: r.kind, hint: FILL_HINTS[r.kind] }));
const areas = Object.entries(ZONES).map(([z, { label }]) => [label, ZONE_PREFS[z].join('、')]);
writeFileSync(`${out}/price-rows.json`, JSON.stringify(rows, null, 1));
writeFileSync(`${out}/areas.json`, JSON.stringify(areas));
console.log(`${rows.length} rows, ${areas.length} areas → ${out}`);
