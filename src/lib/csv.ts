import { GstRate, InventoryItem, Invoice, InvoiceLineItem, InvoiceType } from '../types/domain';
import { computeLineAmounts, normalizeGstRate } from './format';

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
  const blob = new Blob([content], { type: mime });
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
    `Purchase ITC (GSTR-2B),${booksInputItc.toFixed(2)},${caGstr2bItc.toFixed(2)},${(caGstr2bItc - booksInputItc).toFixed(2)},${Math.abs(caGstr2bItc - booksInputItc) < 1 ? 'MATCHED' : 'MISMATCH'}`,
    `Sales Output GST (GSTR-1),${booksOutputGst.toFixed(2)},${caGstr1Output.toFixed(2)},${(caGstr1Output - booksOutputGst).toFixed(2)},${Math.abs(caGstr1Output - booksOutputGst) < 1 ? 'MATCHED' : 'MISMATCH'}`,
    `Net GST Payable / Paid (GSTR-3B),${booksNetPayable.toFixed(2)},${caGstr3bNetPaid.toFixed(2)},${(caGstr3bNetPaid - booksNetPayable).toFixed(2)},${Math.abs(caGstr3bNetPaid - booksNetPayable) < 1 ? 'MATCHED' : 'MISMATCH'}`,
    '',
    'Type,Status,Invoice Number,Date,Party Name,Party GSTIN,Taxable Value,Total GST,Grand Total,Match Status,GSTR Ref,Notes',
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
        inv.grandTotal.toFixed(2),
        inv.reconcileStatus,
        escapeCsv(inv.gstrRef),
        escapeCsv(inv.notes),
      ].join(','),
    ),
  ];

  downloadBlob(lines.join('\n'), `hamari-dukkan-ca-reconcile-${period}.csv`);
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
