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

export function getFinancialYearCode(dateStr?: string): string {
  const src = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : todayISO();
  const [yStr, mStr] = src.split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = Number(mStr) || 1;
  const startYear = m >= 4 ? y : y - 1;
  const endYear = startYear + 1;
  return `${String(startYear).slice(-2)}-${String(endYear).slice(-2)}`;
}

export function suggestNextInvoiceNumber(
  existing: { invoiceNumber: string; type: 'purchase' | 'sale'; docKind?: string }[],
  type: 'purchase' | 'sale',
  docKind: 'invoice' | 'credit_note' | 'debit_note',
  dateStr?: string,
): string {
  const fy = getFinancialYearCode(dateStr);
  const prefix =
    docKind === 'credit_note'
      ? `CN/${fy}/`
      : docKind === 'debit_note'
        ? `DN/${fy}/`
        : type === 'sale'
          ? `INV/${fy}/`
          : `PUR/${fy}/`;
  let maxSeq = 0;
  for (const inv of existing) {
    const num = (inv.invoiceNumber || '').trim().toUpperCase();
    if (num.startsWith(prefix)) {
      const tail = num.slice(prefix.length);
      if (/^\d+$/.test(tail)) {
        maxSeq = Math.max(maxSeq, parseInt(tail, 10));
      }
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

export function daysSinceDate(dateStr: string, now = new Date()): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return 0;
  const [y, m, d] = dateStr.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((todayMidnight.getTime() - target.getTime()) / (1000 * 60 * 60 * 24)));
}

export const BILL_ROUND_OFF_TOLERANCE = 1;
export const GST_ROUND_OFF_TOLERANCE = 2;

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
  const discountAmount = round2((gross * safeDisc) / 100);
  const taxableAmount = round2(gross - discountAmount);
  const taxAmount = round2((taxableAmount * gstRate) / 100);
  const lineTotal = round2(taxableAmount + taxAmount);
  return { taxableAmount, taxAmount, lineTotal };
}

export function computeInvoiceTotals(
  lineItems: InvoiceLineItem[],
  isInterState: boolean,
  roundOff = 0,
): {
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  gstTotal: number;
  roundOff: number;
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
  let cgstSum = 0;
  let sgstSum = 0;
  let igstSum = 0;
  for (const [rate, slabTaxable] of taxableBySlab.entries()) {
    if (isInterState) {
      igstSum += round2((slabTaxable * rate) / 100);
    } else {
      const half = round2((slabTaxable * (rate / 2)) / 100);
      cgstSum += half;
      sgstSum += half;
    }
  }
  const igstTotal = isInterState ? round2(igstSum) : 0;
  const cgstTotal = isInterState ? 0 : round2(cgstSum);
  const sgstTotal = isInterState ? 0 : round2(sgstSum);
  const gstTotal = isInterState ? igstTotal : round2(cgstTotal + sgstTotal);
  const safeRoundOff = Number.isFinite(roundOff)
    ? Math.max(-10, Math.min(10, round2(roundOff)))
    : 0;
  const grandTotal = Math.max(0, round2(taxableTotal + gstTotal + safeRoundOff));
  return { taxableTotal, cgstTotal, sgstTotal, igstTotal, gstTotal, roundOff: safeRoundOff, grandTotal };
}

export function round2(val: number): number {
  const safe = Number.isFinite(val) ? val : 0;
  const eps = safe >= 0 ? Number.EPSILON : -Number.EPSILON;
  return Math.round((safe + eps) * 100) / 100;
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
  returnPeriod: string; // YYYY-MM (previous month or last month of quarter)
  periodLabel?: string; // e.g. "Oct–Dec 2026" for QRMP
  frequency: 'monthly' | 'qrmp';
  gstr1DueDate: Date;
  gstr3bDueDate: Date;
  gstr1DaysLeft: number;
  gstr3bDaysLeft: number;
  nextForm: 'GSTR-1' | 'GSTR-3B';
  nextDueDate: Date;
  nextDaysLeft: number;
}

