/**
 * 岩代工業 問い合わせ 統合管理 GAS
 *
 * 公式サイト(WordPress) と サポートアーム(Cloudflare) の両方から受信し、
 * 1つのスプレッドシート内のタブに振り分けて記録する。
 *
 * 振り分けルール:
 *   type='survey'                        → 「アンケート回答」  (サポートアーム)
 *   type='quote'                         → 「Web見積」          (サポートアーム /quote/ の見積書発行)
 *   type='contact' & site='support-arm'  → 「サポートアーム問い合わせ」
 *   type='contact' & site='official'     → 「公式サイト」
 *   (site未指定の contact は「公式サイト」扱い)
 *
 * 設置先: サポートアームの既存スプレッドシート（既存データのある所）を統合ハブとして使用。
 * デプロイ: 「デプロイを管理 → 既存を編集 → 新バージョン」で更新すればURLは不変。
 *
 * ※このファイルは iwashiro-landing-page の
 *   wordpress-setup/iwashiro-contact/gas-sheet-sync.gs と同一内容（統合版）。
 */

// 設定すると検証する。両サイトが同じ値を送る必要あり。空なら検証しない。
const SHARED_SECRET = '';

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents || '{}');

    if (SHARED_SECRET && data.secret !== SHARED_SECRET) {
      return json_({ success: false, error: 'unauthorized' });
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
    var reply = data.auto_reply_sent === 'sent' ? '✅ 送信済' : '⚠️ 失敗';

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
      // サポートアーム Web見積（functions/api/quote.js）。1回の見積書発行＝1行
      appendRow_(ss, 'Web見積',
        ['タイムスタンプ', '見積番号', '再発行', '会社名', '部署', 'お名前', 'メールアドレス', '電話番号',
         '業種・職種', '見積書の用途', '明細', '台数', '小計（税抜）', '合計（税込）', '別途見積', '10台以上',
         '納入先', '納入方法', '取付', '納品希望時期', 'ご要望', '参考資料', '自動返信', '発行種別', '請求番号', '振込期限', '所在地', '納入先住所'],
        // 発行種別以降は後から足した列（既存のシートでは見出しを手で追加する）。所在地・納入先住所は注文のときだけ。
        // 発行種別は「見積書」か「注文書・請求書」。請求番号が空欄＝見積書だけ
        [stamp, data.quote_no, data.revised, data.company, data.dept, data.name, data.email, data.phone,
         data.job_role, data.purpose, data.items, data.units, data.subtotal, data.total, data.has_pending, data.needs_consult,
         data.prefecture, data.delivery_method, data.install, data.timing, data.remarks, data.attach_ref, reply,
         data.kind || '', data.invoice_no || '', data.payment_due || '', data.address || '', data.delivery_address || '']);

    } else if (data.type === 'contact' && data.site === 'support-arm') {
      appendRow_(ss, 'サポートアーム問い合わせ',
        ['タイムスタンプ', '会社名', 'お名前', 'メールアドレス', '電話番号', '業種・職種', 'ご相談内容', '詳細', '自動返信'],
        [stamp, data.company, data.name, data.email, data.phone, data.contact_job_role, data.inquiry_type, data.message, reply]);

    } else if (data.type === 'contact') {
      // 公式サイト（site未指定もここ）
      appendRow_(ss, '公式サイト',
        ['受信日時', '会社名', 'お名前', 'メールアドレス', '電話番号', 'ご相談内容', '詳細', '送信元ページ', '自動返信'],
        [data.received_at || stamp, data.company, data.name, data.email, data.phone, data.inquiry_type, data.details, data.source_url, reply]);
    }

    return json_({ success: true });
  } catch (err) {
    return json_({ success: false, error: String(err) });
  }
}

/** 動作確認用（ブラウザでURLを開くと200が返る） */
function doGet() {
  return json_({ success: true, message: 'iwashiro unified contact sheet sync is running' });
}

function appendRow_(ss, sheetName, headers, row) {
  var ws = ss.getSheetByName(sheetName);
  if (!ws) {
    ws = ss.insertSheet(sheetName);
    ws.appendRow(headers);
    ws.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    ws.setFrozenRows(1);
  }
  ws.appendRow(row);
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
