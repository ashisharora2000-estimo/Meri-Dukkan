import { GstRate, ITEM_UNITS } from '../types/domain';
import { apiUrl } from './api';
import { MAX_DOCUMENT_BYTES, resolveDocumentMimeType } from './fileMime';
import { auth } from './firebase';
import { normalizeGstRate, round2 } from './format';

export interface OpeningStockRow {
  name: string;
  sku: string;
  hsnCode: string;
  category: string;
  unit: string;
  openingQty: number;
  reorderLevel: number;
  purchasePrice: number;
  salePrice: number;
  gstRate: GstRate;
  hasReorderColumn?: boolean;
  hasPurchasePriceColumn?: boolean;
  hasSalePriceColumn?: boolean;
  hasGstColumn?: boolean;
}

export interface ParsedOpeningStockResult {
  rows: OpeningStockRow[];
  warnings: string[];
}

function splitDelimitedRow(line: string, delimiter: ',' | '\t'): string[] {
  if (delimiter === '\t') {
    return line.split('\t').map((cell) => cell.trim().replace(/^"|"$/g, ''));
  }
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function parseNumberCell(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  if (!cleaned) return null;
  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num >= 0 ? round2(num) : null;
}

function normalizeUnit(raw: string | undefined): string {
  const clean = (raw || '').trim().toLowerCase().slice(0, 20);
  if (!clean) return 'pcs';
  if (ITEM_UNITS.includes(clean)) return clean;
  if (['pc', 'nos', 'no', 'unit', 'units', 'piece', 'pieces'].includes(clean)) return 'pcs';
  if (['kgs', 'kilo', 'kilogram'].includes(clean)) return 'kg';
  if (['gm', 'gms', 'gram', 'grams'].includes(clean)) return 'g';
  if (['l', 'lt', 'litre', 'litres', 'liter', 'liters'].includes(clean)) return 'ltr';
  if (['pkt', 'pkts', 'packet', 'packets', 'packs'].includes(clean)) return 'pack';
  if (['dz', 'doz'].includes(clean)) return 'dozen';
  if (['boxes', 'bx'].includes(clean)) return 'box';
  if (['bags'].includes(clean)) return 'bag';
  if (['m', 'meter', 'metre', 'meters'].includes(clean)) return 'mtr';
  return clean;
}

export function parseOpeningStockCsv(
  text: string,
  defaultReorderLevel = 10,
): ParsedOpeningStockResult {
  const warnings: string[] = [];
  const rawLines = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length < 2) {
    return {
      rows: [],
      warnings: ['Include a header row and at least one product row in the report.'],
    };
  }

  const delimiter: ',' | '\t' = rawLines[0].includes('\t') && !rawLines[0].includes(',') ? '\t' : ',';

  // Allow reports with 1–5 title lines at top (common in Tally/Marg/Busy exports)
  let headerRowIdx = -1;
  let headers: string[] = [];
  for (let i = 0; i < Math.min(rawLines.length, 6); i++) {
    const candidate = splitDelimitedRow(rawLines[i], delimiter).map((h) =>
      h.toLowerCase().replace(/[^a-z0-9]/g, ''),
    );
    const hasName = candidate.some((h) =>
      ['itemname', 'name', 'product', 'particulars', 'description', 'stockitem', 'item'].some(
        (k) => h === k || h.includes(k),
      ),
    );
    const hasQty = candidate.some((h) =>
      ['openingstock', 'openingqty', 'openingbalance', 'opbal', 'opqty', 'currentstock', 'closingbalance', 'closingqty', 'qty', 'quantity', 'balance', 'stock'].some(
        (k) => h === k || h.includes(k),
      ),
    );
    if (hasName && (hasQty || i === 0)) {
      headerRowIdx = i;
      headers = candidate;
      break;
    }
  }

  if (headerRowIdx === -1) {
    headerRowIdx = 0;
    headers = splitDelimitedRow(rawLines[0], delimiter).map((h) =>
      h.toLowerCase().replace(/[^a-z0-9]/g, ''),
    );
  }

  const idxOf = (keys: string[], exclude?: (h: string) => boolean) => {
    const exact = headers.findIndex(
      (h) => (!exclude || !exclude(h)) && keys.some((k) => h === k),
    );
    if (exact >= 0) return exact;
    return headers.findIndex(
      (h) => (!exclude || !exclude(h)) && keys.some((k) => h.includes(k)),
    );
  };

  const nameIdx = idxOf(
    ['itemname', 'stockitem', 'productname', 'particulars', 'product', 'description', 'name', 'item'],
    (h) => h.includes('category') || h.includes('group') || h.includes('code') || h.includes('hsn'),
  );
  const skuIdx = idxOf(['sku', 'skucode', 'itemcode', 'partno', 'code'], (h) => h.includes('hsn') || h.includes('sac'));
  const hsnIdx = idxOf(['hsncode', 'hsn', 'sac', 'hsnsac']);
  const categoryIdx = idxOf(['category', 'group', 'itemgroup', 'subgroup']);
  const unitIdx = idxOf(['unit', 'uom', 'uqc'], (h) => h.includes('price') || h.includes('rate') || h.includes('cost'));
  const qtyIdx = idxOf(
    [
      'openingbalance',
      'openingstock',
      'openingqty',
      'opbalance',
      'opbal',
      'opqty',
      'currentstock',
      'closingbalance',
      'closingqty',
      'balanceqty',
      'stockqty',
      'quantity',
      'qty',
      'balance',
      'stock',
    ],
    (h) => h.includes('value') || h.includes('amount') || h.includes('reorder') || h.includes('min') || h.includes('rate'),
  );
  const reorderIdx = idxOf(['reorderlevel', 'reorder', 'minlevel', 'minstock', 'minimumstock', 'alertlevel']);
  const buyIdx = idxOf(
    ['purchaseprice', 'purchaserate', 'openingrate', 'costprice', 'buyprice', 'cost', 'rate', 'price'],
    (h) => h.includes('sale') || h.includes('sell') || h.includes('mrp') || h.includes('gst') || h.includes('tax'),
  );
  const sellIdx = idxOf(['saleprice', 'sellingprice', 'sellprice', 'salerate', 'mrp', 'retailprice']);
  const gstIdx = idxOf(['gstrate', 'gstpercent', 'gst', 'taxrate', 'tax']);

  if (nameIdx === -1) {
    return {
      rows: [],
      warnings: ['Could not find an "Item Name" or "Particulars" column. Download the sample CSV template for exact format.'],
    };
  }

  const rows: OpeningStockRow[] = [];
  const safeDefaultReorder = Math.max(0, Math.min(1000000, round2(defaultReorderLevel ?? 10)));

  for (let i = headerRowIdx + 1; i < rawLines.length && rows.length < 250; i++) {
    const cols = splitDelimitedRow(rawLines[i], delimiter);
    const name = (cols[nameIdx] || '').trim().slice(0, 120);
    if (!name) continue;
    if (/^(grand\s+total|sub\s*total|total|opening\s+total|closing\s+total)$/i.test(name)) {
      continue;
    }

    const parsedQty = qtyIdx >= 0 ? parseNumberCell(cols[qtyIdx]) : null;
    const parsedReorder = reorderIdx >= 0 ? parseNumberCell(cols[reorderIdx]) : null;
    const parsedBuy = buyIdx >= 0 ? parseNumberCell(cols[buyIdx]) : null;
    const parsedSell = sellIdx >= 0 ? parseNumberCell(cols[sellIdx]) : null;
    const parsedGst = gstIdx >= 0 ? parseNumberCell(cols[gstIdx]) : null;

    rows.push({
      name,
      sku: skuIdx >= 0 ? (cols[skuIdx] || '').trim().toUpperCase().slice(0, 40) : '',
      hsnCode: hsnIdx >= 0 ? (cols[hsnIdx] || '').trim().slice(0, 12) : '',
      category:
        categoryIdx >= 0 && cols[categoryIdx]?.trim()
          ? cols[categoryIdx].trim().slice(0, 60)
          : 'General',
      unit: normalizeUnit(unitIdx >= 0 ? cols[unitIdx] : undefined),
      openingQty: Math.min(10000000, parsedQty ?? 0),
      reorderLevel: Math.min(1000000, parsedReorder ?? safeDefaultReorder),
      purchasePrice: Math.min(100000000, parsedBuy ?? 0),
      salePrice: Math.min(100000000, parsedSell ?? 0),
      gstRate: parsedGst !== null ? normalizeGstRate(parsedGst) : 0,
      hasReorderColumn: reorderIdx >= 0 && parsedReorder !== null,
      hasPurchasePriceColumn: buyIdx >= 0 && parsedBuy !== null,
      hasSalePriceColumn: sellIdx >= 0 && parsedSell !== null,
      hasGstColumn: gstIdx >= 0 && parsedGst !== null,
    });
  }

  if (qtyIdx === -1) {
    warnings.push('No Opening Stock / Qty column detected — opening quantities defaulted to 0. Review before importing.');
  }
  if (rawLines.length - headerRowIdx - 1 > 250) {
    warnings.push('Only the first 250 items were loaded per import.');
  }

  return { rows, warnings };
}

