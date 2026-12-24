import { UPI_ID_REGEX } from '../types/domain';

export function hasValidUpiId(upiId?: string | null): boolean {
  const clean = (upiId || '').trim();
  return clean.length > 0 && UPI_ID_REGEX.test(clean);
}

export function buildUpiUri(params: {
  upiId: string;
  payeeName: string;
  amount?: number;
  note?: string;
}): string {
  const pa = params.upiId.trim();
  const pn = params.payeeName.trim().slice(0, 60);
  const query = new URLSearchParams();
  query.set('pa', pa);
  query.set('pn', pn);
  query.set('cu', 'INR');
  if (typeof params.amount === 'number' && Number.isFinite(params.amount) && params.amount > 0) {
    query.set('am', params.amount.toFixed(2));
  }
  if (params.note && params.note.trim()) {
    query.set('tn', params.note.trim().slice(0, 50));
  }
  return `upi://pay?${query.toString()}`;
}
