import { InventoryItem, InvoiceLineItem } from '../types/domain';

export function normalizeItemName(name: string): string {
  return (name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/(\d+)\s+(kg|kgs|g|gm|gms|ltr|l|ml|pcs|pc|pack|packs|pkt|box|bag|btl)\b/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function nameTokens(normalized: string): string[] {
  return normalized
    .split(' ')
    .filter((tok) => tok.length >= 2);
}

function tokenOverlapScore(a: string, b: string): number {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  let hits = 0;
  for (const tok of ta) {
    if (setB.has(tok)) hits++;
  }
  return hits / Math.min(ta.length, tb.length);
}

/**
 * Matches an invoice line item to an existing inventory item.
 * Checks direct itemId first, then exact normalized name, then HSN + substring/overlap,
 * then high-confidence token overlap so slightly abbreviated bill lines still link cleanly.
 */
export function findMatchingInventoryItem(
  line: Pick<InvoiceLineItem, 'itemId' | 'name' | 'hsnCode'>,
  items: InventoryItem[],
): InventoryItem | undefined {
  if (line.itemId) {
    const byId = items.find((i) => i.id === line.itemId);
    if (byId) return byId;
  }

  const lineNorm = normalizeItemName(line.name);
  if (!lineNorm || lineNorm === 'item') return undefined;

  // Exact normalized name match
  const exact = items.find((i) => normalizeItemName(i.name) === lineNorm);
  if (exact) return exact;

  const lineHsn = (line.hsnCode || '').trim();
  let bestCandidate: InventoryItem | undefined;
  let bestScore = 0;

  for (const item of items) {
    const itemNorm = normalizeItemName(item.name);
    if (!itemNorm) continue;

    const sameHsn = Boolean(lineHsn && item.hsnCode && item.hsnCode.trim() === lineHsn);
    const contains =
      (lineNorm.length >= 5 && itemNorm.includes(lineNorm)) ||
      (itemNorm.length >= 5 && lineNorm.includes(itemNorm));
    const overlap = tokenOverlapScore(lineNorm, itemNorm);

    if (sameHsn && (contains || overlap >= 0.6)) {
      const score = 1 + overlap;
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = item;
      }
      continue;
    }

    if (contains && overlap >= 0.75) {
      const score = overlap;
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = item;
      }
      continue;
    }

    if (overlap >= 0.85 && nameTokens(lineNorm).length >= 2 && nameTokens(itemNorm).length >= 2) {
      const score = overlap;
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = item;
      }
    }
  }

  return bestCandidate;
}

/**
 * Generates a unique, rules-compliant SKU (1..40 uppercase chars) for auto-created stock items.
 */
export function buildAutoSku(
  name: string,
  hsnCode: string,
  existingSkus: Set<string>,
): string {
  const cleanName = (name || 'ITEM')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10) || 'ITEM';
  const cleanHsn = (hsnCode || '').replace(/[^0-9]/g, '').slice(0, 6);
  const base = cleanHsn ? `HD-${cleanHsn}-${cleanName}` : `HD-${cleanName}`;

  let candidate = base.slice(0, 40);
  if (!existingSkus.has(candidate)) {
    existingSkus.add(candidate);
    return candidate;
  }

  let seq = 2;
  while (seq < 1000) {
    const suffix = `-${String(seq).padStart(2, '0')}`;
    candidate = `${base.slice(0, 40 - suffix.length)}${suffix}`;
    if (!existingSkus.has(candidate)) {
      existingSkus.add(candidate);
      return candidate;
    }
    seq++;
  }
  const fallback = `HD-${Date.now().toString(36).toUpperCase()}`.slice(0, 40);
  existingSkus.add(fallback);
  return fallback;
}

export interface ItemMovement {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  partyName: string;
  partyGstin: string;
  type: 'purchase' | 'sale';
  docKind: 'invoice' | 'credit_note' | 'debit_note';
  status: 'posted' | 'reconciled';
  stockApplied: boolean;
  /** Positive for stock-in (purchase or sale return), negative for stock-out (sale or purchase return) */
  qtyDelta: number;
  qty: number;
  unit: string;
  rate: number;
  discountPercent: number;
  gstRate: number;
  taxableAmount: number;
  taxAmount: number;
  lineTotal: number;
}

