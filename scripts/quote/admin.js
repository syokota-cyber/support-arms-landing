/**
 * 価格表の管理画面（/quote/admin/）
 * 合言葉で /api/admin/prices を呼び、CSV のダウンロード・アップロード・直接編集・本番反映・履歴の読み込みを行う。
 */

import {
  PRICE_ROWS, HINTS, getAt, formatValue, parseValue, tableToCsv, parseCsv, rowsToTable, validatePriceTable,
  diffTables, templateSheets, fillSheets, parseRate, applyRate,
} from './price-table.js';
import { writeXlsx, readXlsx } from './xlsx.js';

const TOKEN_KEY = 'sa-price-admin-token';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

/* ---------- プレビュー環境の表示 ----------
 * 社内確認用のプレビュー（*.support-arms-landing.pages.dev）で開いたときは、画面の「本番」を
 * 「このプレビュー環境」と言い換える。プレビューで反映しても公開サイトの価格は変わらないため。 */
const PREVIEW = location.hostname.endsWith('.support-arms-landing.pages.dev');
const envText = (s) => (PREVIEW ? s.replace(/本番の値/g, 'プレビューの値').replace(/本番/g, 'このプレビュー環境') : s);

function relabelForPreview() {
  if (!PREVIEW) return;
  const fix = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeValue.includes('本番')) n.nodeValue = envText(n.nodeValue);
    }
  };
  fix(document.body);
  // 後から描き直される部分（状態・変更点・お知らせなど）も言い換える
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'characterData') { if (m.target.nodeValue.includes('本番')) m.target.nodeValue = envText(m.target.nodeValue); }
      else m.addedNodes.forEach((n) => (n.nodeType === Node.TEXT_NODE ? fix(n.parentNode || n) : n.nodeType === Node.ELEMENT_NODE && fix(n)));
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
  document.title = `【プレビュー】${document.title}`;
  $('previewBanner').hidden = false;
}
relabelForPreview();

let token = sessionStorage.getItem(TOKEN_KEY) || '';
let current = null;   // 本番の価格表（サーバーから取得）
let draft = null;     // 編集中の価格表
let info = null;      // GET の結果（保存元・履歴など）

/* ---------- 通信 ---------- */

