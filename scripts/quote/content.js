/**
 * Web見積の表示用コンテンツ（写真・アフターサポート・海外製品比較・製品仕様）
 *
 * 文言はLP（index.html）の「アフターサポート」節・FAQ・製品仕様表から転記したもの。
 * LP側を修正したら、こちらも合わせて修正すること（新しい約束事をここで足さない）。
 */

const G = '/assets/images/products/parts_gallary';

/** 取付タイプごとの写真・図面 */
export const MOUNT_MEDIA = {
  wall: {
    // 製品紹介動画（220217_IWASHIRO_SupportArm_VP_KAMPAKE.mp4）の 0:17（全体）と 0:35（取付部）から切り出し
    photo: '/assets/images/products/quote/mount_wall.webp?v=4',
    photoAlt: '壁取付型の全体：壁の取付部からアームが伸び、ダクトホースを保持している',
    detail: '/assets/images/products/quote/mount_wall_detail.webp',
    detailAlt: '壁取付型の取付部（壁面に固定する旋回ベース）の拡大',
    drawing: '/assets/images/company/img_zumen_wall.png',
    drawingPdf: '/assets/images/company/21064_z00-1_200a_wall.pdf',
    catch: '壁面に固定。左右各90°の範囲でダクトを振れます',
  },
  ceiling: {
    // 同動画の 2:05（全体）と 2:23（取付部）から切り出し
    photo: '/assets/images/products/quote/mount_ceiling.webp?v=4',
    photoAlt: '天井取付型の全体：天井の取付部からアームが下に伸び、ダクトホースを保持している',
    detail: '/assets/images/products/quote/mount_ceiling_detail.webp',
    detailAlt: '天井取付型の取付部（天井に固定するプレートと旋回部）の拡大',
    drawing: '/assets/images/company/img_zumen_ceiling.png',
    drawingPdf: '/assets/images/company/21064_z00-1_200a_ceiling.pdf',
    catch: '天井から吊り下げ。水平360°どの方向にも届きます',
  },
};

/*
 * ノズルサイズ・フードの写真は parts_nozule.webp（ノズル一覧）と parts_edgejoint_up.webp から
 * 切り出したもの（assets/images/products/quote/）。並びは左から φ100・φ150・φ200、右端がオプションフード。
 */
const Q = '/assets/images/products/quote';

/**
 * ノズルサイズ：3本を同じ倍率で並べた1枚の写真。zones は各管が写っている横位置（%）
 * 写真を差し替えたら zones も合わせて調整すること
 */
export const DUCT_SIZES = {
  photo: `${Q}/duct_sizes.webp`,
  alt: '左からφ100・φ150・φ200のノズル（同じ倍率で撮影）',
  zones: { 100: [0, 27.3], 150: [27.3, 61.2], 200: [61.2, 100] },
};

/** フードの写真。「フードなし」はアーム先端のボールジョイントまで */
export const HOOD_MEDIA = {
  none: { photo: `${Q}/tip_balljoint.webp`, alt: 'アーム先端のボールジョイント', note: 'ボールジョイントまで' },
  sus: { photo: `${Q}/hood_option.webp`, alt: 'オプションフード', note: '材質：ステンレス' },
  alu: { photo: `${Q}/hood_option.webp`, alt: 'オプションフード', note: '材質：アルミ' },
};

/** 製品仕様（LPの製品仕様表より） */
export const SPECS = {
  wall: { length: '約1,485mm', range: '水平 左右各90°', weight: '約14kg' },
  ceiling: { length: '約1,697mm', range: '水平360°（ボールジョイント上下±30°）', weight: '約16kg' },
  common: [
    ['保持荷重', '3kg（最大4kg）'],
    ['関節数', '3関節1伸縮'],
    ['材質', 'ステンレス、黄銅合金、アルミニウム、樹脂'],
    ['静電気対策', '金属部品を主体とした構造により静電気が蓄積しにくい設計（※防爆仕様ではありません）'],
  ],
};

/** アフターサポート（LP「国内製作だからできる、安心のサポート」より） */
export const SUPPORT_LEAD = '弊社である岩代工業が、導入後も責任を持って直接サポートいたします。';

export const SUPPORT_POINTS = [
  {
    icon: 'bolt',
    title: '迅速な対応',
    text: '輸入代理店を介さず、弊社が直接対応。不具合やトラブル発生時も、状況を正確に把握し、素早く解決策をご提案します。',
  },
  {
    icon: 'wrench',
    title: '部品交換・修理',
    text: '純正部品を自社で製作・保有しているため、消耗や破損時も迅速に部品供給・修理対応が可能。海外取り寄せの長い待ち時間は不要です。',
  },
  {
    icon: 'sliders',
    title: 'カスタマイズ対応',
    text: '導入後に現場の運用が変わっても大丈夫。アーム長の変更、取付方法の変更、特殊フードの追加など、柔軟に仕様変更に対応します。',
  },
  {
    icon: 'shield',
    title: '長期サポート',
    text: '弊社として、長期にわたり責任を持ってサポート。製品のライフサイクル全体を通じて、安心してお使いいただけます。',
  },
];

/** 購入後に受けられる対応（FAQ「購入後のサポート体制」より） */
export const SUPPORT_MENU = [
  '電話・メールでの技術相談（使い方、調整方法など）',
  '部品の交換・修理（純正部品を常時保有）',
  '導入後のカスタマイズ（アーム長変更、取付方法変更、特殊フード追加など）',
  '定期的なメンテナンス相談',
];

/** 海外製品との比較（LPの比較表より） */
export const COMPARISON = [
  ['トラブル対応', '弊社が直接対応', '輸入代理店経由'],
  ['部品供給', '自社製作で即対応', '海外取り寄せで数週間〜'],
  ['カスタマイズ', '柔軟に対応可能', '基本的に不可'],
  ['長期サポート', '弊社が継続対応', '代理店撤退リスクあり'],
];

/** 価格の理由（FAQ「海外製品と比べて価格が高いのはなぜですか？」より） */
export const PRICE_REASON =
  'サポートアームは東京・大田区の自社工場で一つひとつ製作し、素材の選定から部品の加工精度、組み立て工程に至るまで高い基準で品質管理を行っています。';

export const ICONS = {
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3 17.8V21h3.2l6.3-6.3a4 4 0 0 0 5.2-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  shield: '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
};

export const icon = (name, cls = 'q-icon') =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
