import { Invoice } from '../types/domain';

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