export interface ItemHistorySummary {
  movements: ItemMovement[];
  purchasedQty: number;
  purchasedValue: number;
  avgPurchaseRate: number;
  soldQty: number;
  soldValue: number;
  avgSaleRate: number;
  lastPurchaseDate: string;
  lastSaleDate: string;
}

/**
 * Builds complete purchase, sale, and return movement history per inventory item ID
 * from all posted/reconciled invoices. Matches by itemId first, then fuzzy name/HSN.
 */
export function buildItemHistoryMap(
  items: InventoryItem[],
  invoices: Array<{
    id: string;
    invoiceNumber: string;
    invoiceDate: string;
    partyName: string;
    partyGstin: string;
    type: 'purchase' | 'sale';
    docKind?: 'invoice' | 'credit_note' | 'debit_note';
    status: 'draft' | 'posted' | 'reconciled';
    stockApplied: boolean;
    lineItems: InvoiceLineItem[];
  }>,
): Map<string, ItemHistorySummary> {
  const map = new Map<string, ItemHistorySummary>();
  if (items.length === 0 || invoices.length === 0) return map;

  for (const inv of invoices) {
    if (inv.status === 'draft') continue;
    const docKind = inv.docKind || 'invoice';
    const isReturn = docKind === 'credit_note' || docKind === 'debit_note';
    const baseSign = inv.type === 'purchase' ? 1 : -1;
    const sign = isReturn ? -baseSign : baseSign;

    for (const li of inv.lineItems) {
      const matched = findMatchingInventoryItem(li, items);
      if (!matched) continue;

      let summary = map.get(matched.id);
      if (!summary) {
        summary = {
          movements: [],
          purchasedQty: 0,
          purchasedValue: 0,
          avgPurchaseRate: 0,
          soldQty: 0,
          soldValue: 0,
          avgSaleRate: 0,
          lastPurchaseDate: '',
          lastSaleDate: '',
        };
        map.set(matched.id, summary);
      }

      const qty = Number(li.qty) || 0;
      const lineTotal = Number(li.lineTotal) || 0;
      const qtyDelta = sign * qty;
      const valueSign = isReturn ? -1 : 1;

      summary.movements.push({
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.invoiceDate,
        partyName: inv.partyName,
        partyGstin: inv.partyGstin || '',
        type: inv.type,
        docKind,
        status: inv.status,
        stockApplied: Boolean(inv.stockApplied),
        qtyDelta,
        qty,
        unit: li.unit || matched.unit,
        rate: Number(li.rate) || 0,
        discountPercent: Number(li.discountPercent) || 0,
        gstRate: Number(li.gstRate) || 0,
        taxableAmount: Number(li.taxableAmount) || 0,
        taxAmount: Number(li.taxAmount) || 0,
        lineTotal,
      });

      if (inv.type === 'purchase') {
        summary.purchasedQty += valueSign * qty;
        summary.purchasedValue += valueSign * lineTotal;
        if (!isReturn && inv.invoiceDate > summary.lastPurchaseDate) {
          summary.lastPurchaseDate = inv.invoiceDate;
        }
      } else {
        summary.soldQty += valueSign * qty;
        summary.soldValue += valueSign * lineTotal;
        if (!isReturn && inv.invoiceDate > summary.lastSaleDate) {
          summary.lastSaleDate = inv.invoiceDate;
        }
      }
    }
  }

  for (const summary of map.values()) {
    summary.movements.sort((a, b) => {
      const d = b.invoiceDate.localeCompare(a.invoiceDate);
      if (d !== 0) return d;
      return b.invoiceNumber.localeCompare(a.invoiceNumber);
    });
    summary.purchasedQty = Math.round(summary.purchasedQty * 100) / 100;
    summary.purchasedValue = Math.round(summary.purchasedValue * 100) / 100;
    summary.soldQty = Math.round(summary.soldQty * 100) / 100;
    summary.soldValue = Math.round(summary.soldValue * 100) / 100;
    summary.avgPurchaseRate =
      summary.purchasedQty > 0
        ? Math.round((summary.purchasedValue / summary.purchasedQty) * 100) / 100
        : 0;
    summary.avgSaleRate =
      summary.soldQty > 0
        ? Math.round((summary.soldValue / summary.soldQty) * 100) / 100
        : 0;
  }

  return map;
}
