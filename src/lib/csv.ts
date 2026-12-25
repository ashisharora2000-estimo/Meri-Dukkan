import { GstRate, InventoryItem, Invoice, InvoiceLineItem, InvoiceType } from '../types/domain';
import { computeLineAmounts, GST_ROUND_OFF_TOLERANCE, normalizeGstRate, round2 } from './format';
import { computePeriodGstPosition, isReturnNote } from './invoiceMath';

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

export interface ParsedCsvInvoice {
  invoiceNumber?: string;
  invoiceDate?: string;
  partyName?: string;
  partyGstin?: string;
  lineItems: InvoiceLineItem[];
  warnings: string[];
}

export function parseInvoiceCsv(csvText: string): ParsedCsvInvoice {
  const warnings: string[] = [];
  const rawLines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length < 2) {
    return { lineItems: [], warnings: ['CSV needs a header row and at least one item row.'] };
  }

  const headers = splitCsvRow(rawLines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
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

  const nameIdx = idxOf(
    ['itemname', 'product', 'description', 'name', 'item'],
    (h) => h.includes('party') || isGstinHeader(h),
  );
  const hsnIdx = idxOf(['hsn', 'sac', 'hsncode']);
  const qtyIdx = idxOf(['qty', 'quantity', 'units']);
  const unitIdx = idxOf(['unit', 'uom']);
  const rateIdx = idxOf(['rate', 'price', 'unitprice', 'cost'], (h) => h.includes('gst') || h.includes('tax'));
  const gstIdx = idxOf(['gstrate', 'gst', 'taxrate', 'tax'], isGstinHeader);
  const invNoIdx = idxOf(['invoiceno', 'invoicenumber', 'billno', 'invno']);
  const dateIdx = idxOf(['invoicedate', 'date', 'billdate']);
  const partyIdx = idxOf(['partyname', 'supplier', 'vendor', 'customer', 'buyer', 'seller'], isGstinHeader);
  const gstinIdx = idxOf(['partygstin', 'gstin', 'suppliertaxid']);

  if (nameIdx === -1 || rateIdx === -1) {
    return {
      lineItems: [],
      warnings: ['Include at least "Item Name" and "Rate" columns in your CSV file.'],
    };
  }

  let invoiceNumber: string | undefined;
  let invoiceDate: string | undefined;
  let partyName: string | undefined;
  let partyGstin: string | undefined;
  const lineItems: InvoiceLineItem[] = [];

  for (let i = 1; i < rawLines.length && lineItems.length < 50; i++) {
    const cols = splitCsvRow(rawLines[i]);
    const name = (cols[nameIdx] || '').slice(0, 120);
    if (!name) continue;

    if (!invoiceNumber && invNoIdx >= 0 && cols[invNoIdx]) invoiceNumber = cols[invNoIdx].slice(0, 60);
    if (!invoiceDate && dateIdx >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(cols[dateIdx] || '')) {
      invoiceDate = cols[dateIdx];
    }
    if (!partyName && partyIdx >= 0 && cols[partyIdx]) partyName = cols[partyIdx].slice(0, 120);
    if (!partyGstin && gstinIdx >= 0 && cols[gstinIdx]) {
      partyGstin = cols[gstinIdx].toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15);
    }

    const qty = Math.max(0.01, parseFloat(cols[qtyIdx] || '1') || 1);
    const rate = Math.max(0, parseFloat((cols[rateIdx] || '0').replace(/[^0-9.]/g, '')) || 0);
    const rawGst = parseFloat((cols[gstIdx] || '18').replace(/[^0-9.]/g, ''));
    const gstRate: GstRate = Number.isFinite(rawGst) ? normalizeGstRate(rawGst) : 18;
    const hsnCode = (hsnIdx >= 0 ? cols[hsnIdx] || '' : '').slice(0, 12);
    const unit = (unitIdx >= 0 && cols[unitIdx] ? cols[unitIdx] : 'pcs').slice(0, 20);
    const { taxableAmount, taxAmount, lineTotal } = computeLineAmounts(qty, rate, gstRate);

    lineItems.push({ name, hsnCode, qty, unit, rate, gstRate, taxableAmount, taxAmount, lineTotal });
  }

  if (rawLines.length - 1 > 50) {
    warnings.push('Only the first 50 line items were imported per invoice.');
  }

  return { invoiceNumber, invoiceDate, partyName, partyGstin, lineItems, warnings };
}

