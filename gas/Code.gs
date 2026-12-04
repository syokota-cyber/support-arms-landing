/**
 * 岩代工業 問い合わせ 統合管理 GAS（公式サイト ＋ サポートアーム 統合版）
 *
 * 公式サイト(WordPress) と サポートアーム(Cloudflare) の両方から受信し、
 * 1つのスプレッドシート内のタブに振り分けて記録する。
 *
 * 振り分けルール:
 *   type='dl_lead'                       → 「資料DL」            (公式／サポートアーム。WordPress の共有ポータルから転送)
 *   type='survey'                        → 「アンケート回答」    (サポートアーム)
 *   type='quote'                         → 「Web見積」            (サポートアーム /quote/ の見積書・注文書の発行)
 *   type='contact' & site='support-arm'  → 「サポートアーム問い合わせ」
 *   type='contact' & site='official'     → 「公式サイト」
 *   (site未指定の contact は「公式サイト」扱い)
 *
 * Web見積の注文（注文書・請求書を発行した行）は、「状態」列で進み具合を管理する:
 *   注文書待ち → 注文書受領 → 入金確認済み → 出荷済み（取りやめは「キャンセル」）
 *   - 状態を選ぶと、注文書受領日・入金確認日・出荷日が空なら今日の日付が入る（onEdit）
 *   - remindOrders() を毎朝動かすと、注文書が届かない・振込期限が近い注文を customer@ にまとめて知らせる
 *     （初回だけ setupDailyReminder() を手動で実行して、毎朝のトリガーを登録する）
 *
 * 設置先: サポートアームの既存スプレッドシート（既存データのある所）を統合ハブとして使用。
 *   1) その既存スプレッドシートを開く
 *   2) 拡張機能 → Apps Script → このコードで全置換 → 保存
 *   3) デプロイ → デプロイを管理 → 既存のウェブアプリを編集(✏️) → バージョン=新バージョン → デプロイ
 *      （「新しいデプロイ」を選ぶとURLが変わるので必ず既存を更新すること）
 *   4) WordPress側 IWASHIRO_GAS_WEBHOOK_URL に、その（変わらない）URLを設定
 *      Cloudflare側 GAS_WEBHOOK_URL は同じURLのままなので変更不要
 *
 * ※同じ内容のファイルが2か所にある（統合版）: support_arms の gas/Code.gs と、
 *   iwashiro-landing-page の wordpress-setup/iwashiro-contact/gas-sheet-sync.gs。
 *   片方を変えたら、もう片方も同じ内容に置き換える。
 */

// 設定すると検証する。両サイトが同じ値を送る必要あり。空なら検証しない。
const SHARED_SECRET = '';

// 再デプロイ確認用バージョン。コードを変えて再デプロイするたびに必ず更新する。
// 反映確認: ウェブアプリURLをブラウザで開き、返るJSONの version が一致すればデプロイ済み。
const GAS_VERSION = '2026-12-04 Web見積の注文の状態管理と、毎朝のお知らせを追加';

// --- Web見積の注文の状態管理 ---
const QUOTE_SHEET = 'Web見積';
const ORDER_KIND = '注文書・請求書';
const QUOTE_ONLY = '見積のみ';
const ORDER_STATUSES = ['注文書待ち', '注文書受領', '入金確認済み', '出荷済み', 'キャンセル'];
// 状態を選んだときに日付を入れる列（空のときだけ）
const STATUS_DATE_COLUMN = { '注文書受領': '注文書受領日', '入金確認済み': '入金確認日', '出荷済み': '出荷日' };
// 発行から何日たっても「注文書待ち」なら知らせるか
const ORDER_FORM_REMIND_DAYS = 7;
// 振込期限の何日前から知らせるか（過ぎたものも知らせる）
const PAYMENT_REMIND_BEFORE_DAYS = 3;
// お知らせの宛先（Web見積の管理通知と同じ）
const REMIND_TO = 'customer@iwashiro.co.jp';

