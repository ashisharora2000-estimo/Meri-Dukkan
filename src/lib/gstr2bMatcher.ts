import { auth } from './firebase';
import { Invoice } from '../types/domain';
import { GST_ROUND_OFF_TOLERANCE, round2 } from './format';
import { isReturnNote } from './invoiceMath';
import { MAX_DOCUMENT_BYTES, resolveDocumentMimeType } from './fileMime';
import { apiUrl } from './api';

export interface Gstr2bEntry {
  supplierGstin: string;
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  taxableValue: number;
  totalGst: number;
}

export interface Gstr2bMatchResult {
  matched: { inv: Invoice; entry: Gstr2bEntry; gstDiff: number }[];
  amountMismatch: { inv: Invoice; entry: Gstr2bEntry; gstDiff: number }[];
  missingIn2b: Invoice[];
  missingInBooks: Gstr2bEntry[];
  total2bGst: number;
  total2bCount: number;
}

function splitCsvRow(line: string): string[] {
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

function parseNum(raw?: string): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? Math.max(0, round2(n)) : 0;
}

export function parseGstr2bCsv(csvText: string): { entries: Gstr2bEntry[]; warnings: string[] } {
  const warnings: string[] = [];
  const rawLines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length < 2) {
    return { entries: [], warnings: ['CSV needs a header row and at least one bill row.'] };
  }

  // Locate header row (GST portal CSV exports sometimes have 1-2 title lines)
  let headerRowIdx = 0;
  let headers: string[] = [];
  for (let i = 0; i < Math.min(5, rawLines.length); i++) {
    const cols = splitCsvRow(rawLines[i]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const hasInv = cols.some((c) => c.includes('invoiceno') || c.includes('invoicenumber') || c.includes('billno') || c.includes('invno'));
    const hasGstin = cols.some((c) => c.includes('gstin'));
    if (hasInv || hasGstin) {
      headerRowIdx = i;
      headers = cols;
      break;
    }
  }
  if (headers.length === 0) {
    headers = splitCsvRow(rawLines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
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
  const isGstinHeader = (h: string) => h.includes('gstin');

  const gstinIdx = idxOf(['gstinofsupplier', 'suppliergstin', 'partygstin', 'gstin']);
  const nameIdx = idxOf(
    ['tradelegalname', 'suppliername', 'partyname', 'supplier', 'vendor', 'name'],
    isGstinHeader,
  );
  const invIdx = idxOf(['invoicenumber', 'invoiceno', 'billno', 'invno', 'documentnumber']);
  const dateIdx = idxOf(['invoicedate', 'billdate', 'date']);
  const taxableIdx = idxOf(['taxablevalue', 'taxable']);
  const totalGstIdx = idxOf(['totalgst', 'totaltax', 'gstamount', 'gst'], isGstinHeader);
  const igstIdx = idxOf(['integratedtax', 'igst']);
  const cgstIdx = idxOf(['centraltax', 'cgst']);
  const sgstIdx = idxOf(['stateuttax', 'statetax', 'sgst', 'utgst']);
  const cessIdx = idxOf(['cess']);

  if (invIdx === -1) {
    return {
      entries: [],
      warnings: ['Could not find an "Invoice Number" column in this GSTR-2B CSV.'],
    };
  }

  const entries: Gstr2bEntry[] = [];
  for (let i = headerRowIdx + 1; i < rawLines.length && entries.length < 300; i++) {
    const cols = splitCsvRow(rawLines[i]);
    const invoiceNumber = (cols[invIdx] || '').trim().slice(0, 60);
    if (!invoiceNumber) continue;
    const invNormLower = invoiceNumber.toLowerCase();
    if (
      invNormLower === 'total' ||
      invNormLower === 'grand total' ||
      invNormLower === 'subtotal' ||
      invNormLower.startsWith('total ')
    ) {
      continue;
    }

    const rawGstin = (gstinIdx >= 0 ? cols[gstinIdx] || '' : '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 15);
    const supplierName = (nameIdx >= 0 ? cols[nameIdx] || '' : '').trim().slice(0, 120);
    const invoiceDate = (dateIdx >= 0 ? cols[dateIdx] || '' : '').trim().slice(0, 20);
    const taxableValue = taxableIdx >= 0 ? parseNum(cols[taxableIdx]) : 0;

    let totalGst = 0;
    if (igstIdx >= 0 || cgstIdx >= 0 || sgstIdx >= 0 || cessIdx >= 0) {
      totalGst = round2(
        (igstIdx >= 0 ? parseNum(cols[igstIdx]) : 0) +
          (cgstIdx >= 0 ? parseNum(cols[cgstIdx]) : 0) +
          (sgstIdx >= 0 ? parseNum(cols[sgstIdx]) : 0) +
          (cessIdx >= 0 ? parseNum(cols[cessIdx]) : 0),
      );
    }
    if (totalGst === 0 && totalGstIdx >= 0) {
      totalGst = parseNum(cols[totalGstIdx]);
    }

    entries.push({
      supplierGstin: rawGstin,
      supplierName,
      invoiceNumber,
      invoiceDate,
      taxableValue,
      totalGst,
    });
  }

  return { entries, warnings };
}

export async function extractGstr2bFromFile(file: File): Promise<Gstr2bEntry[]> {
  if (file.name.toLowerCase().endsWith('.csv') || file.type === 'text/csv') {
    const text = await file.text();
    const { entries, warnings } = parseGstr2bCsv(text);
    if (entries.length === 0) {
      throw new Error(warnings[0] || 'No bills found in this GSTR-2B CSV.');
    }
    return entries;
  }

  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first to read GSTR-2B files.');

  const mimeType = resolveDocumentMimeType(file);
  if (!mimeType) {
    throw new Error('Please upload a GSTR-2B CSV, PDF, or photo (JPG/PNG/WebP).');
  }
  if (file.size === 0) {
    throw new Error('This file appears to be empty. Please choose a valid GSTR-2B file.');
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    throw new Error('Please choose a GSTR-2B file smaller than 8 MB.');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });

  const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const idToken = await user.getIdToken();

  const resp = await fetch(apiUrl('/api/extract-gstr2b'), {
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
    if (resp.status === 404 || resp.status === 405 || resp.ok) {
      throw new Error(
        'GSTR-2B PDF/photo auto-read is unavailable on this host because the scanning server is not running here. Please upload a GSTR-2B CSV file or use the full hosted app URL.',
      );
    }
    if (resp.status === 502 || resp.status === 504) {
      throw new Error(
        'GSTR-2B scan timed out or the server is temporarily unavailable. Please try uploading a CSV file instead.',
      );
    }
    throw new Error('Could not read bills from this GSTR-2B file.');
  }

  const json = (await resp.json().catch(() => ({}))) as {
    entries?: Gstr2bEntry[];
    error?: string;
  };
  if (!resp.ok || !json.entries) {
    throw new Error(json.error || 'Could not read bills from this GSTR-2B file.');
  }
  if (json.entries.length === 0) {
    throw new Error('No supplier invoices were detected in this GSTR-2B file.');
  }
  return json.entries;
}

function normInvKey(invNo: string): string {
  return invNo.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function matchGstr2bWithPurchases(
  entries: Gstr2bEntry[],
  periodInvoices: Invoice[],
): Gstr2bMatchResult {
  const purchases = periodInvoices.filter((i) => i.type === 'purchase' && !isReturnNote(i));
  const usedEntryIndexes = new Set<number>();

  const matched: { inv: Invoice; entry: Gstr2bEntry; gstDiff: number }[] = [];
  const amountMismatch: { inv: Invoice; entry: Gstr2bEntry; gstDiff: number }[] = [];
  const missingIn2b: Invoice[] = [];

  for (const inv of purchases) {
    const bookInvKey = normInvKey(inv.invoiceNumber);
    const bookGstin = (inv.partyGstin || '').trim().toUpperCase();

    // Exact match by GSTIN + normalized invoice number first, else normalized invoice number
    let foundIdx = entries.findIndex(
      (e, idx) =>
        !usedEntryIndexes.has(idx) &&
        bookGstin.length === 15 &&
        e.supplierGstin === bookGstin &&
        normInvKey(e.invoiceNumber) === bookInvKey,
    );
    if (foundIdx === -1) {
      foundIdx = entries.findIndex(
        (e, idx) =>
          !usedEntryIndexes.has(idx) && normInvKey(e.invoiceNumber) === bookInvKey,
      );
    }

    if (foundIdx === -1) {
      missingIn2b.push(inv);
      continue;
    }

    usedEntryIndexes.add(foundIdx);
    const entry = entries[foundIdx];
    const gstDiff = round2(entry.totalGst - inv.gstTotal);
    if (Math.abs(gstDiff) <= GST_ROUND_OFF_TOLERANCE) {
      matched.push({ inv, entry, gstDiff });
    } else {
      amountMismatch.push({ inv, entry, gstDiff });
    }
  }

  const missingInBooks = entries.filter((_, idx) => !usedEntryIndexes.has(idx));
  const total2bGst = round2(entries.reduce((s, e) => s + e.totalGst, 0));

  return {
    matched,
    amountMismatch,
    missingIn2b,
    missingInBooks,
    total2bGst,
    total2bCount: entries.length,
  };
}
