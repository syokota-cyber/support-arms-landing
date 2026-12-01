/**
 * Web見積 画面制御（フェーズ1：ブラウザ内で完結。サーバー送信なし）
 */

import {
  PROVISIONAL, CONSULT_UNITS, MOUNTS, DIAMETERS, HOODS, POLE, PREFECTURES, ZONES, INSTALL,
  STANDARD_LEAD_DAYS, ISSUER, PAYMENT_TERMS, QUOTE_VALID_DAYS,
} from './master.js';
import {
  calculateQuote, itemUnitPrice, modelCode, sameConfig, normalizeQty, zoneOf,
  deliveryPeriods, timingLabel, validateForQuote, quoteExpiry, formatDate,
  makeQuoteNo, yen,
} from './pricing.js';
import {
  MOUNT_MEDIA, DUCT_SIZES, HOOD_MEDIA, SPECS, SUPPORT_LEAD, SUPPORT_POINTS, SUPPORT_MENU,
  COMPARISON, PRICE_REASON, icon,
} from './content.js';

const STORAGE_KEY = 'sa-web-quote-v1';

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
  customer: { company: '', dept: '', name: '', email: '', tel: '', remarks: '' },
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
            <span class="q-mount__price" data-mount-price="${key}"></span>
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
        <span class="q-hood__price" data-hood-price="${key}"></span>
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
}

/* ------------------------------------------------------------------
 * 描画
 * ------------------------------------------------------------------ */

const itemTitle = (it) => `${MOUNTS[it.mount].label} ${modelCode(it.mount, it.diameter)}`;
const itemSpec = (it) => [
  `ダクト ${DIAMETERS[it.diameter].label}`,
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

  // 選んだダクト径での価格をカードに反映
  for (const key of Object.keys(MOUNTS)) {
    document.querySelector(`[data-mount-price="${key}"]`).textContent =
      `${modelCode(key, cfg.diameter)}　${yen(itemUnitPrice({ mount: key, diameter: cfg.diameter, hood: 'none' }))}`;
  }
  for (const [key, h] of Object.entries(HOODS)) {
    document.querySelector(`[data-hood-price="${key}"]`).textContent =
      h.prices ? `+${yen(h.prices[cfg.diameter])}` : '標準';
  }
  $('hoodDim').innerHTML = cfg.hood === 'none'
    ? ''
    : `${hoodDimSvg(cfg.diameter)}<p>${esc(HOODS[cfg.hood].label)}（${esc(DIAMETERS[cfg.diameter].hoodSize)}）<br><small>写真はイメージです</small></p>`;

  $('draftModel').textContent = itemTitle(cfg);
  $('draftSpec').textContent = itemSpec(cfg);
  animateYen($('draftPrice'), itemUnitPrice(cfg));
}

function renderCart() {
  const units = state.items.reduce((s, it) => s + it.qty, 0);
  $('cartCount').textContent = units ? `${state.items.length}構成・計${units}台` : '';
  $('cartEmpty').hidden = state.items.length > 0;
  $('cartList').innerHTML = state.items.map((it) => `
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
      <span class="q-cart__amount">${yen(itemUnitPrice(it) * it.qty)}</span>
      <button type="button" class="q-cart__remove" data-cart-remove aria-label="${esc(itemTitle(it))}を削除">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>
    </li>`).join('');
}

