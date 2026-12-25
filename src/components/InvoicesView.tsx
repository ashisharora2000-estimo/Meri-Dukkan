import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  FileText,
  Lock,
  Paperclip,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Invoice, InvoiceType, PaymentRecord } from '../types/domain';
import { formatINR, formatPeriodLabel, getRecentPeriods, round2 } from '../lib/format';
import { getDuplicateInvoiceIds } from '../lib/duplicates';
import { docKindLabel, isReturnNote } from '../lib/invoiceMath';
import { getLocalAttachment, StoredAttachment } from '../lib/localAttachmentStore';
import { useLanguage } from '../lib/i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { useToast } from './ToastProvider';

interface InvoicesViewProps {
  invoices: Invoice[];
  payments: PaymentRecord[];
  lockedPeriods?: Set<string>;
  onOpenInvoiceModal: (type: InvoiceType) => void;
  onResumeDraft: (invoice: Invoice) => void;
  onDeleteInvoice: (invoice: Invoice) => Promise<void>;
  onPrintInvoice: (invoice: Invoice, paidAmount: number) => void;
  onCreateReturn: (invoice: Invoice) => void;
}

type FilterMode = 'all' | 'purchase' | 'sale' | 'draft' | 'duplicate';

export const InvoicesView: React.FC<InvoicesViewProps> = ({
  invoices,
  payments,
  lockedPeriods,
  onOpenInvoiceModal,
  onResumeDraft,
  onDeleteInvoice,
  onPrintInvoice,
  onCreateReturn,
}) => {
  const { t, lang } = useLanguage();
  const { showToast } = useToast();

  const [filter, setFilter] = useState<FilterMode>('all');
  const [periodFilter, setPeriodFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [previewInvoice, setPreviewInvoice] = useState<Invoice | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<StoredAttachment | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Invoice | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [visibleCount, setVisibleCount] = useState(100);

  const periods = useMemo(() => getRecentPeriods(12), []);

  const paidByInvoice = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of payments) {
      map.set(p.invoiceId, round2((map.get(p.invoiceId) || 0) + p.amount));
    }
    return map;
  }, [payments]);

  const duplicateIds = useMemo(() => getDuplicateInvoiceIds(invoices), [invoices]);

  const counts = useMemo(
    () => ({
      all: invoices.length,
      purchase: invoices.filter((i) => i.type === 'purchase' && i.status !== 'draft').length,
      sale: invoices.filter((i) => i.type === 'sale' && i.status !== 'draft').length,
      draft: invoices.filter((i) => i.status === 'draft').length,
      duplicate: duplicateIds.size,
    }),
    [invoices, duplicateIds],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (filter === 'draft' && inv.status !== 'draft') return false;
      if (filter === 'duplicate' && !duplicateIds.has(inv.id)) return false;
      if (filter === 'purchase' && (inv.type !== 'purchase' || inv.status === 'draft')) return false;
      if (filter === 'sale' && (inv.type !== 'sale' || inv.status === 'draft')) return false;
      if (periodFilter !== 'all' && inv.taxPeriod !== periodFilter) return false;
      if (!q) return true;
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.partyName.toLowerCase().includes(q) ||
        inv.partyGstin.toLowerCase().includes(q)
      );
    });
  }, [invoices, filter, periodFilter, search, duplicateIds]);

  const openPreview = async (inv: Invoice) => {
    setPreviewInvoice(inv);
    setPreviewAttachment(null);
    if (inv.attachmentName) {
      const stored = await getLocalAttachment(inv.id);
      setPreviewAttachment(stored);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await onDeleteInvoice(pendingDelete);
      showToast(
        pendingDelete.status === 'draft'
          ? lang === 'hi'
            ? 'ड्राफ्ट हटाया गया।'
            : 'Draft deleted.'
          : lang === 'hi'
            ? 'बिल हटाया गया और स्टॉक/भुगतान अपडेट हो गया।'
            : 'Invoice deleted and linked stock/payments reversed.',
        'info',
      );
      if (previewInvoice?.id === pendingDelete.id) setPreviewInvoice(null);
      setPendingDelete(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete invoice.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const visibleInvoices = useMemo(
    () => filtered.slice(0, visibleCount),
    [filtered, visibleCount],
  );
  const remainingCount = Math.max(0, filtered.length - visibleInvoices.length);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold text-ink tracking-tight">
            {t('invoices_title')}
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">{t('invoices_sub')}</p>
        </div>
        <div className="grid grid-cols-2 sm:flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenInvoiceModal('purchase')}
            className="h-11 px-4 rounded-xl bg-surface border border-border-hair text-ink text-xs font-semibold hover:bg-surface-subtle transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <ArrowDownLeft className="w-4 h-4 text-brand" />
            {t('purchase_bill')}
          </button>
          <button
            type="button"
            onClick={() => onOpenInvoiceModal('sale')}
            className="h-11 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <ArrowUpRight className="w-4 h-4" />
            {t('sale_invoice')}
          </button>
        </div>
      </div>

      {/* Duplicate Alert Banner */}
      {counts.duplicate > 0 && (
        <div
          role="alert"
          className="p-3.5 rounded-2xl bg-danger-soft border border-danger/25 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-danger"
        >
          <div className="flex items-start gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {lang === 'hi'
                ? `${counts.duplicate} डुप्लिकेट बिल नंबर पाए गए। किसी भी एक को हटाएँ ताकि डबल गिनती न हो।`
                : `${counts.duplicate} duplicate invoice entries detected. Review and delete the extra one to avoid double counting.`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setFilter('duplicate');
              setVisibleCount(100);
            }}
            className="h-9 px-3 rounded-lg bg-surface border border-danger/30 text-danger font-semibold hover:bg-danger/10 whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            {lang === 'hi' ? 'डुप्लिकेट देखें' : 'Show duplicates'}
          </button>
        </div>
      )}

      {/* Filter Tabs */}
      <div className={`grid ${counts.duplicate > 0 ? 'grid-cols-5' : 'grid-cols-4'} p-1 rounded-xl bg-surface-subtle gap-1`}>
        {(
          [
            ['all', `${t('tab_all')} (${counts.all})`],
            ['purchase', `${t('tab_purchase')} (${counts.purchase})`],
            ['sale', `${t('tab_sale')} (${counts.sale})`],
            ['draft', `${t('tab_drafts')} (${counts.draft})`],
            ...(counts.duplicate > 0
              ? [['duplicate', `${lang === 'hi' ? 'डुप्लिकेट' : 'Dupes'} (${counts.duplicate})`] as [FilterMode, string]]
              : []),
          ] as [FilterMode, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setFilter(key);
              setVisibleCount(100);
            }}
            className={`h-10 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate px-1.5 ${
              filter === key
                ? key === 'duplicate'
                  ? 'bg-danger-soft text-danger shadow-sm'
                  : 'bg-surface text-ink shadow-sm'
                : key === 'duplicate'
                  ? 'text-danger hover:text-danger'
                  : 'text-ink-muted hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Search & Period Select */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setVisibleCount(100);
            }}
            placeholder={t('search_invoices')}
            className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
        </div>
        <select
          value={periodFilter}
          onChange={(e) => {
            setPeriodFilter(e.target.value);
            setVisibleCount(100);
          }}
          className="h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink sm:w-48 focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
        >
          <option value="all">{t('all_periods')}</option>
          {periods.map((p) => (
            <option key={p} value={p}>
              {formatPeriodLabel(p)}
            </option>
          ))}
        </select>
      </div>

      {/* List */}
      <div className="bg-surface border border-border-hair rounded-2xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center space-y-2.5">
            <FileText className="w-8 h-8 text-ink-muted/60 mx-auto" />
            <p className="text-sm font-semibold text-ink">{t('no_matching_invoices')}</p>
            {(filter !== 'all' || periodFilter !== 'all' || search.trim() !== '') && (
              <button
                type="button"
                onClick={() => {
                  setFilter('all');
                  setPeriodFilter('all');
                  setSearch('');
                  setVisibleCount(100);
                }}
                className="text-xs font-semibold text-brand hover:underline"
              >
                {lang === 'hi' ? 'फ़िल्टर हटाएँ' : 'Clear filters'}
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-border-hair">
            {visibleInvoices.map((inv) => {
              const isDraft = inv.status === 'draft';
              const isDup = duplicateIds.has(inv.id);
              const isPeriodLocked = Boolean(lockedPeriods && lockedPeriods.has(inv.taxPeriod));
              return (
                <div
                  key={inv.id}
                  className={`p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                    isDup ? 'bg-danger-soft/35 hover:bg-danger-soft/55' : 'hover:bg-canvas'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => (isDraft && !isPeriodLocked ? onResumeDraft(inv) : openPreview(inv))}
                    className="text-left min-w-0 flex-1"
                  >
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-ink truncate">
                        {inv.partyName || 'Untitled Party'}
                      </p>
                      {inv.attachmentName && (
                        <Paperclip className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                      )}
                      {isPeriodLocked && (
                        <span
                          title={lang === 'hi' ? 'यह महीना फाइल व लॉक है' : 'Filed month — locked for audit'}
                          className="text-[11px] font-semibold text-brand whitespace-nowrap shrink-0 inline-flex items-center gap-0.5"
                        >
                          <Lock className="w-3 h-3" />
                          {lang === 'hi' ? 'लॉक' : 'Locked'}
                        </span>
                      )}
                      {isDup && (
                        <span className="text-[11px] font-semibold text-danger whitespace-nowrap shrink-0 inline-flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" />
                          {lang === 'hi' ? 'डुप्लिकेट' : 'Duplicate'}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-ink-muted mt-0.5 truncate">
                      <span className="font-mono">{inv.invoiceNumber}</span> ·{' '}
                      <span className={isReturnNote(inv) ? 'text-warn font-semibold' : ''}>
                        {docKindLabel(inv, lang)}
                      </span>{' '}
                      · {inv.invoiceDate} ·{' '}
                      <span
                        className={
                          isDraft
                            ? 'text-warn font-semibold'
                            : inv.reconcileStatus === 'matched'
                              ? 'text-brand font-semibold'
                              : inv.reconcileStatus === 'mismatch'
                                ? 'text-danger font-semibold'
                                : 'text-ink-muted font-medium'
                        }
                      >
                        {isDraft
                          ? t('saved_draft')
                          : inv.status === 'reconciled'
                            ? `${t('matched')} (Locked)`
                            : inv.reconcileStatus === 'matched'
                              ? t('matched')
                              : inv.reconcileStatus === 'mismatch'
                                ? t('mismatch')
                                : t('pending')}
                      </span>
                      {!isDraft && inv.type === 'purchase' && inv.gstTotal > 0 && !inv.partyGstin.trim() && (
                        <>
                          {' '}·{' '}
                          <span className="text-warn font-semibold">
                            {lang === 'hi' ? 'GSTIN खाली' : 'No GSTIN'}
                          </span>
                        </>
                      )}
                      {!isDraft && inv.status === 'posted' && (
                        <>
                          {' '}·{' '}
                          <span className={inv.stockApplied ? 'text-brand font-medium' : 'text-warn font-medium'}>
                            {inv.stockApplied
                              ? lang === 'hi'
                                ? 'स्टॉक सिंक'
                                : 'Stock synced'
                              : lang === 'hi'
                                ? 'स्टॉक बाकी'
                                : 'Stock pending'}
                          </span>
                        </>
                      )}
                    </p>
                  </button>

                  <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                    <div className="sm:text-right">
                      <p className={`font-mono tabular-nums text-sm font-semibold ${isReturnNote(inv) ? 'text-warn' : 'text-ink'}`}>
                        {isReturnNote(inv) ? '-' : ''}
                        {formatINR(inv.grandTotal)}
                      </p>
                      <p className="font-mono tabular-nums text-[11px] text-ink-muted">
                        Tax {isReturnNote(inv) ? '-' : ''}
                        {formatINR(inv.gstTotal)}
                      </p>
                    </div>
                    {isDraft ? (
                      <div className="flex items-center gap-2">
                        {!isPeriodLocked && (
                          <>
                            <button
                              type="button"
                              onClick={() => onResumeDraft(inv)}
                              className="h-9 px-3 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover whitespace-nowrap"
                            >
                              {t('resume')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingDelete(inv)}
                              aria-label="Delete draft"
                              className="w-9 h-9 rounded-lg border border-border-hair text-ink-muted hover:text-danger hover:bg-danger-soft flex items-center justify-center"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        {!isReturnNote(inv) && (
                          <button
                            type="button"
                            onClick={() => onCreateReturn(inv)}
                            title={inv.type === 'sale' ? 'Sales Return (Credit Note)' : 'Purchase Return (Debit Note)'}
                            className="h-9 px-2.5 rounded-lg border border-border-hair bg-surface text-ink-muted hover:text-warn hover:border-warn/40 hover:bg-warn-soft transition-colors inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">
                              {lang === 'hi' ? 'वापसी' : 'Return'}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onPrintInvoice(inv, paidByInvoice.get(inv.id) || 0)}
                          title={`${t('print_pdf')} / WhatsApp`}
                          aria-label={`${t('print_pdf')} ${inv.invoiceNumber}`}
                          className="h-9 px-2.5 rounded-lg border border-border-hair bg-surface text-ink hover:bg-brand-soft hover:text-brand hover:border-brand/30 transition-colors inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">{t('print_pdf')}</span>
                        </button>
                        {isDup && inv.status !== 'reconciled' && !isPeriodLocked && (
                          <button
                            type="button"
                            onClick={() => setPendingDelete(inv)}
                            title={lang === 'hi' ? 'डुप्लिकेट बिल हटाएँ' : 'Delete duplicate invoice'}
                            aria-label={`Delete duplicate ${inv.invoiceNumber}`}
                            className="w-9 h-9 rounded-lg border border-danger/30 bg-surface text-danger hover:bg-danger-soft flex items-center justify-center shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {remainingCount > 0 && (
              <div className="p-4 text-center bg-canvas/50">
                <button
                  type="button"
                  onClick={() => setVisibleCount((c) => c + 100)}
                  className="h-10 px-5 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle transition-colors"
                >
                  {lang === 'hi'
                    ? `और ${Math.min(100, remainingCount)} बिल देखें (${remainingCount} बाकी)`
                    : `Show ${Math.min(100, remainingCount)} more (${remainingCount} remaining)`}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Delete Invoice / Draft Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={
          pendingDelete?.status === 'draft'
            ? lang === 'hi'
              ? 'ड्राफ्ट हटाएँ?'
              : 'Delete draft invoice?'
            : lang === 'hi'
              ? 'डुप्लिकेट बिल हटाएँ?'
              : 'Delete duplicate invoice?'
        }
        description={
          pendingDelete
            ? pendingDelete.status === 'draft'
              ? lang === 'hi'
                ? `${pendingDelete.invoiceNumber} स्थायी रूप से हट जाएगा।`
                : `Draft ${pendingDelete.invoiceNumber} will be permanently removed.`
              : lang === 'hi'
                ? `${pendingDelete.invoiceNumber} (${pendingDelete.partyName}, ${formatINR(pendingDelete.grandTotal)}) स्थायी रूप से हट जाएगा। जुड़े हुए स्टॉक/भुगतान भी हट या उलट जाएँगे।`
                : `${pendingDelete.invoiceNumber} (${pendingDelete.partyName}, ${formatINR(pendingDelete.grandTotal)}) will be permanently removed${pendingDelete.stockApplied ? ' and its stock adjustment will be reversed' : ''}.`
            : ''
        }
        confirmLabel={t('delete_btn')}
        cancelLabel={t('cancel')}
        busy={deleting}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />

      {/* Preview Modal */}
      {previewInvoice && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-surface w-full sm:max-w-xl max-h-[90vh] rounded-t-3xl sm:rounded-2xl border border-border-hair flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-border-hair flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg font-bold text-ink">
                  {previewInvoice.invoiceNumber}
                </h3>
                <p className="text-xs text-ink-muted">
                  {previewInvoice.type === 'purchase' ? t('purchase_bill') : t('sale_invoice')} ·{' '}
                  {previewInvoice.invoiceDate}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close invoice details"
                onClick={() => setPreviewInvoice(null)}
                className="w-10 h-10 rounded-xl hover:bg-surface-subtle flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <p className="text-ink-muted">Party</p>
                  <p className="font-semibold text-ink mt-0.5">{previewInvoice.partyName}</p>
                </div>
                <div>
                  <p className="text-ink-muted">GSTIN</p>
                  <p className="font-mono text-ink mt-0.5">
                    {previewInvoice.partyGstin || 'Unregistered'}
                  </p>
                </div>
                <div>
                  <p className="text-ink-muted">{t('taxable_value')}</p>
                  <p className="font-mono tabular-nums font-semibold text-ink mt-0.5">
                    {formatINR(previewInvoice.taxableTotal)}
                  </p>
                </div>
                <div>
                  <p className="text-ink-muted">{t('total_gst')}</p>
                  <p className="font-mono tabular-nums font-semibold text-brand mt-0.5">
                    {formatINR(previewInvoice.gstTotal)}
                  </p>
                </div>
                {previewInvoice.roundOff && Math.abs(previewInvoice.roundOff) >= 0.01 ? (
                  <div>
                    <p className="text-ink-muted">{lang === 'hi' ? 'राउंड ऑफ' : 'Round-Off'}</p>
                    <p className="font-mono tabular-nums font-semibold text-ink mt-0.5">
                      {previewInvoice.roundOff > 0 ? '+' : ''}{formatINR(previewInvoice.roundOff)}
                    </p>
                  </div>
                ) : null}
                <div>
                  <p className="text-ink-muted">{t('grand_total')}</p>
                  <p className="font-mono tabular-nums font-bold text-ink mt-0.5">
                    {formatINR(previewInvoice.grandTotal)}
                  </p>
                </div>
              </div>

              <div className="border-t border-border-hair pt-3 space-y-2">
                <p className="text-xs font-semibold text-ink">{t('line_items')}</p>
                {previewInvoice.lineItems.map((li, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between text-xs py-1.5 border-b border-border-hair/60 last:border-b-0"
                  >
                    <div className="min-w-0 pr-2">
                      <p className="font-medium text-ink truncate">{li.name}</p>
                      <p className="text-ink-muted font-mono">
                        {li.qty} {li.unit} × {formatINR(li.rate)} · GST {li.gstRate}%
                      </p>
                    </div>
                    <p className="font-mono tabular-nums font-semibold text-ink shrink-0">
                      {formatINR(li.lineTotal)}
                    </p>
                  </div>
                ))}
              </div>

              {previewInvoice.attachmentName && (
                <div className="border-t border-border-hair pt-3 space-y-2">
                  <p className="text-xs font-semibold text-ink">
                    {previewInvoice.attachmentName}
                  </p>
                  {previewAttachment?.mime.startsWith('image/') ? (
                    <img
                      src={previewAttachment.dataUrl}
                      alt={previewInvoice.attachmentName}
                      className="max-h-60 rounded-xl border border-border-hair object-contain bg-canvas w-full"
                    />
                  ) : previewAttachment ? (
                    <a
                      href={previewAttachment.dataUrl}
                      download={previewAttachment.name}
                      className="inline-flex h-10 px-4 rounded-xl bg-brand-soft text-brand text-xs font-semibold items-center"
                    >
                      Download PDF
                    </a>
                  ) : (
                    <p className="text-xs text-ink-muted">
                      Original file preview is stored on the device used to upload it.
                    </p>
                  )}
                </div>
              )}

              {previewInvoice.notes && (
                <div className="p-3 rounded-xl bg-canvas text-xs text-ink-muted">
                  {previewInvoice.notes}
                </div>
              )}
            </div>
            <div className="px-5 py-3.5 border-t border-border-hair bg-canvas flex items-center justify-end gap-2 pb-safe">
              <button
                type="button"
                onClick={() => setPreviewInvoice(null)}
                className="h-10 px-4 rounded-xl border border-border-hair bg-surface text-xs font-semibold text-ink hover:bg-surface-subtle"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const inv = previewInvoice;
                  setPreviewInvoice(null);
                  onPrintInvoice(inv, paidByInvoice.get(inv.id) || 0);
                }}
                className="h-10 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover inline-flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4" />
                {t('print_pdf')} / WhatsApp
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
