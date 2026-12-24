/**
 * Web見積の価格表：形の定義・CSVの読み書き・入力チェック・差分
 *
 * 管理画面（/quote/admin/）とサーバー（functions/）の両方で使う。
 * このファイル自体には金額を書かない（公開されても価格が漏れないように）。
 * 実際の価格は Cloudflare KV（未登録のときは functions/_lib/default-prices.js）にある。
 *
 * 価格表の形（金額はすべて税抜・円。null は「別途お見積り」）
 * {
 *   provisional: true/false,               // true のあいだは画面に「テスト版」、帳票に透かし
 *   arms:     { SAK100, SAK150, SAK200, SAT100, SAT150, SAT200 },
 *   hoods:    { sus: { 100, 150, 200 } },
 *   pole:     number | null,
 *   shipping: { <エリア>: { base, perExtra } },   // 運賃 = base + perExtra ×（台数−1）。null なら別途
 *   travel:   { <エリア>: number | null },        // 取付工事の出張費
 *   install:  { wall, ceiling },                  // 取付工事の1台あたり作業費
 *   paymentTerms: '前払い（銀行振込）',
 *   invoiceRegNo: '',                             // 適格請求書発行事業者 登録番号（空なら印字しない）
 *   bank: { name, branch, type, number, holder }, // 請求書の振込先（type は「普通」「当座」、number は7桁）
 *   paymentDueDays: 30,                           // 請求書の振込期限（発行日から何日後）
 * }
 *
 * あとから増やした項目には fallback: true を付ける。保存済みの価格表にその項目が無いときは、
 * 初期値で補ってから使う（fillMissing）。補わないと検証に落ち、見積が初期値（仮価格）に戻ってしまうため。
 */

import { MOUNTS, DIAMETERS, HOODS, ZONES, PREFECTURES, QUOTE_VALID_DAYS } from './master.js';
import { STYLE } from './xlsx.js';

const MAX_YEN = 99_999_999;
/** 改定率で計算した金額の丸め（四捨五入）の単位 */
export const RATE_ROUND = 100;

/** エリアに含まれる都道府県（記入用シートの説明に使う） */
export const ZONE_PREFS = Object.fromEntries(Object.keys(ZONES).map((z) => [z, PREFECTURES.filter(([, k]) => k === z).map(([p]) => p)]));
const prefList = (zone) => {
  const list = ZONE_PREFS[zone];
  return list.length > 4 ? `${list.slice(0, 3).join('・')} ほか（計${list.length}都道府県）` : list.join('・');
};

/**
 * CSV・Excel の1行＝価格表の1項目。code は「コード」列で、行の並びはこの順。
 * desc は記入用シートに載せる「何の金額か」の説明
 */