function renderConditional(q) {
  const zone = zoneOf(state.delivery.prefecture);
  const units = Math.max(q.units, 1);
  if (!zone) {
    $('zoneCard').innerHTML = '<p class="q-zone__empty">都道府県を選ぶと、配送エリアと運賃の目安が表示されます。</p>';
  } else {
    const pending = zone.base === null || state.delivery.remote;
    const ship = state.delivery.method === 'pickup'
      ? '引取りのため運賃なし'
      : pending ? '運賃は別途お見積り' : `運賃 ${yen(zone.base + zone.perExtra * (units - 1))}（${units}台）`;
    $('zoneCard').innerHTML = `
      <span class="q-zone__label">配送エリア</span>
      <strong class="q-zone__name">${esc(zone.label)}</strong>
      <span class="q-zone__fee">${esc(ship)}</span>`;
  }

  const travel = zone && zone.travel !== null && !state.delivery.remote ? yen(zone.travel) : null;
  $('installPrice').textContent = zone
    ? `出張費 ${travel ?? '別途'}＋1台 ${yen(INSTALL.perUnit.wall)}〜`
    : `1台 ${yen(INSTALL.perUnit.wall)}〜＋出張費`;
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
function renderConsult(q) {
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

function renderSummary(q) {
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
}

/** ステップナビの完了マーク */
function renderStepNav() {
  const c = state.customer;
  const done = {
    product: state.items.length > 0,
    delivery: !!zoneOf(state.delivery.prefecture),
    // 取付・時期は初期値があるので、製品を選んで先に進んだ時点で完了扱いにする
    install: state.items.length > 0,
    timing: state.items.length > 0,
    customer: !!(c.company.trim() && c.name.trim() && c.email.trim()),
  };
  document.querySelectorAll('[data-step]').forEach((a) => {
    a.classList.toggle('is-done', !!done[a.dataset.step]);
  });
}

function renderAll() {
  const q = calculateQuote(state);
  renderDraft();
  renderCart();
  renderConditional(q);
  renderSummary(q);
  renderConsult(q);
  renderStepNav();
  refreshErrors();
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
      case 'attachRefInput': state.attachRef = t.checked; break;
      default:
        if (t.matches('[data-cart-qty]')) {
          const item = state.items.find((it) => it.id === t.closest('[data-id]').dataset.id);
          item.qty = normalizeQty(t.value);
        }
    }
    save();
    renderAll();
  });

  // 入力中の文字は再描画せずに保存だけする（カーソル位置が飛ばないように）
  form.addEventListener('input', (e) => {
    const key = e.target.dataset.customer;
    if (key) {
      state.customer[key] = e.target.value;
      save();
      renderStepNav();
      refreshErrors();
    }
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

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    issueQuote();
  });

  $('backToEditBtn').addEventListener('click', () => showView('builder'));
  $('printBtn').addEventListener('click', () => {
    track('quote_print', { attach_ref: state.attachRef });
    window.print();
  });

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

/** 一度「見積書を作成」を押したら、以降は入力のたびにエラー表示を更新する */
let validationShown = false;

function refreshErrors() {
  if (validationShown) showErrors(validateForQuote(state), { focus: false });
}

function showErrors(errors, { focus = true } = {}) {
  document.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
  $('sumErrors').innerHTML = errors.map((e) => `<li>${esc(e.message)}</li>`).join('');
  const fieldEl = {
    items: $('cartList'), prefecture: $('prefectureInput'),
    company: $('company'), name: $('name'), email: $('email'),
  };
  for (const e of errors) fieldEl[e.field]?.classList.add('is-invalid');
  if (focus && errors.length) {
    const first = fieldEl[errors[0].field];
    first?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
    if (first && first.tagName !== 'UL') first.focus({ preventScroll: true });
  }
}

function issueQuote() {
  validationShown = true;
  const errors = validateForQuote(state);
  showErrors(errors);
  if (errors.length) return;

  const today = todayParts();
  const quoteNo = makeQuoteNo(today, crypto.getRandomValues(new Uint8Array(4)));
  const q = calculateQuote(state);
  $('quoteDoc').innerHTML = renderDocument(q, quoteNo, today);
  $('refDoc').hidden = !state.attachRef;
  $('refDoc').innerHTML = state.attachRef ? renderReference(quoteNo) : '';
  track('quote_issue', {
    value: q.total, currency: 'JPY', units: q.units, has_pending: q.hasPending, attach_ref: state.attachRef,
  });
  showView('document');
}

/** [a, b, c, d] → [[a, b], [c, d]]（奇数個のときは最後が1つ） */
const pairs = (arr) => arr.reduce((rows, x, i) => (i % 2 ? rows[rows.length - 1].push(x) : rows.push([x]), rows), []);

const watermark = () => (PROVISIONAL ? '<div class="q-doc__watermark" aria-hidden="true">仮価格・テスト</div>' : '');

