/**
 * Cloudflare Pages Function: Web見積（/quote/）の見積書・注文書・請求書の発行
 *
 * 帳票（PDF）を表示する直前に呼ばれる。kind で発行するものが変わる:
 *   'quote'（既定）… 見積書だけ（「見積書を発行する」）
 *   'order'        … 見積書・注文書・請求書（「注文書・請求書を発行する」）。金額が確定していないと受け付けない
 * 問い合わせフォーム（contact.js）と同じ方針で:
 *   1. Turnstile（ボット判定）と入力チェック
 *   2. 金額をサーバー側で計算し直す（ブラウザから届いた金額は使わない）・見積番号を発行。
 *      注文なら請求番号と振込期限も決める。見積書だけ発行した内容をそのまま注文するときは
 *      （再表示リンクの token、または同じブラウザからの keepQuoteNo）、稟議に使った見積書と番号が揃うよう、
 *      見積番号を変えない（金額が変わっていれば版数を上げる）
 *   3. 見積・注文を QUOTE_STORE（KV）に保存し、控えメールに再表示リンクを入れる（functions/_lib/quote-store.js）
 *   3. お客様へ自動返信（お礼＋見積の控え）を先に送り、成否を記録
 *   4. customer@ へ管理通知（明細＋自動返信の成否と写し）。これが失敗したら発行失敗として返す
 *   5. Googleスプレッドシート（GAS）・WordPress共有ポータルへ記録（失敗しても発行は止めない）
 *
 * 環境変数（Cloudflare Pages の Settings → Variables）
 *   RESEND_API_KEY        必須（contact.js と共用）
 *   TURNSTILE_SECRET_KEY  必須。未設定なら発行を受け付けない（設定漏れで素通りしないように）
 *   GAS_WEBHOOK_URL       任意（contact.js と共用）
 *   WP_CONTACT_URL / WP_INGEST_SECRET  任意（contact.js と共用）。共有ポータルの問い合わせ一覧・統計（営業視点／顧客視点）
 *   WP_DL_URL / WP_DL_SECRET           任意（survey.js と共用）。共有ポータルの統計「資料DL」タブに「Web見積書（PDF）」として記録
 *   QUOTE_NOTIFY_TO       任意。管理通知の宛先（既定: customer@iwashiro.co.jp）。テスト時に自分宛てへ変える用
 *   QUOTE_MAIL_DRY_RUN    "1" のときメール・GAS・WPを送らず、送る予定の内容を返す（ローカル確認用。本番では設定しない）
 * バインディング
 *   PRICE_STORE           KV。管理画面（/quote/admin/）で登録した価格表。未設定なら _lib/default-prices.js
 *   QUOTE_STORE           KV。発行した見積・注文（再表示リンク用・180日で自動削除）。未設定ならリンクを付けない
 */

import {
  calculateQuote, validateForQuote, quoteConditions, quoteNotes, formatDate, makeQuoteNo, yen, zoneOf,
  canInvoice, invoiceNo, invoiceSkipReason, paymentDue, bankText, ORDER_RETURN, quoteExpiry, dateBefore,
} from '../../scripts/quote/pricing.js';
import { previewEnv } from '../_lib/preview.js';
import { loadRecord, saveRecord, newToken, viewUrl, RETENTION_DAYS } from '../_lib/quote-store.js';
import { CONSULT_UNITS, ISSUER } from '../../scripts/quote/master.js';
import { loadPrices } from '../_lib/prices.js';
import { sanitize, isValidItem } from '../_lib/quote-input.js';

export { sanitize };

const NOTIFY_TO_DEFAULT = 'customer@iwashiro.co.jp';
const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const TURNSTILE_ENDPOINT = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