const QUOTE_HEADERS = ['タイムスタンプ', '見積番号', '再発行', '会社名', '部署', 'お名前', 'メールアドレス', '電話番号',
  '業種・職種', '見積書の用途', '明細', '台数', '小計（税抜）', '合計（税込）', '別途見積', '10台以上',
  '納入先', '納入方法', '取付', '納品希望時期', 'ご要望', '参考資料', '自動返信', '発行種別', '請求番号', '振込期限', '所在地', '納入先住所',
  '状態', '注文書受領日', '入金確認日', '出荷日', '社内メモ'];

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents || '{}');

    if (SHARED_SECRET && data.secret !== SHARED_SECRET) {
      return json_({ success: false, error: 'unauthorized' });
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
    var reply = data.auto_reply_sent === 'sent'    ? '✅ 送信済'
              : data.auto_reply_sent === 'skipped' ? 'ー 対象外（営業・提案）'
              : '⚠️ 失敗';

    if (data.type === 'dl_lead') {
      // 資料DLリード（公式／サポートアーム統合）。site列で出所を区別し1シートに集約。
      var ans = data.answers;
      var ansStr = '';
      if (ans && typeof ans === 'object') {
        ansStr = Object.keys(ans).map(function (k) {
          var v = ans[k];
          return k + ': ' + (Array.isArray(v) ? v.join('、') : v);
        }).join(' / ');
      } else if (ans) {
        ansStr = String(ans);
      }
      appendRow_(ss, '資料DL',
        ['タイムスタンプ', 'サイト', '資料', '業種・職種', '回答', '自由記述', '送信元ページ'],
        [stamp, data.site || '', data.document || '', data.job_role || '', ansStr, data.free_text || '', data.page || '']);

    } else if (data.type === 'survey') {
      appendRow_(ss, 'アンケート回答',
        ['タイムスタンプ', '業種・職種', '溶接作業の種類', '局所排気装置の導入状況', '導入検討の規模・予算感', 'お悩み・ご相談'],
        [stamp, data.job_role, data.welding_types, data.lev_status, data.introduction_scale, data.free_text]);

    } else if (data.type === 'quote') {
      // サポートアーム Web見積（functions/api/quote.js）。1回の発行＝1行。
      // 発行種別は「見積書」か「注文書・請求書」。請求番号が空欄＝見積書だけ。所在地・納入先住所は注文のときだけ。
      // 状態以降の列は社内で書き込む欄（注文の行だけ「注文書待ち」から始まる）
      var isOrder = data.kind === ORDER_KIND;
      var ws = appendRow_(ss, QUOTE_SHEET, QUOTE_HEADERS,
        [stamp, data.quote_no, data.revised, data.company, data.dept, data.name, data.email, data.phone,
         data.job_role, data.purpose, data.items, data.units, data.subtotal, data.total, data.has_pending, data.needs_consult,
         data.prefecture, data.delivery_method, data.install, data.timing, data.remarks, data.attach_ref, reply,
         data.kind || '', data.invoice_no || '', data.payment_due || '', data.address || '', data.delivery_address || '',
         isOrder ? ORDER_STATUSES[0] : QUOTE_ONLY, '', '', '', '']);
      if (isOrder) {
        // 状態は選択肢から選ぶ（打ち間違いで集計やお知らせから漏れないように）
        var rule = SpreadsheetApp.newDataValidation().requireValueInList(ORDER_STATUSES, true).setAllowInvalid(false).build();
        ws.getRange(ws.getLastRow(), QUOTE_HEADERS.indexOf('状態') + 1).setDataValidation(rule);
      }

    } else if (data.type === 'contact' && data.site === 'support-arm') {
      appendRow_(ss, 'サポートアーム問い合わせ',
        ['タイムスタンプ', '会社名', 'お名前', 'メールアドレス', '電話番号', '業種・職種', 'ご相談内容', '詳細', '自動返信'],
        [stamp, data.company, data.name, data.email, data.phone, data.contact_job_role, data.inquiry_type, data.message, reply]);

    } else if (data.type === 'contact') {
      // 公式サイト（site未指定もここ）。「送信経路」は末尾列（見出しが無ければ appendRow_ が足す）
      appendRow_(ss, '公式サイト',
        ['受信日時', '会社名', 'お名前', 'メールアドレス', '電話番号', 'ご相談内容', '詳細', '送信元ページ', '自動返信', '送信経路'],
        [data.received_at || stamp, data.company, data.name, data.email, data.phone, data.inquiry_type, data.details, data.source_url, reply, data.channel_label || '通常フォーム']);
    }

    return json_({ success: true });
  } catch (err) {
    return json_({ success: false, error: String(err) });
  }
}