function downloadBlob(content: string, filename: string, mime = 'text/csv;charset=utf-8;') {
  // Prepend UTF-8 BOM so Excel displays ₹ and Hindi characters cleanly.
  const blob = new Blob([`\uFEFF${content}`], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function escapeCsv(val: string | number): string {
  const str = String(val ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function downloadSampleInvoiceCsv(type: InvoiceType): void {
  const header = 'Invoice Number,Invoice Date,Party Name,Party GSTIN,Item Name,HSN Code,Qty,Unit,Rate,GST Rate';
  const rows =
    type === 'purchase'
      ? [
          'PUR-2026-101,2026-12-18,Shree Ganesh Distributors,27ABCDE1234F1Z5,Basmati Rice 5kg,1006,10,bag,420,5',
          'PUR-2026-101,2026-12-18,Shree Ganesh Distributors,27ABCDE1234F1Z5,Sunflower Oil 1L,1512,24,ltr,135,5',
          'PUR-2026-101,2026-12-18,Shree Ganesh Distributors,27ABCDE1234F1Z5,Detergent Pack 1kg,3402,15,pack,110,18',
        ]
      : [
          'INV-2026-501,2026-12-19,Verma Retail Mart,27PQRSX5678K1Z2,Basmati Rice 5kg,1006,4,bag,510,5',
          'INV-2026-501,2026-12-19,Verma Retail Mart,27PQRSX5678K1Z2,Detergent Pack 1kg,3402,6,pack,145,18',
        ];
  downloadBlob([header, ...rows].join('\n'), `hamari-dukkan-sample-${type}.csv`);
}

export function exportReconciliationCsv(period: string, invoices: Invoice[]): void {
  const header = [
    'Type',
    'Status',
    'Invoice Number',
    'Date',
    'Party Name',
    'Party GSTIN',
    'Place of Supply',
    'Taxable Value',
    'CGST',
    'SGST',
    'IGST',
    'Total GST',
    'Round Off',
    'Grand Total',
    'Reconciliation Status',
    'GSTR Reference',
  ].join(',');
  const rows = invoices.map((inv) =>
    [
      inv.type,
      inv.status,
      escapeCsv(inv.invoiceNumber),
      inv.invoiceDate,
      escapeCsv(inv.partyName),
      escapeCsv(inv.partyGstin),
      inv.placeOfSupply,
      inv.taxableTotal.toFixed(2),
      inv.cgstTotal.toFixed(2),
      inv.sgstTotal.toFixed(2),
      inv.igstTotal.toFixed(2),
      inv.gstTotal.toFixed(2),
      (inv.roundOff || 0).toFixed(2),
      inv.grandTotal.toFixed(2),
      inv.reconcileStatus,
      escapeCsv(inv.gstrRef),
    ].join(','),
  );
  downloadBlob([header, ...rows].join('\n'), `hamari-dukkan-gst-${period}.csv`);
}

export function exportCaComparisonCsv(params: {
  shopName: string;
  gstin: string;
  period: string;
  booksInputItc: number;
  booksOutputGst: number;
  booksNetPayable: number;
  caGstr2bItc: number;
  caGstr1Output: number;
  caGstr3bNetPaid: number;
  caName: string;
  caFiledDate: string;
  caArn: string;
  filingStatus: string;
  remarks: string;
  invoices: Invoice[];
}): void {
  const {
    shopName,
    gstin,
    period,
    booksInputItc,
    booksOutputGst,
    booksNetPayable,
    caGstr2bItc,
    caGstr1Output,
    caGstr3bNetPaid,
    caName,
    caFiledDate,
    caArn,
    filingStatus,
    remarks,
    invoices,
  } = params;

  const lines: string[] = [
    `Shop,${escapeCsv(shopName)}`,
    `GSTIN,${escapeCsv(gstin || 'Unregistered')}`,
    `Tax Period,${period}`,
    `Filing Status,${filingStatus}`,
    `CA Name,${escapeCsv(caName)}`,
    `CA Filed Date,${caFiledDate}`,
    `Portal ARN,${escapeCsv(caArn)}`,
    `Remarks,${escapeCsv(remarks)}`,
    '',
    'Comparison Line,My Books (INR),CA Submitted (INR),Difference CA - Books (INR),Status',
    `Purchase ITC (GSTR-2B),${booksInputItc.toFixed(2)},${caGstr2bItc.toFixed(2)},${(caGstr2bItc - booksInputItc).toFixed(2)},${Math.abs(caGstr2bItc - booksInputItc) > GST_ROUND_OFF_TOLERANCE ? 'MISMATCH' : Math.abs(caGstr2bItc - booksInputItc) >= 0.01 ? 'MATCHED (ROUND-OFF)' : 'MATCHED'}`,
    `Sales Output GST (GSTR-1),${booksOutputGst.toFixed(2)},${caGstr1Output.toFixed(2)},${(caGstr1Output - booksOutputGst).toFixed(2)},${Math.abs(caGstr1Output - booksOutputGst) > GST_ROUND_OFF_TOLERANCE ? 'MISMATCH' : Math.abs(caGstr1Output - booksOutputGst) >= 0.01 ? 'MATCHED (ROUND-OFF)' : 'MATCHED'}`,
    `Net GST Payable / Paid (GSTR-3B),${booksNetPayable.toFixed(2)},${caGstr3bNetPaid.toFixed(2)},${(caGstr3bNetPaid - booksNetPayable).toFixed(2)},${Math.abs(caGstr3bNetPaid - booksNetPayable) > GST_ROUND_OFF_TOLERANCE ? 'MISMATCH' : Math.abs(caGstr3bNetPaid - booksNetPayable) >= 0.01 ? 'MATCHED (ROUND-OFF)' : 'MATCHED'}`,
    '',
    'Type,Status,Invoice Number,Date,Party Name,Party GSTIN,Taxable Value,Total GST,Round Off,Grand Total,Match Status,GSTR Ref,Notes',
    ...invoices.map((inv) =>
      [
        inv.type,
        inv.status,
        escapeCsv(inv.invoiceNumber),
        inv.invoiceDate,
        escapeCsv(inv.partyName),
        escapeCsv(inv.partyGstin),
        inv.taxableTotal.toFixed(2),
        inv.gstTotal.toFixed(2),
        (inv.roundOff || 0).toFixed(2),
        inv.grandTotal.toFixed(2),
        inv.reconcileStatus,
        escapeCsv(inv.gstrRef),
        escapeCsv(inv.notes),
      ].join(','),
    ),
  ];

  downloadBlob(lines.join('\n'), `hamari-dukkan-ca-reconcile-${period}.csv`);
}

const UQC_MAP: Record<string, string> = {
  pcs: 'PCS-PIECES',
  kg: 'KGS-KILOGRAMS',
  g: 'GMS-GRAMMES',
  ltr: 'LTR-LITRES',
  ml: 'MLT-MILLILITRES',
  box: 'BOX-BOX',
  pack: 'PAC-PACKS',
  dozen: 'DOZ-DOZENS',
  bag: 'BAG-BAGS',
  mtr: 'MTR-METRES',
};

function toUqc(unit: string): string {
  return UQC_MAP[(unit || 'pcs').trim().toLowerCase()] || 'OTH-OTHERS';
}

function invTaxSign(inv: Invoice): number {
  return inv.docKind === 'credit_note' || inv.docKind === 'debit_note' ? -1 : 1;
}

export function exportGstr1PackCsv(params: {
  shopName: string;
  gstin: string;
  periodLabel: string;
  fileKey: string;
  invoices: Invoice[];
}): void {
  const { shopName, gstin, periodLabel, fileKey, invoices } = params;
  const sales = invoices.filter((i) => i.type === 'sale' && i.status !== 'draft');
  const b2b = sales.filter((i) => !isReturnNote(i) && i.partyGstin.trim().length === 15);
  const b2c = sales.filter((i) => !isReturnNote(i) && i.partyGstin.trim().length !== 15);
  const salesNotes = sales.filter((i) => isReturnNote(i));
  const purchaseNotes = invoices.filter((i) => i.status !== 'draft' && i.type === 'purchase' && isReturnNote(i));

  // Group B2CS by Place of Supply + GST Rate (matches computeInvoiceTotals half-rate rounding)
  const b2csMap = new Map<string, { pos: string; rate: number; taxable: number; cgst: number; sgst: number; igst: number; total: number }>();
  for (const inv of b2c) {
    for (const li of inv.lineItems) {
      const key = `${inv.placeOfSupply}::${li.gstRate}`;
      const row = b2csMap.get(key) || { pos: inv.placeOfSupply, rate: li.gstRate, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
      const igst = inv.isInterState ? round2((li.taxableAmount * li.gstRate) / 100) : 0;
      const half = inv.isInterState ? 0 : round2((li.taxableAmount * (li.gstRate / 2)) / 100);
      row.taxable = round2(row.taxable + li.taxableAmount);
      row.cgst = round2(row.cgst + half);
      row.sgst = round2(row.sgst + half);
      row.igst = round2(row.igst + igst);
      row.total = round2(row.taxable + row.cgst + row.sgst + row.igst);
      b2csMap.set(key, row);
    }
  }

  // Group HSN Summary across posted sales (net of sales credit/debit notes)
  const hsnMap = new Map<string, { hsn: string; uqc: string; rate: number; qty: number; taxable: number; cgst: number; sgst: number; igst: number; total: number }>();
  for (const inv of sales) {
    const sign = invTaxSign(inv);
    for (const li of inv.lineItems) {
      const hsn = (li.hsnCode || '').trim() || 'NA';
      const uqc = toUqc(li.unit);
      const key = `${hsn}::${uqc}::${li.gstRate}`;
      const row = hsnMap.get(key) || { hsn, uqc, rate: li.gstRate, qty: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
      const igst = inv.isInterState ? round2((li.taxableAmount * li.gstRate) / 100) : 0;
      const half = inv.isInterState ? 0 : round2((li.taxableAmount * (li.gstRate / 2)) / 100);
      row.qty = round2(row.qty + sign * li.qty);
      row.taxable = round2(row.taxable + sign * li.taxableAmount);
      row.cgst = round2(row.cgst + sign * half);
      row.sgst = round2(row.sgst + sign * half);
      row.igst = round2(row.igst + sign * igst);
      row.total = round2(row.taxable + row.cgst + row.sgst + row.igst);
      hsnMap.set(key, row);
    }
  }

  const lines: string[] = [
    `GSTR-1 CA Filing Pack,${escapeCsv(shopName)}`,
    `GSTIN,${escapeCsv(gstin || 'Unregistered')}`,
    `Period,${escapeCsv(periodLabel)}`,
    '',
    'SECTION 1: B2B SALES (Registered Buyers with GSTIN)',
    'GSTIN/UIN,Receiver Name,Invoice Number,Invoice Date,Place of Supply,Supply Type,Taxable Value,CGST,SGST,IGST,Round Off,Invoice Value',
    ...(b2b.length
      ? b2b.map((inv) =>
          [
            escapeCsv(inv.partyGstin),
            escapeCsv(inv.partyName),
            escapeCsv(inv.invoiceNumber),
            inv.invoiceDate,
            inv.placeOfSupply,
            inv.isInterState ? 'Inter-State' : 'Intra-State',
            inv.taxableTotal.toFixed(2),
            inv.cgstTotal.toFixed(2),
            inv.sgstTotal.toFixed(2),
            inv.igstTotal.toFixed(2),
            (inv.roundOff || 0).toFixed(2),
            inv.grandTotal.toFixed(2),
          ].join(','),
        )
      : ['No B2B sales in this period']),
    '',
    'SECTION 2: B2CS SALES (Unregistered / Retail Summary by State & GST %)',
    'Place of Supply,GST Rate (%),Taxable Value,CGST,SGST,IGST,Total Value',
    ...(b2csMap.size
      ? Array.from(b2csMap.values())
          .sort((a, b) => a.pos.localeCompare(b.pos) || a.rate - b.rate)
          .map((r) =>
            [
              r.pos,
              r.rate,
              r.taxable.toFixed(2),
              r.cgst.toFixed(2),
              r.sgst.toFixed(2),
              r.igst.toFixed(2),
              r.total.toFixed(2),
            ].join(','),
          )
      : ['No B2CS sales in this period']),
    '',
    'SECTION 3: GSTR-1 CREDIT & DEBIT NOTES (Sales Returns Only — CDNR)',
    'Note Type,Note Number,Note Date,Original Invoice No,Party Name,Party GSTIN,Place of Supply,Taxable Value,CGST,SGST,IGST,Round Off,Note Value',
    ...(salesNotes.length
      ? salesNotes.map((inv) =>
          [
            inv.docKind === 'credit_note' ? 'Credit Note (Sale Return)' : 'Debit Note (Sale Adj)',
            escapeCsv(inv.invoiceNumber),
            inv.invoiceDate,
            escapeCsv(inv.originalInvoiceNumber || ''),
            escapeCsv(inv.partyName),
            escapeCsv(inv.partyGstin || 'Unregistered'),
            inv.placeOfSupply,
            inv.taxableTotal.toFixed(2),
            inv.cgstTotal.toFixed(2),
            inv.sgstTotal.toFixed(2),
            inv.igstTotal.toFixed(2),
            (inv.roundOff || 0).toFixed(2),
            inv.grandTotal.toFixed(2),
          ].join(','),
        )
      : ['No Sales Credit/Debit notes in this period']),
    ...(purchaseNotes.length
      ? [
          '',
          'REFERENCE ONLY: PURCHASE RETURN DEBIT NOTES (For GSTR-3B ITC Reversal — NOT Reported in GSTR-1)',
          'Note Type,Note Number,Note Date,Original Invoice No,Supplier Name,Supplier GSTIN,Place of Supply,Taxable Value,CGST,SGST,IGST,Round Off,Note Value',
          ...purchaseNotes.map((inv) =>
            [
              'Debit Note (Purchase Return)',
              escapeCsv(inv.invoiceNumber),
              inv.invoiceDate,
              escapeCsv(inv.originalInvoiceNumber || ''),
              escapeCsv(inv.partyName),
              escapeCsv(inv.partyGstin || 'Unregistered'),
              inv.placeOfSupply,
              inv.taxableTotal.toFixed(2),
              inv.cgstTotal.toFixed(2),
              inv.sgstTotal.toFixed(2),
              inv.igstTotal.toFixed(2),
              (inv.roundOff || 0).toFixed(2),
              inv.grandTotal.toFixed(2),
            ].join(','),
          ),
        ]
      : []),
    '',
    'SECTION 4: HSN SUMMARY (Sales Net of Credit Notes)',
    'HSN Code,UQC,Total Qty,GST Rate (%),Taxable Value,CGST,SGST,IGST,Total Value',
    ...(hsnMap.size
      ? Array.from(hsnMap.values())
          .sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate)
          .map((r) =>
            [
              escapeCsv(r.hsn),
              r.uqc,
              r.qty.toFixed(2),
              r.rate,
              r.taxable.toFixed(2),
              r.cgst.toFixed(2),
              r.sgst.toFixed(2),
              r.igst.toFixed(2),
              r.total.toFixed(2),
            ].join(','),
          )
      : ['No HSN lines in this period']),
  ];

  downloadBlob(lines.join('\n'), `hamari-dukkan-gstr1-hsn-${fileKey}.csv`);
}

export function exportGstr3bSummaryCsv(params: {
  shopName: string;
  gstin: string;
  periodLabel: string;
  fileKey: string;
  filingFrequency: string;
  invoices: Invoice[];
  caArn?: string;
  caName?: string;
}): void {
  const { shopName, gstin, periodLabel, fileKey, filingFrequency, invoices, caArn, caName } = params;
  const posted = invoices.filter((i) => i.status !== 'draft');
  const sales = posted.filter((i) => i.type === 'sale');
  const purchases = posted.filter((i) => i.type === 'purchase');
  const rcmPurchases = purchases.filter((i) => Boolean(i.isRcm));
  const eligibleOtherPurchases = purchases.filter((i) => !i.isRcm && i.itcEligible !== false);
  const ineligiblePurchases = purchases.filter((i) => !i.isRcm && i.itcEligible === false);

  const sumBy = (list: Invoice[], fn: (i: Invoice) => number) =>
    round2(list.reduce((s, i) => s + invTaxSign(i) * fn(i), 0));

  const gstPos = computePeriodGstPosition(posted);

  const outTaxable = sumBy(sales, (i) => i.taxableTotal);
  const outIgst = sumBy(sales, (i) => i.igstTotal);
  const outCgst = sumBy(sales, (i) => i.cgstTotal);
  const outSgst = sumBy(sales, (i) => i.sgstTotal);
  const outTotal = gstPos.outputGst;

  const rcmTaxable = sumBy(rcmPurchases, (i) => i.taxableTotal);
  const rcmIgst = sumBy(rcmPurchases, (i) => i.igstTotal);
  const rcmCgst = sumBy(rcmPurchases, (i) => i.cgstTotal);
  const rcmSgst = sumBy(rcmPurchases, (i) => i.sgstTotal);
  const rcmTotal = gstPos.rcmGst;

  const inTaxable = sumBy(eligibleOtherPurchases, (i) => i.taxableTotal);
  const inIgst = sumBy(eligibleOtherPurchases, (i) => i.igstTotal);
  const inCgst = sumBy(eligibleOtherPurchases, (i) => i.cgstTotal);
  const inSgst = sumBy(eligibleOtherPurchases, (i) => i.sgstTotal);
  const inTotal = gstPos.regularInputItc;

  const blkTaxable = sumBy(ineligiblePurchases, (i) => i.taxableTotal);
  const blkIgst = sumBy(ineligiblePurchases, (i) => i.igstTotal);
  const blkCgst = sumBy(ineligiblePurchases, (i) => i.cgstTotal);
  const blkSgst = sumBy(ineligiblePurchases, (i) => i.sgstTotal);
  const blkTotal = gstPos.blockedItc;

  // Exact GST law position: RCM is paid in cash in 3.1(d) AND credited as ITC in 4(A)(3).
  const totalEligibleItc = gstPos.inputGst;
  const netAfterAllItc = gstPos.netGst;
  const totalCashEst = gstPos.estimatedCashPayable;

  const lines: string[] = [
    `GSTR-3B Summary Pack,${escapeCsv(shopName)}`,
    `GSTIN,${escapeCsv(gstin || 'Unregistered')}`,
    `Period,${escapeCsv(periodLabel)}`,
    `Filing Frequency,${filingFrequency === 'qrmp' ? 'Quarterly (QRMP)' : 'Monthly'}`,
    caName ? `CA Name,${escapeCsv(caName)}` : 'CA Name,',
    caArn ? `Portal ARN,${escapeCsv(caArn)}` : 'Portal ARN,',
    '',
    'TABLE 3.1: OUTWARD & RCM TAXABLE SUPPLIES (Net of Credit/Debit Notes)',
    'Particulars,Taxable Value,IGST,CGST,SGST,Total Tax',
    `3.1(a) Outward Taxable Supplies,${outTaxable.toFixed(2)},${outIgst.toFixed(2)},${outCgst.toFixed(2)},${outSgst.toFixed(2)},${outTotal.toFixed(2)}`,
    `3.1(d) Inward Supplies Liable to Reverse Charge (RCM),${rcmTaxable.toFixed(2)},${rcmIgst.toFixed(2)},${rcmCgst.toFixed(2)},${rcmSgst.toFixed(2)},${rcmTotal.toFixed(2)}`,
    '',
    'TABLE 4: INPUT TAX CREDIT AVAILABLE & BLOCKED (Net of Debit Notes)',
    'Particulars,Taxable Value,IGST,CGST,SGST,Total ITC',
    `4(A)(3) Inward Supplies Liable to Reverse Charge (RCM ITC),${rcmTaxable.toFixed(2)},${rcmIgst.toFixed(2)},${rcmCgst.toFixed(2)},${rcmSgst.toFixed(2)},${rcmTotal.toFixed(2)}`,
    `4(A)(5) All Other Eligible ITC (Purchase Bills),${inTaxable.toFixed(2)},${inIgst.toFixed(2)},${inCgst.toFixed(2)},${inSgst.toFixed(2)},${inTotal.toFixed(2)}`,
    `Total Claimable ITC (4(A)(3) + 4(A)(5)),,,,,${totalEligibleItc.toFixed(2)}`,
    `4(D)(1) Ineligible / Blocked ITC (Sec 17(5)),${blkTaxable.toFixed(2)},${blkIgst.toFixed(2)},${blkCgst.toFixed(2)},${blkSgst.toFixed(2)},${blkTotal.toFixed(2)}`,
    '',
    'ESTIMATED TAX POSITION (Verify Rule 88A set-off & opening credit ledger on GST portal)',
    `Output Tax - Total Eligible ITC,${netAfterAllItc.toFixed(2)},${netAfterAllItc > 0 ? 'Regular Cash Payable' : 'Credit Carry-Forward'}`,
    `Estimated Cash Payable incl. RCM,${totalCashEst.toFixed(2)},${rcmTotal > 0 ? 'RCM paid in cash; 4(A)(3) ITC already applied against outward tax' : 'No RCM liability'}`,
  ];

  downloadBlob(lines.join('\n'), `hamari-dukkan-gstr3b-${fileKey}.csv`);
}

export function exportTallyRegisterCsv(periodLabel: string, fileKey: string, invoices: Invoice[]): void {
  const posted = invoices.filter((i) => i.status !== 'draft');
  const header = [
    'Voucher Date',
    'Voucher Type',
    'Voucher Number',
    'Original Ref No',
    'Party Name',
    'Party GSTIN',
    'Place of Supply',
    'Supply Nature',
    'Taxable Value',
    'CGST',
    'SGST',
    'IGST',
    'Round Off',
    'Grand Total',
    'ITC Eligible',
    'Reverse Charge (RCM)',
    'Reconcile Status',
    'GSTR Ref',
    'Notes',
  ].join(',');

  const rows = posted
    .sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate))
    .map((inv) => {
      const voucherType =
        inv.docKind === 'credit_note'
          ? 'Credit Note'
          : inv.docKind === 'debit_note'
            ? 'Debit Note'
            : inv.type === 'sale'
              ? 'Sales'
              : 'Purchase';
      return [
        inv.invoiceDate,
        voucherType,
        escapeCsv(inv.invoiceNumber),
        escapeCsv(inv.originalInvoiceNumber || ''),
        escapeCsv(inv.partyName),
        escapeCsv(inv.partyGstin || 'Unregistered'),
        inv.placeOfSupply,
        inv.isInterState ? 'Inter-State' : 'Intra-State',
        inv.taxableTotal.toFixed(2),
        inv.cgstTotal.toFixed(2),
        inv.sgstTotal.toFixed(2),
        inv.igstTotal.toFixed(2),
        (inv.roundOff || 0).toFixed(2),
        inv.grandTotal.toFixed(2),
        inv.type === 'purchase' ? (inv.itcEligible === false ? 'NO (Blocked 17(5))' : 'YES') : 'N/A',
        inv.type === 'purchase' && inv.isRcm ? 'YES' : 'NO',
        inv.reconcileStatus,
        escapeCsv(inv.gstrRef),
        escapeCsv(inv.notes),
      ].join(',');
    });

  const lines = [`Accounting Voucher Register (${periodLabel})`, header, ...rows];
  downloadBlob(lines.join('\n'), `hamari-dukkan-tally-register-${fileKey}.csv`);
}

export function exportFullShopBackupJson(payload: {
  shopName: string;
  vendorId: string;
  data: Record<string, unknown>;
}): void {
  const safeId = (payload.vendorId || 'shop').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  const stamp = new Date().toISOString().slice(0, 10);
  const json = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      retentionNote: 'Keep GST books & vouchers safe for at least 72 months (6 years) per Section 36 CGST Act.',
      ...payload.data,
    },
    null,
    2,
  );
  const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `hamari-dukkan-backup-${safeId}-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export interface SupplierMasterRow {
  supplierName: string;
  gstin: string;
  billCount: number;
  lastBillDate: string;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  gstTotal: number;
  grandTotal: number;
  paidAmount: number;
  dueAmount: number;
}

export function exportSupplierMasterCsv(rowsData: SupplierMasterRow[]): void {
  const header = [
    'Supplier Name',
    'Supplier GSTIN',
    'Bill Count',
    'Last Bill Date',
    'Taxable Value (INR)',
    'CGST Paid (INR)',
    'SGST Paid (INR)',
    'IGST Paid (INR)',
    'Total GST Paid (INR)',
    'Total Purchased (INR)',
    'Paid So Far (INR)',
    'Due Amount (INR)',
  ].join(',');
  const rows = rowsData.map((r) =>
    [
      escapeCsv(r.supplierName),
      escapeCsv(r.gstin || 'Unregistered'),
      r.billCount,
      r.lastBillDate,
      r.taxableTotal.toFixed(2),
      r.cgstTotal.toFixed(2),
      r.sgstTotal.toFixed(2),
      r.igstTotal.toFixed(2),
      r.gstTotal.toFixed(2),
      r.grandTotal.toFixed(2),
      r.paidAmount.toFixed(2),
      r.dueAmount.toFixed(2),
    ].join(','),
  );
  downloadBlob([header, ...rows].join('\n'), `hamari-dukkan-supplier-master.csv`);
}

export function exportStockCsv(items: InventoryItem[]): void {
  const header = 'SKU,Name,Category,HSN,Current Stock,Reorder Level,Unit,Purchase Price,Sale Price,GST Rate,Alert';
  const rows = items.map((item) =>
    [
      escapeCsv(item.sku),
      escapeCsv(item.name),
      escapeCsv(item.category),
      escapeCsv(item.hsnCode),
      item.currentStock,
      item.reorderLevel,
      escapeCsv(item.unit),
      item.purchasePrice.toFixed(2),
      item.salePrice.toFixed(2),
      item.gstRate,
      item.currentStock <= item.reorderLevel ? 'REORDER NEEDED' : 'OK',
    ].join(','),
  );
  downloadBlob([header, ...rows].join('\n'), `hamari-dukkan-stock-report.csv`);
}
