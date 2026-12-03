/**
 * Web見積 計算ロジック（純粋関数のみ）
 *
 * 画面とサーバーで共用するため、DOM・localStorage・現在時刻などには触れない。日付は呼び出し側から渡す。
 * 金額の計算は価格表（scripts/quote/price-table.js の形）を引数で受け取る。
 * 価格表はサーバーにしかないので、金額の計算は実際にはサーバー（functions/）だけで行う。
 */

import {
  TAX_RATE, QUOTE_VALID_DAYS, STANDARD_LEAD_DAYS, CONSULT_UNITS, JOB_ROLES, QUOTE_PURPOSES,
  MOUNTS, DIAMETERS, HOODS, POLE, ZONES, PREFECTURES, ISSUER,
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
export const itemUnitPrice = (item, P) => {
  const arm = P.arms[modelCode(item.mount, item.diameter)];
  const hood = item.hood !== 'none' ? P.hoods[item.hood][item.diameter] : 0;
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

/** 合計台数（金額を使わないので画面側でも計算できる） */
export const totalUnits = (items = []) => items.reduce((s, it) => s + it.qty, 0);

/**
 * 見積明細と合計を計算する
 * @param P 価格表
 * @returns {{ lines, subtotal, tax, total, units, hasPending, needsConsult, notes }}
 *   amount が null の明細は「別途お見積り」で、合計には含めない
 */
export function calculateQuote(state, P) {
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
      `ノズルサイズ ${dia.label}／導電性仕様`,
      it.qty, '台', P.arms[code],
    ));
    if (it.hood !== 'none') {
      lines.push(line(
        `オプション ${HOODS[it.hood].label}`,
        `${dia.hoodSize}（${code}用）`,
        it.qty, '個', P.hoods[it.hood][it.diameter],
      ));
    }
    if (it.pole && POLE.availableFor.includes(it.mount)) {
      lines.push(line(POLE.label, `${code}用`, it.qty, '本', P.pole));
    }
  }

  const { delivery = {}, install = {} } = state;
  const zone = zoneOf(delivery.prefecture);

  if (units > 0 && zone && delivery.method !== 'pickup') {
    const ship = P.shipping[zone.key];
    const pending = ship.base === null || delivery.remote;
    lines.push(line(
      '運賃',
      `${zone.label}エリア（${delivery.prefecture}${delivery.remote ? '・離島等' : ''}）／${units}台`,
      1, '式',
      pending ? null : ship.base + ship.perExtra * (units - 1),
    ));
  }

  if (units > 0 && zone && install.mode === 'request') {
    const travel = P.travel[zone.key];
    lines.push(line('取付工事 出張費', `${zone.label}エリア`, 1, '式', travel === null || delivery.remote ? null : travel));
    for (const mount of ['wall', 'ceiling']) {
      if (unitsByMount[mount] > 0) {
        lines.push(line(
          `取付工事費（${MOUNTS[mount].label}）`, '本体の取付・動作調整',
          unitsByMount[mount], '台', P.install[mount],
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
/** a が b より前の日か */
export const dateBefore = (a, b) => toUTC(a) < toUTC(b);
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
 * 見積書の「条件」「備考」（見積書の画面とメールで同じ文面を使う）
 * ------------------------------------------------------------------ */

/** 見積書の条件欄 [項目, 内容] の配列（支払条件は価格表の設定） */
export function quoteConditions(state, issued, paymentTerms) {
  const zone = zoneOf(state.delivery.prefecture);
  return [
    ['件名', 'サポートアーム 導入の件'],
    ['納品希望時期', timingLabel(state.timing, issued)],
    ['納入場所', `${state.delivery.prefecture}（${zone.label}エリア）${state.delivery.remote ? '・特殊地域' : ''}`],
    ['納入方法', state.delivery.method === 'pickup' ? '弊社工場引取り' : '配送'],
    ['取付', state.install.mode === 'request' ? '弊社にて取付工事' : 'お客様にて取付'],
    ['支払条件', paymentTerms],
    ['有効期限', `${formatDate(quoteExpiry(issued))}（${QUOTE_VALID_DAYS}日間）`],
  ];
}

/** 見積書の備考欄（計算結果に応じた注記＋定型文） */
export const quoteNotes = (q) => [
  ...q.notes,
  'ダクトホースは別売りです（お客様にてご準備ください）。',
  '納期はご注文から約1.5ヶ月です。特殊仕様の場合は長くなることがあります。',
  '導入後の技術相談・部品交換・修理は、製造元の岩代工業が直接対応いたします。',
  '本見積書はWeb見積システムにより自動作成されたものです。',
];

/* ------------------------------------------------------------------
 * 注文書・請求書（見積書と同時に発行する）
 * ------------------------------------------------------------------ */

/**
 * 請求書を出せるか。金額が確定しているときだけ出す
 * （「別途お見積り」の項目がある・合計10台以上の直接相談は、金額確定後に担当者から送る）
 */
export const canInvoice = (q) => q.units > 0 && !q.hasPending && !q.needsConsult;

/** 請求書を出さない理由（画面・メールの案内文） */
export const invoiceSkipReason = (q) => (q.needsConsult
  ? `合計台数が${CONSULT_UNITS}台以上のため`
  : '「別途お見積り」の項目があるため');

/** 請求番号：見積番号に対応させる（W261201-ABCD-2 → INV-W261201-ABCD-2） */
export const invoiceNo = (quoteNo) => `INV-${quoteNo}`;

/** 振込期限（発行日から days 日後。既定は見積の有効期限と同じ日） */
export const paymentDue = (issued, days = QUOTE_VALID_DAYS) => addDays(issued, days);

/** 振込先を1行で（メール用） */
export const bankText = (b) => `${b.name} ${b.branch} ${b.type} ${b.number} ${b.holder}`;

/** 注文書の送り先（注文書とメールで同じ文面） */
export const ORDER_RETURN = [
  ['FAX', ISSUER.fax],
  ['メール', `${ISSUER.email}（スキャン・撮影したPDF・画像で可）`],
  ['郵送', `${ISSUER.postal} ${ISSUER.address} ${ISSUER.name} ${ISSUER.dept}`],
];

/* ------------------------------------------------------------------
 * 入力チェック
 * ------------------------------------------------------------------ */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const URL_RE = /https?:\/\/|www\./i;

/** 文字数の上限（問い合わせフォームの考え方に合わせる） */
export const LIMITS = { company: 80, dept: 80, name: 40, email: 120, tel: 20, remarks: 300, address: 120, deliveryAddress: 120 };

/** 注文のとき納入先住所が要るか（工場引取りでお客様取付なら、納入先がないので不要） */
export const needsDeliveryAddress = (state) => !(state.delivery?.method === 'pickup' && state.install?.mode !== 'request');

/** 住所の先頭の郵便番号（〒123-4567）を除く */
const stripPostal = (s) => s.replace(/^〒?\s*\d{3}-?\d{4}\s*/, '');

/** カートの中身のチェック（見積書の登録画面を開く前） */
export function validateCart(state) {
  const errors = [];
  if (!state.items || state.items.length === 0) {
    errors.push({ field: 'items', message: '製品を1つ以上カートに追加してください。' });
  }
  if (!zoneOf(state.delivery?.prefecture)) {
    errors.push({ field: 'prefecture', message: '納入先（設置場所）の都道府県を選んでください。' });
  }
  return errors;
}

/**
 * 帳票の発行時に登録してもらう情報のチェック（画面とサーバーで共用）
 * kind 'quote'：見積書の用途が必須 / 'order'：電話番号・所在地・納入先住所が必須（用途は聞かない）
 */
export function validateCustomer(c = {}, { kind = 'quote', state = {} } = {}) {
  const errors = [];
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  if (!str(c.company)) errors.push({ field: 'company', message: '会社名を入力してください。' });
  if (!str(c.name)) errors.push({ field: 'name', message: 'お名前を入力してください。' });
  if (!str(c.email)) {
    errors.push({ field: 'email', message: 'メールアドレスを入力してください。' });
  } else if (!EMAIL_RE.test(str(c.email))) {
    errors.push({ field: 'email', message: 'メールアドレスの形式をご確認ください。' });
  }
  if (kind === 'order') {
    if (!str(c.tel)) errors.push({ field: 'tel', message: 'ご注文の際は電話番号を入力してください（納品日程のご連絡に使います）。' });
    if (!str(c.address)) errors.push({ field: 'address', message: '所在地（ご住所）を入力してください。' });
    if (needsDeliveryAddress(state)) {
      const pref = state.delivery?.prefecture || '';
      const addr = stripPostal(str(c.deliveryAddress));
      if (!addr) {
        errors.push({ field: 'deliveryAddress', message: '納入先住所を入力してください。' });
      } else if (pref && !addr.startsWith(pref)) {
        // 運賃・出張費は配送先の都道府県で計算しているので、食い違うと金額が合わなくなる
        errors.push({ field: 'deliveryAddress', message: `納入先住所は、配送先で選んだ「${pref}」の住所を入力してください（運賃・出張費は都道府県で計算しています）。` });
      }
    }
  }
  if (!JOB_ROLES.includes(c.jobRole)) errors.push({ field: 'jobRole', message: '業種・職種を選んでください。' });
  if (kind === 'quote' && !QUOTE_PURPOSES.includes(c.purpose)) errors.push({ field: 'purpose', message: '見積書の用途を選んでください。' });
  for (const [k, max] of Object.entries(LIMITS)) {
    if (str(c[k]).length > max) errors.push({ field: k, message: `${max}文字以内で入力してください。` });
  }
  // 迷惑送信対策：問い合わせフォームと同じく、URLを含む送信は受け付けない
  if (['company', 'dept', 'name', 'remarks', 'address', 'deliveryAddress'].some((k) => URL_RE.test(str(c[k])))) {
    errors.push({ field: 'remarks', message: 'URLを含む送信はできません。' });
  }
  return errors;
}

/** 帳票の発行に必要なすべてのチェック */
export const validateForQuote = (state, kind = 'quote') => [...validateCart(state), ...validateCustomer(state.customer, { kind, state })];

/* ------------------------------------------------------------------
 * 表示用
 * ------------------------------------------------------------------ */

export const yen = (n) => `¥${n.toLocaleString('ja-JP')}`;

/** 見積番号（サーバーで発行する） */
export function makeQuoteNo(date, randomValues) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const p = (n) => String(n).padStart(2, '0');
  const suffix = Array.from(randomValues.slice(0, 4), (v) => chars[v % chars.length]).join('');
  return `W${String(date.y).slice(2)}${p(date.m)}${p(date.d)}-${suffix}`;
}
