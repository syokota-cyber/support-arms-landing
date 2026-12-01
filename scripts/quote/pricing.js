/**
 * Web見積 計算ロジック（純粋関数のみ）
 *
 * 画面とサーバー（フェーズ2以降）で同じ計算をするため、DOM・localStorage・
 * 現在時刻などには触れない。日付は呼び出し側から渡す。
 */

import {
  TAX_RATE, QUOTE_VALID_DAYS, STANDARD_LEAD_DAYS, CONSULT_UNITS,
  MOUNTS, DIAMETERS, ARM_PRICES, HOODS, POLE, ZONES, PREFECTURES, INSTALL,
} from './master.js';

const PREF_TO_ZONE = new Map(PREFECTURES);

export const MAX_QTY = 99;

/** 型式（例: SAK150） */
export const modelCode = (mount, diameter) => `${MOUNTS[mount].series}${diameter}`;

export const zoneOf = (prefecture) => {
  const key = PREF_TO_ZONE.get(prefecture);
  return key ? { key, ...ZONES[key] } : null;
};

/** 同じ構成かどうか（カートに追加するときに数量をまとめるため） */
export const sameConfig = (a, b) =>
  a.mount === b.mount && a.diameter === b.diameter && a.hood === b.hood && !!a.pole === !!b.pole;

export const normalizeQty = (n) => {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v) || v < 1) return 1;
  return Math.min(v, MAX_QTY);
};

/** カート1行分の単価（本体＋フード。支柱は別途なので含めない） */
export const itemUnitPrice = (item) => {
  const arm = ARM_PRICES[modelCode(item.mount, item.diameter)];
  const hood = item.hood !== 'none' ? HOODS[item.hood].prices[item.diameter] : 0;
  return arm + hood;
};

const line = (name, spec, qty, unit, unitPrice) => ({
  name,
  spec,
  qty,
  unit,
  unitPrice,
  amount: unitPrice === null ? null : unitPrice * qty,
});

/**
 * 見積明細と合計を計算する
 * @returns {{ lines, subtotal, tax, total, units, hasPending, needsConsult, notes }}
 *   amount が null の明細は「別途お見積り」で、合計には含めない
 */
export function calculateQuote(state) {
  const lines = [];
  const notes = [];
  const items = state.items || [];
  const units = items.reduce((s, it) => s + it.qty, 0);
  const unitsByMount = { wall: 0, ceiling: 0 };

  for (const it of items) {
    const code = modelCode(it.mount, it.diameter);
    const dia = DIAMETERS[it.diameter];
    unitsByMount[it.mount] += it.qty;
    lines.push(line(
      `サポートアーム ${MOUNTS[it.mount].label} ${code}`,
      `ダクトホースサイズ ${dia.label}／導電性仕様`,
      it.qty, '台', ARM_PRICES[code],
    ));
    if (it.hood !== 'none') {
      lines.push(line(
        `オプション ${HOODS[it.hood].label}`,
        `${dia.hoodSize}（${code}用）`,
        it.qty, '個', HOODS[it.hood].prices[it.diameter],
      ));
    }
    if (it.pole && POLE.availableFor.includes(it.mount)) {
      lines.push(line(POLE.label, `${code}用`, it.qty, '本', POLE.price));
    }
  }

  const { delivery = {}, install = {} } = state;
  const zone = zoneOf(delivery.prefecture);

  if (units > 0 && zone && delivery.method !== 'pickup') {
    const pending = zone.base === null || delivery.remote;
    lines.push(line(
      '運賃',
      `${zone.label}エリア（${delivery.prefecture}${delivery.remote ? '・離島等' : ''}）／${units}台`,
      1, '式',
      pending ? null : zone.base + zone.perExtra * (units - 1),
    ));
  }

  if (units > 0 && zone && install.mode === 'request') {
    const travelPending = zone.travel === null || delivery.remote;
    lines.push(line('取付工事 出張費', `${zone.label}エリア`, 1, '式', travelPending ? null : zone.travel));
    for (const mount of ['wall', 'ceiling']) {
      if (unitsByMount[mount] > 0) {
        lines.push(line(
          `取付工事費（${MOUNTS[mount].label}）`, '本体の取付・動作調整',
          unitsByMount[mount], '台', INSTALL.perUnit[mount],
        ));
      }
    }
    if (install.highWork) {
      lines.push(line('高所作業', '設置高さ3m超（高所作業車等）', 1, '式', null));
    }
    notes.push('取付工事費は、現地調査または設置場所の図面確認のうえで確定します。');
  }

  const subtotal = lines.reduce((s, l) => s + (l.amount ?? 0), 0);
  // 消費税は帳票単位で1回だけ端数処理（切り捨て）する（インボイス制度の端数処理ルール）
  const tax = Math.floor(subtotal * TAX_RATE);
  const hasPending = lines.some((l) => l.amount === null);
  if (hasPending) {
    notes.push('「別途お見積り」の項目は合計金額に含まれていません。仕様確定後に正式にお見積りいたします。');
  }

  // 台数が多い案件は、納期・運賃・取付の段取りを個別に相談したいので直接連絡をお願いする
  const needsConsult = units >= CONSULT_UNITS;
  if (needsConsult) {
    notes.push(`合計台数が${CONSULT_UNITS}台以上のため、詳細はお電話またはお問い合わせフォームから直接ご相談ください。`);
  }

  return { lines, subtotal, tax, total: subtotal + tax, units, hasPending, needsConsult, notes };
}