export const PRICE_ROWS = (() => {
  const rows = [];
  for (const [mount, m] of Object.entries(MOUNTS)) {
    for (const [dia, d] of Object.entries(DIAMETERS)) {
      const code = `${m.series}${dia}`;
      rows.push({
        code: `arm.${code}`, group: '本体', label: `${m.label} ${code}（ノズル${d.label}）`, path: ['arms', code], kind: 'yen',
        desc: `サポートアーム本体（${m.label}・ノズル${d.label}用）1台の販売価格。ダクトホースは含みません（お客様手配）。`,
      });
    }
  }
  for (const hood of Object.keys(HOODS).filter((h) => h !== 'none')) {
    for (const [dia, d] of Object.entries(DIAMETERS)) {
      rows.push({
        code: `hood.${hood}.${dia}`, group: 'フード', label: `${HOODS[hood].label} ${d.label}用`, path: ['hoods', hood, dia], kind: 'yen',
        desc: `オプションの吸込みフード（${HOODS[hood].label.replace('製フード', '製')}・${d.hoodSize}）1個の価格。本体に追加で付ける場合の金額です。`,
      });
    }
  }
  rows.push({
    code: 'pole', group: '支柱', label: '支柱（アンカー固定）1本', path: ['pole'], kind: 'yenOrBlank',
    desc: '壁取付型を壁から離して設置するための支柱1本（床にアンカー固定）。設置場所ごとに見積もる場合は「別途」。',
  });
  for (const [zone, z] of Object.entries(ZONES)) {
    rows.push({
      code: `ship.${zone}.base`, group: '運賃', label: `${z.label} 1台目`, path: ['shipping', zone, 'base'], kind: 'yenOrBlank', pair: `ship.${zone}.extra`,
      desc: `${z.label}エリア（${prefList(zone)}）へ配送するときの運賃（1台目）。`,
    });
    rows.push({
      code: `ship.${zone}.extra`, group: '運賃', label: `${z.label} 2台目以降（1台あたり）`, path: ['shipping', zone, 'perExtra'], kind: 'yenOrBlank', pair: `ship.${zone}.base`,
      desc: `同じ${z.label}エリアへ2台目以降を一緒に送るとき、1台増えるごとに加算する運賃。追加なしなら 0。`,
    });
  }
  for (const [zone, z] of Object.entries(ZONES)) {
    rows.push({
      code: `travel.${zone}`, group: '取付出張費', label: z.label, path: ['travel', zone], kind: 'yenOrBlank',
      desc: `取付工事を依頼されたとき、${z.label}エリアへ伺う1回分の出張費（交通費・移動時間など）。台数によらず1回。`,
    });
  }
  for (const [mount, m] of Object.entries(MOUNTS)) {
    rows.push({
      code: `install.${mount}`, group: '取付作業費', label: `${m.label} 1台あたり`, path: ['install', mount], kind: 'yen',
      desc: `取付工事を依頼されたときの、${m.label}1台あたりの取付・動作調整の作業費（出張費は別）。`,
    });
  }
  // 仮価格かどうかは管理画面で決める（記入用シートには載せない）
  rows.push({ code: 'setting.provisional', group: '設定', label: '仮価格の表示（1＝仮価格として表示／0＝正式価格）', path: ['provisional'], kind: 'flag', adminOnly: true });
  rows.push({
    code: 'setting.payment_terms', group: '見積書の記載', label: '支払条件', path: ['paymentTerms'], kind: 'text', max: 60,
    desc: '見積書・注文書の「支払条件」欄とお客様へのメールにそのまま印字する文言。請求書は前払いの形で発行します。例：前払い（銀行振込）',
  });
  rows.push({
    code: 'setting.invoice_reg_no', group: '見積書の記載', label: '適格請求書発行事業者 登録番号', path: ['invoiceRegNo'], kind: 'regNo',
    desc: 'インボイス制度の登録番号（T＋13桁）。見積書・請求書の発行元欄に印字します。分からなければ空欄で構いません。',
  });
  const BANK = '請求書の記載';
  rows.push({
    code: 'setting.bank_name', group: BANK, label: '振込先 銀行名', path: ['bank', 'name'], kind: 'text', max: 30, fallback: true,
    desc: '請求書の「お振込先」に印字する銀行名。例：○○銀行',
  });
  rows.push({
    code: 'setting.bank_branch', group: BANK, label: '振込先 支店名', path: ['bank', 'branch'], kind: 'text', max: 30, fallback: true,
    desc: '振込先の支店名。支店番号を併記しても構いません。例：○○支店（123）',
  });
  rows.push({
    code: 'setting.bank_type', group: BANK, label: '振込先 口座種別', path: ['bank', 'type'], kind: 'accountType', fallback: true,
    desc: '「普通」または「当座」。',
  });
  rows.push({
    code: 'setting.bank_number', group: BANK, label: '振込先 口座番号', path: ['bank', 'number'], kind: 'accountNo', fallback: true,
    desc: '7桁の口座番号。先頭の0も含めて記入してください（例：0123456）。',
  });
  rows.push({
    code: 'setting.bank_holder', group: BANK, label: '振込先 口座名義', path: ['bank', 'holder'], kind: 'text', max: 60, fallback: true,
    desc: '通帳どおりの口座名義（カナ）。例：イワシロコウギヨウ（カ',
  });
  rows.push({
    code: 'setting.payment_due_days', group: BANK, label: '振込期限（発行日から何日後）', path: ['paymentDueDays'], kind: 'days', fallback: true,
    desc: `請求書の振込期限を、発行日から何日後にするか。見積の有効期限（${QUOTE_VALID_DAYS}日）と同じにすると、有効期限内のお振込みになります。`,
  });
  return rows;
})();

/** 取り扱いをやめた項目。以前に配った記入用シート・雛形に残っていても読み飛ばす */
const RETIRED_CODE = /^hood\.alu\./;

const ROW_BY_CODE = new Map(PRICE_ROWS.map((r) => [r.code, r]));

