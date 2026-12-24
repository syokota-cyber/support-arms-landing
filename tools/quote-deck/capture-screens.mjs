// 社内説明資料（スライド）用の画面キャプチャ。
// 先にローカルで wrangler pages dev を 8788 番で起動しておく（KV: QUOTE_STORE, PRICE_STORE）。
// 使い方: node --experimental-websocket tools/quote-deck/capture-screens.mjs <出力フォルダ> <Chromium の実行ファイル> <記入済みの記入フォーム.xlsx>
// 管理画面の合言葉は .dev.vars の ADMIN_TOKEN を実行時に読む（このファイルには書かない）。
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const outDir = process.argv[2];
const CHROME = process.argv[3];
const XLSX = process.argv[4];
const BASE = 'http://localhost:8788';
const ADMIN = readFileSync(fileURLToPath(new URL('../../.dev.vars', import.meta.url)), 'utf8').match(/^ADMIN_TOKEN=(.*)$/m)[1].trim().replace(/^"|"$/g, '');
mkdirSync(outDir, { recursive: true });
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(CHROME, [`--remote-debugging-port=${port}`, `--user-data-dir=${outDir}/../prof-cap-${Date.now()}`, '--use-mock-keychain', '--password-store=basic', '--lang=ja-JP', 'about:blank'], { stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let ver; for (let i = 0; i < 50; i++) { try { ver = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); break; } catch { await wait(200); } }
const ws = new WebSocket(ver.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map(); const logs = [];
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') logs.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') logs.push('err ' + m.params.args.map((a) => a.value ?? a.description).join(' ')); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) logs.push('EVAL ' + r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
let W = 1280, H = 900;
const viewport = async (w, h) => { W = w; H = h; await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: false }); };
await viewport(1280, 900);

// 注釈（番号つきの枠）を付ける。dialog の中なら dialog に付ける（最前面に出るため）
const MARK = `
window.__mark = (sel, n) => {
  const el = typeof sel === 'string' ? document.querySelector(sel) : sel; if (!el) return false;
  if (!document.getElementById('zzcss')) { const s = document.createElement('style'); s.id = 'zzcss'; s.textContent = '.zz-mark{outline:4px solid #E8590C!important;outline-offset:5px;border-radius:8px}.zz-badge{position:absolute;z-index:2147483647;width:46px;height:46px;border-radius:50%;background:#E8590C;color:#fff;font:700 26px/46px "Noto Sans JP",sans-serif;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.35);pointer-events:none}'; document.head.appendChild(s); }
  el.classList.add('zz-mark');
  const host = el.closest('dialog') || document.body; const r = el.getBoundingClientRect();
  let top, left;
  if (host.tagName === 'DIALOG') { const d = host.getBoundingClientRect(); top = r.top - d.top + host.scrollTop; left = r.left - d.left + host.scrollLeft; if (getComputedStyle(host).position === 'static') host.style.position = 'fixed'; }
  else { top = r.top + scrollY; left = r.left + scrollX; }
  const b = document.createElement('div'); b.className = 'zz-badge'; b.textContent = n;
  b.style.top = (top - 28) + 'px'; b.style.left = (left - 28) + 'px'; host.appendChild(b); return true;
};
window.__clear = () => { document.querySelectorAll('.zz-badge').forEach((b) => b.remove()); document.querySelectorAll('.zz-mark').forEach((e) => e.classList.remove('zz-mark')); };
window.__rect = (sel, pad = 0) => { const el = typeof sel === 'string' ? document.querySelector(sel) : sel; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.left + scrollX - pad), y: Math.max(0, r.top + scrollY - pad), width: r.width + pad * 2, height: r.height + pad * 2 }; };
true`;
const mark = (sel, n) => ev(`window.__mark(${JSON.stringify(sel)}, ${JSON.stringify(String(n))})`);
const clear = () => ev(`window.__clear()`);
const shotClip = async (name, clip) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...clip, scale: 1 } });
  if (!r.result) { logs.push('shot fail ' + name + JSON.stringify(r.error)); return; }
  writeFileSync(`${outDir}/${name}.png`, Buffer.from(r.result.data, 'base64'));
};
const shotEl = async (name, sel, pad = 16) => { await ev(MARK); const c = await ev(`window.__rect(${JSON.stringify(sel)}, ${pad})`); await shotClip(name, c); return c; };
const shotView = async (name, h = H) => { const y = await ev('scrollY'); await shotClip(name, { x: 0, y, width: W, height: h }); };
const setVal = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const waitTurnstile = async () => { for (let i = 0; i < 40; i++) { await wait(500); if (await ev(`!!(window.turnstile && turnstile.getResponse())`)) return true; } return false; };
const waitDoc = async () => { for (let i = 0; i < 40; i++) { await wait(400); if (await ev(`!documentView.hidden`)) return true; } return false; };
const mails = () => ev(`[...document.querySelectorAll('#dryRunBox details')].map((d) => ({ head: d.querySelector('summary').textContent, text: d.querySelector('pre').textContent }))`);

