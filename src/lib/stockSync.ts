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