function renderDocument(q, quoteNo, today) {
  const c = state.customer;
  const zone = zoneOf(state.delivery.prefecture);
  const conditions = [
    ['件名', 'サポートアーム 導入の件'],
    ['納品希望時期', timingLabel(state.timing, today)],
    ['納入場所', `${state.delivery.prefecture}（${zone.label}エリア）${state.delivery.remote ? '・特殊地域' : ''}`],
    ['納入方法', state.delivery.method === 'pickup' ? '弊社工場引取り' : '配送'],
    ['取付', state.install.mode === 'request' ? '弊社にて取付工事' : 'お客様にて取付'],
    ['支払条件', PAYMENT_TERMS],
    ['有効期限', `${formatDate(quoteExpiry(today))}（${QUOTE_VALID_DAYS}日間）`],
  ];
  const notes = [
    ...q.notes,
    'ダクトホースは別売りです（お客様にてご準備ください）。',
    '納期はご注文から約1.5ヶ月です。特殊仕様の場合は長くなることがあります。',
    '導入後の技術相談・部品交換・修理は、製造元の岩代工業が直接対応いたします。',
    '本見積書はWeb見積システムにより自動作成されたものです。',
  ];
  const rows = q.lines.map((l, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td><span class="q-doc__item">${esc(l.name)}</span><span class="q-doc__spec">${esc(l.spec)}</span></td>
      <td class="r">${l.qty}</td>
      <td class="c">${esc(l.unit)}</td>
      <td class="r">${l.unitPrice === null ? '―' : yen(l.unitPrice)}</td>
      <td class="r">${l.amount === null ? '<span class="q-doc__pending">別途お見積り</span>' : yen(l.amount)}</td>
    </tr>`).join('');
  // 明細が少ないときも表の高さを揃える（帳票らしく見せる）
  const blank = '<tr class="q-doc__blank"><td></td><td></td><td></td><td></td><td></td><td></td></tr>'
    .repeat(Math.max(0, 8 - q.lines.length));

  return `
    ${watermark()}
    <header class="q-doc__head">
      <h1 class="q-doc__title">御 見 積 書</h1>
      <dl class="q-doc__meta">
        <div><dt>見積番号</dt><dd>${esc(quoteNo)}</dd></div>
        <div><dt>発行日</dt><dd>${formatDate(today)}</dd></div>
      </dl>
    </header>

    <div class="q-doc__parties">
      <div class="q-doc__to">
        <p class="q-doc__company">${esc(c.company)}　御中</p>
        ${c.dept ? `<p>${esc(c.dept)}</p>` : ''}
        <p>${esc(c.name)}　様</p>
        <p class="q-doc__greeting">下記のとおりお見積り申し上げます。</p>
        <div class="q-doc__total">
          <span>お見積金額（税込）</span>
          <strong>${yen(q.total)}</strong>
        </div>
        ${q.hasPending ? '<p class="q-doc__total-note">※「別途お見積り」の項目を除く</p>' : ''}
      </div>
      <div class="q-doc__from">
        <p class="q-doc__issuer">${esc(ISSUER.name)}</p>
        <p>${esc(ISSUER.dept)}</p>
        <p>${esc(ISSUER.postal)} ${esc(ISSUER.address)}</p>
        <p>TEL ${esc(ISSUER.tel)}　FAX ${esc(ISSUER.fax)}</p>
        <p>${esc(ISSUER.email)}</p>
        ${ISSUER.invoiceRegNo ? `<p>登録番号 ${esc(ISSUER.invoiceRegNo)}</p>` : ''}
      </div>
    </div>

    <table class="q-doc__conditions">
      <colgroup><col class="k"><col><col class="k"><col></colgroup>
      <tr><th>${esc(conditions[0][0])}</th><td colspan="3">${esc(conditions[0][1])}</td></tr>
      ${pairs(conditions.slice(1)).map((row) => `<tr>${row.map(([k, v]) =>
        `<th>${esc(k)}</th><td>${esc(v)}</td>`).join('')}</tr>`).join('')}
    </table>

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
    </table>

    <section class="q-doc__notes">
      <h2>備考</h2>
      <ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
      ${c.remarks.trim() ? `<h2>ご要望</h2><p class="q-doc__remarks">${esc(c.remarks)}</p>` : ''}
    </section>`;
}

/** 稟議用の参考資料（見積書の2枚目） */
function renderReference(quoteNo) {
  const mounts = [...new Set(state.items.map((it) => it.mount))];
  const models = (mount) => [...new Set(state.items.filter((it) => it.mount === mount)
    .map((it) => modelCode(it.mount, it.diameter)))].join('、');
  const diameters = (mount) => [...new Set(state.items.filter((it) => it.mount === mount)
    .map((it) => DIAMETERS[it.diameter].label))].join('、');

  const specRows = [
    ['型式', (m) => models(m)],
    ['ダクトホースサイズ', (m) => diameters(m)],
    ['全長', (m) => SPECS[m].length],
    ['可動範囲', (m) => SPECS[m].range],
    ['本体重量', (m) => `${SPECS[m].weight}（ダクトホースを除く）`],
  ];

  return `
    ${watermark()}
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

$('provisionalBanner').hidden = !PROVISIONAL;
// 保存済みのカートがあれば、最後の行を編集中にして開く
editingId = state.items.at(-1)?.id ?? null;
buildOptions();
buildSupport();
hydrateForm();
bindEvents();
renderAll();
observeSteps();