/** 全角の数字・小数点を半角に */
const toHalf = (s) => s.replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

/** 記入用シートの「記入のしかた」 */
export const FILL_HINTS = {
  yen: '必須。金額（円・税抜）を数字で',
  yenOrBlank: '必須。金額（円・税抜）、または案件ごとに見積もるなら「別途」',
  text: '必須。文字で',
  regNo: '任意。T＋13桁（未登録・不明なら空欄）',
  accountType: '必須。「普通」または「当座」',
  accountNo: '必須。7桁の数字（先頭の0も）',
  days: '必須。日数を数字で（1〜90）',
};

export const HINTS = {
  yen: '金額（円・税抜）',
  yenOrBlank: '金額 または「別途」（＝別途お見積り）',
  flag: '1＝仮価格として表示／0＝正式価格',
  text: '文字（帳票に印字）',
  regNo: 'T＋13桁。消すときは「なし」',
  accountType: '普通／当座',
  accountNo: '7桁の数字',
  days: '日数（1〜90）',
};

/** 文字として扱う項目（Excel では文字の記入欄にする。口座番号の先頭の0が消えないように） */
export const isTextKind = (kind) => ['text', 'regNo', 'accountType', 'accountNo'].includes(kind);

/* ---------- 値の出し入れ ---------- */

export const getAt = (table, path) => path.reduce((o, k) => (o == null ? undefined : o[k]), table);

function setAt(table, path, value) {
  let o = table;
  for (const k of path.slice(0, -1)) o = o[k] ??= {};
  o[path.at(-1)] = value;
}

/** あとから増やした項目（fallback: true）が保存済みの価格表に無ければ、defaults の値で補う */
export function fillMissing(table, defaults) {
  if (!table || typeof table !== 'object') return table;
  const out = JSON.parse(JSON.stringify(table));
  for (const row of PRICE_ROWS) {
    if (row.fallback && getAt(out, row.path) === undefined) setAt(out, row.path, getAt(defaults, row.path));
  }
  return out;
}

/** 価格表の値 → 画面・CSVに出す文字 */
export function formatValue(row, v) {
  if (row.kind === 'flag') return v ? '1' : '0';
  if (isTextKind(row.kind)) return v ?? '';
  return v === null || v === undefined ? '' : String(v);
}

/** 画面・CSVの文字 → 価格表の値。読めなければ { error } */
export function parseValue(row, raw) {
  const s = String(raw ?? '').trim();
  if (row.kind === 'flag') {
    if (s === '1') return { value: true };
    if (s === '0') return { value: false };
    return { error: '1 または 0 を入れてください' };
  }
  if (row.kind === 'text') {
    if (!s) return { error: '入力してください' };
    if (s.length > row.max) return { error: `${row.max}文字以内にしてください` };
    return { value: s };
  }
  if (row.kind === 'regNo') {
    if (!s || s === 'なし') return { value: '' };
    return /^T\d{13}$/.test(s) ? { value: s } : { error: 'T＋13桁の数字で入れてください（例：T1234567890123）' };
  }
  if (row.kind === 'accountType') {
    const t = s.replace(/預金$/, '');
    return t === '普通' || t === '当座' ? { value: t } : { error: '「普通」または「当座」と入れてください' };
  }
  if (row.kind === 'accountNo') {
    // Excel で数値として保存されると先頭の0が消えるので、7桁に満たなければ0で埋める
    const d = toHalf(s).replace(/[-\s]/g, '');
    return /^\d{1,7}$/.test(d) ? { value: d.padStart(7, '0') } : { error: '口座番号は7桁の数字で入れてください（例：0123456）' };
  }
  if (row.kind === 'days') {
    const d = toHalf(s).replace(/日(後)?$/, '');
    if (!/^\d+$/.test(d)) return { error: '日数を数字で入れてください（例：30）' };
    const v = Number(d);
    return v >= 1 && v <= 90 ? { value: v } : { error: '1〜90日の範囲で入れてください' };
  }
  // 金額：「320,000」「¥320000」「320000円」「３２００００」も受け付ける。「別途」は別途お見積り
  const n = toHalf(s.replace(/[,，¥￥円\s]/g, ''));
  if (!n || n === '別途' || n === '別途お見積り') {
    return row.kind === 'yenOrBlank' ? { value: null } : { error: n ? 'この項目は「別途」にできません。金額を入れてください' : '金額を入れてください' };
  }
  if (!/^\d+(\.\d+)?$/.test(n)) return { error: '金額は数字で入れてください' };
  // Excel の計算式で出た小数は、円未満を四捨五入する
  const v = Math.round(Number(n));
  if (v > MAX_YEN) return { error: '金額が大きすぎます' };
  return { value: v };
}