/** Workers は UTC で動くので、日付は日本時間で扱う */
export const todayJST = (now = Date.now()) => {
  const d = new Date(now + 9 * 60 * 60 * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
};
const stampJST = (now = Date.now()) => {
  const d = new Date(now + 9 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
};

/**
 * 前回の見積番号があれば版数を上げる（W261201-ABCD → W261201-ABCD-2 → -3 …）。
 * keep のとき（同じ内容の注文）は前回の番号をそのまま使う
 */
export function nextQuoteNo(prev, today, randomValues, keep = false) {
  const m = typeof prev === 'string' && prev.match(/^(W\d{6}-[A-Z2-9]{4})(?:-(\d{1,3}))?$/);
  if (m && keep) return { quoteNo: prev, revised: false };
  if (m) return { quoteNo: `${m[1]}-${Number(m[2] || 1) + 1}`, revised: true };
  return { quoteNo: makeQuoteNo(today, randomValues), revised: false };
}

/** メール本文に入れる見積内容（お客様向け・社内向けで共用） */
export function quoteBlock(state, q, quoteNo, issued, P) {
  const lines = q.lines.map((l, n) => {
    const amount = l.amount === null
      ? `${l.qty}${l.unit}　別途お見積り`
      : `${l.qty}${l.unit} × ${yen(l.unitPrice)} ＝ ${yen(l.amount)}`;
    return `${n + 1}. ${l.name}（${l.spec}）\n   ${amount}`;
  });
  const conditions = quoteConditions(state, issued, P.paymentTerms);
  const remarks = state.customer.remarks;
  return [
    `見積番号：${quoteNo}`,
    `発行日：${formatDate(issued)}`,
    ...conditions.filter(([k]) => k === '有効期限').map(([k, v]) => `${k}：${v}`),
    '',
    '【明細】',
    ...lines,
    '',
    `小計（税抜）：${yen(q.subtotal)}`,
    `消費税（10%）：${yen(q.tax)}`,
    `お見積金額（税込）：${yen(q.total)}${q.hasPending ? '（「別途お見積り」の項目を除く）' : ''}`,
    '',
    '【条件】',
    ...conditions.filter(([k]) => k !== '有効期限').map(([k, v]) => `${k}：${v}`),
    '',
    '【備考】',
    ...quoteNotes(q).map((n) => `・${n}`),
    ...(remarks ? ['', '【ご要望】', remarks] : []),
  ].join('\n');
}

/** 請求書の内容。金額が確定していないときは null（請求書は担当者から後日送る） */
export const makeInvoice = (q, quoteNo, issued, P) => (canInvoice(q)
  ? { no: invoiceNo(quoteNo), due: paymentDue(issued, P.paymentDueDays) }
  : null);

/** メール本文に入れる「ご注文・お支払い」（お客様向け） */
export function paymentBlock(q, invoice, P) {
  return [
    '【ご注文について】',
    '・ご注文の際は、発行画面から印刷できる「注文書」にご記入・ご捺印のうえ、次のいずれかでお送りください。',
    ...ORDER_RETURN.map(([k, v]) => `  ${k}：${v}`),
    '',
    '【お支払いについて】',
    `・支払条件：${P.paymentTerms}`,
    ...(invoice
      ? [
        '・請求書も発行画面から印刷できます。ご注文後、振込期限までに下記口座へお振込みください。',
        `  請求番号：${invoice.no}`,
        `  ご請求金額（税込）：${yen(q.total)}`,
        `  振込期限：${formatDate(invoice.due)}`,
        `  振込先：${bankText(P.bank)}`,
        '・振込手数料はお客様にてご負担ください。',
        ...(P.provisional ? ['※ テスト版のため、振込先はダミーです。お振込みにならないでください。'] : []),
      ]
      : [`・${invoiceSkipReason(q)}、請求書は金額が確定してから担当者よりお送りします。`]),
  ].join('\n');
}

const SIGNATURE = `─────────────────────────────
${ISSUER.name}
${ISSUER.dept}
TEL: ${ISSUER.tel}（平日 8:30〜17:00）
Email: ${ISSUER.email}
https://support-arm.com
─────────────────────────────`;

/**
 * お客様への自動返信（お礼＋控え）
 * invoice があれば注文（注文書・請求書も発行）、null なら見積書だけ
 */
export function customerMail(state, q, quoteNo, issued, P, invoice = null, link = '') {
  const c = state.customer;
  const test = P.provisional
    ? '【テスト送信】このメールはテスト版のWeb見積から送信されています。記載の金額は仮価格です。\n\n'
    : '';
  const body = `${test}${c.company}${c.dept ? `\n${c.dept}` : ''}
${c.name} 様

この度はサポートアームのWeb見積をご利用いただき、誠にありがとうございます。
以下の内容で${invoice ? 'お見積書・注文書・請求書' : 'お見積書'}を発行いたしましたので、控えとしてお送りいたします。

ご入力内容を確認のうえ、弊社営業より直接ご連絡させていただく場合があります。
あらかじめご了承ください。

━━━━━━━━ お見積内容（控え） ━━━━━━━━
${quoteBlock(state, q, quoteNo, issued, P)}
━━━━━━━━━━━━━━━━━━━━━━━━━━━

${invoice ? `${paymentBlock(q, invoice, P)}

━━━━━━━━━━━━━━━━━━━━━━━━━━━

` : ''}${link ? `■ ${invoice ? '注文書・請求書の再表示' : '見積書の再表示・ご注文'}はこちら
${link}
・別のパソコンからも表示できます。${invoice ? '' : '社内の発注ご担当の方へこのメールを転送いただくと、同じ見積番号のままご注文いただけます。'}
・リンクの有効期間は発行から${RETENTION_DAYS}日です。リンクを知っている方は内容を表示できますので、社外への転送はお控えください。

` : ''}・本見積はWeb見積システムにより自動作成した概算です。仕様・設置条件により金額が変わる場合があります。
・${invoice ? 'お見積書・注文書・請求書' : 'お見積書'}（PDF）は、発行画面の「印刷・PDFで保存」から保存してください。
${invoice ? '' : `・ご注文の際は、Web見積の「注文書・請求書を発行する」ボタンから、注文書・請求書を発行できます（金額が確定している場合）。
`}

※ このメールは自動送信されています。
  本メールへの返信はできませんのでご了承ください。
  ご不明点がございましたら下記までご連絡ください。

${SIGNATURE}`;
  return {
    subject: invoice
      ? `${P.provisional ? '【テスト】' : ''}【サポートアーム】注文書・請求書の控え（見積番号 ${quoteNo}）`
      : `${P.provisional ? '【テスト】' : ''}【サポートアーム】お見積書の控え（見積番号 ${quoteNo}）`,
    text: body,
  };
}

/** customer@ への管理通知（明細＋自動返信の成否と写し） */
export function adminMail(state, q, quoteNo, issued, P, {
  revised, autoReply, autoReplySent, autoReplyAt, invoice = null, link = '', requester = null, repriced = false,
}) {
  const c = state.customer;
  const flags = [
    P.provisional ? '【テスト】' : '',
    invoice ? '【注文書発行】' : '',
    q.needsConsult ? `【${CONSULT_UNITS}台以上・要連絡】` : '',
    q.hasPending ? '【別途見積あり】' : '',
    revised ? '【再発行】' : '',
  ].join('');
  const alerts = [
    q.needsConsult ? `⚠️ 合計${q.units}台（${CONSULT_UNITS}台以上）。画面上で「直接お電話やフォームからご相談ください」と案内済みです。` : '',
    q.hasPending ? '⚠️ 「別途お見積り」の項目があります（合計金額に含まれていません）。' : '',
    revised ? 'ℹ️ 同じお客様が内容を変更して再発行した見積です（番号の末尾が版数）。' : '',
    invoice ? '📝 注文書・請求書を発行しました。押印済みの注文書の到着と、振込期限までの入金を確認してください。' : '',
    requester ? `ℹ️ 再表示リンクからの注文です。見積書の発行時のご担当: ${requester.name}（${requester.email}）` : '',
    repriced ? 'ℹ️ 見積の発行後に価格が改定されたため、金額が変わり、見積番号の版数を上げています。' : '',
  ].filter(Boolean);
  const replyStatus = autoReplySent
    ? `✅ 自動返信メール：送信済み（宛先: ${c.email} / ${autoReplyAt}）`
    : `⚠️ 自動返信メール：送信に失敗しました（宛先: ${c.email}）。お手数ですが手動でご連絡ください。`;
  const text = `サポートアームのWeb見積から${invoice ? '見積書・注文書・請求書' : '見積書'}が発行されました。

━━━━━━━━ お客様情報 ━━━━━━━━
■ 会社名: ${c.company}
■ 部署: ${c.dept || '（未記入）'}
■ お名前: ${c.name}
■ メールアドレス: ${c.email}
■ 電話番号: ${c.tel || '（未記入）'}
■ 業種・職種: ${c.jobRole}
■ 見積書の用途: ${c.purpose}
${invoice ? `■ 所在地: ${c.address}
■ 納入先住所: ${c.deliveryAddress || '（工場引取り）'}
` : ''}■ 稟議用の参考資料: ${state.attachRef ? '添付あり' : '添付なし'}
■ 帳票の表示: ${link || '（再表示リンクなし：QUOTE_STORE 未設定）'}
■ 発行した帳票: ${invoice
    ? `見積書・注文書・請求書（請求番号 ${invoice.no}／振込期限 ${formatDate(invoice.due)}）`
    : '見積書'}
${alerts.length ? `\n${alerts.join('\n')}\n` : ''}
━━━━━━━━ お見積内容 ━━━━━━━━
${quoteBlock(state, q, quoteNo, issued, P)}

━━━━━━━━━━━━━━━━━━━━━━━━━━━
${replyStatus}

──────── 以下、お客様へ送信した自動返信メールの写し ────────

${autoReply.text}
──────────────────────────────────────────

このメールは https://support-arm.com/quote/ のWeb見積から自動送信されました。`;
  return {
    subject: `${flags}【サポートアーム】${invoice ? 'Web注文書発行' : 'Web見積発行'} ${quoteNo} - ${c.company}様（計${q.units}台・${yen(q.total)}）`,
    text,
  };
}

async function verifyTurnstile(secret, token, ip) {
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);
  try {
    const res = await fetch(TURNSTILE_ENDPOINT, { method: 'POST', body: form });
    const data = await res.json();
    return data.success === true;
  } catch (e) {
    console.error('Turnstile verify error:', e);
    return false;
  }
}

export async function onRequestPost(context) {
  const { request } = context;
  // 社内確認用のプレビューでは、未設定の値を安全な既定値で補う（本番では context.env のまま）
  const env = previewEnv(context.env, request);
  const dryRun = env.QUOTE_MAIL_DRY_RUN === '1';
  const outbox = [];

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ success: false, error: '送信内容を読み取れませんでした。' }, 400);
  }

  // 隠し入力欄（人には見えない）に値が入っていたらボットとみなす
  if (body.website) return json({ success: false, error: '送信できませんでした。' }, 400);

  // --- 1. Turnstile ---
  if (!env.TURNSTILE_SECRET_KEY) {
    console.error('TURNSTILE_SECRET_KEY is not set');
    return json({ success: false, error: '送信設定にエラーがあります。お電話にてお問い合わせください。' }, 500);
  }
  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (!body.turnstileToken || !(await verifyTurnstile(env.TURNSTILE_SECRET_KEY, body.turnstileToken, ip))) {
    return json({ success: false, error: 'ボット判定の確認に失敗しました。お手数ですが、もう一度お試しください。', retryTurnstile: true }, 403);
  }

  // --- 2. 入力チェックと再計算 ---
  const issued = todayJST();
  const state = sanitize(body, issued);
  const kind = body.kind === 'order' ? 'order' : 'quote';

  // 再表示リンクからの注文：構成・配送・取付・時期と会社名は、保存した見積のものを使う
  // （ブラウザから届いた内容では変えさせない。ご担当者・連絡先・住所は注文する方のもの）
  let rec = null;
  if (kind === 'order' && body.token) {
    rec = await loadRecord(env, body.token);
    if (!rec) {
      return json({ success: false, error: `見積が見つかりませんでした。リンクの有効期間（発行から${RETENTION_DAYS}日）が過ぎたか、URLが正しくない可能性があります。お手数ですが、見積書を発行し直してください。` }, 404);
    }
    const expiry = quoteExpiry(rec.issued);
    if (dateBefore(expiry, issued)) {
      return json({ success: false, error: `見積の有効期限（${formatDate(expiry)}）を過ぎているため、このリンクからはご注文いただけません。お手数ですが、見積書を発行し直してください。` }, 400);
    }
    if (!rec.state.items.every(isValidItem)) {
      return json({ success: false, error: `お見積りに、現在取り扱いのないオプションが含まれているため、このリンクからはご注文いただけません。お手数ですが、見積書を発行し直すか、お電話（${ISSUER.tel}）でご相談ください。` }, 400);
    }
    Object.assign(state, { items: rec.state.items, delivery: rec.state.delivery, install: rec.state.install, timing: rec.state.timing });
    state.customer.company = rec.state.customer.company;
  }

  const errors = validateForQuote(state, kind);
  if (errors.length) return json({ success: false, error: errors[0].message, errors }, 400);

  // 注文では「見積書の用途」を聞かない（記録上の用途は「注文」）
  if (kind === 'order') state.customer.purpose = '注文（注文書・請求書）';
  const { table: P } = await loadPrices(env);
  const q = calculateQuote(state, P);
  // 注文は金額が確定しているときだけ（画面でも止めているが、ここでも確かめる）
  if (kind === 'order' && !canInvoice(q)) {
    return json({
      success: false,
      error: `${invoiceSkipReason(q)}、Webからはご注文いただけません。見積書を作成のうえ、お電話（${ISSUER.tel}）またはお問い合わせフォームからご相談ください。`,
    }, 400);
  }
  // 見積書だけ発行した内容をそのまま注文するときは番号を揃える。ただし金額が変わっていたら（価格改定など）版数を上げる
  const rand = crypto.getRandomValues(new Uint8Array(4));
  const repriced = !!rec && q.total !== rec.quote.total;
  const keep = rec ? !repriced : kind === 'order' && body.keepQuoteNo === true && body.prevTotal === q.total;
  const { quoteNo, revised } = nextQuoteNo(rec ? rec.quoteNo : body.prevQuoteNo, issued, rand, keep);
  const invoice = kind === 'order' ? makeInvoice(q, quoteNo, issued, P) : null;
  const terms = { provisional: P.provisional, paymentTerms: P.paymentTerms, invoiceRegNo: P.invoiceRegNo, bank: P.bank };

  // 保存して再表示リンクを作る（メールに入れるので先に保存する。保存できなければリンクなしで続ける）
  const token = rec ? rec.token : newToken();
  const orderSnapshot = invoice ? { quoteNo, issued, customer: state.customer, quote: q, terms, invoice } : null;
  const record = rec
    ? { ...rec, order: orderSnapshot }
    : {
      v: 1, token, createdAt: new Date().toISOString(), quoteNo, issued,
      state: { items: state.items, delivery: state.delivery, install: state.install, timing: state.timing, customer: state.customer, attachRef: state.attachRef },
      quote: q, terms, order: orderSnapshot,
    };
  const stored = await saveRecord(env, record);
  const link = stored ? viewUrl(new URL(request.url).origin, token) : '';
  // 見積を取った方と注文する方が違うとき（購買部がリンクから注文した、など）
  const requester = rec && rec.state.customer.email.toLowerCase() !== state.customer.email.toLowerCase() ? rec.state.customer : null;

  if (!dryRun && !env.RESEND_API_KEY) {
    console.error('RESEND_API_KEY is not set');
    return json({ success: false, error: '送信設定にエラーがあります。お電話にてお問い合わせください。' }, 500);
  }

  const send = async (mail) => {
    if (dryRun) {
      outbox.push(mail);
      return true;
    }
    try {
      const res = await fetch(RESEND_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
        body: JSON.stringify(mail),
      });
      if (!res.ok) console.error('Resend error:', res.status, await res.text());
      return res.ok;
    } catch (e) {
      console.error('Resend error:', e);
      return false;
    }
  };

  // --- 3. お客様へ自動返信（先に送って成否を記録） ---
  const autoReply = customerMail(state, q, quoteNo, issued, P, invoice, link);
  const autoReplySent = await send({
    from: 'サポートアーム 岩代工業 <noreply@support-arm.com>',
    to: [state.customer.email],
    subject: autoReply.subject,
    text: autoReply.text,
  });
  const autoReplyAt = autoReplySent ? stampJST() : '';

  // --- 4. customer@ へ管理通知（最重要。失敗したら発行失敗） ---
  const admin = adminMail(state, q, quoteNo, issued, P, { revised, autoReply, autoReplySent, autoReplyAt, invoice, link, requester, repriced });
  const adminSent = await send({
    from: 'サポートアーム Web見積 <noreply@support-arm.com>',
    to: [env.QUOTE_NOTIFY_TO || NOTIFY_TO_DEFAULT],
    reply_to: state.customer.email,
    subject: admin.subject,
    text: admin.text,
  });
  if (!adminSent) {
    return json({ success: false, error: '送信に失敗しました。お手数ですが、もう一度お試しいただくか、お電話（03-3756-1511）にてお問い合わせください。' }, 500);
  }

  // --- 5. 記録（失敗しても発行は止めない） ---
  const c = state.customer;
  const zone = zoneOf(state.delivery.prefecture);
  const itemsText = q.lines.map((l) => `${l.name} ×${l.qty}${l.amount === null ? '（別途見積）' : ''}`).join(' / ');
  const gasPayload = {
    type: 'quote',
    site: 'support-arm',
    quote_no: quoteNo,
    revised: revised ? '再発行' : '',
    kind: kind === 'order' ? '注文書・請求書' : '見積書',
    company: c.company,
    dept: c.dept,
    name: c.name,
    email: c.email,
    phone: c.tel,
    job_role: c.jobRole,
    purpose: c.purpose,
    items: itemsText,
    units: q.units,
    subtotal: q.subtotal,
    total: q.total,
    has_pending: q.hasPending ? 'あり' : '',
    needs_consult: q.needsConsult ? `${CONSULT_UNITS}台以上` : '',
    prefecture: `${state.delivery.prefecture}（${zone.label}）`,
    delivery_method: state.delivery.method === 'pickup' ? '工場引取り' : '配送',
    install: state.install.mode === 'request' ? '取付工事依頼' : 'セルフ',
    timing: quoteConditions(state, issued, P.paymentTerms).find(([k]) => k === '納品希望時期')[1],
    remarks: c.remarks,
    address: c.address,
    delivery_address: c.deliveryAddress,
    attach_ref: state.attachRef ? 'あり' : 'なし',
    auto_reply_sent: autoReplySent ? 'sent' : 'failed',
    invoice_no: invoice ? invoice.no : '',
    payment_due: invoice ? formatDate(invoice.due) : '',
  };
  const wpPayload = {
    record_only: 1,
    source: 'support-arm',
    company: c.company,
    name: c.name,
    email: c.email,
    phone: c.tel,
    inquiry_type: 'Web見積',
    message: `${kind === 'order' ? '【注文書・請求書を発行】' : ''}見積番号 ${quoteNo}／用途: ${c.purpose}／${itemsText}／合計（税込）${yen(q.total)}${c.remarks ? `／ご要望: ${c.remarks}` : ''}`.slice(0, 2000),
    contact_job_role: c.jobRole,
    source_url: 'https://support-arm.com/quote/',
    auto_reply_sent: autoReplySent ? 1 : 0,
  };

  // 共有ポータルの統計「資料DL」タブ用（見積書PDFの発行を資料DLの1件として数える）。
  // 既存の資料DL（survey.js）と同じく個人情報は送らない。WP_DL_SECRET が無ければ送らない
  const unitsByModel = {};
  for (const it of state.items) {
    const key = `${it.mount === 'wall' ? 'SAK' : 'SAT'}${it.diameter}`;
    unitsByModel[key] = (unitsByModel[key] || 0) + it.qty;
  }
  const dlPayload = {
    site: 'support-arm',
    document: kind === 'order' ? 'Web注文書・請求書（PDF）' : 'Web見積書（PDF）',
    job_role: c.jobRole,
    answers: {
      見積書の用途: c.purpose,
      合計台数: `${q.units}台${q.needsConsult ? `（${CONSULT_UNITS}台以上）` : ''}`,
      構成: Object.entries(unitsByModel).map(([k, n]) => `${k}×${n}`),
      取付: state.install.mode === 'request' ? '取付工事依頼' : 'セルフ',
      納入エリア: zone.label,
      別途見積: q.hasPending ? 'あり' : 'なし',
      発行: revised ? '再発行' : '新規',
      種別: kind === 'order' ? '注文' : '見積',
    },
    free_text: '',
    page: 'https://support-arm.com/quote/',
  };

  if (dryRun) {
    outbox.push({ gas: gasPayload }, { wp: wpPayload }, { dl: dlPayload });
  } else {
    if (env.WP_DL_SECRET) {
      try {
        await fetch(env.WP_DL_URL || 'https://iwashiro.co.jp/wp/wp-json/iwashiro-portal/v1/dl-lead', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Iwashiro-Dl-Secret': env.WP_DL_SECRET },
          body: JSON.stringify(dlPayload),
        });
      } catch (e) {
        console.error('WP dl-lead write error:', e);
      }
    }
    if (env.GAS_WEBHOOK_URL) {
      try {
        await fetch(env.GAS_WEBHOOK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(gasPayload),
        });
      } catch (e) {
        console.error('GAS write error:', e);
      }
    }
    const wpUrl = env.WP_CONTACT_URL || 'https://iwashiro.co.jp/wp/wp-json/iwashiro/v1/contact';
    const wpSecret = env.WP_INGEST_SECRET || '';
    try {
      await fetch(wpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(wpSecret ? { 'X-Iwashiro-Token': wpSecret } : {}) },
        body: JSON.stringify(wpPayload),
      });
    } catch (e) {
      console.error('WP record_only write error:', e);
    }
  }

  return json({
    success: true,
    quoteNo,
    revised,
    kind,
    issued,
    quote: q,
    // 見積書の描画に使う価格表の設定（金額そのものは q に入っている）
    terms,
    // 再表示リンクのトークン（保存できなかったときは null）。金額が見積から変わっていれば repriced
    token: stored ? token : null,
    repriced,
    // 請求書（金額が確定していないときは null。画面では「担当者から後日」と案内する）
    invoice,
    autoReplySent,
    ...(dryRun ? { dryRun: true, outbox } : {}),
  });
}
