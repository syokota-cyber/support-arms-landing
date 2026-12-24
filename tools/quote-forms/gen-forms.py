"""サポートアーム Web見積：営業・経理に記入してもらう Excel フォームを作る。

  node tools/quote-forms/dump-rows.mjs /tmp/qf
  python3 tools/quote-forms/gen-forms.py "docs/サポートアーム_Web見積_記入フォーム（営業・経理）.xlsx" /tmp/qf/price-rows.json /tmp/qf/areas.json


「価格表」シートは管理画面（/quote/admin/）でそのまま読み込める形
（見出し行に「コード」「項目」「記入欄」。見出しより上の行は読み飛ばされる）。
"""
import json
import sys
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Protection, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import FormulaRule

OUT = sys.argv[1]
ROWS = json.load(open(sys.argv[2], encoding='utf-8'))
AREAS = json.load(open(sys.argv[3], encoding='utf-8'))

FONT = 'BIZ UDPゴシック'
NAVY, GOLD = '1A2B4A', 'C9A961'
F = lambda size=12, bold=False, color='1A2B4A': Font(name=FONT, size=size, bold=bold, color=color)
fill = lambda c: PatternFill('solid', start_color=c, end_color=c)
YELLOW, SALES, ACCT, GREY, HEAD, CREAM = fill('FFF2A8'), fill('DCE8F7'), fill('DFF0DC'), fill('EEEEEE'), fill(NAVY), fill('F7F5EF')
thin = Side(style='thin', color='B8B8B8')
BOX = Border(left=thin, right=thin, top=thin, bottom=thin)
WRAP = Alignment(wrap_text=True, vertical='center')
WRAP_TOP = Alignment(wrap_text=True, vertical='top')
CENTER = Alignment(horizontal='center', vertical='center', wrap_text=True)

DEPT = lambda group: '経理' if group in ('見積書の記載', '請求書の記載') else '営業'
DEPT_FILL = {'営業': SALES, '経理': ACCT}


def cell(ws, ref, value=None, font=None, fill_=None, align=None, border=None, fmt=None):
    c = ws[ref]
    if value is not None:
        c.value = value
    c.font = font or F()
    if fill_: c.fill = fill_
    if align: c.alignment = align
    if border: c.border = border
    if fmt: c.number_format = fmt
    return c


def protect(ws):
    """黄色の記入欄以外を書き換えられないようにする（パスワードなし。校閲 → シート保護の解除で外せる）"""
    ws.protection.sheet = True
    ws.protection.formatColumns = False
    ws.protection.formatRows = False
    ws.protection.selectLockedCells = False
    ws.protection.selectUnlockedCells = False


def input_cell(c, text=False):
    c.fill = YELLOW
    c.border = BOX
    c.protection = Protection(locked=False)
    if text:
        c.number_format = '@'


wb = Workbook()

# ---------------------------------------------------------------- 価格表（取り込み用）
pt = wb.active
pt.title = '価格表'
widths = {'A': 6, 'B': 8, 'C': 13, 'D': 34, 'E': 56, 'F': 22, 'G': 34, 'H': 28, 'I': 24}
for k, v in widths.items():
    pt.column_dimensions[k].width = v

pt.merge_cells('A1:I1')
cell(pt, 'A1', 'サポートアーム Web見積　価格表・請求書の記載　記入フォーム', F(18, True))
pt.row_dimensions[1].height = 34
pt.merge_cells('A2:I2')
cell(pt, 'A2', '黄色の「記入欄」だけに入力してください。「担当」が青の行は営業、緑の行は経理が記入します。'
     '金額はすべて税抜・円です。案件ごとに見積もる項目（支柱・運賃・取付出張費）は「別途」と書いてください。',
     F(13), align=WRAP)
pt.row_dimensions[2].height = 40

# 記入例（見出し行より上なので、管理画面の取り込みでは読まれない）
cell(pt, 'A3', '記入例', F(12, True, '7A5F22'))
pt.merge_cells('B3:C3')
examples = [('D3', '壁取付型 SAK100 の場合 →'), ('F3', 320000), ('G3', '数字だけ（320,000 でも可）'),
            ('D4', '運賃を案件ごとに見積もる場合 →'), ('F4', '別途'), ('G4', '「別途」と書く'),
            ('D5', '口座番号の場合 →'), ('F5', '0123456'), ('G5', '先頭の0も含めて7桁')]