export function downloadSampleOpeningStockCsv(): void {
  const sample = [
    'SKU,Item Name,Category,HSN,Unit,Opening Stock,Reorder Level,Purchase Price,Sale Price,GST Rate',
    'HD-RICE-5KG,Basmati Rice 5kg Pack,Grains & Staples,1006,bag,25,10,420.00,510.00,5',
    'HD-OIL-1L,Refined Sunflower Oil 1L,Edible Oils,1512,ltr,40,12,132.00,158.00,5',
    'HD-DET-1KG,Detergent Powder 1kg,Home Care,3402,pack,18,10,105.00,138.00,18',
    'HD-SOAP-4P,Bathing Soap 4-Pack,Personal Care,3401,pack,30,8,118.00,149.00,18',
  ].join('\n');
  const blob = new Blob([`\uFEFF${sample}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'hamari-dukkan-opening-stock-template.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function extractOpeningStockFromFile(
  file: File,
  defaultReorderLevel = 10,
): Promise<ParsedOpeningStockResult> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (['csv', 'tsv', 'txt'].includes(ext) || file.type === 'text/csv' || file.type === 'text/tab-separated-values') {
    const text = await file.text();
    return parseOpeningStockCsv(text, defaultReorderLevel);
  }

  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in first to scan opening balance reports.');
  }

  const mimeType = resolveDocumentMimeType(file);
  if (!mimeType) {
    throw new Error('Upload a CSV (from Excel/Tally), PDF, or JPG/PNG/WebP photo of your opening stock report.');
  }
  if (file.size === 0) {
    throw new Error('This file appears to be empty.');
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    throw new Error('Please choose a file smaller than 8 MB.');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
  const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const idToken = await user.getIdToken();

  const resp = await fetch(apiUrl('/api/extract-opening-stock'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      mimeType,
      fileName: file.name,
      dataBase64: base64Part,
    }),
  });

  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(
      'PDF/photo stock scanning is unavailable on this host. Please upload a CSV file instead.',
    );
  }

  const json = (await resp.json().catch(() => ({}))) as {
    items?: Array<Partial<OpeningStockRow>>;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(json.error || 'Could not read opening stock report. Try uploading CSV instead.');
  }

  const safeDefaultReorder = Math.max(0, Math.min(1000000, round2(defaultReorderLevel ?? 10)));
  const rows: OpeningStockRow[] = (json.items || [])
    .filter((r) => typeof r.name === 'string' && r.name.trim().length > 0)
    .map((r) => ({
      name: String(r.name).trim().slice(0, 120),
      sku: typeof r.sku === 'string' ? r.sku.trim().toUpperCase().slice(0, 40) : '',
      hsnCode: typeof r.hsnCode === 'string' ? r.hsnCode.trim().slice(0, 12) : '',
      category: typeof r.category === 'string' && r.category.trim() ? r.category.trim().slice(0, 60) : 'General',
      unit: normalizeUnit(r.unit),
      openingQty: Math.max(0, Math.min(10000000, round2(Number(r.openingQty) || 0))),
      reorderLevel:
        Number(r.reorderLevel) > 0
          ? Math.min(1000000, round2(Number(r.reorderLevel)))
          : safeDefaultReorder,
      purchasePrice: Math.max(0, Math.min(100000000, round2(Number(r.purchasePrice) || 0))),
      salePrice: Math.max(0, Math.min(100000000, round2(Number(r.salePrice) || 0))),
      gstRate: normalizeGstRate(Number(r.gstRate) || 0),
      hasReorderColumn: Number(r.reorderLevel) > 0,
      hasPurchasePriceColumn: Number(r.purchasePrice) > 0,
      hasSalePriceColumn: Number(r.salePrice) > 0,
      hasGstColumn: typeof r.gstRate === 'number',
    }));

  return { rows, warnings: [] };
}