/* ------------------------------------------------------------------
 * 日付（{ y, m, d } の素の値で扱い、タイムゾーンの影響を受けないようにする）
 * ------------------------------------------------------------------ */

const toUTC = ({ y, m, d }) => Date.UTC(y, m - 1, d);
const fromUTC = (t) => {
  const dt = new Date(t);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
};
export const addDays = (date, days) => fromUTC(toUTC(date) + days * 86400000);
const lastDayOfMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export const formatDate = ({ y, m, d }) => `${y}年${m}月${d}日`;

const PERIOD_NAMES = { 1: '上旬', 2: '中旬', 3: '下旬' };
const periodEndDay = (y, m, p) => (p === 1 ? 10 : p === 2 ? 20 : lastDayOfMonth(y, m));

export const periodLabel = (value) => {
  const [y, m, p] = value.split('-').map(Number);
  return `${y}年${m}月${PERIOD_NAMES[p]}`;
};

/**
 * 選べる納品希望時期（上旬・中旬・下旬）の一覧
 * 期間の末日が「today + 標準納期」以降になるものだけを返す
 */
export function deliveryPeriods(today, count = 18, leadDays = STANDARD_LEAD_DAYS) {
  const earliest = toUTC(addDays(today, leadDays));
  const out = [];
  let { y, m } = today;
  while (out.length < count) {
    for (const p of [1, 2, 3]) {
      if (out.length >= count) break;
      if (toUTC({ y, m, d: periodEndDay(y, m, p) }) >= earliest) {
        const value = `${y}-${m}-${p}`;
        out.push({ value, label: periodLabel(value) });
      }
    }
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

export function timingLabel(timing, today) {
  if (!timing || timing.kind === 'undecided') return '未定（ご相談）';
  if (timing.kind === 'asap') {
    return `できるだけ早く（最短目安：${deliveryPeriods(today, 1)[0].label}）`;
  }
  return periodLabel(timing.period);
}

export const quoteExpiry = (issued) => addDays(issued, QUOTE_VALID_DAYS);

/* ------------------------------------------------------------------
 * 入力チェック
 * ------------------------------------------------------------------ */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 見積書の発行に必要な項目のチェック。エラーの配列（空なら OK）を返す */
export function validateForQuote(state) {
  const errors = [];
  const c = state.customer || {};
  if (!state.items || state.items.length === 0) {
    errors.push({ field: 'items', message: '製品を1つ以上カートに追加してください。' });
  }
  if (!zoneOf(state.delivery?.prefecture)) {
    errors.push({ field: 'prefecture', message: '納入先（設置場所）の都道府県を選んでください。' });
  }
  if (!c.company?.trim()) errors.push({ field: 'company', message: '会社名を入力してください。' });
  if (!c.name?.trim()) errors.push({ field: 'name', message: 'ご担当者名を入力してください。' });
  if (!c.email?.trim()) {
    errors.push({ field: 'email', message: 'メールアドレスを入力してください。' });
  } else if (!EMAIL_RE.test(c.email.trim())) {
    errors.push({ field: 'email', message: 'メールアドレスの形式をご確認ください。' });
  }
  return errors;
}

/* ------------------------------------------------------------------
 * 表示用
 * ------------------------------------------------------------------ */

export const yen = (n) => `¥${n.toLocaleString('ja-JP')}`;

/** 見積番号（フェーズ1はブラウザで仮発行。フェーズ2でサーバー採番に切り替える） */
export function makeQuoteNo(date, randomValues) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const p = (n) => String(n).padStart(2, '0');
  const suffix = Array.from(randomValues.slice(0, 4), (v) => chars[v % chars.length]).join('');
  return `W${String(date.y).slice(2)}${p(date.m)}${p(date.d)}-${suffix}`;
}