for ref, v in examples:
    c = cell(pt, ref, v, F(12, color='5B6270'), align=WRAP)
    if ref.startswith('F'):
        c.fill = CREAM
        c.border = BOX
        c.number_format = '#,##0' if isinstance(v, int) else '@'
        c.alignment = Alignment(horizontal='right', vertical='center')
cell(pt, 'B3', '（数字は例です）', F(11, color='5B6270'))

HEADER_ROW = 7
headers = ['No.', '担当', '区分', '項目', '説明（何の金額・何の記載か）', '記入欄（金額は税抜・円）', '記入のしかた', 'メモ（迷ったら書いてください）', 'コード（システム用・変更しない）']
for i, h in enumerate(headers):
    c = pt.cell(row=HEADER_ROW, column=i + 1, value=h)
    c.font = F(12, True, 'FFFFFF')
    c.fill = HEAD
    c.alignment = CENTER
    c.border = BOX
pt.row_dimensions[HEADER_ROW].height = 36

dv_yen = DataValidation(type='custom', allow_blank=True, showErrorMessage=True,
                        errorTitle='金額を確認してください', error='金額は 0 以上の整数（円・税抜）で入力してください。')
dv_yen_or = DataValidation(type='custom', allow_blank=True, showErrorMessage=True,
                           errorTitle='金額を確認してください', error='0 以上の整数（円・税抜）か、「別途」と入力してください。')
dv_type = DataValidation(type='list', formula1='"普通,当座"', allow_blank=True, showErrorMessage=True,
                         errorTitle='口座種別', error='「普通」か「当座」を選んでください。')
dv_days = DataValidation(type='whole', operator='between', formula1='1', formula2='90', allow_blank=True, showErrorMessage=True,
                         errorTitle='日数を確認してください', error='1〜90 の日数を数字で入力してください。')
dv_acct = DataValidation(type='custom', allow_blank=True, showErrorMessage=True,
                         errorTitle='口座番号を確認してください', error='7桁の数字で入力してください（先頭の0も含めて）。')
for dv in (dv_type, dv_days):
    pt.add_data_validation(dv)

group = None
first = HEADER_ROW + 1
for n, r in enumerate(ROWS):
    row = first + n
    dept = DEPT(r['group'])
    values = [n + 1, dept, r['group'], r['label'], r['desc'], None, r['hint'], None, r['code']]
    for i, v in enumerate(values):
        c = pt.cell(row=row, column=i + 1, value=v)
        c.font = F(12)
        c.alignment = WRAP
        c.border = BOX
    pt.cell(row=row, column=1).alignment = CENTER
    pt.cell(row=row, column=1).font = F(11, color='5B6270')
    pt.cell(row=row, column=9).font = F(10, color='5B6270')
    pt.cell(row=row, column=9).fill = GREY
    pt.cell(row=row, column=1).fill = GREY
    b = pt.cell(row=row, column=2)
    b.fill = DEPT_FILL[dept]
    b.font = F(12, True)
    b.alignment = CENTER
    if r['group'] != group:
        pt.cell(row=row, column=3).font = F(12, True)
        group = r['group']
    pt.cell(row=row, column=7).font = F(11, color='384357')

    v = pt.cell(row=row, column=6)
    kind = r['kind']
    text = kind in ('text', 'regNo', 'accountType', 'accountNo')
    input_cell(v, text=text)
    v.font = F(13, True)
    if not text:
        v.number_format = '#,##0' if kind != 'days' else '0"日"'
        v.alignment = Alignment(horizontal='right', vertical='center')
    ref = v.coordinate
    if kind == 'yen':
        dv = DataValidation(type='custom', formula1=f'AND(ISNUMBER({ref}),{ref}>=0,{ref}=INT({ref}))', **{k: getattr(dv_yen, k) for k in ('allow_blank', 'showErrorMessage', 'errorTitle', 'error')})
        pt.add_data_validation(dv); dv.add(ref)
    elif kind == 'yenOrBlank':
        dv = DataValidation(type='custom', formula1=f'OR({ref}="別途",AND(ISNUMBER({ref}),{ref}>=0,{ref}=INT({ref})))', **{k: getattr(dv_yen_or, k) for k in ('allow_blank', 'showErrorMessage', 'errorTitle', 'error')})
        pt.add_data_validation(dv); dv.add(ref)
    elif kind == 'accountType':
        dv_type.add(ref)
    elif kind == 'days':
        dv_days.add(ref)
    elif kind == 'accountNo':
        dv = DataValidation(type='custom', formula1=f'AND(LEN({ref})=7,ISNUMBER(VALUE({ref})))', **{k: getattr(dv_acct, k) for k in ('allow_blank', 'showErrorMessage', 'errorTitle', 'error')})
        pt.add_data_validation(dv); dv.add(ref)
    input_cell(pt.cell(row=row, column=8), text=True)
    pt.cell(row=row, column=8).font = F(12)
    pt.cell(row=row, column=8).alignment = WRAP
    pt.row_dimensions[row].height = 48
