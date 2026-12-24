/**
 * Web見積 画面制御
 * 構成・カートはブラウザ内で完結。帳票の表示（PDF保存）の直前に最低限の登録をしてもらい、
 * /api/quote（functions/api/quote.js）で再計算・見積番号の発行・控えメール・customer@ への通知を行う。
 * 「見積書を発行する」は見積書（＋任意で稟議用の参考資料）だけ、
 * 「注文書・請求書を発行する」は見積書・注文書・請求書の3点セットを発行する。注文は金額が確定しているとき（別途お見積り・10台以上の相談がない）だけ。
 */

import {
  CONSULT_UNITS, MOUNTS, DIAMETERS, HOODS, POLE, PREFECTURES, ZONES,
  STANDARD_LEAD_DAYS, ISSUER, JOB_ROLES, QUOTE_PURPOSES,
} from './master.js';
import {
  totalUnits, modelCode, sameConfig, normalizeQty, zoneOf,
  deliveryPeriods, timingLabel, validateCart, validateCustomer, quoteConditions, quoteNotes,
  formatDate, yen, invoiceSkipReason, canInvoice, ORDER_RETURN, needsDeliveryAddress, quoteExpiry,
} from './pricing.js';
import { TURNSTILE_SITE_KEY } from './config.js';
import {
  MOUNT_MEDIA, DUCT_SIZES, HOOD_MEDIA, SPECS, SUPPORT_LEAD, SUPPORT_POINTS, SUPPORT_MENU,
  COMPARISON, PRICE_REASON, icon,
} from './content.js';

const STORAGE_KEY = 'sa-web-quote-v1';
/** 最後に発行した見積（同じ内容なら再送しない／内容が変わったら版数を上げるため） */
// v2：注文書・請求書を足したので、以前の発行結果（請求書の情報がない）は使わない
const ISSUED_KEY = 'sa-web-quote-issued-v2';

const $ = (id) => document.getElementById(id);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const track = (name, params = {}) => {
  if (typeof window.gtag === 'function') window.gtag('event', name, params);
};

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const todayParts = () => {
  const d = new Date();
  return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
};

/* ------------------------------------------------------------------
 * 状態
 * ------------------------------------------------------------------ */

const defaultState = () => ({
  items: [],
  delivery: { prefecture: '', method: 'ship', remote: false },
  install: { mode: 'self', highWork: false },
  timing: { kind: 'asap', period: '' },
  customer: {
    company: '', dept: '', name: '', email: '', tel: '', jobRole: '', purpose: '', remarks: '',
    address: '', deliveryAddress: '', // 注文のときだけ使う
  },
  attachRef: true,
});

/** 保存データは壊れている・古い可能性があるので、既知の値だけを取り込む */
function loadState() {
  const s = defaultState();
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!raw) return s;
    s.items = (raw.items || [])
      .filter((it) => MOUNTS[it.mount] && DIAMETERS[it.diameter] && HOODS[it.hood])
      .map((it) => ({
        id: String(it.id || Math.random()),
        mount: it.mount,
        diameter: Number(it.diameter),
        hood: it.hood,
        pole: !!it.pole && POLE.availableFor.includes(it.mount),
        qty: normalizeQty(it.qty),
      }));
    if (zoneOf(raw.delivery?.prefecture)) s.delivery.prefecture = raw.delivery.prefecture;
    if (raw.delivery?.method === 'pickup') s.delivery.method = 'pickup';
    s.delivery.remote = !!raw.delivery?.remote;
    if (raw.install?.mode === 'request') s.install.mode = 'request';
    s.install.highWork = !!raw.install?.highWork;
    if (['asap', 'period', 'undecided'].includes(raw.timing?.kind)) s.timing.kind = raw.timing.kind;
    s.timing.period = String(raw.timing?.period || '');
    for (const k of Object.keys(s.customer)) {
      if (typeof raw.customer?.[k] === 'string') s.customer[k] = raw.customer[k];
    }
    if (raw.attachRef === false) s.attachRef = false;
  } catch {
    /* 読めなければ初期状態で始める */
  }
  return s;
}

const state = loadState();
/** 新しい構成の下書き（まだカートに入っていないもの） */
let draft = { mount: 'wall', diameter: 150, hood: 'none', pole: false, qty: 1 };

/**
 * カートの行を編集中ならその id。
 * 「カートに追加」した行はそのまま編集中になり、以降のオプション変更はその行に反映する
 * （変更のたびに新しい行が増えて台数が二重になるのを防ぐ）。別の構成は「別の構成を追加」から。
 */
let editingId = null;
const editingItem = () => (editingId ? state.items.find((it) => it.id === editingId) ?? null : null);
/** 構成エリアが操作している対象（編集中のカート行、または新規の下書き） */
const current = () => editingItem() ?? draft;
const configOf = ({ mount, diameter, hood, pole }) => ({ mount, diameter, hood, pole });

/** 構成エリアでの変更を、編集中の行（または下書き）に反映する */
function updateConfig(patch) {
  const cur = current();
  Object.assign(cur, patch);
  if (!POLE.availableFor.includes(cur.mount)) cur.pole = false;
  if (cur === draft) return;
  // 編集の結果、カートの別の行と同じ構成になったら1行にまとめる
  const twin = state.items.find((it) => it !== cur && sameConfig(it, cur));
  if (twin) {
    twin.qty = normalizeQty(twin.qty + cur.qty);
    state.items = state.items.filter((it) => it !== cur);
    editingId = twin.id;
  }
}

function startEditing(id) {
  editingId = id;
  renderAll();
  $('mountOptions').scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
}

const save = () => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* 容量超過等は無視 */ }
};

/* ------------------------------------------------------------------
 * 選択肢の生成
 * ------------------------------------------------------------------ */

function buildOptions() {
  $('mountOptions').innerHTML = Object.entries(MOUNTS).map(([key, m]) => {
    const media = MOUNT_MEDIA[key];
    const spec = SPECS[key];
    return `
    <label class="q-mount">
      <input type="radio" name="mount" value="${key}" ${key === draft.mount ? 'checked' : ''}>
      <span class="q-mount__body">
        <span class="q-mount__media">
          <img src="${media.photo}" alt="${esc(media.photoAlt)}" loading="lazy">
          <span class="q-mount__detail"><img src="${media.detail}" alt="${esc(media.detailAlt)}" loading="lazy"><span>取付部</span></span>
          <span class="q-mount__series">${m.series}</span>
          <span class="q-mount__check" aria-hidden="true">${icon('check')}</span>
        </span>
        <span class="q-mount__info">
          <span class="q-mount__title">${esc(m.label)}</span>
          <span class="q-mount__catch">${esc(media.catch)}</span>
          <span class="q-mount__specs">
            <span><small>全長</small>${esc(spec.length)}</span>
            <span><small>本体</small>${esc(spec.weight)}</span>
          </span>
          <span class="q-mount__foot">
            <span class="q-mount__model" data-mount-model="${key}"></span>
            <button type="button" class="q-link" data-drawing="${key}">寸法図を見る</button>
          </span>
        </span>
      </span>
    </label>`;
  }).join('');

  // 3本を同じ倍率で写した写真の上に、管ごとの選択エリアを重ねる
  $('diameterOptions').innerHTML = `
    <img src="${DUCT_SIZES.photo}" alt="${esc(DUCT_SIZES.alt)}" class="q-ductpick__img" loading="lazy">
    ${Object.entries(DIAMETERS).map(([key, d]) => {
      const [l, r] = DUCT_SIZES.zones[key];
      return `
      <label class="q-ductpick__zone" style="left:${l}%;width:${r - l}%">
        <input type="radio" name="diameter" value="${key}" ${Number(key) === draft.diameter ? 'checked' : ''}>
        <span class="q-ductpick__hit" aria-hidden="true"></span>
        <span class="q-ductpick__label">${d.label}</span>
      </label>`;
    }).join('')}`;

  $('hoodOptions').innerHTML = Object.entries(HOODS).map(([key, h]) => {
    const media = HOOD_MEDIA[key];
    return `
    <label class="q-hood">
      <input type="radio" name="hood" value="${key}" ${key === draft.hood ? 'checked' : ''}>
      <span class="q-hood__body">
        <span class="q-hood__media">
          <img src="${media.photo}" alt="${esc(media.alt)}" loading="lazy">
        </span>
        <span class="q-hood__title">${esc(key === 'none' ? 'フードなし' : h.label)}</span>
        <span class="q-hood__note">${esc(media.note)}</span>
        <span class="q-hood__kind">${key === 'none' ? '標準' : 'オプション'}</span>
      </span>
    </label>`;
  }).join('');

  // 都道府県はエリアごとにまとめる
  const groups = new Map();
  for (const [pref, zone] of PREFECTURES) {
    if (!groups.has(zone)) groups.set(zone, []);
    groups.get(zone).push(pref);
  }
  $('prefectureInput').insertAdjacentHTML('beforeend', [...groups].map(([zone, prefs]) => `
    <optgroup label="${esc(ZONES[zone].label)}">
      ${prefs.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('')}
    </optgroup>`).join(''));

  const pills = (name, values) => values.map((v) => `
    <label class="q-pill"><input type="radio" name="${name}" value="${esc(v)}"><span>${esc(v)}</span></label>`).join('');
  $('jobRoleOptions').innerHTML = pills('jobRole', JOB_ROLES);
  $('purposeOptions').innerHTML = pills('purpose', QUOTE_PURPOSES);

  const periods = deliveryPeriods(todayParts());
  $('periodInput').innerHTML = periods.map((p) => `<option value="${p.value}">${p.label}</option>`).join('');
  if (!periods.some((p) => p.value === state.timing.period)) state.timing.period = periods[0].value;
}