export function getQuarterInfoForPeriod(period: string): {
  label: string;
  fileKey: string;
  months: string[];
} {
  const [yStr, mStr] = period.split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = Number(mStr) || 1;
  // Indian GST Financial Year quarters: Apr-Jun, Jul-Sep, Oct-Dec, Jan-Mar
  const qStart = m >= 4 && m <= 6 ? 4 : m >= 7 && m <= 9 ? 7 : m >= 10 ? 10 : 1;
  const months = [0, 1, 2].map((offset) => `${y}-${String(qStart + offset).padStart(2, '0')}`);
  const labels: Record<number, string> = {
    1: `Jan–Mar ${y}`,
    4: `Apr–Jun ${y}`,
    7: `Jul–Sep ${y}`,
    10: `Oct–Dec ${y}`,
  };
  return {
    label: labels[qStart] || period,
    fileKey: `${y}-Q${qStart === 4 ? '1' : qStart === 7 ? '2' : qStart === 10 ? '3' : '4'}`,
    months,
  };
}

export function getGstFilingSchedule(
  now = new Date(),
  frequency: 'monthly' | 'qrmp' = 'monthly',
): GstFilingSchedule {
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = (target: Date) =>
    Math.round((target.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));

  if (frequency === 'qrmp') {
    const curMonth = now.getMonth() + 1; // 1..12
    // Quarter ending immediately before or during current month
    const prevQEndMonth = curMonth <= 3 ? 12 : curMonth <= 6 ? 3 : curMonth <= 9 ? 6 : 9;
    const prevQEndYear = prevQEndMonth === 12 && curMonth <= 3 ? now.getFullYear() - 1 : now.getFullYear();
    const dueMonthZeroIdx = prevQEndMonth === 12 ? 0 : prevQEndMonth; // Jan=0, Apr=3, Jul=6, Oct=9
    const dueYear = prevQEndMonth === 12 ? prevQEndYear + 1 : prevQEndYear;

    let qEndYear = prevQEndYear;
    let qEndMonth = prevQEndMonth;
    let gstr1DueDate = new Date(dueYear, dueMonthZeroIdx, 13);
    let gstr3bDueDate = new Date(dueYear, dueMonthZeroIdx, 22);

    if (todayMidnight > gstr3bDueDate) {
      // Advance to the current quarter's filing due date
      qEndMonth = curMonth <= 3 ? 3 : curMonth <= 6 ? 6 : curMonth <= 9 ? 9 : 12;
      qEndYear = now.getFullYear();
      const nextDueZeroIdx = qEndMonth === 12 ? 0 : qEndMonth;
      const nextDueYear = qEndMonth === 12 ? qEndYear + 1 : qEndYear;
      gstr1DueDate = new Date(nextDueYear, nextDueZeroIdx, 13);
      gstr3bDueDate = new Date(nextDueYear, nextDueZeroIdx, 22);
    }

    const returnPeriod = `${qEndYear}-${String(qEndMonth).padStart(2, '0')}`;
    const qInfo = getQuarterInfoForPeriod(returnPeriod);
    const gstr1DaysLeft = diffDays(gstr1DueDate);
    const gstr3bDaysLeft = diffDays(gstr3bDueDate);
    const useGstr1 = gstr1DaysLeft >= 0;

    return {
      returnPeriod,
      periodLabel: qInfo.label,
      frequency: 'qrmp',
      gstr1DueDate,
      gstr3bDueDate,
      gstr1DaysLeft,
      gstr3bDaysLeft,
      nextForm: useGstr1 ? 'GSTR-1' : 'GSTR-3B',
      nextDueDate: useGstr1 ? gstr1DueDate : gstr3bDueDate,
      nextDaysLeft: useGstr1 ? gstr1DaysLeft : gstr3bDaysLeft,
    };
  }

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

  const gstr1DaysLeft = diffDays(gstr1DueDate);
  const gstr3bDaysLeft = diffDays(gstr3bDueDate);
  const useGstr1 = gstr1DaysLeft >= 0;

  return {
    returnPeriod,
    frequency: 'monthly',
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