/** 価格表全体のチェック。問題がなければ空配列 */
export function validatePriceTable(table) {
  const errors = [];
  if (!table || typeof table !== 'object') return [{ code: '', label: '価格表', message: '価格表を読み取れませんでした' }];
  for (const row of PRICE_ROWS) {
    const { error } = parseValue(row, formatValue(row, getAt(table, row.path)));
    if (error) errors.push({ code: row.code, label: `${row.group}：${row.label}`, message: error });
  }
  // 運賃は「1台目」と「2台目以降」を両方入れるか、両方空欄（別途）にする
  for (const zone of Object.keys(ZONES)) {
    const s = table.shipping?.[zone] || {};
    if ((s.base === null) !== (s.perExtra === null)) {
      errors.push({ code: `ship.${zone}.base`, label: `運賃：${ZONES[zone].label}`, message: '「1台目」と「2台目以降」は両方入れるか、両方空欄（別途お見積り）にしてください' });
    }
  }
  return errors;
}

/* ---------- CSV ---------- */

/** 雛形（Excel・CSV共通）の列 */
export const TEMPLATE_HEADER = ['コード', '区分', '項目', '現在の価格', '新しい価格', '改定率（%）', '入力のしかた', 'メモ'];

const isYen = (row) => row.kind === 'yen' || row.kind === 'yenOrBlank';
/** 「現在の価格」列に出す値（金額は数値のまま） */
const currentCell = (row, v) => {
  if (isYen(row)) return v === null || v === undefined ? '別途' : v;
  return formatValue(row, v);
};

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** 価格表 → 雛形の CSV（「新しい価格」「改定率」は空欄。Excel で開けるよう、ダウンロード時に BOM を付けること） */
export function tableToCsv(table) {
  const lines = [TEMPLATE_HEADER.join(',')];
  for (const row of PRICE_ROWS) {
    lines.push([row.code, row.group, row.label, currentCell(row, getAt(table, row.path)), '', '', HINTS[row.kind], ''].map(csvCell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

/** 記入用シートの列 */
export const FILL_HEADER = ['No.', '区分', '項目', '説明（何の金額か）', '記入欄（税抜・円）', '記入のしかた', '担当者メモ', 'コード（システム用・変更しない）'];

/**
 * 記入用シート（空欄から正式な価格を記入してもらう雛形）のシート定義。
 * 今の価格は載せない（ダミー価格を正しい値と取り違えないように）
 */
export function fillSheets({ exportedAt = '' } = {}) {
  const rows = PRICE_ROWS.filter((r) => !r.adminOnly);
  let group = '';
  const body = rows.map((row, i) => {
    const first = row.group !== group;
    group = row.group;
    const isText = isTextKind(row.kind);
    return [
      { v: i + 1, s: STYLE.muted },
      { v: row.group, s: first ? STYLE.group : STYLE.muted },
      { v: row.label, s: STYLE.normal },
      { v: row.desc || '', s: STYLE.hint },
      { v: '', s: isText ? STYLE.inputText : STYLE.input },
      { v: FILL_HINTS[row.kind], s: STYLE.hint },
      { v: '', s: STYLE.normal },
      { v: row.code, s: STYLE.muted },
    ];
  });
  const head = [
    [{ v: 'サポートアーム Web見積　価格 記入用シート', s: STYLE.title }],
    [{ v: '黄色の「記入欄」に、すべての項目の正しい価格（税抜・円）を記入してください。案件ごとに見積もる項目（運賃・出張費・支柱）は「別途」と書いてください。', s: STYLE.hint }],
    [{ v: '記入者', s: STYLE.header }, { v: '', s: STYLE.inputText }, { v: '記入日', s: STYLE.header }, { v: '', s: STYLE.inputText }, { v: '確認者', s: STYLE.header }, { v: '', s: STYLE.inputText }],
    [{ v: `書き出し：${exportedAt}　／　全${rows.length}項目`, s: STYLE.muted }],
    FILL_HEADER.map((v) => ({ v, s: STYLE.header })),
  ];
  const howto = [
    '記入用シートの使い方',
    '',
    '【記入する方へ】',
    '1. 「価格記入」シートの黄色い「記入欄」に、上から順に金額を記入します。金額はすべて税抜・円です（「320000」「320,000」どちらでも可）。',
    '2. 各行の「説明」に、何の金額かを書いてあります。迷ったら「担当者メモ」に書き残してください。',
    '3. 運賃・取付出張費・支柱は、決まった金額がなく案件ごとに見積もる場合「別途」と書きます（見積書では「別途お見積り」と表示）。',
    '4. 運賃の「2台目以降」は、2台目から1台増えるごとに加算する金額です。追加しない場合は 0 と書きます。',
    '5. 運賃・出張費のエリアに含まれる都道府県は「エリアと都道府県」シートを見てください。',
    '6. 「請求書の記載」（振込先の口座・振込期限）は、請求書にそのまま印字されます。経理の担当者に確認してから記入してください。',
    '7. 灰色の列（No.・コード）は変更しないでください。行の削除・追加もしないでください。',
    '8. 記入が終わったら、記入者・記入日を入れて保存し、Web見積の管理担当に渡してください。',
    '',
    '【管理担当の方へ】',
    '・管理画面（/quote/admin/）の「アップロード」から、このファイル（.xlsx のまま）を読み込みます。',
    '・未記入の項目があると読み込めません（ダミーの価格が残らないようにするため）。指摘された行を埋めてから読み込んでください。',
    '・読み込むと全項目の一覧が出ます。確認し、「正式価格として公開する」にチェックを入れて「本番に反映する」を押すと、Web見積で使われます。',
  ].map((t, i) => [{ v: t, s: i === 0 ? STYLE.title : t.startsWith('【') ? STYLE.group : STYLE.normal }]);
  const areas = [
    [{ v: 'エリアと都道府県（運賃・取付出張費の区分）', s: STYLE.title }],
    [],
    [{ v: 'エリア', s: STYLE.header }, { v: '含まれる都道府県', s: STYLE.header }],
    ...Object.entries(ZONES).map(([zone, z]) => [{ v: z.label, s: STYLE.group }, { v: ZONE_PREFS[zone].join('、'), s: STYLE.normal }]),
  ];
  return [
    { name: '価格記入', rows: [...head, ...body], widths: [6, 12, 34, 58, 18, 34, 28, 22], freezeRows: 5 },
    { name: '使い方', rows: howto, widths: [130] },
    { name: 'エリアと都道府県', rows: areas, widths: [12, 90] },
  ];
}

/** 価格表 → Excel 雛形のシート定義（scripts/quote/xlsx.js の writeXlsx に渡す） */
export function templateSheets(table, { exportedAt = '', sourceLabel = '' } = {}) {
  const head = [
    [{ v: 'サポートアーム Web見積 価格表', s: STYLE.title }],
    [{ v: '黄色の「新しい価格」か「改定率（%）」に、変える項目だけ入力してください。空欄の行は今の価格のままです。', s: STYLE.hint }],
    [{ v: `書き出し：${exportedAt}　${sourceLabel}`, s: STYLE.muted }],
    TEMPLATE_HEADER.map((v) => ({ v, s: STYLE.header })),
  ];
  let group = '';
  const body = PRICE_ROWS.map((row) => {
    const first = row.group !== group;
    group = row.group;
    const now = getAt(table, row.path);
    return [
      { v: row.code, s: STYLE.muted },
      { v: first ? row.group : row.group, s: first ? STYLE.group : STYLE.muted },
      { v: row.label, s: STYLE.normal },
      { v: currentCell(row, now), s: STYLE.current },
      { v: '', s: isYen(row) ? STYLE.input : STYLE.inputText },
      isYen(row) ? { v: '', s: STYLE.input } : { v: '', s: STYLE.muted },
      { v: HINTS[row.kind], s: STYLE.hint },
      { v: '', s: STYLE.normal },
    ];
  });
  const howto = [
    '価格表の雛形の使い方',
    '',
    '1. 「価格表」シートの黄色い列だけを編集します。灰色の列（コード・現在の価格）は変えないでください。',
    '2. 価格を変える項目だけ「新しい価格」に金額（税抜・円）を入れます。空欄の行は今の価格のまま変わりません。',
    `3. 一律の値上げ・値下げは「改定率（%）」に 3 や 3%、-2 のように入れます。今の価格から計算し、${RATE_ROUND}円単位で四捨五入します。`,
    '   「新しい価格」と「改定率」の両方を入れた行は、「新しい価格」を使います。',
    '4. 運賃・取付出張費・支柱は「別途」と入れると「別途お見積り」になります（合計金額に含めず、個別にお見積り）。',
    '5. 「仮価格の表示」を 0 にすると正式価格として扱い、Web見積の「テスト版」表示と見積書の透かしが消えます。',
    '6. 保存して、管理画面（/quote/admin/）の「アップロード」から読み込みます。.xlsx のままでも CSV でも読めます。',
    '7. 読み込むと変更点の一覧が出ます。確認してから「本番に反映する」を押すまで、本番は変わりません。',
    '',
    '・行の並べ替え、メモ列への書き込み、使わない列の削除をしても読み込めます（「コード」列を消した場合は「区分」「項目」で見分けます）。',
    '・計算式（例：=D6*1.05）を使っても構いません。円未満は四捨五入します。',
    '・金額はすべて税抜です。消費税は見積書の作成時に計算します。',
  ].map((t, i) => [{ v: t, s: i === 0 ? STYLE.title : STYLE.normal }]);
  return [
    { name: '価格表', rows: [...head, ...body], widths: [22, 10, 40, 14, 14, 12, 34, 30], freezeRows: 4 },
    { name: '使い方', rows: howto, widths: [120] },
  ];
}

/** CSVの文字列を行・列に分ける（ダブルクォート・改行入りの値にも対応） */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const norm = (t) => String(t ?? '').replace(/[\s　]/g, '');
const ROW_BY_LABEL = new Map(PRICE_ROWS.map((r) => [norm(`${r.group}${r.label}`), r]));
const ROW_BY_LABEL_ONLY = (() => {
  const m = new Map();
  for (const r of PRICE_ROWS) {
    const k = norm(r.label);
    m.set(k, m.has(k) ? null : r); // 同じ項目名が複数の区分にあるものは、項目名だけでは決めない
  }
  return m;
})();

/** 改定率（%）の読み取り。「3」「3%」「+3%」「-2」、Excel のパーセント表示（0.03）を受け付ける */
export function parseRate(raw) {
  const s = String(raw ?? '').trim().replace(/[%％\s]/g, '').replace(/^＋/, '+').replace(/^[－−]/, '-')
    .replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (!s) return { value: null };
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return { error: '改定率は数字で入れてください（例：3、3%、-2）' };
  const n = Number(s);
  // Excel で 3% と入れるとセルの値は 0.03 になるので、1未満の値は割合として扱う
  const rate = Math.abs(n) < 1 ? n : n / 100;
  if (rate <= -1 || rate > 10) return { error: '改定率が大きすぎます' };
  return { value: rate };
}

/** 今の価格に改定率を掛け、RATE_ROUND 円単位で四捨五入 */
export const applyRate = (price, rate, unit = RATE_ROUND) => Math.round((price * (1 + rate)) / unit) * unit;

/**
 * 表（CSV・Excel のシートを行×列にしたもの）→ 価格表
 *
 * - 雛形の形（「新しい価格」「改定率」列）：入力のある行だけ変更し、空欄の行は current のまま
 * - 以前の CSV の形（「値」列）：全項目を指定したものとして読む
 * - 見出し行はどこにあってもよく、列の順番・余計な列・行の並べ替えは問わない。「コード」が無ければ区分・項目名で見分ける
 * @returns {{ table, errors }}  errors が空なら table をそのまま保存できる
 */
export function rowsToTable(rows, current) {
  const errors = [];
  const cellText = (v) => String(v ?? '').trim();
  const headerAt = rows.findIndex((r) => r.some((c) => /^コード/.test(cellText(c)))
    || (r.some((c) => cellText(c) === '項目') && r.some((c) => /^(新しい(価格|値)|値|改定率|記入欄)/.test(cellText(c)))));
  if (headerAt < 0) {
    return { table: null, errors: [{ code: '', label: '見出し行', message: '「コード」「項目」「新しい価格」などの見出し行が見つかりません。ダウンロードした雛形を編集してください' }] };
  }
  const header = rows[headerAt].map(cellText);
  const col = (re) => header.findIndex((h) => re.test(h));
  const codeCol = col(/^コード/);
  const groupCol = col(/^区分$/);
  const labelCol = col(/^項目$/);
  // 記入用シート（「記入欄」列）：全項目を記入してもらう。空欄は「未記入」として指摘する
  const fill = col(/^記入欄/) >= 0;
  let valueCol = fill ? col(/^記入欄/) : col(/^新しい(価格|値)/);
  const partial = !fill && (valueCol >= 0 || col(/^値$/) < 0);
  if (valueCol < 0) valueCol = col(/^値$/);
  const rateCol = col(/^改定率/);
  if (valueCol < 0 && rateCol < 0) {
    return { table: null, errors: [{ code: '', label: '見出し行', message: '「新しい価格」（または「値」）の列が見つかりません' }] };
  }
  if (partial && !current) {
    return { table: null, errors: [{ code: '', label: '', message: '今の価格表を読み込めていないため、変更分だけの取り込みができません' }] };
  }

  // 記入用シートには「仮価格の表示」が無いので、今の設定を引き継ぐ
  const table = partial || fill ? JSON.parse(JSON.stringify(current || { provisional: true })) : {};
  const missing = [];
  const seen = new Set();
  rows.slice(headerAt + 1).forEach((cells, i) => {
    const at = (c) => (c >= 0 ? cellText(cells[c]) : '');
    const rawValue = at(valueCol);
    const rawRate = at(rateCol);
    const code = at(codeCol);
    if (RETIRED_CODE.test(code)) return;
    const row = ROW_BY_CODE.get(code)
      || ROW_BY_LABEL.get(norm(`${at(groupCol)}${at(labelCol)}`))
      || ROW_BY_LABEL_ONLY.get(norm(at(labelCol)));
    const where = `${headerAt + i + 2}行目`;
    if (!row) {
      // 項目の分からない行は、値が入っているときだけ指摘する（空行・メモ行は読み飛ばす）
      if (rawValue || rawRate) errors.push({ code, label: where, message: `どの項目か分かりません（コード「${code}」・項目「${at(labelCol)}」）` });
      return;
    }
    const label = `${row.group}：${row.label}`;
    if (seen.has(row.code)) {
      errors.push({ code: row.code, label, message: '同じ項目の行が2回あります' });
      return;
    }
    seen.add(row.code);

    if (partial && !rawValue && !rawRate) return; // 空欄＝変更なし
    if (fill && !rawValue && row.kind !== 'regNo') {
      missing.push(row);
      return;
    }
    let result;
    if (rawValue || !partial) {
      result = parseValue(row, rawValue);
    } else {
      const rate = parseRate(rawRate);
      const now = getAt(table, row.path);
      if (rate.error) result = rate;
      else if (!isYen(row)) result = { error: '改定率は金額の項目だけに使えます' };
      else if (now === null || now === undefined) result = { error: '今「別途」の項目には改定率を使えません。「新しい価格」に金額を入れてください' };
      else result = { value: applyRate(now, rate.value) };
    }
    if (result.error) errors.push({ code: row.code, label, message: result.error });
    else setAt(table, row.path, result.value);
  });
  if (!partial) {
    for (const row of PRICE_ROWS) {
      if (fill && row.adminOnly) continue;
      if (!seen.has(row.code)) errors.push({ code: row.code, label: `${row.group}：${row.label}`, message: 'この行がありません' });
    }
  }
  if (missing.length) {
    errors.unshift({ code: '', label: '未記入', message: `記入欄が空欄の項目が${missing.length}件あります。すべて記入してください（案件ごとに見積もる項目は「別途」）` },
      ...missing.map((row) => ({ code: row.code, label: `${row.group}：${row.label}`, message: '未記入です' })));
  }
  if (!errors.length) errors.push(...validatePriceTable(table));
  return { table, errors };
}

/** CSV → 価格表（rowsToTable を参照） */
export const csvToTable = (text, current) => rowsToTable(parseCsv(text), current);

/** 2つの価格表の違い（管理画面の「変更点の確認」用） */
export function diffTables(before, after) {
  return PRICE_ROWS
    .map((row) => ({ row, before: formatValue(row, getAt(before, row.path)), after: formatValue(row, getAt(after, row.path)) }))
    .filter((d) => d.before !== d.after);
}