/** アフターサポート：普段は1行だけ見せ、「詳しく見る」で中身を開く */
function buildSupport() {
  $('support').innerHTML = `
    <summary class="q-care__summary">
      <span class="q-care__icon">${icon('shield')}</span>
      <span class="q-care__text">
        <strong>導入後も、製造元の岩代工業が直接サポート</strong>
        <small>${SUPPORT_POINTS.map((p) => esc(p.title)).join('・')}</small>
      </span>
      <span class="q-care__toggle" aria-hidden="true"></span>
    </summary>
    <div class="q-care__body">
      <p class="q-care__lead">${esc(SUPPORT_LEAD)}${esc(PRICE_REASON)}</p>
      <ul class="q-care__points">
        ${SUPPORT_POINTS.map((p) => `
          <li>${icon(p.icon)}<div><h3>${esc(p.title)}</h3><p>${esc(p.text)}</p></div></li>`).join('')}
      </ul>
      <div class="q-care__grid">
        <div>
          <h3>海外製品（一般的な輸入品）との比較</h3>
          <table class="q-care__table">
            <thead><tr><th></th><th>サポートアーム</th><th>輸入品</th></tr></thead>
            <tbody>
              ${COMPARISON.map(([k, ours, theirs]) => `<tr><th>${esc(k)}</th><td>${esc(ours)}</td><td>${esc(theirs)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div>
          <h3>ご購入後に受けられる対応</h3>
          <ul class="q-care__menu">${SUPPORT_MENU.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>
        </div>
      </div>
      <p class="q-care__contact">サポート窓口：<a href="tel:0337561511">TEL 03-3756-1511</a>（平日 8:30〜17:00）</p>
    </div>`;

  $('summarySupport').innerHTML = `
    <button type="button" class="q-summary__care" data-open-care>
      ${icon('shield', 'q-icon q-icon--sm')}製造元による直接アフターサポート
    </button>`;
}

/** 保存済みの状態をフォームに反映する */
function hydrateForm() {
  $('prefectureInput').value = state.delivery.prefecture;
  document.querySelector(`input[name="deliveryMethod"][value="${state.delivery.method}"]`).checked = true;
  $('remoteInput').checked = state.delivery.remote;
  document.querySelector(`input[name="installMode"][value="${state.install.mode}"]`).checked = true;
  $('highWorkInput').checked = state.install.highWork;
  document.querySelector(`input[name="timingKind"][value="${state.timing.kind}"]`).checked = true;
  $('periodInput').value = state.timing.period;
  $('attachRefInput').checked = state.attachRef;
  document.querySelectorAll('[data-customer]').forEach((el) => {
    el.value = state.customer[el.dataset.customer];
  });
  for (const name of ['jobRole', 'purpose']) {
    const v = state.customer[name];
    document.querySelectorAll(`input[name="${name}"]`).forEach((i) => { i.checked = i.value === v; });
  }
}

/* ------------------------------------------------------------------
 * 描画
 * ------------------------------------------------------------------ */

const itemTitle = (it) => `${MOUNTS[it.mount].label} ${modelCode(it.mount, it.diameter)}`;
const itemSpec = (it) => [
  `ノズル ${DIAMETERS[it.diameter].label}`,
  it.hood !== 'none' ? HOODS[it.hood].label : 'フードなし',
  it.pole ? '支柱あり（別途見積）' : null,
].filter(Boolean).join('／');

/** 金額を数え上げるように切り替える（動きを減らす設定のときは即時） */
const yenTweens = new WeakMap();
function animateYen(el, to) {
  const from = Number(el.dataset.value || 0);
  el.dataset.value = to;
  cancelAnimationFrame(yenTweens.get(el));
  if (reducedMotion || from === to) { el.textContent = yen(to); return; }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min((now - start) / 450, 1);
    const eased = 1 - (1 - t) ** 3;
    el.textContent = yen(Math.round(from + (to - from) * eased));
    if (t < 1) yenTweens.set(el, requestAnimationFrame(step));
  };
  yenTweens.set(el, requestAnimationFrame(step));
}

/** フードの寸法（D=ダクト側、d=吸込口）を図で見せる */
function hoodDimSvg(diameter) {
  const [D, d] = DIAMETERS[diameter].hoodSize.match(/\d+/g).map(Number);
  const k = 0.42;
  const cx = 110;
  const dw = D * k;
  const lw = d * k;
  return `<svg viewBox="0 0 220 150" class="q-hood-dim__svg" role="img" aria-label="フード寸法 D=φ${D} × d=φ${d}">
    <rect x="${cx - dw / 2}" y="22" width="${dw}" height="30" class="q-hood-dim__metal"/>
    <path d="M${cx - dw / 2} 52 L${cx - lw / 2} 112 L${cx + lw / 2} 112 L${cx + dw / 2} 52 Z" class="q-hood-dim__metal"/>
    <line x1="${cx - dw / 2}" y1="12" x2="${cx + dw / 2}" y2="12" class="q-hood-dim__line"/>
    <text x="${cx}" y="8" class="q-hood-dim__text">D=φ${D}（ダクト側）</text>
    <line x1="${cx - lw / 2}" y1="124" x2="${cx + lw / 2}" y2="124" class="q-hood-dim__line"/>
    <text x="${cx}" y="142" class="q-hood-dim__text">d=φ${d}（吸込口）</text>
  </svg>`;
}

function renderDraft() {
  const cfg = current();
  const editing = !!editingItem();
  // 編集対象を切り替えたときに、選択肢の表示を対象の構成に合わせる
  document.querySelector(`input[name="mount"][value="${cfg.mount}"]`).checked = true;
  document.querySelector(`input[name="diameter"][value="${cfg.diameter}"]`).checked = true;
  document.querySelector(`input[name="hood"][value="${cfg.hood}"]`).checked = true;
  const poleAvailable = POLE.availableFor.includes(cfg.mount);
  $('poleField').hidden = !poleAvailable;
  $('poleInput').checked = cfg.pole;
  $('qtyInput').value = cfg.qty;

  $('adderMode').textContent = editing ? 'カートの構成を変更中' : '新しい構成';
  $('adderMode').title = editing ? 'ここでの変更は、カートの「変更中」の行にすぐ反映されます' : '';
  $('adderMode').classList.toggle('is-editing', editing);
  $('addBtnLabel').textContent = editing ? '別の構成を追加' : 'カートに追加';

  // 金額はカートに入れるまで出さない（カードには選んだノズルサイズの型式だけを出す）
  for (const key of Object.keys(MOUNTS)) {
    document.querySelector(`[data-mount-model="${key}"]`).textContent = modelCode(key, cfg.diameter);
  }
  $('hoodDim').innerHTML = cfg.hood === 'none'
    ? ''
    : `${hoodDimSvg(cfg.diameter)}<p>${esc(HOODS[cfg.hood].label)}（${esc(DIAMETERS[cfg.diameter].hoodSize)}）<br><small>写真はイメージです</small></p>`;

  $('draftModel').textContent = itemTitle(cfg);
  $('draftSpec').textContent = itemSpec(cfg);
}

/* ---------- 金額（価格表はサーバーにしかないので、カートの金額は /api/quote-price で計算する） ---------- */

let priced = null;      // 最後に受け取った計算結果 { key, data }
let priceError = false;
let priceTimer = 0;
let priceSeq = 0;

/** 金額の計算に使う内容（個人情報は含めない） */
const priceKey = () => JSON.stringify({
  items: state.items.map(({ mount, diameter, hood, pole, qty }) => ({ mount, diameter, hood, pole, qty })),
  delivery: state.delivery,
  install: state.install,
});
const pricedFresh = () => !!priced && priced.key === priceKey();

function requestPrices() {
  if (pricedFresh()) return;
  clearTimeout(priceTimer);
  priceTimer = setTimeout(async () => {
    const key = priceKey();
    const seq = ++priceSeq;
    try {
      const res = await fetch('/api/quote-price', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: key });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error('price api');
      if (seq !== priceSeq) return; // もっと新しい計算を待っている
      priced = { key, data };
      priceError = false;
    } catch {
      if (seq !== priceSeq) return;
      priceError = true;
    }
    renderPriced();
  }, 120);
}

/** 金額が関わる表示だけを描き直す */
function renderPriced() {
  renderCart();
  renderSummary();
  renderZone();
  if (priced) $('provisionalBanner').hidden = !priced.data.provisional;
}

function renderCart() {
  const units = totalUnits(state.items);
  const fresh = pricedFresh();
  $('cartCount').textContent = units ? `${state.items.length}構成・計${units}台` : '';
  $('cartEmpty').hidden = state.items.length > 0;
  $('cartList').innerHTML = state.items.map((it, i) => `
    <li class="q-cart__item ${it.id === editingId ? 'is-editing' : ''}" data-id="${esc(it.id)}">
      <img class="q-cart__thumb" src="${MOUNT_MEDIA[it.mount].photo}" alt="" loading="lazy">
      <div class="q-cart__info">
        <span class="q-cart__name">${esc(itemTitle(it))}${it.id === editingId ? '<em class="q-cart__badge">変更中</em>' : ''}</span>
        <span class="q-cart__spec">${esc(itemSpec(it))}</span>
        ${it.id === editingId ? '' : `<button type="button" class="q-link q-cart__edit" data-cart-edit>構成を変更</button>`}
      </div>
      <div class="q-qty__control q-qty__control--sm" role="group" aria-label="${esc(itemTitle(it))}の数量">
        <button type="button" class="q-qty__btn" data-cart-step="-1" aria-label="1台減らす">−</button>
        <input type="number" class="q-qty__input" data-cart-qty min="1" max="99" value="${it.qty}" inputmode="numeric" aria-label="数量（台）">
        <button type="button" class="q-qty__btn" data-cart-step="1" aria-label="1台増やす">＋</button>
      </div>
      <span class="q-cart__amount ${fresh ? '' : 'is-updating'}">${fresh && priced.data.itemAmounts[i] !== null ? yen(priced.data.itemAmounts[i]) : '…'}</span>
      <button type="button" class="q-cart__remove" data-cart-remove aria-label="${esc(itemTitle(it))}を削除">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>
    </li>`).join('');
}

/** 配送エリアの表示（金額は出さない。別途見積の地域かどうかはサーバーの計算結果で判断） */
function renderZone() {
  const zone = zoneOf(state.delivery.prefecture);
  if (!zone) {
    $('zoneCard').innerHTML = '<p class="q-zone__empty">都道府県を選ぶと、配送エリアが表示されます。</p>';
    return;
  }
  const shipLine = pricedFresh() ? priced.data.quote.lines.find((l) => l.name === '運賃') : null;
  let ship = '運賃はお見積りの明細に表示します'; // 計算結果がまだ無いとき
  if (state.delivery.method === 'pickup') ship = '工場引取り（運賃なし）';
  else if (state.delivery.remote || shipLine?.amount === null) ship = '運賃は別途お見積り';
  else if (shipLine) ship = '運賃は合計に含めて表示します';
  $('zoneCard').innerHTML = `
    <span class="q-zone__label">配送エリア</span>
    <strong class="q-zone__name">${esc(zone.label)}</strong>
    <span class="q-zone__fee">${esc(ship)}</span>`;
}

function renderConditional() {
  renderZone();

  $('installOptions').hidden = state.install.mode !== 'request';

  $('periodField').hidden = state.timing.kind !== 'period';
  const earliest = deliveryPeriods(todayParts(), 1)[0].label;
  const target = state.timing.kind === 'undecided'
    ? '稟議後にご相談'
    : state.timing.kind === 'asap' ? `最短 ${earliest}` : timingLabel(state.timing, todayParts());
  $('timeline').innerHTML = `
    <ol>
      <li><b>見積書作成</b><span>本日</span></li>
      <li><b>社内稟議・ご注文</b><span>貴社のご都合で</span></li>
      <li><b>自社工場で製作</b><span>約1.5ヶ月</span></li>
      <li class="is-goal"><b>納品</b><span>${esc(target)}</span></li>
    </ol>`;
  $('timingHint').textContent =
    `標準納期はご注文から約1.5ヶ月（${STANDARD_LEAD_DAYS}日程度）、本日ご注文の場合の最短目安は${earliest}です。` +
    'お急ぎの場合は在庫を確認いたしますのでご相談ください。';
}

/** 合計台数が多いときの「直接ご相談ください」の案内（カートの下と金額欄の2か所） */
function renderConsult() {
  const units = totalUnits(state.items);
  const q = { units, needsConsult: units >= CONSULT_UNITS };
  const html = `
    <p class="q-consult__title">合計台数が${CONSULT_UNITS}台以上の場合は、直接お電話やフォームからご相談ください。</p>
    <p class="q-consult__links">
      <a href="tel:0337561511">TEL 03-3756-1511</a><span>（平日 8:30〜17:00）</span>
      <a href="/#contact">お問い合わせフォーム</a>
    </p>`;
  // 表示に切り替わった瞬間だけ計測する（2か所あるので1回にまとめる）
  if (q.needsConsult && $('cartConsult').hidden) track('quote_consult_shown', { units: q.units });
  for (const id of ['cartConsult', 'sumConsult']) {
    const el = $(id);
    el.hidden = !q.needsConsult;
    if (q.needsConsult && !el.innerHTML) el.innerHTML = html;
  }
}

function renderSummary() {
  $('sumPriceError').hidden = !priceError;
  // 計算結果が届くまでは前回の金額を薄く表示しておく
  $('summary').classList.toggle('is-updating', !pricedFresh() && !!priced);
  if (!priced) return;
  const q = priced.data.quote;
  $('summaryLines').innerHTML = q.lines.length
    ? q.lines.map((l) => `
      <li>
        <span>${esc(l.name)}${l.qty > 1 ? ` ×${l.qty}` : ''}</span>
        <span class="${l.amount === null ? 'is-pending' : ''}">${l.amount === null ? '別途お見積り' : yen(l.amount)}</span>
      </li>`).join('')
    : '<li class="q-summary__empty">製品をカートに追加すると、ここに明細が表示されます</li>';
  animateYen($('sumSubtotal'), q.subtotal);
  animateYen($('sumTax'), q.tax);
  animateYen($('sumTotal'), q.total);
  animateYen($('mobileTotal'), q.total);
  $('sumPending').hidden = !q.hasPending;
  renderOrderButton();
}

/** 「注文書・請求書を発行する」を押せない理由（金額が確定していない）。計算結果がまだなら空（サーバーでも確かめる） */
function orderBlockReason() {
  if (!pricedFresh() || state.items.length === 0) return '';
  const q = priced.data.quote;
  return canInvoice(q)
    ? ''
    : `${invoiceSkipReason(q)}、Webからはご注文いただけません。見積書を作成のうえ、お電話（${ISSUER.tel}）またはお問い合わせフォームからご相談ください。`;
}

function renderOrderButton() {
  const reason = orderBlockReason();
  $('orderBtn').setAttribute('aria-disabled', reason ? 'true' : 'false');
  $('orderNote').hidden = !reason;
  $('orderNote').textContent = reason;
}

/** ステップナビの完了マーク */
function renderStepNav() {
  const done = {
    product: state.items.length > 0,
    delivery: !!zoneOf(state.delivery.prefecture),
    // 取付・時期は初期値があるので、製品を選んで先に進んだ時点で完了扱いにする
    install: state.items.length > 0,
    timing: state.items.length > 0,
  };
  document.querySelectorAll('[data-step]').forEach((a) => {
    a.classList.toggle('is-done', !!done[a.dataset.step]);
  });
}

function renderAll() {
  renderDraft();
  renderCart();
  renderConditional();
  renderSummary();
  renderConsult();
  renderStepNav();
  refreshErrors();
  requestPrices();
}

/* ------------------------------------------------------------------
 * 入力イベント
 * ------------------------------------------------------------------ */

function bindEvents() {
  const form = $('quoteForm');

  form.addEventListener('change', (e) => {
    const t = e.target;
    switch (t.name || t.id) {
      case 'mount': updateConfig({ mount: t.value }); break;
      case 'diameter': updateConfig({ diameter: Number(t.value) }); break;
      case 'hood': updateConfig({ hood: t.value }); break;
      case 'poleInput': updateConfig({ pole: t.checked }); break;
      case 'qtyInput': updateConfig({ qty: normalizeQty(t.value) }); break;
      case 'prefectureInput': state.delivery.prefecture = t.value; break;
      case 'deliveryMethod': state.delivery.method = t.value; break;
      case 'remoteInput': state.delivery.remote = t.checked; break;
      case 'installMode': state.install.mode = t.value; break;
      case 'highWorkInput': state.install.highWork = t.checked; break;
      case 'timingKind': state.timing.kind = t.value; break;
      case 'periodInput': state.timing.period = t.value; break;
      default:
        if (t.matches('[data-cart-qty]')) {
          const item = state.items.find((it) => it.id === t.closest('[data-id]').dataset.id);
          item.qty = normalizeQty(t.value);
        }
    }
    save();
    renderAll();
  });


  form.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-care]')) {
      const care = $('support');
      care.open = true;
      care.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
      return;
    }
    const drawing = e.target.closest('[data-drawing]');
    if (drawing) {
      e.preventDefault();
      openDrawing(drawing.dataset.drawing);
      return;
    }
    const step = e.target.closest('[data-qty-step]');
    if (step) {
      updateConfig({ qty: normalizeQty(current().qty + Number(step.dataset.qtyStep)) });
      save();
      renderAll();
      return;
    }
    const edit = e.target.closest('[data-cart-edit]');
    if (edit) {
      startEditing(edit.closest('[data-id]').dataset.id);
      track('quote_item_edit');
      return;
    }
    const cartStep = e.target.closest('[data-cart-step]');
    const remove = e.target.closest('[data-cart-remove]');
    if (cartStep || remove) {
      const id = e.target.closest('[data-id]').dataset.id;
      if (remove) {
        const removed = state.items.find((it) => it.id === id);
        state.items = state.items.filter((it) => it.id !== id);
        // 編集中の行を消したら、同じ構成を下書きに戻す（選択肢の表示が急に変わらないように）
        if (id === editingId) {
          editingId = null;
          draft = { ...configOf(removed), qty: 1 };
        }
      } else {
        const item = state.items.find((it) => it.id === id);
        item.qty = normalizeQty(item.qty + Number(cartStep.dataset.cartStep));
      }
      save();
      renderAll();
    }
  });

  $('addToCartBtn').addEventListener('click', () => {
    // 編集中なら「別の構成を追加」：今の構成をひな形に、新しい下書きを始める
    const editing = editingItem();
    if (editing) {
      draft = { ...configOf(editing), qty: 1 };
      editingId = null;
      renderAll();
      $('mountOptions').scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
      return;
    }
    const existing = state.items.find((it) => sameConfig(it, draft));
    let id;
    if (existing) {
      existing.qty = normalizeQty(existing.qty + draft.qty);
      id = existing.id;
    } else {
      id = crypto.randomUUID();
      state.items.push({ ...draft, id });
    }
    track('quote_item_add', {
      model: modelCode(draft.mount, draft.diameter),
      hood: draft.hood,
      quantity: draft.qty,
    });
    // 追加した行をそのまま編集中にする（このあとオプションを変えても台数は増えない）
    editingId = id;
    save();
    renderAll();
    document.querySelector(`.q-cart__item[data-id="${CSS.escape(id)}"]`)?.classList.add('is-added');
  });

  // 「見積書を発行する」「注文書・請求書を発行する」→ カートを確認してから登録ダイアログを開く
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    openIssue('quote');
  });
  $('orderBtn').addEventListener('click', () => {
    if ($('orderBtn').getAttribute('aria-disabled') === 'true') {
      // 押せない理由を目立たせる
      $('orderNote').classList.remove('is-flash');
      void $('orderNote').offsetWidth;
      $('orderNote').classList.add('is-flash');
      track('quote_order_blocked');
      return;
    }
    openIssue('order');
  });
  bindIssueDialog();

  $('backToEditBtn').addEventListener('click', () => showView('builder'));
  $('docOrderBtn').addEventListener('click', () => openIssue('order'));
  $('printBtn').addEventListener('click', () => {
    track('quote_print', { attach_ref: state.attachRef, docs: printedDocs().join(',') });
    window.print();
  });
  $('docPickOptions').addEventListener('change', updatePrintPages);

  const dialog = $('drawingDialog');
  dialog.addEventListener('click', (e) => {
    // 背景（ダイアログの外側）クリックか×ボタンで閉じる
    if (e.target === dialog || e.target.closest('[data-close-dialog]')) dialog.close();
  });

  $('support').addEventListener('toggle', (e) => {
    if (e.target.open) track('quote_support_open');
  });

  // 一度でも操作したら計測（離脱率を見るため）
  form.addEventListener('change', () => track('quote_start'), { once: true });
}

function openDrawing(mount) {
  const media = MOUNT_MEDIA[mount];
  $('drawingTitle').textContent = `${MOUNTS[mount].label}（${MOUNTS[mount].series}）寸法図`;
  $('drawingImg').src = media.drawing;
  $('drawingImg').alt = `${MOUNTS[mount].label}の寸法図`;
  $('drawingPdf').href = media.drawingPdf;
  $('drawingDialog').showModal();
  track('quote_drawing_open', { mount });
}

/** 入力中のステップをナビで強調する */
function observeSteps() {
  const links = new Map([...document.querySelectorAll('#stepNav a')].map((a) => [a.hash.slice(1), a]));
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (en.isIntersecting) {
        links.forEach((a) => a.classList.remove('is-current'));
        links.get(en.target.id)?.classList.add('is-current');
      }
    }
  }, { rootMargin: '-45% 0px -50% 0px' });
  links.forEach((_, id) => { const el = $(id); if (el) io.observe(el); });
}

/* ------------------------------------------------------------------
 * 見積書
 * ------------------------------------------------------------------ */

/** 一度「見積書を作成」を押したら、以降は入力のたびにカートのエラー表示を更新する */
let validationShown = false;

function refreshErrors() {
  if (validationShown) showErrors(validateCart(state), { focus: false });
}

function showErrors(errors, { focus = true } = {}) {
  document.querySelectorAll('#builderView .is-invalid').forEach((el) => el.classList.remove('is-invalid'));
  $('sumErrors').innerHTML = errors.map((e) => `<li>${esc(e.message)}</li>`).join('');
  const fieldEl = { items: $('cartList'), prefecture: $('prefectureInput') };
  for (const e of errors) fieldEl[e.field]?.classList.add('is-invalid');
  if (focus && errors.length) {
    const first = fieldEl[errors[0].field];
    first?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
    if (first && first.tagName !== 'UL') first.focus({ preventScroll: true });
  }
}

/* ---------- 登録ダイアログ（見積書を表示する直前） ---------- */

let turnstileWidget = null;
let issuing = false;
/** 一度送信したら、以降は入力のたびに登録欄のエラー表示を更新する */
let issueValidationShown = false;
const refreshIssueErrors = () => {
  if (issueValidationShown) showIssueErrors(validateCustomer(issuePayload().customer, { kind: issueKind, state }), { scroll: false });
};

/** Turnstile は非同期で読み込まれるので、使えるようになるまで待ってから描画する */
function renderTurnstile() {
  if (turnstileWidget !== null) return;
  if (!window.turnstile) {
    setTimeout(renderTurnstile, 200);
    return;
  }
  turnstileWidget = window.turnstile.render('#turnstileBox', {
    sitekey: TURNSTILE_SITE_KEY,
    language: 'ja',
    action: 'quote_issue',
  });
}

/** 発行の種類：'quote'＝見積書だけ / 'order'＝見積書・注文書・請求書 */
let issueKind = 'quote';

const ISSUE_TEXT = {
  quote: {
    title: '見積書の発行',
    lead: 'ご登録いただくと、見積書を画面に表示します。そこからPDF保存・印刷ができます。ご登録のメールアドレスに見積内容の控えをお送りします。',
    submit: '登録して見積書を発行',
    remarks: 'ご要望・備考（任意・見積書に記載されます）',
  },
  order: {
    title: 'ご注文（注文書・請求書の発行）',
    lead: 'ご登録いただくと、見積書・注文書・請求書を画面に表示します。そこからPDF保存・印刷ができます。ご登録のメールアドレスに控えをお送りします。',
    submit: '登録して注文書・請求書を発行',
    remarks: 'ご要望・備考（任意・見積書と注文書に記載されます）',
  },
};

function openIssue(kind) {
  validationShown = true;
  const errors = validateCart(state);
  showErrors(errors);
  if (errors.length) return;
  issueKind = kind;
  const t = ISSUE_TEXT[kind];
  $('issueTitle').textContent = t.title;
  $('issueLead').textContent = t.lead;
  $('issueSubmitBtn').textContent = t.submit;
  $('issueOrderFlow').hidden = kind !== 'order';
  // 稟議用の参考資料は見積書だけのとき（注文の段階では稟議は済んでいる）
  $('attachRefField').hidden = kind === 'order';
  $('remarksLabel').textContent = t.remarks;
  // 注文のときだけ：電話番号・所在地・納入先住所が必須。見積書の用途は聞かない
  const isOrder = kind === 'order';
  $('telReq').hidden = !isOrder;
  $('orderFields').hidden = !isOrder;
  $('purposeField').hidden = isOrder;
  const needDelivery = needsDeliveryAddress(state);
  $('deliveryAddressField').hidden = !needDelivery;
  const pref = state.delivery.prefecture;
  $('deliveryAddress').placeholder = `例: 〒000-0000 ${pref}〇〇市〇〇町1-2-3`;
  $('deliveryAddressHint').textContent = `配送先で選んだ「${pref}」の住所（工場・設置場所など）を入力してください。`;
  issueValidationShown = false;
  showIssueErrors([]);
  $('issueDialog').showModal();
  renderTurnstile();
  track('quote_issue_open', { kind });
}

function showIssueErrors(errors, { scroll = true } = {}) {
  document.querySelectorAll('#issueDialog .is-invalid').forEach((el) => el.classList.remove('is-invalid'));
  $('issueErrors').innerHTML = errors.map((e) => `<li>${esc(e.message)}</li>`).join('');
  const fieldEl = {
    company: $('company'), dept: $('dept'), name: $('name'), email: $('email'), tel: $('tel'),
    remarks: $('remarks'), jobRole: $('jobRoleField'), purpose: $('purposeField'),
    address: $('address'), deliveryAddress: $('deliveryAddress'),
  };
  for (const e of errors) fieldEl[e.field]?.classList.add('is-invalid');
  if (scroll && errors.length) $('issueErrors').scrollIntoView({ block: 'nearest' });
}

function bindIssueDialog() {
  const dialog = $('issueDialog');
  const form = $('issueForm');

  form.addEventListener('input', (e) => {
    const key = e.target.dataset.customer;
    if (key) {
      state.customer[key] = e.target.value;
      save();
      refreshIssueErrors();
    }
  });
  form.addEventListener('input', () => track('form_input_start', { form_name: 'quote' }), { once: true });
  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'jobRole' || t.name === 'purpose') state.customer[t.name] = t.value;
    if (t.id === 'attachRefInput') state.attachRef = t.checked;
    save();
    refreshIssueErrors();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitIssue();
  });
  $('sameAddressBtn').addEventListener('click', () => {
    $('deliveryAddress').value = $('address').value;
    state.customer.deliveryAddress = $('address').value;
    save();
    refreshIssueErrors();
  });
  dialog.addEventListener('click', (e) => {
    if (issuing) return;
    if (e.target === dialog || e.target.closest('[data-close-issue]')) dialog.close();
  });
  dialog.addEventListener('cancel', (e) => { if (issuing) e.preventDefault(); });
}

/** 送信する内容（金額は送らない。サーバーで計算し直す） */
const issuePayload = (kind = issueKind) => ({
  items: state.items.map(({ mount, diameter, hood, pole, qty }) => ({ mount, diameter, hood, pole, qty })),
  delivery: state.delivery,
  install: state.install,
  timing: state.timing,
  customer: Object.fromEntries(Object.entries(state.customer).map(([k, v]) => [k, v.trim()])),
  attachRef: kind === 'quote' && state.attachRef,
  kind,
});

/** 注文のときだけ使う登録項目（見積書には載らない） */
const ORDER_ONLY_FIELDS = ['tel', 'purpose', 'address', 'deliveryAddress'];

/**
 * 見積の内容が同じかどうかの比較に使う値（発行の種類・参考資料の有無・注文だけの登録項目は含めない）。
 * 見積書だけ発行したあとで、電話番号や住所を足して注文しても「同じ見積」とみなす
 */
const contentHash = ({ kind, attachRef, customer, ...content }) => JSON.stringify({
  ...content,
  customer: Object.fromEntries(Object.entries(customer).filter(([k]) => !ORDER_ONLY_FIELDS.includes(k))),
});
/** 注文書まで同じかどうか（住所などを直したら注文書を作り直す） */
const fullHash = ({ kind, attachRef, ...content }) => JSON.stringify(content);
/**
 * 見積そのもの（構成・配送・取付・時期・会社名）が同じかどうか。ご担当者が違っても同じ見積とみなす
 * （見積を取った方と、再表示リンクから注文する購買部の方が違うことがあるため）
 */
const quoteKey = ({ items, delivery, install, timing, customer }) => JSON.stringify({ items, delivery, install, timing, company: customer.company });

/** 発行結果を、次の発行（同じ内容なら再送しない・番号を揃える）のために覚えておく */
const rememberIssued = (payload, kind, result) => localStorage.setItem(ISSUED_KEY, JSON.stringify({
  hash: contentHash(payload), full: fullHash(payload), key: quoteKey(payload),
  email: payload.customer.email.toLowerCase(), kind, result,
}));

const loadIssued = () => {
  try { return JSON.parse(localStorage.getItem(ISSUED_KEY) || 'null'); } catch { return null; }
};

async function submitIssue() {
  if (issuing) return;
  const payload = issuePayload();
  issueValidationShown = true;
  const errors = validateCustomer(payload.customer, { kind: issueKind, state });
  if (errors.length) {
    showIssueErrors(errors);
    return;
  }

  // 同じ内容をもう一度発行するときは、前回の結果をそのまま表示する（通知を重複させない）。
  // 注文済みの内容で「見積書を発行する」を押したときも、前回の結果から見積書だけを表示する。
  // 見積書だけ発行した内容で「注文書・請求書を発行する」を押したときは、同じ見積番号のまま注文書・請求書を発行する
  // （稟議に使った見積書と注文書の番号を揃えるため）
  const hash = contentHash(payload);
  const full = fullHash(payload);
  const last = loadIssued();
  const sameContent = !!last && last.hash === hash && last.email === payload.customer.email.toLowerCase();
  const sameOrder = sameContent && last.kind === 'order' && last.full === full;
  // 保存済みの見積（再表示リンクのトークンあり・有効期限内）と同じ内容の注文は、トークンを送って番号を揃える
  const linked = issueKind === 'order' && !!last && last.key === quoteKey(payload) && !!last.result.token && !last.result.expired
    ? last.result.token : undefined;
  if (sameContent && (issueKind === 'quote' || sameOrder)) {
    $('issueDialog').close();
    showDocument(last.result, issueKind, { reused: true });
    track('quote_issue_reuse', { kind: issueKind });
    return;
  }

  const token = window.turnstile && turnstileWidget !== null ? window.turnstile.getResponse(turnstileWidget) : '';
  if (!token) {
    showIssueErrors([{ field: '', message: 'ボット判定の確認が終わるまで、少しお待ちください。' }]);
    return;
  }

  issuing = true;
  const btn = $('issueSubmitBtn');
  btn.disabled = true;
  btn.textContent = '発行しています…';
  showIssueErrors([]);
  try {
    const res = await fetch('/api/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        turnstileToken: token,
        website: $('website').value,
        // 同じ方の再発行なら、前回の番号に版数を付けてもらう（同じ内容の注文なら番号をそのまま使う）
        prevQuoteNo: last && last.email === payload.customer.email.toLowerCase() ? last.result.quoteNo : undefined,
        keepQuoteNo: sameContent || undefined,
        token: linked,
        // 番号を揃えるのは金額も同じときだけ（間に価格が改定されていたらサーバーが版数を上げる）
        prevTotal: sameContent ? last.result.quote.total : undefined,
      }),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok || !result.success) {
      showIssueErrors(result.errors?.length ? result.errors : [{
        field: '', message: result.error || '送信に失敗しました。お手数ですが、もう一度お試しいただくか、お電話（03-3756-1511）にてお問い合わせください。',
      }]);
      track('quote_issue_failed', { status: res.status });
      return;
    }
    rememberIssued(payload, issueKind, result);
    track(issueKind === 'order' ? 'quote_order_issue' : 'quote_issue', {
      value: result.quote.total, currency: 'JPY', units: result.quote.units,
      has_pending: result.quote.hasPending, attach_ref: payload.attachRef, revised: result.revised,
    });
    $('issueDialog').close();
    showDocument(result, issueKind);
  } catch {
    showIssueErrors([{ field: '', message: '通信に失敗しました。お手数ですが、もう一度お試しいただくか、お電話（03-3756-1511）にてお問い合わせください。' }]);
    track('quote_issue_failed', { status: 0 });
  } finally {
    issuing = false;
    btn.disabled = false;
    btn.textContent = ISSUE_TEXT[issueKind].submit;
    // Turnstile のトークンは1回きりなので、次の送信に備えて取り直す
    if (window.turnstile && turnstileWidget !== null) window.turnstile.reset(turnstileWidget);
  }
}

/** 帳票の並び（印刷もこの順）。id は quote/index.html の article */
const DOCS = [
  { key: 'quote', id: 'quoteDoc', label: '見積書' },
  { key: 'ref', id: 'refDoc', label: '参考資料' },
  { key: 'order', id: 'orderDoc', label: '注文書' },
  { key: 'invoice', id: 'invoiceDoc', label: '請求書' },
];

/**
 * サーバーが計算・発行した内容で帳票を描画する
 * kind 'quote'：見積書（＋参考資料） / 'order'：見積書・注文書・請求書
 */
/** 確認用の環境で、送られるはずだったメールを見せる（お客様の控え・社内通知の文面を確認できるように） */
function renderDryRun(result) {
  const mails = result.dryRun && Array.isArray(result.outbox) ? result.outbox.filter((m) => m && m.subject) : [];
  $('dryRunBox').hidden = !mails.length;
  $('dryRunBox').innerHTML = mails.length ? `
    <p class="q-dryrun__title">確認用の環境です。実際には、次のメールが送られます</p>
    ${mails.map((m) => `
      <details class="q-dryrun__mail">
        <summary>宛先 ${esc([].concat(m.to).join(', '))} ／ ${esc(m.subject)}</summary>
        <pre>${esc(m.text || '')}</pre>
      </details>`).join('')}` : '';
}

function showDocument(result, kind = 'quote', { reused = false, fromLink = false } = {}) {
  const terms = result.terms || { provisional: true, paymentTerms: '別途協議', invoiceRegNo: '' };
  const isOrder = kind === 'order' && !!result.invoice && !!terms.bank;
  const invoice = isOrder ? result.invoice : null;
  const withRef = !isOrder && state.attachRef;
  const q = result.quote;
  $('quoteDoc').innerHTML = renderDocument(q, result.quoteNo, result.issued, terms);
  $('refDoc').innerHTML = withRef ? renderReference(result.quoteNo, terms) : '';
  $('orderDoc').innerHTML = isOrder ? renderOrder(q, result.quoteNo, result.issued, terms, invoice) : '';
  $('invoiceDoc').innerHTML = isOrder ? renderInvoice(q, result.quoteNo, result.issued, terms, invoice) : '';

  const available = { quote: true, ref: withRef, order: isOrder, invoice: isOrder };
  for (const d of DOCS) {
    $(d.id).hidden = !available[d.key];
    $(d.id).classList.remove('is-skip');
  }
  $('docPickOptions').innerHTML = DOCS.filter((d) => available[d.key]).map((d) => `
    <label class="q-docpick__item"><input type="checkbox" data-doc="${d.id}" checked><span>${esc(d.label)}</span></label>`).join('');
  // 帳票が1つだけなら選ぶ必要がないので出さない
  $('docPick').hidden = Object.values(available).filter(Boolean).length < 2;
  updatePrintPages();

  const docs = isOrder ? '見積書・注文書・請求書' : '見積書';
  // 同じ内容の再表示ではメールを送り直さないので、そのとおりに伝える
  if (fromLink) {
    $('issuedNotice').textContent = `見積番号 ${result.quoteNo}（発行日 ${formatDate(result.issued)}）の${docs}を表示しています。`;
  } else if (reused) {
    $('issuedNotice').textContent = `前回発行した見積番号 ${result.quoteNo} の${docs}を表示しています（控えは発行時に ${state.customer.email} 宛てにお送りしています）。`;
  } else {
    $('issuedNotice').textContent = `見積番号 ${result.quoteNo} で${docs}を発行し、${state.customer.email} 宛てに控えをお送りしました。`;
  }
  // 社内確認用のプレビューでは、メールを送らずに送信予定の内容を返す（本番では出ない）
  if (result.dryRun && !fromLink && !reused) $('issuedNotice').textContent += '（確認用の環境のため、実際のメールは送っていません）';
  renderDryRun(result);
  const warnings = [
    result.repriced ? `見積の発行後に価格が改定されたため、金額が変わりました（見積番号は ${result.quoteNo} です）。内容をご確認ください。` : '',
    !isOrder && result.expired ? `この見積の有効期限（${formatDate(quoteExpiry(result.issued))}）は過ぎています。ご注文の際は「← 内容を修正する」から、見積書を発行し直してください。` : '',
  ].filter(Boolean);
  $('docWarning').hidden = !warnings.length;
  $('docWarning').textContent = warnings.join(' ');
  // 見積書だけを表示しているときは、ここから続けて注文できる（金額が確定していて、有効期限内のとき）
  $('docOrderBtn').hidden = isOrder || !!result.expired || !canInvoice(q);
  // 注文のときは、このあと何をすればよいかを示す
  $('nextSteps').hidden = !isOrder;
  if (isOrder) {
    $('nextSteps').innerHTML = `
      <p class="q-next__title">ご注文の手順（まだご注文は確定していません）</p>
      <ol>
        <li><strong>注文書</strong>を印刷し、ご記入・ご捺印のうえ、FAX（${esc(ISSUER.fax)}）・メール（${esc(ISSUER.email)}）・郵送のいずれかでお送りください。</li>
        <li><strong>請求書</strong>記載の口座へ、振込期限（${formatDate(invoice.due)}）までにお振込みください。</li>
      </ol>`;
  }
  showView('document');
}

/** 印刷する帳票だけを残し、2枚目以降の帳票の前で改ページする */
function updatePrintPages() {
  let first = true;
  for (const d of DOCS) {
    const el = $(d.id);
    const box = $('docPickOptions').querySelector(`[data-doc="${d.id}"]`);
    const printed = !el.hidden && !!box?.checked;
    el.classList.toggle('is-skip', !el.hidden && !printed);
    el.classList.toggle('q-doc--break', printed && !first);
    if (printed) first = false;
  }
  $('printBtn').disabled = first; // 1つも選んでいない
}

const printedDocs = () => DOCS.filter((d) => !$(d.id).hidden && !$(d.id).classList.contains('is-skip')).map((d) => d.key);

/** [a, b, c, d] → [[a, b], [c, d]]（奇数個のときは最後が1つ） */
const pairs = (arr) => arr.reduce((rows, x, i) => (i % 2 ? rows[rows.length - 1].push(x) : rows.push([x]), rows), []);

const watermark = (terms) => (terms.provisional ? '<div class="q-doc__watermark" aria-hidden="true">仮価格・テスト</div>' : '');

/** 帳票の見出し（題名と番号・日付） */
const docHead = (title, meta) => `
  <header class="q-doc__head">
    <h1 class="q-doc__title">${title}</h1>
    <dl class="q-doc__meta">
      ${meta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}
    </dl>
  </header>`;

/** 発行元（岩代工業）。請求書では社印を重ねる */
const issuerBlock = (terms, { seal = false } = {}) => `
  <div class="q-doc__from${seal ? ' q-doc__from--sealed' : ''}">
    ${seal ? `<img class="q-doc__seal" src="${esc(ISSUER.seal)}" alt="社印">` : ''}
    <p class="q-doc__issuer">${esc(ISSUER.name)}</p>
    <p>${esc(ISSUER.dept)}</p>
    <p>${esc(ISSUER.postal)} ${esc(ISSUER.address)}</p>
    <p>TEL ${esc(ISSUER.tel)}　FAX ${esc(ISSUER.fax)}</p>
    <p>${esc(ISSUER.email)}</p>
    ${terms.invoiceRegNo ? `<p>登録番号 ${esc(terms.invoiceRegNo)}</p>` : ''}
  </div>`;

/** 宛先（お客様） */
const customerBlock = (c) => `
  <p class="q-doc__company">${esc(c.company)}　御中</p>
  ${c.dept ? `<p>${esc(c.dept)}</p>` : ''}
  <p>${esc(c.name)}　様</p>`;

/** 条件欄。先頭の行（件名）は横いっぱい、残りは2組ずつ。extra は末尾に足す行（HTML） */
const conditionsTable = (conditions, extra = '') => `
  <table class="q-doc__conditions">
    <colgroup><col class="k"><col><col class="k"><col></colgroup>
    <tr><th>${esc(conditions[0][0])}</th><td colspan="3">${esc(conditions[0][1])}</td></tr>
    ${pairs(conditions.slice(1)).map((row) => `<tr>${row.map(([k, v]) =>
      `<th>${esc(k)}</th><td${row.length === 1 ? ' colspan="3"' : ''}>${esc(v)}</td>`).join('')}</tr>`).join('')}
    ${extra}
  </table>`;

/** 明細表（見積書・注文書・請求書で共通）。明細が少ないときも表の高さを揃える */
function itemsTable(q, minRows = 8) {
  const rows = q.lines.map((l, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td><span class="q-doc__item">${esc(l.name)}</span><span class="q-doc__spec">${esc(l.spec)}</span></td>
      <td class="r">${l.qty}</td>
      <td class="c">${esc(l.unit)}</td>
      <td class="r">${l.unitPrice === null ? '―' : yen(l.unitPrice)}</td>
      <td class="r">${l.amount === null ? '<span class="q-doc__pending">別途お見積り</span>' : yen(l.amount)}</td>
    </tr>`).join('');
  const blank = '<tr class="q-doc__blank"><td></td><td></td><td></td><td></td><td></td><td></td></tr>'
    .repeat(Math.max(0, minRows - q.lines.length));
  return `
    <table class="q-doc__items">
      <thead>
        <tr><th class="c">No.</th><th>品名・仕様</th><th class="r">数量</th><th class="c">単位</th><th class="r">単価</th><th class="r">金額</th></tr>
      </thead>
      <tbody>${rows}${blank}</tbody>
      <tfoot>
        <tr><th colspan="5">小計（税抜）</th><td class="r">${yen(q.subtotal)}</td></tr>
        <tr><th colspan="5">消費税（10%対象 ${yen(q.subtotal)}）</th><td class="r">${yen(q.tax)}</td></tr>
        <tr class="q-doc__grand"><th colspan="5">合計（税込）</th><td class="r">${yen(q.total)}</td></tr>
      </tfoot>
    </table>`;
}

const totalBox = (label, q) => `
  <div class="q-doc__total">
    <span>${esc(label)}（税込）</span>
    <strong>${yen(q.total)}</strong>
  </div>
  ${q.hasPending ? '<p class="q-doc__total-note">※「別途お見積り」の項目を除く</p>' : ''}`;

const remarksBlock = (c) => (c.remarks.trim() ? `<h2>ご要望</h2><p class="q-doc__remarks">${esc(c.remarks)}</p>` : '');

function renderDocument(q, quoteNo, today, terms) {
  const c = state.customer;
  return `
    ${watermark(terms)}
    ${docHead('御 見 積 書', [['見積番号', esc(quoteNo)], ['発行日', formatDate(today)]])}

    <div class="q-doc__parties">
      <div class="q-doc__to">
        ${customerBlock(c)}
        <p class="q-doc__greeting">下記のとおりお見積り申し上げます。</p>
        ${totalBox('お見積金額', q)}
      </div>
      ${issuerBlock(terms)}
    </div>

    ${conditionsTable(quoteConditions(state, today, terms.paymentTerms))}
    ${itemsTable(q)}

    <section class="q-doc__notes">
      <h2>備考</h2>
      <ul>${quoteNotes(q).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
      ${remarksBlock(c)}
    </section>`;
}

/** 注文書：お客様が記入・押印して岩代工業へ送り返す */
function renderOrder(q, quoteNo, today, terms, invoice) {
  const c = state.customer;
  const conditions = quoteConditions(state, today, terms.paymentTerms);
  const fill = '<span class="q-doc__fill">　　　　年　　月　　日</span>';
  const field = (k, v) => `<tr><th>${esc(k)}</th><td>${v ? esc(v) : ''}</td></tr>`;
  const payment = invoice
    ? `お支払いは、あわせて発行した請求書（請求番号 ${invoice.no}）に記載の口座へ、振込期限（${formatDate(invoice.due)}）までにお振込みください。`
    : `${invoiceSkipReason(q)}、金額が確定してから担当者より請求書をお送りします。`;
  return `
    ${watermark(terms)}
    ${docHead('注 文 書', [['見積番号', esc(quoteNo)], ['注文日', fill]])}

    <div class="q-doc__parties q-doc__parties--order">
      <div class="q-doc__to">
        <p class="q-doc__company">${esc(ISSUER.name)}　御中</p>
        <p>${esc(ISSUER.dept)}</p>
        <p class="q-doc__greeting">下記のとおり注文いたします。</p>
        ${totalBox('ご注文金額', q)}
      </div>
      <div class="q-order__buyer">
        <p class="q-order__label">発注者（ご記入・ご捺印ください）</p>
        <div class="q-order__buyer-body">
          <table class="q-order__fields">
            ${field('会社名', c.company)}
            ${c.address ? field('所在地', c.address) : '<tr><th>所在地</th><td class="q-order__write">〒</td></tr>'}
            ${field('部署', c.dept)}
            ${field('ご担当者', c.name)}
            ${field('TEL', c.tel)}
          </table>
          <div class="q-order__seals">
            <div class="q-order__seal q-order__seal--company"><span>社印</span></div>
            <div class="q-order__seal"><span>担当者印</span></div>
          </div>
        </div>
      </div>
    </div>

    ${conditionsTable(conditions, `<tr><th>納入先住所</th>${needsDeliveryAddress(state)
      ? (c.deliveryAddress ? `<td colspan="3">${esc(c.deliveryAddress)}</td>` : '<td colspan="3" class="q-order__write">〒</td>')
      : '<td colspan="3">弊社工場にてお引取り</td>'}</tr>`)}
    ${itemsTable(q, 6)}

    <section class="q-doc__notes">
      <div class="q-order__return">
        <p class="q-order__return-title">ご記入・ご捺印のうえ、見積の有効期限までに次のいずれかでお送りください</p>
        <dl>${ORDER_RETURN.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
        <p class="q-order__payment">${esc(payment)}</p>
      </div>
      ${remarksBlock(c)}
    </section>`;
}

/** 請求書（前払い）：岩代工業の社印・振込先・振込期限入り */
function renderInvoice(q, quoteNo, today, terms, invoice) {
  const c = state.customer;
  const b = terms.bank;
  const notes = [
    '本請求書は、ご注文（注文書のご送付）をいただいた場合に有効となります。ご注文の前にはお振込みにならないようお願いいたします。',
    '振込手数料はお客様にてご負担ください。ご依頼人名は貴社名でお願いいたします。',
    `弊社から振込先の変更をメール等でご連絡することはありません。不審な連絡があった場合は、お電話（${ISSUER.tel}）でご確認ください。`,
    '本請求書はWeb見積システムにより自動作成されたものです。',
  ];
  return `
    ${watermark(terms)}
    ${docHead('御 請 求 書', [['請求番号', esc(invoice.no)], ['見積番号', esc(quoteNo)], ['発行日', formatDate(today)]])}

    <div class="q-doc__parties">
      <div class="q-doc__to">
        ${customerBlock(c)}
        <p class="q-doc__greeting">下記のとおりご請求申し上げます。</p>
        ${totalBox('ご請求金額', q)}
        <p class="q-invoice__due"><span>お振込期限</span><strong>${formatDate(invoice.due)}</strong></p>
      </div>
      ${issuerBlock(terms, { seal: true })}
    </div>

    ${itemsTable(q, 6)}

    <section class="q-invoice__bank">
      <h2>お振込先</h2>
      <table>
        <tr><th>金融機関</th><td>${esc(b.name)}　${esc(b.branch)}</td></tr>
        <tr><th>口座</th><td>${esc(b.type)}　${esc(b.number)}</td></tr>
        <tr><th>口座名義</th><td>${esc(b.holder)}</td></tr>
      </table>
    </section>

    <section class="q-doc__notes">
      <h2>備考</h2>
      <ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
    </section>`;
}

/** 稟議用の参考資料（見積書の2枚目） */
function renderReference(quoteNo, terms) {
  const mounts = [...new Set(state.items.map((it) => it.mount))];
  const models = (mount) => [...new Set(state.items.filter((it) => it.mount === mount)
    .map((it) => modelCode(it.mount, it.diameter)))].join('、');
  const diameters = (mount) => [...new Set(state.items.filter((it) => it.mount === mount)
    .map((it) => DIAMETERS[it.diameter].label))].join('、');

  const specRows = [
    ['型式', (m) => models(m)],
    ['ノズルサイズ', (m) => diameters(m)],
    ['全長', (m) => SPECS[m].length],
    ['可動範囲', (m) => SPECS[m].range],
    ['本体重量', (m) => `${SPECS[m].weight}（ダクトホースを除く）`],
  ];

  return `
    ${watermark(terms)}
    <header class="q-ref__head">
      <div>
        <p class="q-ref__eyebrow">ご参考資料（見積番号 ${esc(quoteNo)} 添付）</p>
        <h1 class="q-ref__title">サポートアーム 導入検討資料</h1>
      </div>
      <p class="q-ref__maker">製造元　${esc(ISSUER.name)}<br><small>東京都大田区・自社工場</small></p>
    </header>

    <section class="q-ref__section">
      <h2>1. ご選定製品の仕様</h2>
      <div class="q-ref__product">
        <div class="q-ref__photos">
          ${mounts.map((m) => `<figure><img src="${MOUNT_MEDIA[m].photo}" alt=""><figcaption>${esc(MOUNTS[m].label)}</figcaption></figure>`).join('')}
        </div>
        <table class="q-ref__table">
          <thead><tr><th></th>${mounts.map((m) => `<th>${esc(MOUNTS[m].label)}</th>`).join('')}</tr></thead>
          <tbody>
            ${specRows.map(([k, f]) => `<tr><th>${esc(k)}</th>${mounts.map((m) => `<td>${esc(f(m))}</td>`).join('')}</tr>`).join('')}
            ${SPECS.common.map(([k, v]) => `<tr><th>${esc(k)}</th><td colspan="${mounts.length}">${esc(v)}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
    </section>

    <section class="q-ref__section">
      <h2>2. 製造元による直接アフターサポート</h2>
      <p class="q-ref__lead">${esc(SUPPORT_LEAD)}${esc(PRICE_REASON)}</p>
      <ul class="q-ref__points">
        ${SUPPORT_POINTS.map((p) => `<li>${icon(p.icon)}<div><h3>${esc(p.title)}</h3><p>${esc(p.text)}</p></div></li>`).join('')}
      </ul>
    </section>

    <section class="q-ref__section q-ref__cols">
      <div>
        <h2>3. 海外製品（一般的な輸入品）との比較</h2>
        <table class="q-ref__table q-ref__compare">
          <thead><tr><th></th><th>サポートアーム</th><th>輸入品</th></tr></thead>
          <tbody>${COMPARISON.map(([k, a, b]) => `<tr><th>${esc(k)}</th><td><b>${esc(a)}</b></td><td>${esc(b)}</td></tr>`).join('')}</tbody>
        </table>
      </div>
      <div>
        <h2>4. ご購入後に受けられる対応</h2>
        <ul class="q-ref__menu">${SUPPORT_MENU.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>
      </div>
    </section>

    <footer class="q-ref__foot">
      <strong>お問い合わせ・アフターサポート窓口</strong>
      ${esc(ISSUER.name)} ${esc(ISSUER.dept)}　TEL ${esc(ISSUER.tel)}（平日 8:30〜17:00）　${esc(ISSUER.email)}
    </footer>`;
}

function showView(view) {
  const isDoc = view === 'document';
  $('builderView').hidden = isDoc;
  $('documentView').hidden = !isDoc;
  document.body.classList.toggle('is-document', isDoc);
  window.scrollTo({ top: 0 });
}

/* ------------------------------------------------------------------ */

/**
 * 控えメールの再表示リンク（/quote/?t=<トークン>）から開いたとき：保存した見積・注文を読み込んで帳票を表示する。
 * 別のパソコン・別の方（購買部など）でも、ここから同じ見積番号のまま注文書・請求書を発行できる
 */
async function openFromLink(token) {
  // トークンはアドレス欄に残さない（ブックマーク・画面共有・計測に載らないように）
  history.replaceState(null, '', location.pathname);
  let data;
  try {
    const res = await fetch(`/api/quote-view?t=${encodeURIComponent(token)}`);
    data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error);
  } catch (e) {
    $('linkError').textContent = `${e.message || 'お見積りを読み込めませんでした。通信状況をご確認のうえ、もう一度リンクを開いてください。'}お手数ですが、下の画面から構成を選んで見積書を発行し直してください。`;
    $('linkError').hidden = false;
    $('linkError').scrollIntoView({ block: 'center' });
    track('quote_link_error');
    return;
  }

  // この見積の内容をカートに読み込む（このパソコンで作りかけのカートは置き換わる）
  const kind = data.order ? 'order' : 'quote';
  const src = data.state;
  // 取り扱いをやめたオプションの行は読み込まない（帳票は保存した内容のまま表示する）
  state.items = src.items.filter((it) => HOODS[it.hood]).map((it, i) => ({ id: `link-${i}`, ...it }));
  state.delivery = { ...src.delivery };
  state.install = { ...src.install };
  state.timing = { ...src.timing };
  state.customer = { ...defaultState().customer, ...src.customer, ...(data.order ? data.order.customer : {}) };
  state.attachRef = !!src.attachRef;
  editingId = state.items.at(-1)?.id ?? null;
  save();
  hydrateForm();
  renderAll();

  const result = data.order
    ? { ...data.order, token: data.token, expired: data.expired }
    : { quoteNo: data.quoteNo, issued: data.issued, quote: data.quote, terms: data.terms, invoice: null, token: data.token, expired: data.expired };
  // 有効期限内なら、ここから同じ見積番号で注文できるように覚えておく
  if (!data.expired || data.order) rememberIssued(issuePayload(kind), kind, result);
  showDocument(result, kind, { fromLink: true });
  track('quote_link_open', { kind, expired: data.expired });
}

// 保存済みのカートがあれば、最後の行を編集中にして開く
editingId = state.items.at(-1)?.id ?? null;
buildOptions();
buildSupport();
hydrateForm();
bindEvents();
renderAll();
observeSteps();
const linkToken = new URLSearchParams(location.search).get('t');
if (linkToken) openFromLink(linkToken);
