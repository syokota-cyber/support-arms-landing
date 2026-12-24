/**
 * ブラウザから届いた見積内容の整理（/api/quote と /api/quote-price で共用）
 */

import { normalizeQty, deliveryPeriods } from '../../scripts/quote/pricing.js';
import { MOUNTS, DIAMETERS, HOODS, POLE } from '../../scripts/quote/master.js';

const MAX_ITEMS = 20;

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** カートの1行が既知の構成かどうか */
export const isValidItem = (it) => !!(it && MOUNTS[it.mount] && DIAMETERS[Number(it.diameter)] && HOODS[it.hood]);

export const cleanItem = (it) => ({
  mount: it.mount,
  diameter: Number(it.diameter),
  hood: it.hood,
  pole: !!it.pole && POLE.availableFor.includes(it.mount),
  qty: normalizeQty(it.qty),
});

/** ブラウザから届いた内容を、既知の値だけに絞って作り直す（想定外のキーや値は捨てる） */
export function sanitize(body, today) {
  const items = (Array.isArray(body.items) ? body.items : [])
    .slice(0, MAX_ITEMS)
    .filter(isValidItem)
    .map(cleanItem);
  const d = body.delivery || {};
  const i = body.install || {};
  const t = body.timing || {};
  const periods = deliveryPeriods(today, 24).map((p) => p.value);
  let timing = { kind: 'asap', period: '' };
  if (t.kind === 'undecided') timing = { kind: 'undecided', period: '' };
  if (t.kind === 'period' && periods.includes(t.period)) timing = { kind: 'period', period: t.period };
  const c = body.customer || {};
  return {
    items,
    delivery: { prefecture: str(d.prefecture), method: d.method === 'pickup' ? 'pickup' : 'ship', remote: !!d.remote },
    install: { mode: i.mode === 'request' ? 'request' : 'self', highWork: !!i.highWork },
    timing,
    customer: {
      company: str(c.company), dept: str(c.dept), name: str(c.name), email: str(c.email),
      tel: str(c.tel), jobRole: str(c.jobRole), purpose: str(c.purpose), remarks: str(c.remarks),
      address: str(c.address), deliveryAddress: str(c.deliveryAddress),
    },
    attachRef: !!body.attachRef,
  };
}