last = first + len(ROWS) - 1

# 未記入の行を薄い赤で目立たせる（必須の行だけ。インボイス登録番号は任意）
pt.conditional_formatting.add(f'F{first}:F{last}', FormulaRule(
    formula=[f'AND(F{first}="",$I{first}<>"setting.invoice_reg_no")'], fill=fill('FCE4E4')))
pt.freeze_panes = f'E{HEADER_ROW + 1}'
pt.print_title_rows = f'{HEADER_ROW}:{HEADER_ROW}'
pt.page_setup.orientation = 'landscape'
pt.page_setup.paperSize = pt.PAPERSIZE_A4
pt.page_setup.fitToWidth = 1
pt.page_setup.fitToHeight = 0
pt.sheet_properties.pageSetUpPr.fitToPage = True
protect(pt)

PRICE_RANGE_DEPT = f"'価格表'!$B${first}:$B${last}"
PRICE_RANGE_VAL = f"'価格表'!$F${first}:$F${last}"
PRICE_RANGE_CODE = f"'価格表'!$I${first}:$I${last}"


# ---------------------------------------------------------------- 確認事項（営業・経理）
def questions_sheet(title, dept, items):
    ws = wb.create_sheet(title)
    for k, v in {'A': 6, 'B': 40, 'C': 44, 'D': 30, 'E': 40}.items():
        ws.column_dimensions[k].width = v
    ws.merge_cells('A1:E1')
    cell(ws, 'A1', f'{dept}の方へ：Web見積・Web注文の運用で決めること', F(18, True))
    ws.row_dimensions[1].height = 34
    ws.merge_cells('A2:E2')
    cell(ws, 'A2', '黄色の欄に記入してください。「回答」は、セルを選ぶと出る ▼ から選べます（選択肢がない行は直接書いてください）。'
         '「今の設定」は、テスト版のWeb見積で今そうなっている内容です。', F(13), align=WRAP)
    ws.row_dimensions[2].height = 40
    cell(ws, 'A3', '記入例', F(12, True, '7A5F22'))
    cell(ws, 'B3', '見積の有効期限', F(12, color='5B6270'), align=WRAP)
    cell(ws, 'C3', '発行日から30日', F(12, color='5B6270'), align=WRAP)
    cell(ws, 'D3', '変更する', F(12, color='5B6270'), fill_=CREAM, border=BOX, align=WRAP)
    cell(ws, 'E3', '60日にしたい（大口のお客様の稟議が長いため）', F(12, color='5B6270'), fill_=CREAM, border=BOX, align=WRAP)
    ws.row_dimensions[3].height = 36
    head = ['No.', '確認すること', '今の設定（テスト版）', '回答', '補足・具体的に（名前・数字・直す内容など）']
    for i, h in enumerate(head):
        c = ws.cell(row=5, column=i + 1, value=h)
        c.font = F(12, True, 'FFFFFF'); c.fill = HEAD; c.alignment = CENTER; c.border = BOX
    ws.row_dimensions[5].height = 30
    for n, (q, now, choices) in enumerate(items):
        r = 6 + n
        for col, v in ((1, n + 1), (2, q), (3, now)):
            c = ws.cell(row=r, column=col, value=v)
            c.font = F(12, col == 2); c.alignment = WRAP if col > 1 else CENTER; c.border = BOX
        ws.cell(row=r, column=1).fill = GREY
        a = ws.cell(row=r, column=4)
        input_cell(a, text=True); a.font = F(13, True); a.alignment = WRAP
        if choices:
            dv = DataValidation(type='list', formula1='"' + ','.join(choices) + '"', allow_blank=True, showErrorMessage=False,
                                showInputMessage=True, promptTitle='回答', prompt='▼ から選んでください')
            ws.add_data_validation(dv); dv.add(a.coordinate)
        e = ws.cell(row=r, column=5)
        input_cell(e, text=True); e.font = F(12); e.alignment = WRAP
        lines = max(len(q) // 18, len(now) // 20, 1)
        ws.row_dimensions[r].height = max(48, 20 * (lines + 1))
    end = 6 + len(items) - 1
    sign = end + 2
    for i, label in enumerate(['記入者', '記入日']):
        cell(ws, f'B{sign + i}', label, F(12, True), fill_=GREY, border=BOX, align=CENTER)
        c = ws[f'C{sign + i}']; input_cell(c, text=label == '記入者'); c.font = F(13)
        if label == '記入日':
            c.number_format = 'yyyy"年"m"月"d"日"'
    ws.freeze_panes = 'C6'
    ws.print_title_rows = '5:5'
    ws.page_setup.orientation = 'landscape'
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    protect(ws)
    return ws, 6, end


ADDR = f'〒146-0093 東京都大田区矢口2丁目6番7号'
sales_items = [
    ('社内通知メールの宛先', 'customer@iwashiro.co.jp', ['このままでよい', '変更する']),
    ('注文書（FAX・メール・郵送）が届いたことを確認する担当者', '未定（お名前を右の欄に）', None),
    ('製作・出荷を始める条件', '注文書の到着と入金確認の両方がそろってから（説明資料の前提）',
     ['両方そろってから', '注文書の到着で製作開始・入金確認で出荷', 'その他']),
    ('合計10台以上の見積が来たときに、お客様へ連絡する担当者', '未定（お名前を右の欄に）', None),
    ('「別途お見積り」の品（支柱・運賃・出張費など）があるときの担当者', '未定（お名前を右の欄に）', None),
    ('見積の有効期限', '発行日から30日', ['30日でよい', '変更する']),
    ('標準納期（見積書の備考に印字）', 'ご注文から約1.5ヶ月', ['このままでよい', '変更する']),
    ('注文書の送り先（注文書に印字）', f'FAX 03-3750-2865／メール customer@iwashiro.co.jp／郵送 {ADDR} 営業部', ['正しい', '直す']),
    ('見積書・注文書の発行元の表示', f'岩代工業株式会社 営業部 {ADDR}　TEL 03-3756-1511　FAX 03-3750-2865', ['正しい', '直す']),
    ('取付工事の日程調整の担当者', '未定（お名前を右の欄に）', None),
    ('振込期限を過ぎても入金がないとき、お客様へ連絡する担当', '営業（説明資料の案）', ['営業', '経理', 'その他']),
]
acct_items = [
    ('入金を確認する担当者', '未定（お名前を右の欄に）', None),
    ('入金を確認したときの、営業への連絡方法', '口頭・メール（説明資料の案）', ['メール', '口頭', '社内チャット', 'その他']),
    ('入金の照合に使う番号', '請求番号（INV-見積番号）。振込の依頼人名は貴社名でお願いしている', ['これでよい', 'ほかの番号も必要']),
    ('請求書の社印', '「見本」の画像（本物にすると、Webから誰でも画像を取得できる点に注意）',
     ['社印の画像を使う', '社印は載せない', 'その他']),
    ('振込手数料', 'お客様のご負担（請求書の備考に記載）', ['このままでよい', '当社負担にする']),
    ('支払方法', '前払い（銀行振込）のみ', ['前払いのみでよい', '後払い（掛け）も受ける場合がある']),
    ('請求書の発行元の表示', f'岩代工業株式会社 営業部 {ADDR}　TEL 03-3756-1511　FAX 03-3750-2865', ['正しい', '直す']),
    ('振込先口座・振込期限・インボイス登録番号', '「価格表」シートの緑の行（経理）に記入してください', ['記入した']),
]
sales_ws, s_first, s_last = questions_sheet('営業の確認事項', '営業', sales_items)
acct_ws, a_first, a_last = questions_sheet('経理の確認事項', '経理', acct_items)

# ---------------------------------------------------------------- エリア
ar = wb.create_sheet('エリアと都道府県')
ar.column_dimensions['A'].width = 14
ar.column_dimensions['B'].width = 90
cell(ar, 'A1', 'エリアと都道府県（運賃・取付出張費の区分）', F(16, True))
for i, h in enumerate(['エリア', '含まれる都道府県']):
    c = ar.cell(row=3, column=i + 1, value=h); c.font = F(12, True, 'FFFFFF'); c.fill = HEAD; c.border = BOX; c.alignment = CENTER
for n, (zone, prefs) in enumerate(AREAS):
    a = ar.cell(row=4 + n, column=1, value=zone); a.font = F(12, True); a.border = BOX; a.alignment = CENTER
    b = ar.cell(row=4 + n, column=2, value=prefs); b.font = F(12); b.border = BOX; b.alignment = WRAP
    ar.row_dimensions[4 + n].height = 30

# ---------------------------------------------------------------- はじめに（先頭に置く）
st = wb.create_sheet('はじめに', 0)
for k, v in {'A': 4, 'B': 26, 'C': 22, 'D': 22, 'E': 22, 'F': 30}.items():
    st.column_dimensions[k].width = v
st.merge_cells('B1:F1')
cell(st, 'B1', 'サポートアーム Web見積・Web注文　記入フォーム（営業・経理）', F(20, True))
st.row_dimensions[1].height = 40
st.merge_cells('B2:F2')
cell(st, 'B2', 'Web見積を本番で公開するために、正式な価格と、運用のルールを記入していただくフォームです。'
     '記入するのは黄色の欄だけです（それ以外の欄は書き換えられないようになっています）。', F(13), align=WRAP)
st.row_dimensions[2].height = 44

cell(st, 'B4', '記入の順番', F(15, True, '7A5F22'))
steps = [
    ('① 営業', '「価格表」シートの青い行（本体・フード・支柱・運賃・取付）の金額と、「営業の確認事項」シートを記入', SALES),
    ('② 経理', '「価格表」シートの緑の行（支払条件・振込先口座・振込期限など）と、「経理の確認事項」シートを記入', ACCT),
    ('③ Web見積の管理担当', '「価格表」シートを管理画面に読み込んで反映（このファイルのまま読み込めます）', GREY),
]
for i, (who, what, f_) in enumerate(steps):
    r = 5 + i
    cell(st, f'B{r}', who, F(14, True), fill_=f_, border=BOX, align=CENTER)
    st.merge_cells(f'C{r}:F{r}')
    cell(st, f'C{r}', what, F(13), border=BOX, align=WRAP)
    st.row_dimensions[r].height = 40

cell(st, 'B9', '色の見方', F(15, True, '7A5F22'))
legend = [(YELLOW, '黄色', '記入する欄'), (SALES, '青', '営業が記入する行'), (ACCT, '緑', '経理が記入する行'),
          (fill('FCE4E4'), '薄い赤', 'まだ記入していない必須の欄（記入すると消えます）')]
for i, (f_, name, meaning) in enumerate(legend):
    r = 10 + i
    cell(st, f'B{r}', name, F(13, True), fill_=f_, border=BOX, align=CENTER)
    st.merge_cells(f'C{r}:F{r}')
    cell(st, f'C{r}', meaning, F(13), border=BOX, align=WRAP)
    st.row_dimensions[r].height = 28

cell(st, 'B15', '記入の進み具合（自動で数えます）', F(15, True, '7A5F22'))
for i, h in enumerate(['', '全部の項目', '記入済み', '残り', '状態']):
    if i == 0:
        continue
    c = st.cell(row=16, column=2 + i, value=h); c.font = F(12, True, 'FFFFFF'); c.fill = HEAD; c.alignment = CENTER; c.border = BOX
c = st.cell(row=16, column=2, value='シート'); c.font = F(12, True, 'FFFFFF'); c.fill = HEAD; c.alignment = CENTER; c.border = BOX
progress = [
    ('価格表（営業）', f'=COUNTIF({PRICE_RANGE_DEPT},"営業")', f'=COUNTIFS({PRICE_RANGE_DEPT},"営業",{PRICE_RANGE_VAL},"<>")', SALES),
    ('価格表（経理）', f'=COUNTIFS({PRICE_RANGE_DEPT},"経理",{PRICE_RANGE_CODE},"<>setting.invoice_reg_no")',
     f'=COUNTIFS({PRICE_RANGE_DEPT},"経理",{PRICE_RANGE_VAL},"<>",{PRICE_RANGE_CODE},"<>setting.invoice_reg_no")', ACCT),
    ('営業の確認事項', f"=ROWS('営業の確認事項'!$D${s_first}:$D${s_last})", f"=COUNTA('営業の確認事項'!$D${s_first}:$D${s_last})", SALES),
    ('経理の確認事項', f"=ROWS('経理の確認事項'!$D${a_first}:$D${a_last})", f"=COUNTA('経理の確認事項'!$D${a_first}:$D${a_last})", ACCT),
]
for i, (name, total, done, f_) in enumerate(progress):
    r = 17 + i
    cell(st, f'B{r}', name, F(13, True), fill_=f_, border=BOX, align=CENTER)
    cell(st, f'C{r}', total, F(13), border=BOX, align=CENTER, fmt='0"件"')
    cell(st, f'D{r}', done, F(13), border=BOX, align=CENTER, fmt='0"件"')
    cell(st, f'E{r}', f'=C{r}-D{r}', F(13, True), border=BOX, align=CENTER, fmt='0"件"')
    cell(st, f'F{r}', f'=IF(E{r}=0,"記入完了","あと"&E{r}&"件")', F(13, True), border=BOX, align=CENTER)
    st.row_dimensions[r].height = 28
st.conditional_formatting.add('F17:F20', FormulaRule(formula=['E17=0'], fill=fill('DFF0DC'), font=Font(name=FONT, bold=True, color='1E6B2E')))
st.conditional_formatting.add('F17:F20', FormulaRule(formula=['E17>0'], fill=fill('FFF4E5'), font=Font(name=FONT, bold=True, color='8A4A0B')))
cell(st, 'B21', '※ 価格表（経理）の「インボイス登録番号」は任意なので、件数に入れていません。', F(11, color='5B6270'))

cell(st, 'B23', '記入者', F(15, True, '7A5F22'))
for i, h in enumerate(['担当', 'お名前', '記入日', '確認者']):
    c = st.cell(row=24, column=2 + i, value=h); c.font = F(12, True, 'FFFFFF'); c.fill = HEAD; c.alignment = CENTER; c.border = BOX
for i, (who, f_) in enumerate([('営業', SALES), ('経理', ACCT), ('管理担当（受け取り）', GREY)]):
    r = 25 + i
    cell(st, f'B{r}', who, F(13, True), fill_=f_, border=BOX, align=CENTER)
    for col in 'CDE':
        c = st[f'{col}{r}']; input_cell(c, text=col != 'D'); c.font = F(13)
        if col == 'D':
            c.number_format = 'yyyy"年"m"月"d"日"'
    st.row_dimensions[r].height = 28

st.merge_cells('B29:F29')
cell(st, 'B29', '注意：「価格表」シートの行の追加・削除・並べ替えや、灰色の「コード」欄の変更はしないでください（管理画面で読み込めなくなります）。'
     '迷ったら、各行の「メモ」欄に書き残してください。', F(12, color='8A4A0B'), align=WRAP)
st.row_dimensions[29].height = 40
st.page_setup.orientation = 'portrait'
st.page_setup.paperSize = st.PAPERSIZE_A4
st.page_setup.fitToWidth = 1
st.page_setup.fitToHeight = 0
st.sheet_properties.pageSetUpPr.fitToPage = True
protect(st)

# 開いたときは「はじめに」
wb.active = 0
for ws in wb.worksheets:
    ws.sheet_view.tabSelected = ws.title == 'はじめに'
    ws.sheet_view.zoomScale = 110
wb['はじめに'].sheet_properties.tabColor = GOLD
wb['価格表'].sheet_properties.tabColor = NAVY
sales_ws.sheet_properties.tabColor = '7FA0C4'
acct_ws.sheet_properties.tabColor = '7DB37A'
from openpyxl.workbook.properties import CalcProperties
wb.calculation = CalcProperties(fullCalcOnLoad=True)
wb.save(OUT)
print('saved', OUT, 'price rows', first, last)