/* ---------- お客様の画面 ---------- */
const customer = { company: '株式会社サンプル製作所', dept: '生産技術部', name: '山田 太郎', email: 'yamada@example.com', tel: '', jobRole: '工場管理者・責任者', purpose: '社内稟議用', remarks: '' };
const st = {
  items: [{ id: 'a', mount: 'wall', diameter: 150, hood: 'sus', pole: false, qty: 2 }, { id: 'b', mount: 'ceiling', diameter: 200, hood: 'none', pole: false, qty: 1 }],
  delivery: { prefecture: '大阪府', method: 'ship', remote: false }, install: { mode: 'request', highWork: false }, timing: { kind: 'asap', period: '' }, customer: {}, attachRef: true,
};
await send('Page.navigate', { url: `${BASE}/quote/` }); await wait(1500);
await ev(`localStorage.clear(); localStorage.setItem('sa-web-quote-v1', ${JSON.stringify(JSON.stringify(st))}); true`);
await send('Page.reload'); await wait(3000);
await ev(MARK);
// 1) 製品を選ぶ
await mark('#mountOptions', 1); await mark('#diameterOptions', 2); await mark('#hoodOptions', 3); await mark('#qtyInput', 4); await mark('#addToCartBtn', 5);
await shotEl('c1-product', '#step-product', 20);
await clear();
// 2) 納入先・取付・時期
await mark('#prefectureInput', 1); await mark('#step-install .q-choices', 2); await mark('#step-timing .q-step__title', 3);
const r2a = await ev(`window.__rect('#step-delivery', 20)`); const r2b = await ev(`window.__rect('#step-timing', 20)`);
await shotClip('c2-delivery', { x: r2a.x, y: r2a.y, width: Math.max(r2a.width, r2b.width), height: r2b.y + r2b.height - r2a.y });
await clear();
// 3) 金額とボタン
await mark('#sumTotal', 1); await mark('#issueBtn', 2); await mark('#orderBtn', 3);
await shotEl('c3-summary', '#summary', 20);
await clear();
// ページ全体（参考）
await shotView('c0-top');

