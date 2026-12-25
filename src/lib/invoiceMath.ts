import { Invoice } from '../types/domain';
import { round2 } from './format';

export function isReturnNote(inv: Pick<Invoice, 'docKind'>): boolean {
  return inv.docKind === 'credit_note' || inv.docKind === 'debit_note';
}

export function docSign(inv: Pick<Invoice, 'docKind'>): 1 | -1 {
  return isReturnNote(inv) ? -1 : 1;
}

export function signedValue(inv: Pick<Invoice, 'docKind'>, value: number): number {
  return docSign(inv) * value;
}

export function docKindLabel(
  inv: Pick<Invoice, 'type' | 'docKind'>,
  lang: 'en' | 'hi',
): string {
  if (inv.docKind === 'credit_note') {
    return lang === 'hi' ? 'क्रेडिट नोट (वापसी)' : 'Credit Note';
  }
  if (inv.docKind === 'debit_note') {
    return lang === 'hi' ? 'डेबिट नोट (वापसी)' : 'Debit Note';
  }
  if (inv.type === 'purchase') return lang === 'hi' ? 'खरीद' : 'Purchase';
  return lang === 'hi' ? 'बिक्री' : 'Sale';
}

export interface PeriodGstPosition {
  outputGst: number;
  regularInputItc: number;
  rcmGst: number;
  blockedItc: number;
  /** Total claimable ITC: Table 4(A)(5) regular eligible + Table 4(A)(3) RCM ITC */
  inputGst: number;
  /** Output GST minus Total Claimable ITC (negative = credit carry-forward) */
  netGst: number;
  /** True cash payable u/s 9(3)/9(4): max(0, output - totalEligibleItc) + max(0, rcmGst) */
  estimatedCashPayable: number;
  /** Matched eligible purchases (net of debit notes) */
  safeItc: number;
  /** Unmatched eligible purchases (net of debit notes); invariant: safeItc + atRiskItc === inputGst */
  atRiskItc: number;
}

/**
 * Single source of truth for GST position across Dashboard, Reconcile Compare,
 * Reconcile History, CA Comparison CSV, and GSTR-3B Summary Export.
 *
 * Excludes drafts and blocked ITC u/s 17(5) from claimable ITC, applies credit/debit
 * note signs consistently, and treats RCM tax accurately (payable in cash in 3.1(d)
 * and claimable as ITC in 4(A)(3) after payment).
 */
export function computePeriodGstPosition(invoices: Invoice[]): PeriodGstPosition {
  const posted = invoices.filter((i) => i.status !== 'draft');
  const sales = posted.filter((i) => i.type === 'sale');
  const purchases = posted.filter((i) => i.type === 'purchase');

  const eligiblePurchases = purchases.filter((i) => i.itcEligible !== false);
  const blockedPurchases = purchases.filter((i) => i.itcEligible === false);
  const rcmPurchases = purchases.filter((i) => Boolean(i.isRcm));
  const regularEligiblePurchases = eligiblePurchases.filter((i) => !i.isRcm);

  const outputGst = round2(sales.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));
  const regularInputItc = round2(
    regularEligiblePurchases.reduce((s, i) => s + docSign(i) * i.gstTotal, 0),
  );
  const rcmGst = round2(rcmPurchases.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));
  const blockedItc = round2(blockedPurchases.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));

  // Total eligible ITC available (4(A)(5) + 4(A)(3))
  const inputGst = round2(regularInputItc + rcmGst);
  const netGst = round2(outputGst - inputGst);
  // RCM liability must be discharged in cash; RCM ITC offsets outward liability in 4(A)(3).
  const estimatedCashPayable = round2(Math.max(0, netGst) + Math.max(0, rcmGst));

  const matchedEligible = eligiblePurchases.filter((i) => i.reconcileStatus === 'matched');
  const unmatchedEligible = eligiblePurchases.filter((i) => i.reconcileStatus !== 'matched');
  const safeItc = round2(matchedEligible.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));
  const atRiskItc = round2(unmatchedEligible.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));

  return {
    outputGst,
    regularInputItc,
    rcmGst,
    blockedItc,
    inputGst,
    netGst,
    estimatedCashPayable,
    safeItc,
    atRiskItc,
  };
}