async function api(method, { query = '', body } = {}) {
  const res = await fetch(`/api/admin/prices${query}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

/* ---------- 表示 ---------- */

const clone = (o) => JSON.parse(JSON.stringify(o));

const fmtTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const showValue = (row, v) => {
  const s = formatValue(row, v);
  if (row.kind === 'flag') return s === '1' ? '1（仮価格として表示）' : '0（正式価格）';
  if (row.kind === 'yen' || row.kind === 'yenOrBlank') return s === '' ? '別途お見積り' : `¥${Number(s).toLocaleString('ja-JP')}`;
  if (row.kind === 'days' && s !== '') return `${s}日後`;
  return s === '' ? '（空欄）' : s;
};

function renderStatus() {
  const meta = info.meta;
  $('statusBox').innerHTML = `
    <div><span>本番で使っている価格表</span><strong>${info.source === 'kv' ? '管理画面で登録した価格表' : '初期値（まだ登録されていません）'}</strong></div>
    <div><span>表示</span><strong class="${current.provisional ? 'is-warn' : 'is-ok'}">${current.provisional ? '仮価格（画面に「テスト版」、見積書に透かし）' : '正式価格'}</strong></div>
    ${meta ? `<div><span>最終更新</span><strong>${esc(fmtTime(meta.savedAt))}${meta.note ? `　${esc(meta.note)}` : ''}</strong></div>` : ''}
    <div class="a-status__links"><a href="/quote/" target="_blank" rel="noopener">Web見積を開く</a></div>`;
  $('storageWarn').hidden = info.storage;
  // 仮価格の表示がオンのあいだは、正式な価格がまだ入っていないものとして案内する
  $('dummyNotice').hidden = !current.provisional;
}

function renderTable() {
  let group = '';
  // 「仮価格の表示」は表ではなく、反映欄の「正式価格として公開する」で切り替える
  $('priceTable').querySelector('tbody').innerHTML = PRICE_ROWS.filter((row) => !row.adminOnly).map((row) => {
    const first = row.group !== group;
    group = row.group;
    const now = getAt(current, row.path);
    const next = getAt(draft, row.path);
    const changed = formatValue(row, now) !== formatValue(row, next);
    return `
      <tr class="${changed ? 'is-changed' : ''} ${first ? 'is-first' : ''}" data-code="${row.code}">
        <th>${first ? esc(row.group) : ''}</th>
        <td>${esc(row.label)}</td>
        <td class="r a-now">${esc(showValue(row, now))}</td>
        <td class="r"><input class="q-input a-input" data-code="${row.code}" value="${esc(formatValue(row, next))}" inputmode="${row.kind.startsWith('yen') || ['flag', 'days', 'accountNo'].includes(row.kind) ? 'numeric' : 'text'}" aria-label="${esc(row.label)} の新しい値"></td>
        <td class="a-hint">${esc(HINTS[row.kind])}</td>
      </tr>`;
  }).join('');
}

function renderDiff() {
  $('publishInput').checked = !draft.provisional;
  const errors = validatePriceTable(draft);
  const diff = diffTables(current, draft);
  $('diffBox').innerHTML = diff.length
    ? `<p class="a-diff__head">変更する項目（${diff.length}件）</p><ul>${diff.map((d) => `
        <li><span>${esc(d.row.group)}：${esc(d.row.label)}</span><b>${esc(showValue(d.row, getAt(current, d.row.path)))}</b> → <b class="a-after">${esc(showValue(d.row, getAt(draft, d.row.path)))}</b></li>`).join('')}</ul>`
    : '<p class="a-diff__none">本番の価格表から変わっている項目はありません。</p>';
  $('applyErrors').innerHTML = errors.map((e) => `<li>${esc(e.label)}：${esc(e.message)}</li>`).join('');
  $('applyBtn').disabled = !diff.length || errors.length > 0 || !info.storage;
}

function renderHistory() {
  $('historyList').innerHTML = info.history.length
    ? info.history.map((h) => `
      <li>
        <div><strong>${esc(fmtTime(h.savedAt))}</strong><span>${esc(h.note || '（メモなし）')}</span></div>
        <div class="a-history__actions">
          <button type="button" class="q-link" data-load="${esc(h.version)}">この版を読み込む</button>
          <button type="button" class="q-link" data-csv="${esc(h.version)}">Excelでダウンロード</button>
        </div>
      </li>`).join('')
    : '<li class="a-history__empty">まだ保存した版はありません。</li>';
}

function renderAll() {
  renderStatus();
  renderTable();
  renderDiff();
  renderHistory();
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, 4000);
}

/* ---------- 読み込み ---------- */

async function load() {
  const { status, data } = await api('GET');
  if (status !== 200) {
    $('loginError').textContent = data.error || '読み込みに失敗しました。';
    sessionStorage.removeItem(TOKEN_KEY);
    $('loginView').hidden = false;
    $('adminView').hidden = true;
    $('logoutBtn').hidden = true;
    return;
  }
  info = data;
  current = data.table;
  draft = clone(current);
  $('loginView').hidden = true;
  $('adminView').hidden = false;
  $('logoutBtn').hidden = false;
  renderAll();
}

/* ---------- CSV ---------- */

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function downloadCsv(table, name) {
  // Excel で文字化けしないよう BOM を付ける
  saveBlob(new Blob(['\uFEFF', tableToCsv(table)], { type: 'text/csv;charset=utf-8' }), name);
}

function downloadXlsx(table, name, sourceLabel) {
  const exportedAt = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  const bytes = writeXlsx(templateSheets(table, { exportedAt, sourceLabel }));
  saveBlob(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name);
}

const sourceLabel = () => envText(info.source === 'kv'
  ? `本番の価格表（${fmtTime(info.meta?.savedAt)}${info.meta?.note ? `・${info.meta.note}` : ''}）`
  : '本番の価格表（初期値）');

const today = () => new Date().toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '');

/** Excel の「CSV UTF-8」も、従来の CSV（Shift_JIS）も読めるようにする */
async function readCsvFile(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('shift_jis').decode(buf);
  }
}

/** アップロードされたファイルを表（行×列）にする。.xlsx は「価格表」シート（なければ見出しのあるシート） */
async function fileToRows(file) {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const isZip = head[0] === 0x50 && head[1] === 0x4b; // "PK"＝.xlsx
  if (!isZip) return parseCsv(await readCsvFile(file));
  const sheets = await readXlsx(new Uint8Array(await file.arrayBuffer()));
  const sheet = sheets.find((s) => s.name === '価格表')
    || sheets.find((s) => s.rows.some((r) => r.some((c) => String(c).trim() === 'コード')))
    || sheets[0];
  return sheet ? sheet.rows : [];
}

async function handleFile(file) {
  $('csvErrors').innerHTML = '';
  $('csvOk').textContent = '';
  if (!file) return;
  let rows;
  try {
    rows = await fileToRows(file);
  } catch (e) {
    $('csvErrors').innerHTML = `<li class="a-errors__head">「${esc(file.name)}」を開けませんでした（${esc(e.message)}）。Excel で .xlsx か CSV として保存し直してください。</li>`;
    return;
  }
  const { table, errors } = rowsToTable(rows, current);
  if (errors.length) {
    $('csvErrors').innerHTML = `<li class="a-errors__head">「${esc(file.name)}」を読み込めませんでした。次の箇所を直して、もう一度アップロードしてください。</li>`
      + errors.map((e) => `<li>${esc(e.label)}：${esc(e.message)}</li>`).join('');
    return;
  }
  draft = table;
  renderTable();
  renderDiff();
  const n = diffTables(current, draft).length;
  $('csvOk').textContent = `「${file.name}」を読み込みました。本番から変わる項目は${n}件です。下の表と変更点を確認してください。`;
  $('h-table').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------- イベント ---------- */

$('loginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  token = $('tokenInput').value.trim();
  sessionStorage.setItem(TOKEN_KEY, token);
  $('loginError').textContent = '';
  load();
});

$('logoutBtn').addEventListener('click', () => {
  sessionStorage.removeItem(TOKEN_KEY);
  location.reload();
});

$('downloadBtn').addEventListener('click', () => downloadCsv(current, `サポートアーム価格表_${today()}.csv`));
$('downloadXlsxBtn').addEventListener('click', () => downloadXlsx(current, `サポートアーム価格表_改定用_${today()}.xlsx`, sourceLabel()));
$('downloadFillBtn').addEventListener('click', () => {
  const exportedAt = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  saveBlob(new Blob([writeXlsx(fillSheets({ exportedAt }))], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `サポートアーム価格_記入用シート_${today()}.xlsx`);
});
$('publishInput').addEventListener('change', (e) => {
  draft.provisional = !e.target.checked;
  renderDiff();
});

// 一括改定：選んだ区分の金額に改定率を当てる（本番の値を元に計算）
const BULK_GROUPS = [...new Set(PRICE_ROWS.filter((r) => r.kind === 'yen' || r.kind === 'yenOrBlank').map((r) => r.group))];
$('bulkGroups').innerHTML = BULK_GROUPS.map((g) => `
  <label class="q-check"><input type="checkbox" value="${esc(g)}" ${g === '本体' || g === 'フード' ? 'checked' : ''}><span>${esc(g)}</span></label>`).join('');
$('bulkApplyBtn').addEventListener('click', () => {
  const rate = parseRate($('bulkRate').value);
  if (rate.error || rate.value === null) {
    toast(rate.error || '改定率を入れてください（例：3）');
    return;
  }
  const groups = new Set([...$('bulkGroups').querySelectorAll('input:checked')].map((i) => i.value));
  const unit = Number($('bulkRound').value);
  let n = 0;
  for (const row of PRICE_ROWS) {
    if (!groups.has(row.group) || !(row.kind === 'yen' || row.kind === 'yenOrBlank')) continue;
    const now = getAt(current, row.path);
    if (now === null || now === undefined) continue;
    let o = draft;
    for (const k of row.path.slice(0, -1)) o = o[k] ??= {};
    o[row.path.at(-1)] = applyRate(now, rate.value, unit);
    n++;
  }
  renderTable();
  renderDiff();
  toast(`${[...groups].join('・')}の${n}項目に ${(rate.value * 100).toFixed(1).replace(/\.0$/, '')}% を当てました。変更点を確認してください。`);
});

$('fileInput').addEventListener('change', (e) => {
  handleFile(e.target.files[0]);
  e.target.value = '';
});
const drop = $('dropZone');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('is-over');
  handleFile(e.dataTransfer.files[0]);
});

// 表で直接編集：正しい値ならすぐ反映、誤りは入力欄に印を付ける
$('priceTable').addEventListener('input', (e) => {
  const code = e.target.dataset.code;
  if (!code) return;
  const row = PRICE_ROWS.find((r) => r.code === code);
  const { value, error } = parseValue(row, e.target.value);
  e.target.classList.toggle('is-invalid', !!error);
  e.target.title = error || '';
  if (error) {
    $('applyBtn').disabled = true;
    return;
  }
  let o = draft;
  for (const k of row.path.slice(0, -1)) o = o[k] ??= {};
  o[row.path.at(-1)] = value;
  const tr = e.target.closest('tr');
  tr.classList.toggle('is-changed', formatValue(row, getAt(current, row.path)) !== formatValue(row, value));
  renderDiff();
});

$('resetBtn').addEventListener('click', () => {
  draft = clone(current);
  $('csvOk').textContent = '';
  $('csvErrors').innerHTML = '';
  renderTable();
  renderDiff();
});

$('applyBtn').addEventListener('click', () => {
  const n = diffTables(current, draft).length;
  $('confirmSummary').textContent = `変更する項目：${n}件${draft.provisional ? '（仮価格のまま）' : '（正式価格として表示）'}`;
  $('confirmDialog').showModal();
});

$('confirmDialog').addEventListener('click', async (e) => {
  const answer = e.target.closest('[data-confirm]')?.dataset.confirm;
  if (!answer) return;
  $('confirmDialog').close();
  if (answer !== 'yes') return;
  $('applyBtn').disabled = true;
  const { status, data } = await api('PUT', { body: { table: draft, note: $('noteInput').value } });
  if (status !== 200) {
    $('applyErrors').innerHTML = `<li>${esc(data.error || '反映に失敗しました。')}</li>`
      + (data.errors || []).map((er) => `<li>${esc(er.label)}：${esc(er.message)}</li>`).join('');
    $('applyBtn').disabled = false;
    return;
  }
  $('noteInput').value = '';
  $('csvOk').textContent = '';
  await load();
  toast('本番に反映しました。Web見積にすぐ使われます。');
});

$('historyList').addEventListener('click', async (e) => {
  const version = e.target.dataset.load || e.target.dataset.csv;
  if (!version) return;
  const { status, data } = await api('GET', { query: `?version=${encodeURIComponent(version)}` });
  if (status !== 200) {
    toast(data.error || '読み込めませんでした。');
    return;
  }
  if (e.target.dataset.csv) {
    downloadXlsx(data.table, `サポートアーム価格表_${version}.xlsx`, `${fmtTime(data.meta.savedAt)} の版${data.meta.note ? `（${data.meta.note}）` : ''}`);
    return;
  }
  draft = clone(data.table);
  renderTable();
  renderDiff();
  $('noteInput').value = `${fmtTime(data.meta.savedAt)} の版に戻す`;
  $('h-table').scrollIntoView({ behavior: 'smooth', block: 'start' });
  toast('表に読み込みました。変更点を確認して「本番に反映する」を押してください。');
});

if (token) load();