/** 動作確認用（ブラウザでURLを開くと200が返る）。version で再デプロイ反映を確認できる。 */
function doGet() {
  return json_({ success: true, version: GAS_VERSION, message: 'iwashiro unified contact sheet sync is running' });
}

/**
 * 1行追記する。シートが無ければ見出し付きで作る。
 * 既存のシートで見出しが足りなければ（後から足した列）、右端に見出しを書き足す。
 */
function appendRow_(ss, sheetName, headers, row) {
  var ws = ss.getSheetByName(sheetName);
  if (!ws) {
    ws = ss.insertSheet(sheetName);
    ws.appendRow(headers);
    ws.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    ws.setFrozenRows(1);
  } else {
    // 見出しの欄が空のところだけ埋める（手で直した見出しは変えない。データだけ先に入っている列にも見出しを付ける）
    var current = ws.getRange(1, 1, 1, headers.length).getValues()[0];
    var filled = current.map(function (h, i) { return h === '' ? headers[i] : h; });
    if (filled.some(function (h, i) { return h !== current[i]; })) {
      ws.getRange(1, 1, 1, headers.length).setValues([filled]).setFontWeight('bold');
    }
  }
  ws.appendRow(row);
  return ws;
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ───────────── Web見積の注文の状態管理 ─────────────

/**
 * シートを手で編集したとき（シンプルトリガー。設定不要）。
 * 「Web見積」の状態を選んだら、対応する日付の欄が空なら今日の日付を入れる。
 */
function onEdit(e) {
  if (!e || !e.range) return;
  var ws = e.range.getSheet();
  if (ws.getName() !== QUOTE_SHEET || e.range.getRow() < 2 || e.range.getNumRows() !== 1 || e.range.getNumColumns() !== 1) return;
  var headers = ws.getRange(1, 1, 1, ws.getLastColumn()).getValues()[0];
  if (headers[e.range.getColumn() - 1] !== '状態') return;
  var dateHeader = STATUS_DATE_COLUMN[e.value];
  var col = dateHeader ? headers.indexOf(dateHeader) + 1 : 0;
  if (!col) return;
  var cell = ws.getRange(e.range.getRow(), col);
  if (cell.getValue() === '') cell.setValue(Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd'));
}

/** 毎朝のお知らせ（setupDailyReminder() で登録した時間トリガーから呼ばれる。土日は送らない） */
function remindOrders() {
  var now = new Date();
  var dow = Number(Utilities.formatDate(now, 'Asia/Tokyo', 'u')); // 1=月 … 7=日
  if (dow >= 6) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ws = ss.getSheetByName(QUOTE_SHEET);
  if (!ws || ws.getLastRow() < 2) return;
  var values = ws.getDataRange().getValues();
  var today = ymd_(Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy/MM/dd'));
  var found = ordersToRemind_(values[0], values.slice(1), today);
  if (!found.formWaiting.length && !found.paymentDue.length) return;
  var mail = reminderMail_(found, ss.getUrl() + '#gid=' + ws.getSheetId());
  MailApp.sendEmail({ to: REMIND_TO, subject: mail.subject, body: mail.body, name: 'サポートアーム Web見積' });
}

/** 毎朝9時台に remindOrders を動かすトリガーを登録する（Apps Script の画面から1回だけ手動で実行） */
function setupDailyReminder() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'remindOrders') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('remindOrders').timeBased().everyDays(1).atHour(9).inTimezone('Asia/Tokyo').create();
}

/**
 * 知らせる注文を選ぶ（シートに触らない計算だけ。テストもここを確かめる）
 *   formWaiting … 状態が「注文書待ち」のまま、発行から ORDER_FORM_REMIND_DAYS 日以上
 *   paymentDue  … 入金確認日が空で、振込期限まで PAYMENT_REMIND_BEFORE_DAYS 日以内（過ぎたものも）
 * headers は見出しの行、rows は2行目以降、today は {y, m, d}（日本時間）
 */
function ordersToRemind_(headers, rows, today) {
  var col = {};
  headers.forEach(function (h, i) { col[h] = i; });
  var need = ['タイムスタンプ', '見積番号', '会社名', 'お名前', '電話番号', '合計（税込）', '発行種別', '請求番号', '振込期限', '状態', '入金確認日'];
  for (var n = 0; n < need.length; n++) if (!(need[n] in col)) return { formWaiting: [], paymentDue: [] };
  var formWaiting = [];
  var paymentDue = [];
  rows.forEach(function (r, i) {
    if (r[col['発行種別']] !== ORDER_KIND) return;
    var status = r[col['状態']];
    if (status !== '注文書待ち' && status !== '注文書受領') return;
    var issued = ymd_(r[col['タイムスタンプ']]);
    var due = ymd_(r[col['振込期限']]);
    var item = {
      row: i + 2,
      quoteNo: r[col['見積番号']],
      invoiceNo: r[col['請求番号']],
      company: r[col['会社名']],
      name: r[col['お名前']],
      tel: r[col['電話番号']],
      total: r[col['合計（税込）']],
      status: status,
      issued: issued,
      due: due,
    };
    if (status === '注文書待ち' && issued && daysBetween_(issued, today) >= ORDER_FORM_REMIND_DAYS) {
      formWaiting.push(Object.assign({ days: daysBetween_(issued, today) }, item));
    }
    if (r[col['入金確認日']] === '' && due && daysBetween_(today, due) <= PAYMENT_REMIND_BEFORE_DAYS) {
      paymentDue.push(Object.assign({ left: daysBetween_(today, due) }, item));
    }
  });
  return { formWaiting: formWaiting, paymentDue: paymentDue };
}

/** お知らせメールの件名と本文 */
function reminderMail_(found, sheetUrl) {
  var fmt = function (d) { return d ? d.y + '年' + d.m + '月' + d.d + '日' : '（不明）'; };
  var yen = function (v) { return typeof v === 'number' ? '¥' + v.toLocaleString('ja-JP') : String(v || ''); };
  var line = function (o) {
    return '・' + o.quoteNo + '　' + o.company + '　' + o.name + '様' + (o.tel ? '（' + o.tel + '）' : '') + '　' + yen(o.total);
  };
  var parts = ['Web見積から発行された注文のうち、確認が必要なものをお知らせします。', ''];
  if (found.formWaiting.length) {
    parts.push('■ 注文書がまだ届いていない（発行から' + ORDER_FORM_REMIND_DAYS + '日以上）　' + found.formWaiting.length + '件');
    found.formWaiting.forEach(function (o) {
      parts.push(line(o), '　発行日 ' + fmt(o.issued) + '（' + o.days + '日前）／シートの' + o.row + '行目');
    });
    parts.push('　→ お客様へ、注文書の送付状況をご確認ください。届いていれば、シートの「状態」を「注文書受領」に変えてください。', '');
  }
  if (found.paymentDue.length) {
    parts.push('■ 振込期限が近い・過ぎた（入金確認日が空欄）　' + found.paymentDue.length + '件');
    found.paymentDue.forEach(function (o) {
      var when = o.left < 0 ? Math.abs(o.left) + '日過ぎています' : o.left === 0 ? '今日が期限です' : 'あと' + o.left + '日';
      parts.push(line(o), '　請求番号 ' + o.invoiceNo + '／振込期限 ' + fmt(o.due) + '（' + when + '）／状態: ' + o.status + '／シートの' + o.row + '行目');
    });
    parts.push('　→ 入金を確認できたら、シートの「状態」を「入金確認済み」に変えてください。', '');
  }
  parts.push('状態を変えるとお知らせは止まります。取りやめになった注文は「キャンセル」にしてください。', '', 'シート: ' + sheetUrl);
  var total = found.formWaiting.length + found.paymentDue.length;
  return { subject: '【サポートアーム】Web注文の確認が必要です（' + total + '件）', body: parts.join('\n') };
}

/** 'yyyy/MM/dd …'・'yyyy年M月d日'・Date を {y, m, d}（日本時間）に。読めなければ null */
function ymd_(v) {
  if (v instanceof Date) v = Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy/MM/dd');
  var m = String(v || '').match(/(\d{4})[\/年-](\d{1,2})[\/月-](\d{1,2})/);
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}

/** a から b までの日数（b が後なら正） */
function daysBetween_(a, b) {
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
}
