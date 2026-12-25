import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, MessageCircle, Printer, X } from 'lucide-react';
import { INDIAN_STATES, Invoice, Shop } from '../types/domain';
import { amountInWordsINR, buildWhatsAppUrl, formatINR, round2 } from '../lib/format';
import { isReturnNote } from '../lib/invoiceMath';
import { buildUpiUri, hasValidUpiId } from '../lib/upi';
import { useLanguage } from '../lib/i18n';
import { BrandMark } from './BrandMark';

interface TaxInvoicePrintModalProps {
  shop: Shop;
  invoice: Invoice;
  paidAmount?: number;
  onClose: () => void;
}

interface HsnSummaryRow {
  key: string;
  hsnCode: string;
  gstRate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalTax: number;
}

export const TaxInvoicePrintModal: React.FC<TaxInvoicePrintModalProps> = ({
  shop,
  invoice,
  paidAmount = 0,
  onClose,
}) => {
  const { t, lang } = useLanguage();
  const [waPhone, setWaPhone] = useState('');
  const [copied, setCopied] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');

  const isReturn = isReturnNote(invoice);
  const showUpiQr = invoice.type === 'sale' && !isReturn && hasValidUpiId(shop.upiId);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const placeStateName =
    INDIAN_STATES.find((s) => s.code === invoice.placeOfSupply)?.name || invoice.placeOfSupply;

  const hsnSummary = useMemo<HsnSummaryRow[]>(() => {
    const map = new Map<string, HsnSummaryRow>();
    for (const li of invoice.lineItems) {
      const hsn = li.hsnCode || '—';
      const key = `${hsn}::${li.gstRate}`;
      const existing = map.get(key) || {
        key,
        hsnCode: hsn,
        gstRate: li.gstRate,
        taxable: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        totalTax: 0,
      };
      const igst = invoice.isInterState ? li.taxAmount : 0;
      const cgst = invoice.isInterState ? 0 : round2(li.taxAmount / 2);
      const sgst = invoice.isInterState ? 0 : round2(li.taxAmount - cgst);
      existing.taxable = round2(existing.taxable + li.taxableAmount);
      existing.cgst = round2(existing.cgst + cgst);
      existing.sgst = round2(existing.sgst + sgst);
      existing.igst = round2(existing.igst + igst);
      existing.totalTax = round2(existing.totalTax + li.taxAmount);
      map.set(key, existing);
    }
    return Array.from(map.values());
  }, [invoice]);

  const balanceDue = Math.max(0, round2(invoice.grandTotal - paidAmount));
  const upiPayAmount = balanceDue > 0.01 ? balanceDue : invoice.grandTotal;

  useEffect(() => {
    let active = true;
    if (!showUpiQr || !shop.upiId) {
      setQrDataUrl('');
      return;
    }
    const uri = buildUpiUri({
      upiId: shop.upiId,
      payeeName: shop.shopName,
      amount: upiPayAmount,
      note: invoice.invoiceNumber,
    });
    QRCode.toDataURL(uri, { width: 168, margin: 1 })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [showUpiQr, shop.upiId, shop.shopName, upiPayAmount, invoice.invoiceNumber]);

  const isComposition = shop.gstScheme === 'composition';
  const isUnregistered = shop.gstScheme === 'unregistered';

  const docTitle =
    invoice.docKind === 'credit_note'
      ? 'CREDIT NOTE'
      : invoice.docKind === 'debit_note'
        ? 'DEBIT NOTE'
        : invoice.type === 'sale'
          ? isComposition
            ? 'BILL OF SUPPLY'
            : isUnregistered
              ? 'INVOICE'
              : 'TAX INVOICE'
          : 'PURCHASE BILL';

  const shareText = useMemo(() => {
    const header = `*${docTitle} — ${shop.shopName}*`;
    const lines = [
      header,
      shop.gstin ? `GSTIN: ${shop.gstin}` : null,
      `Invoice No: ${invoice.invoiceNumber}`,
      `Date: ${invoice.invoiceDate}`,
      `${invoice.type === 'sale' ? 'Customer' : 'Supplier'}: ${invoice.partyName}`,
      '',
      ...invoice.lineItems.slice(0, 12).map(
        (li) => `• ${li.name} (${li.qty} ${li.unit}) — ${formatINR(li.lineTotal)}`,
      ),
      invoice.lineItems.length > 12 ? `... +${invoice.lineItems.length - 12} more items` : null,
      '',
      `Taxable: ${formatINR(invoice.taxableTotal)}`,
      invoice.isInterState
        ? `IGST: ${formatINR(invoice.igstTotal)}`
        : `CGST: ${formatINR(invoice.cgstTotal)} | SGST: ${formatINR(invoice.sgstTotal)}`,
      invoice.roundOff && Math.abs(invoice.roundOff) >= 0.01
        ? `Round Off: ${invoice.roundOff > 0 ? '+' : ''}${formatINR(invoice.roundOff)}`
        : null,
      `*Grand Total: ${formatINR(invoice.grandTotal)}*`,
      invoice.originalInvoiceNumber ? `Against Invoice: ${invoice.originalInvoiceNumber}` : null,
      paidAmount > 0 && !isReturn ? `Paid: ${formatINR(paidAmount)} | Balance Due: ${formatINR(balanceDue)}` : null,
      showUpiQr && shop.upiId ? `Pay via UPI: ${shop.upiId} (${formatINR(upiPayAmount)})` : null,
      '',
      'Thank you for your business!',
    ].filter((x): x is string => x !== null);
    return lines.join('\n');
  }, [shop, invoice, paidAmount, balanceDue, docTitle, isReturn, showUpiQr, upiPayAmount]);

  const waUrl = buildWhatsAppUrl(shareText, waPhone);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/55 backdrop-blur-sm flex items-start sm:items-center justify-center p-0 sm:p-4 overflow-y-auto print-invoice-root"
      role="dialog"
      aria-modal="true"
      aria-label="Printable GST Tax Invoice"
    >
      <div className="bg-surface w-full sm:max-w-4xl sm:rounded-2xl border border-border-hair flex flex-col max-h-none sm:max-h-[94vh] overflow-hidden print-invoice-root">
        {/* Top Controls (hidden when printing) */}
        <div className="print-hide px-4 sm:px-5 py-3.5 border-b border-border-hair bg-canvas flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-ink">
              {docTitle} ·{' '}
              <span className="font-mono">{invoice.invoiceNumber}</span>
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close invoice print view"
              className="sm:hidden w-9 h-9 rounded-lg hover:bg-surface-subtle flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="tel"
              inputMode="numeric"
              value={waPhone}
              onChange={(e) => setWaPhone(e.target.value.replace(/[^\d+]/g, '').slice(0, 14))}
              placeholder={lang === 'hi' ? 'WhatsApp नंबर (वैकल्पिक)' : 'WhatsApp # (optional)'}
              className="h-9 px-3 rounded-lg bg-surface border border-border-hair font-mono text-xs text-ink w-40 focus:outline-none focus:ring-2 focus:ring-brand/30"
            />
            <button
              type="button"
              onClick={handleCopy}
              className="h-9 px-3 rounded-lg bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-brand" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="h-9 px-3 rounded-lg bg-[#167A4B] text-white text-xs font-semibold hover:opacity-90 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              WhatsApp
            </a>
            <button
              type="button"
              onClick={() => window.print()}
              className="h-9 px-3.5 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              {t('print_pdf')}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close invoice print view"
              className="hidden sm:flex w-9 h-9 rounded-lg hover:bg-surface-subtle items-center justify-center text-ink-muted hover:text-ink"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Printable A4 Sheet */}
        <div className="p-5 sm:p-8 overflow-y-auto bg-white text-slate-900 space-y-5">
          {/* Seller Header */}
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b-2 border-slate-900 pb-4">
            <div className="flex items-start gap-3">
              <BrandMark size="lg" className="border-slate-300" />
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900 leading-tight">
                  {shop.shopName}
                </h1>
                {shop.address && (
                  <p className="text-xs text-slate-600 mt-1 max-w-sm">{shop.address}</p>
                )}
                <p className="text-xs text-slate-600 mt-0.5">
                  {shop.stateName} ({shop.stateCode})
                  {shop.phone ? ` · Ph: ${shop.phone}` : ''}
                  {shop.email ? ` · ${shop.email}` : ''}
                </p>
                <p className="font-mono text-xs font-semibold text-slate-900 mt-1">
                  GSTIN: {shop.gstin || 'Unregistered / Composition'}
                </p>
              </div>
            </div>
            <div className="sm:text-right">
              <p className="font-display text-lg font-bold tracking-wide text-[#0F5C45]">
                {docTitle}
              </p>
              <p className="text-xs text-slate-500">Original for Recipient</p>
              {invoice.type === 'sale' && !isReturn && isComposition && (
                <p className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5 mt-1 inline-block">
                  Composition taxable person, not eligible to collect tax on supplies
                </p>
              )}
              <div className="mt-2 space-y-0.5 text-xs">
                <p>
                  {isReturn ? 'Note No' : 'Invoice No'}: <span className="font-mono font-semibold text-slate-900">{invoice.invoiceNumber}</span>
                </p>
                {invoice.originalInvoiceNumber && (
                  <p>
                    Against Bill: <span className="font-mono font-semibold text-slate-900">{invoice.originalInvoiceNumber}</span>
                  </p>
                )}
                <p>
                  Date: <span className="font-mono font-semibold text-slate-900">{invoice.invoiceDate}</span>
                </p>
                <p>
                  Place of Supply: <span className="font-semibold text-slate-900">{invoice.placeOfSupply} — {placeStateName}</span>
                </p>
              </div>
            </div>
          </div>

          {/* Party Info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs">
            <div>
              <p className="text-slate-500 font-semibold">
                {invoice.type === 'sale' ? 'Bill To (Customer)' : 'Issued By (Supplier)'}
              </p>
              <p className="text-sm font-bold text-slate-900 mt-0.5">{invoice.partyName}</p>
              <p className="font-mono text-slate-700 mt-0.5">
                GSTIN: {invoice.partyGstin || 'Unregistered'}
              </p>
            </div>
            <div className="sm:text-right">
              <p className="text-slate-500 font-semibold">Tax Regime</p>
              <p className="font-semibold text-slate-900 mt-0.5">
                {invoice.isInterState ? 'Inter-State Supply (IGST)' : 'Intra-State Supply (CGST + SGST)'}
              </p>
              {invoice.gstrRef && (
                <p className="font-mono text-slate-600 mt-0.5">Ref: {invoice.gstrRef}</p>
              )}
            </div>
          </div>

          {/* Line Items Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse border border-slate-300">
              <thead>
                <tr className="bg-slate-100 text-slate-800">
                  <th className="border border-slate-300 px-2 py-2 text-left w-8">#</th>
                  <th className="border border-slate-300 px-2.5 py-2 text-left">Item Description</th>
                  <th className="border border-slate-300 px-2 py-2 text-left">HSN</th>
                  <th className="border border-slate-300 px-2 py-2 text-right">Qty</th>
                  <th className="border border-slate-300 px-2 py-2 text-right">Rate</th>
                  <th className="border border-slate-300 px-2 py-2 text-right">Taxable</th>
                  <th className="border border-slate-300 px-2 py-2 text-right">GST</th>
                  <th className="border border-slate-300 px-2.5 py-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lineItems.map((li, idx) => (
                  <tr key={idx}>
                    <td className="border border-slate-300 px-2 py-2 font-mono">{idx + 1}</td>
                    <td className="border border-slate-300 px-2.5 py-2 font-medium">{li.name}</td>
                    <td className="border border-slate-300 px-2 py-2 font-mono">{li.hsnCode || '—'}</td>
                    <td className="border border-slate-300 px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                      {li.qty} {li.unit}
                    </td>
                    <td className="border border-slate-300 px-2 py-2 text-right font-mono tabular-nums">
                      {li.rate.toFixed(2)}
                    </td>
                    <td className="border border-slate-300 px-2 py-2 text-right font-mono tabular-nums">
                      {li.taxableAmount.toFixed(2)}
                    </td>
                    <td className="border border-slate-300 px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                      {li.gstRate}% ({li.taxAmount.toFixed(2)})
                    </td>
                    <td className="border border-slate-300 px-2.5 py-2 text-right font-mono tabular-nums font-semibold">
                      {li.lineTotal.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals + Amount in Words */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-start">
            <div className="sm:col-span-7 space-y-2.5 text-xs">
              <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                <p className="text-slate-500 font-semibold">Amount Chargeable (in words)</p>
                <p className="font-semibold text-slate-900 mt-0.5">
                  {amountInWordsINR(invoice.grandTotal)}
                </p>
              </div>
              {showUpiQr && qrDataUrl && (
                <div className="flex items-center gap-3 p-2.5 rounded-lg border border-slate-200 bg-white w-fit">
                  <img
                    src={qrDataUrl}
                    alt={`UPI QR code for ${shop.upiId}`}
                    className="w-24 h-24 rounded border border-slate-200 shrink-0"
                  />
                  <div className="space-y-0.5">
                    <p className="font-bold text-slate-900 text-xs">Scan & Pay via UPI</p>
                    <p className="font-mono text-[11px] text-slate-700 break-all">{shop.upiId}</p>
                    <p className="font-mono tabular-nums text-xs font-semibold text-[#0F5C45]">
                      {formatINR(upiPayAmount)}
                    </p>
                  </div>
                </div>
              )}
              {invoice.notes && (
                <p className="text-slate-600">
                  <span className="font-semibold">Notes:</span> {invoice.notes}
                </p>
              )}
            </div>

            <div className="sm:col-span-5 border border-slate-300 rounded-lg overflow-hidden text-xs">
              <div className="flex justify-between px-3 py-1.5 border-b border-slate-200">
                <span className="text-slate-600">Taxable Total</span>
                <span className="font-mono tabular-nums font-medium">{formatINR(invoice.taxableTotal)}</span>
              </div>
              {invoice.isInterState ? (
                <div className="flex justify-between px-3 py-1.5 border-b border-slate-200">
                  <span className="text-slate-600">IGST</span>
                  <span className="font-mono tabular-nums font-medium">{formatINR(invoice.igstTotal)}</span>
                </div>
              ) : (
                <>
                  <div className="flex justify-between px-3 py-1.5 border-b border-slate-200">
                    <span className="text-slate-600">CGST</span>
                    <span className="font-mono tabular-nums font-medium">{formatINR(invoice.cgstTotal)}</span>
                  </div>
                  <div className="flex justify-between px-3 py-1.5 border-b border-slate-200">
                    <span className="text-slate-600">SGST</span>
                    <span className="font-mono tabular-nums font-medium">{formatINR(invoice.sgstTotal)}</span>
                  </div>
                </>
              )}
              {invoice.roundOff && Math.abs(invoice.roundOff) >= 0.01 ? (
                <div className="flex justify-between px-3 py-1.5 border-b border-slate-200">
                  <span className="text-slate-600">Round Off</span>
                  <span className="font-mono tabular-nums font-medium">
                    {invoice.roundOff > 0 ? '+' : ''}{formatINR(invoice.roundOff)}
                  </span>
                </div>
              ) : null}
              <div className="flex justify-between px-3 py-2 bg-slate-100 font-bold text-sm text-slate-900">
                <span>Grand Total</span>
                <span className="font-mono tabular-nums">{formatINR(invoice.grandTotal)}</span>
              </div>
              {paidAmount > 0 && !isReturn && (
                <>
                  <div className="flex justify-between px-3 py-1.5 border-t border-slate-200 text-emerald-700">
                    <span>Paid</span>
                    <span className="font-mono tabular-nums font-semibold">{formatINR(paidAmount)}</span>
                  </div>
                  <div className="flex justify-between px-3 py-1.5 border-t border-slate-200 font-semibold text-slate-900">
                    <span>Balance Due</span>
                    <span className="font-mono tabular-nums">{formatINR(balanceDue)}</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* HSN Tax Summary Table */}
          {hsnSummary.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-bold text-slate-800">HSN / Tax Rate Summary</p>
              <table className="w-full text-[11px] border-collapse border border-slate-300">
                <thead>
                  <tr className="bg-slate-50 text-slate-700">
                    <th className="border border-slate-300 px-2 py-1.5 text-left">HSN</th>
                    <th className="border border-slate-300 px-2 py-1.5 text-right">Taxable Value</th>
                    <th className="border border-slate-300 px-2 py-1.5 text-right">GST %</th>
                    {invoice.isInterState ? (
                      <th className="border border-slate-300 px-2 py-1.5 text-right">IGST</th>
                    ) : (
                      <>
                        <th className="border border-slate-300 px-2 py-1.5 text-right">CGST</th>
                        <th className="border border-slate-300 px-2 py-1.5 text-right">SGST</th>
                      </>
                    )}
                    <th className="border border-slate-300 px-2 py-1.5 text-right">Total Tax</th>
                  </tr>
                </thead>
                <tbody>
                  {hsnSummary.map((row) => (
                    <tr key={row.key}>
                      <td className="border border-slate-300 px-2 py-1.5 font-mono">{row.hsnCode}</td>
                      <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums">
                        {row.taxable.toFixed(2)}
                      </td>
                      <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums">
                        {row.gstRate}%
                      </td>
                      {invoice.isInterState ? (
                        <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums">
                          {row.igst.toFixed(2)}
                        </td>
                      ) : (
                        <>
                          <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums">
                            {row.cgst.toFixed(2)}
                          </td>
                          <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums">
                            {row.sgst.toFixed(2)}
                          </td>
                        </>
                      )}
                      <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums font-semibold">
                        {row.totalTax.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Signatory Footer */}
          <div className="pt-6 border-t border-slate-200 flex items-end justify-between text-xs text-slate-600">
            <p className="max-w-xs">
              {invoice.type === 'sale' && isComposition
                ? 'Composition taxable person, not eligible to collect tax on supplies. This Bill of Supply shows the actual price of the goods described.'
                : 'Declaration: We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.'}
            </p>
            <div className="text-right">
              <p className="font-semibold text-slate-900">For {shop.shopName}</p>
              <p className="mt-8 border-t border-slate-400 pt-1 text-slate-500">Authorised Signatory</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
