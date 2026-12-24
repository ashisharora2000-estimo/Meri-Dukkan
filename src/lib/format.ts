import { GstRate, InvoiceLineItem } from '../types/domain';

export function formatINR(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function formatINRCompact(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  if (Math.abs(safe) >= 100000) {
    return `₹${(safe / 100000).toFixed(2)}L`;
  }
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(safe);
}

export function todayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function currentPeriod(): string {
  return todayISO().slice(0, 7);
}

export function formatPeriodLabel(period: string): string {
  const [y, m] = period.split('-').map(Number);
  if (!y || !m) return period;
  return new Date(y, m - 1, 1).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });
}

export function computeLineAmounts(
  qty: number,
  rate: number,
  gstRate: GstRate,
  discountPercent = 0,
): { taxableAmount: number; taxAmount: number; lineTotal: number } {
  const safeQty = Math.max(0, Number.isFinite(qty) ? qty : 0);
  const safeRate = Math.max(0, Number.isFinite(rate) ? rate : 0);
  const safeDisc = Math.min(100, Math.max(0, Number.isFinite(discountPercent) ? discountPercent : 0));
  const gross = safeQty * safeRate;
  const taxableAmount = round2(gross * (1 - safeDisc / 100));
  const taxAmount = round2((taxableAmount * gstRate) / 100);
  const lineTotal = round2(taxableAmount + taxAmount);
  return { taxableAmount, taxAmount, lineTotal };
}

export function computeInvoiceTotals(
  lineItems: InvoiceLineItem[],
  isInterState: boolean,
): {
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  gstTotal: number;
  grandTotal: number;
} {
  const taxableBySlab = new Map<number, number>();
  let taxableSum = 0;
  for (const li of lineItems) {
    const t = li.taxableAmount || 0;
    taxableSum += t;
    const rate = Number.isFinite(li.gstRate) ? li.gstRate : 0;
    taxableBySlab.set(rate, (taxableBySlab.get(rate) || 0) + t);
  }
  const taxableTotal = round2(taxableSum);
  let gstSum = 0;
  for (const [rate, slabTaxable] of taxableBySlab.entries()) {
    gstSum += round2((slabTaxable * rate) / 100);
  }
  const gstTotal = round2(gstSum);
  const igstTotal = isInterState ? gstTotal : 0;
  const cgstTotal = isInterState ? 0 : round2(gstTotal / 2);
  const sgstTotal = isInterState ? 0 : round2(gstTotal - cgstTotal);
  const grandTotal = round2(taxableTotal + gstTotal);
  return { taxableTotal, cgstTotal, sgstTotal, igstTotal, gstTotal, grandTotal };
}

export function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function getRecentPeriods(count = 12): string[] {
  const now = new Date();
  const list: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    list.push(`${y}-${m}`);
  }
  return list;
}

export function normalizeGstRate(val: number): GstRate {
  const allowed: GstRate[] = [0, 5, 12, 18, 28];
  const rounded = Math.round(val);
  if (allowed.includes(rounded as GstRate)) return rounded as GstRate;
  return allowed.reduce((prev, curr) =>
    Math.abs(curr - val) < Math.abs(prev - val) ? curr : prev,
  );
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface GstFilingSchedule {
  returnPeriod: string; // YYYY-MM (previous month being filed)
  gstr1DueDate: Date;
  gstr3bDueDate: Date;
  gstr1DaysLeft: number;
  gstr3bDaysLeft: number;
  nextForm: 'GSTR-1' | 'GSTR-3B';
  nextDueDate: Date;
  nextDaysLeft: number;
}

export function getGstFilingSchedule(now = new Date()): GstFilingSchedule {
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // Previous month's returns are due on the 11th (GSTR-1) and 20th (GSTR-3B) of the current month.
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  let returnPeriod = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}`;
  let gstr1DueDate = new Date(now.getFullYear(), now.getMonth(), 11);
  let gstr3bDueDate = new Date(now.getFullYear(), now.getMonth(), 20);

  // If past the 20th, point ahead to current month's returns due next month.
  if (todayMidnight > gstr3bDueDate) {
    returnPeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    gstr1DueDate = new Date(now.getFullYear(), now.getMonth() + 1, 11);
    gstr3bDueDate = new Date(now.getFullYear(), now.getMonth() + 1, 20);
  }

  const diffDays = (target: Date) =>
    Math.round((target.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));

  const gstr1DaysLeft = diffDays(gstr1DueDate);
  const gstr3bDaysLeft = diffDays(gstr3bDueDate);
  const useGstr1 = gstr1DaysLeft >= 0;

  return {
    returnPeriod,
    gstr1DueDate,
    gstr3bDueDate,
    gstr1DaysLeft,
    gstr3bDaysLeft,
    nextForm: useGstr1 ? 'GSTR-1' : 'GSTR-3B',
    nextDueDate: useGstr1 ? gstr1DueDate : gstr3bDueDate,
    nextDaysLeft: useGstr1 ? gstr1DaysLeft : gstr3bDaysLeft,
  };
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitWords(n: number): string {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}

function threeDigitWords(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  return `${h ? `${ONES[h]} Hundred${rem ? ' ' : ''}` : ''}${rem ? twoDigitWords(rem) : ''}`;
}

export function amountInWordsINR(amount: number): string {
  const safe = Math.max(0, Number.isFinite(amount) ? amount : 0);
  const totalPaise = Math.round(safe * 100);
  const rupees = Math.floor(totalPaise / 100);
  const paise = totalPaise % 100;

  if (rupees === 0 && paise === 0) return 'Rupees Zero Only';

  let remaining = rupees;
  const parts: string[] = [];
  const crore = Math.floor(remaining / 10000000);
  if (crore) {
    parts.push(`${threeDigitWords(crore)} Crore`);
    remaining %= 10000000;
  }
  const lakh = Math.floor(remaining / 100000);
  if (lakh) {
    parts.push(`${twoDigitWords(lakh)} Lakh`);
    remaining %= 100000;
  }
  const thousand = Math.floor(remaining / 1000);
  if (thousand) {
    parts.push(`${twoDigitWords(thousand)} Thousand`);
    remaining %= 1000;
  }
  if (remaining) {
    parts.push(threeDigitWords(remaining));
  }

  let out = `Rupees ${parts.join(' ')}`;
  if (paise > 0) {
    out += ` and ${twoDigitWords(paise)} Paise`;
  }
  return `${out} Only`;
}

export function buildWhatsAppUrl(text: string, rawPhone?: string): string {
  const digits = (rawPhone || '').replace(/\D/g, '');
  const phone =
    digits.length === 10
      ? `91${digits}`
      : digits.length >= 11 && digits.length <= 15
        ? digits
        : '';
  const encoded = encodeURIComponent(text);
  return phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}