// 4) 見積書を発行する → 入力
await viewport(1280, 1400);
await ev(`issueBtn.click(); true`); await wait(800);
await setVal('#company', customer.company); await setVal('#dept', customer.dept); await setVal('#name', customer.name); await setVal('#email', customer.email);
await ev(`(() => { const r = [...document.querySelectorAll('#jobRoleOptions input')].find((i) => i.value === '工場管理者・責任者'); if (r) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); } const p = [...document.querySelectorAll('#purposeOptions input')].find((i) => i.value === '社内稟議用'); if (p) { p.checked = true; p.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
await waitTurnstile();
await ev(MARK); await mark('#company', 1); await mark('#email', 2); await mark('#issueSubmitBtn', 3);
await shotEl('c4-issue-dialog', '#issueDialog', 0);
await clear();
await ev(`issueSubmitBtn.click(); true`); await waitDoc(); await wait(800);
await viewport(1280, 900);
await ev(`scrollTo(0,0); true`); await wait(300);
const quoteMails = await mails();
await ev(`dryRunBox.hidden = true; true`);
await ev(MARK); await mark('#printBtn', 1); await mark('#docOrderBtn', 2);
await shotView('c5-quote-view', 900);
await clear();
await shotEl('c5-quote-doc', '#quoteDoc', 0);
const quoteNo = await ev(`JSON.parse(localStorage.getItem('sa-web-quote-issued-v2')).result.quoteNo`);
const token = await ev(`JSON.parse(localStorage.getItem('sa-web-quote-issued-v2')).result.token`);

// 6) 注文書・請求書を発行する → 入力
await viewport(1280, 1600);
await ev(`docOrderBtn.click(); true`); await wait(800);
await setVal('#dept', '購買部'); await setVal('#name', '鈴木 花子'); await setVal('#email', 'suzuki@example.com');
await setVal('#tel', '06-1111-2222'); await setVal('#address', '大阪府大阪市北区梅田1-1-1 サンプルビル3階'); await ev(`sameAddressBtn.click(); true`);
await waitTurnstile();
await ev(MARK); await mark('#issueOrderFlow', 1); await mark('#orderFields', 2); await mark('#issueSubmitBtn', 3);
await shotEl('c6-order-dialog', '#issueDialog', 0);
await clear();
await ev(`issueSubmitBtn.click(); true`); await waitDoc(); await wait(1000);
await viewport(1280, 1000);
await ev(`scrollTo(0,0); true`); await wait(300);
const orderMails = await mails();
await ev(`dryRunBox.hidden = true; true`);
await ev(MARK); await mark('#nextSteps', 1);
await shotView('c7-order-view', 1000);
await clear();
await shotEl('c7-order-doc', '#orderDoc', 0);
await shotEl('c7-invoice-doc', '#invoiceDoc', 0);

// 8) 控えメールのリンクから開く（別のパソコン）
await ev(`localStorage.clear(); true`);
await send('Page.navigate', { url: `${BASE}/quote/?t=${token}` }); await wait(3500);
await ev(`dryRunBox.hidden = true; true`);
await shotView('c8-link-open', 700);

/* ---------- 価格管理の画面 ---------- */
await viewport(1280, 900);
await send('Page.navigate', { url: `${BASE}/quote/admin/` }); await wait(1500);
await ev(`sessionStorage.clear(); true`); await send('Page.reload'); await wait(1500);
await ev(MARK); await mark('#tokenInput', 1);
await shotView('a1-login', 420);
await clear();
await setVal('#tokenInput', ADMIN);
await ev(`document.querySelector('#tokenInput').form ? document.querySelector('#tokenInput').form.requestSubmit() : null; true`); await wait(2500);
await ev(`scrollTo(0,0); true`);
await shotView('a2-main', 900);
// 記入済みの Excel を読み込む
const doc = await send('DOM.getDocument', { depth: -1 });
const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
await send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: [XLSX] });
await wait(2500);
await ev(MARK);
const okText = await ev(`csvOk.textContent`);
await mark('#csvOk', 1);
await shotEl('a3-upload', '#h-csv', 0).catch(() => {});
const sec1 = await ev(`window.__rect(document.querySelector('#h-csv').closest('section') || document.querySelector('#h-csv').parentElement, 0)`);
await shotClip('a3-upload', { ...sec1, height: sec1.height });
await clear();
const sec2 = await ev(`window.__rect(document.querySelector('#h-table').closest('section') || document.querySelector('#h-table').parentElement, 0)`);
await shotClip('a4-table', { ...sec2, height: Math.min(sec2.height, 900) });
const sec3 = await ev(`window.__rect(document.querySelector('#h-apply').closest('section') || document.querySelector('#h-apply').parentElement, 0)`);
await shotClip('a5-apply', sec3);
// 反映の確認（ローカルなので反映まで行う）
await ev(`document.querySelector('#applyNote') && (document.querySelector('#applyNote').value = '2027年1月 価格改定'); true`);
await ev(`applyBtn.click(); true`); await wait(800);
await viewport(1280, 900);
await shotEl('a6-confirm', '#confirmDialog', 0);
const confirmBtns = await ev(`[...confirmDialog.querySelectorAll('button')].map((b) => b.id + ':' + b.textContent.trim())`);
logs.push('confirm buttons ' + JSON.stringify(confirmBtns));

writeFileSync(`${outDir}/mails.json`, JSON.stringify({ quoteNo, quote: quoteMails, order: orderMails, okText }, null, 2));
console.log('quoteNo', quoteNo, '| mails', quoteMails?.length, orderMails?.length, '| ok', okText);
console.log('logs:', logs.join('\n') || '(none)');
ws.close(); proc.kill();
