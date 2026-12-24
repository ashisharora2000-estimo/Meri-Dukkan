import { Invoice, InvoiceDocKind, InvoiceType, Shop } from '../types/domain';

export function normalizeGstinKey(gstin: string | undefined | null): string {
  return (gstin || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function normalizeInvoiceKey(invoiceNumber: string | undefined | null): string {
  return (invoiceNumber || '').trim().toUpperCase().replace(/\s+/g, '');
}

export function findDuplicateShopByGstin(
  shops: Shop[],
  gstin: string,
  excludeShopId?: string,
): Shop | null {
  const key = normalizeGstinKey(gstin);
  if (!key) return null;
  return (
    shops.find(
      (s) => s.id !== excludeShopId && normalizeGstinKey(s.gstin) === key,
    ) || null
  );
}

export function getDuplicateShopGstins(shops: Shop[]): Set<string> {
  const counts = new Map<string, number>();
  for (const s of shops) {
    const key = normalizeGstinKey(s.gstin);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const dupes = new Set<string>();
  for (const [key, count] of counts.entries()) {
    if (count > 1) dupes.add(key);
  }
  return dupes;
}

function invoiceCompositeKey(
  type: InvoiceType,
  docKind: InvoiceDocKind | undefined,
  invoiceNumber: string,
): string {
  const normInv = normalizeInvoiceKey(invoiceNumber);
  if (!normInv) return '';
  return `${type}::${docKind || 'invoice'}::${normInv}`;
}

export function findDuplicateInvoice(
  invoices: Invoice[],
  invoiceNumber: string,
  type: InvoiceType,
  docKind: InvoiceDocKind | undefined,
  excludeInvoiceId?: string,
): Invoice | null {
  const key = invoiceCompositeKey(type, docKind, invoiceNumber);
  if (!key) return null;
  return (
    invoices.find(
      (inv) =>
        inv.id !== excludeInvoiceId &&
        invoiceCompositeKey(inv.type, inv.docKind, inv.invoiceNumber) === key,
    ) || null
  );
}

export function getDuplicateInvoiceIds(invoices: Invoice[]): Set<string> {
  const groups = new Map<string, string[]>();
  for (const inv of invoices) {
    const key = invoiceCompositeKey(inv.type, inv.docKind, inv.invoiceNumber);
    if (!key) continue;
    const list = groups.get(key) || [];
    list.push(inv.id);
    groups.set(key, list);
  }
  const dupes = new Set<string>();
  for (const ids of groups.values()) {
    if (ids.length > 1) {
      for (const id of ids) dupes.add(id);
    }
  }
  return dupes;
}
