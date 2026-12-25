import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CalendarClock,
  ChevronRight,
  Download,
  FileClock,
  FileSpreadsheet,
  IndianRupee,
  KeyRound,
  MessageCircle,
  Package,
} from 'lucide-react';
import {
  AppTab,
  InventoryItem,
  Invoice,
  InvoiceType,
  PaymentRecord,
  ReconciliationPeriod,
  Shop,
} from '../types/domain';
import { exportReconciliationCsv } from '../lib/csv';
import {
  currentPeriod,
  daysSinceDate,
  formatINR,
  formatINRCompact,
  formatPeriodLabel,
  getGstFilingSchedule,
  round2,
  todayISO,
} from '../lib/format';
import { computePeriodGstPosition, docKindLabel, docSign, isReturnNote } from '../lib/invoiceMath';
import {
  buildItemHistoryMap,
  computeItemInsight,
  findMatchingInventoryItem,
} from '../lib/stockSync';
import { useLanguage } from '../lib/i18n';
import { useToast } from './ToastProvider';

interface DashboardViewProps {
  shop: Shop;
  items: InventoryItem[];
  invoices: Invoice[];
  payments: PaymentRecord[];
  reconciliations: ReconciliationPeriod[];
  onNavigate: (tab: AppTab) => void;
  onOpenInvoiceModal: (type: InvoiceType) => void;
  onResumeDraft: (invoice: Invoice) => void;
  onOpenReorderModal: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  shop,
  items,
  invoices,
  payments,
  reconciliations,
  onNavigate,
  onOpenInvoiceModal,
  onResumeDraft,
  onOpenReorderModal,
}) => {
  const { t, lang } = useLanguage();
  const { showToast } = useToast();
  const period = currentPeriod();
  const filingSchedule = useMemo(
    () => getGstFilingSchedule(new Date(), shop.filingFrequency || 'monthly'),
    [shop.filingFrequency],
  );

  const stats = useMemo(() => {
    const periodPosted = invoices.filter((i) => i.taxPeriod === period && i.status !== 'draft');
    const drafts = invoices.filter((i) => i.status === 'draft');
    const returnPeriodDrafts = drafts.filter((i) => i.taxPeriod === filingSchedule.returnPeriod);
    const returnPeriodPosted = invoices.filter(
      (i) => i.taxPeriod === filingSchedule.returnPeriod && i.status !== 'draft',
    );
    const sales = periodPosted.filter((i) => i.type === 'sale');
    const purchases = periodPosted.filter((i) => i.type === 'purchase');
    const gstPos = computePeriodGstPosition(periodPosted);
    const salesTurnover = round2(sales.reduce((s, i) => s + docSign(i) * i.grandTotal, 0));
    const outputGst = gstPos.outputGst;
    const inputGst = gstPos.inputGst;
    const matchedCount = periodPosted.filter((i) => i.reconcileStatus === 'matched').length;
    const matchPct = periodPosted.length ? Math.round((matchedCount / periodPosted.length) * 100) : 0;
    const lowStock = items.filter((it) => it.currentStock <= it.reorderLevel);
    const historyMap = buildItemHistoryMap(items, invoices);
    const totalStockValue = round2(
      items.reduce((s, it) => s + computeItemInsight(it, historyMap.get(it.id)).stockValue, 0),
    );
    const paidMap = new Map<string, number>();
    for (const p of payments) {
      paidMap.set(p.invoiceId, round2((paidMap.get(p.invoiceId) || 0) + p.amount));
    }
    let toCollect = 0;
    let toPay = 0;
    let overdue60Count = 0;
    let itc180RiskCount = 0;
    let itc180RiskAmount = 0;
    for (const inv of invoices) {
      if (inv.status === 'draft') continue;
      if (isReturnNote(inv)) {
        if (inv.type === 'sale') toCollect = round2(toCollect - inv.grandTotal);
        else toPay = round2(toPay - inv.grandTotal);
        continue;
      }
      const due = Math.max(0, round2(inv.grandTotal - (paidMap.get(inv.id) || 0)));
      if (due > 0.01) {
        const age = daysSinceDate(inv.invoiceDate);
        if (inv.type === 'sale' && age > 60) overdue60Count += 1;
        if (inv.type === 'purchase' && inv.gstTotal > 0 && inv.itcEligible !== false && age >= 150) {
          itc180RiskCount += 1;
          itc180RiskAmount = round2(itc180RiskAmount + inv.gstTotal);
        }
      }
      if (inv.type === 'sale') toCollect = round2(toCollect + due);
      else toPay = round2(toPay + due);
    }
    toCollect = Math.max(0, toCollect);
    toPay = Math.max(0, toPay);

    // Daily Galla & Est. Profit Snapshot for today
    const today = todayISO();
    const todayPosted = invoices.filter((i) => i.status !== 'draft' && i.invoiceDate === today);
    const todaySales = round2(
      todayPosted
        .filter((i) => i.type === 'sale')
        .reduce((s, i) => s + docSign(i) * i.grandTotal, 0),
    );
    const todayPurchases = round2(
      todayPosted
        .filter((i) => i.type === 'purchase')
        .reduce((s, i) => s + docSign(i) * i.grandTotal, 0),
    );
    let todayProfit = 0;
    let hasCostData = false;
    for (const inv of todayPosted) {
      if (inv.type !== 'sale') continue;
      const sign = docSign(inv);
      for (const li of inv.lineItems) {
        const stockItem = findMatchingInventoryItem(li, items);
        if (!stockItem) continue;
        const unitCost =
          stockItem.purchasePrice > 0
            ? stockItem.purchasePrice
            : historyMap.get(stockItem.id)?.lastPurchaseRate || 0;
        if (unitCost > 0) {
          hasCostData = true;
          const netUnitSell =
            li.qty > 0 && li.taxableAmount > 0 ? li.taxableAmount / li.qty : li.rate;
          todayProfit = round2(todayProfit + sign * (netUnitSell - unitCost) * li.qty);
        }
      }
    }
    const todayPayments = payments.filter((p) => p.paymentDate === today);
    const collectedToday = round2(
      todayPayments.filter((p) => p.type === 'received').reduce((s, p) => s + p.amount, 0),
    );
    const collectedCash = round2(
      todayPayments
        .filter((p) => p.type === 'received' && p.method === 'cash')
        .reduce((s, p) => s + p.amount, 0),
    );
    const collectedUpi = round2(
      todayPayments
        .filter((p) => p.type === 'received' && p.method === 'upi')
        .reduce((s, p) => s + p.amount, 0),
    );

    return {
      periodPosted,
      drafts,
      returnPeriodDrafts,
      returnPeriodPosted,
      salesTurnover,
      outputGst,
      inputGst,
      netGst: gstPos.netGst,
      rcmGst: gstPos.rcmGst,
      estimatedCashPayable: gstPos.estimatedCashPayable,
      matchedCount,
      matchPct,
      lowStock,
      totalStockValue,
      toCollect,
      toPay,
      overdue60Count,
      itc180RiskCount,
      itc180RiskAmount,
      todaySales,
      todayPurchases,
      todayProfit,
      hasCostData,
      collectedToday,
      collectedCash,
      collectedUpi,
    };
  }, [invoices, items, payments, period, filingSchedule.returnPeriod]);

  const returnSnap = useMemo(
    () => reconciliations.find((r) => r.period === filingSchedule.returnPeriod) || null,
    [reconciliations, filingSchedule.returnPeriod],
  );

  const maxTax = Math.max(stats.outputGst, stats.inputGst, 1);
  const dueDateLabel = filingSchedule.nextDueDate.toLocaleDateString(
    lang === 'hi' ? 'hi-IN' : 'en-IN',
    { day: 'numeric', month: 'short' },
  );

  const exportTargetInvoices =
    stats.returnPeriodPosted.length > 0 ? stats.returnPeriodPosted : stats.periodPosted;
  const exportTargetPeriod =
    stats.returnPeriodPosted.length > 0 ? filingSchedule.returnPeriod : period;

  const handleCaExport = () => {
    if (exportTargetInvoices.length === 0) {
      showToast(
        lang === 'hi'
          ? 'एक्सपोर्ट के लिए कम से कम एक पोस्ट किया हुआ बिल चाहिए।'
          : 'Post at least one invoice before exporting for your CA.',
        'info',
      );
      return;
    }
    exportReconciliationCsv(exportTargetPeriod, exportTargetInvoices);
    showToast(
      lang === 'hi'
        ? `${formatPeriodLabel(exportTargetPeriod)} की CA रिपोर्ट डाउनलोड हो गई।`
        : `Exported ${formatPeriodLabel(exportTargetPeriod)} GST sheet for your CA.`,
      'success',
    );
  };

  const daysText =
    filingSchedule.nextDaysLeft === 0
      ? t('due_today')
      : filingSchedule.nextDaysLeft > 0
        ? `${t('due_in_days')} ${filingSchedule.nextDaysLeft} ${t('days_unit')}`
        : `${t('overdue_by')} ${Math.abs(filingSchedule.nextDaysLeft)} ${t('days_unit')}`;

  return (
    <div className="space-y-6">
      {/* Default MPIN Reminder */}
      {shop.isDefaultMpin && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-warn-soft border border-warn/20">
          <div className="flex items-start gap-3">
            <KeyRound className="w-5 h-5 text-warn mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-ink">{t('default_mpin_banner')}</p>
              <p className="text-xs text-ink-muted mt-0.5">{t('default_mpin_banner_sub')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('profile')}
            className="h-10 px-4 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle transition-colors whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            {t('change_mpin')}
          </button>
        </div>
      )}

      {/* Stock Reorder Alarm Banner */}
      {stats.lowStock.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-danger-soft border border-danger/20">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-danger mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-danger">
                {t('reorder_alarm_prefix')} · {stats.lowStock.length}{' '}
                {stats.lowStock.length === 1 ? 'item' : 'items'}
              </p>
              <p className="text-xs text-ink-muted mt-0.5">
                {stats.lowStock
                  .slice(0, 3)
                  .map((i) => `${i.name} (${i.currentStock} ${i.unit})`)
                  .join(' · ')}
                {stats.lowStock.length > 3 ? ` · +${stats.lowStock.length - 3} more` : ''}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-center">
            <button
              type="button"
              onClick={onOpenReorderModal}
              className="h-10 px-3.5 rounded-xl bg-[#167A4B] text-white text-xs font-semibold hover:opacity-90 transition-opacity inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              {t('whatsapp_reorder')}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('stock')}
              className="h-10 px-3.5 rounded-xl bg-danger text-white text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap"
            >
              {t('review_low_stock')}
            </button>
          </div>
        </div>
      )}

      {/* Greeting & Primary Upload Actions */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs text-ink-muted">
            {shop.vendorId} · {formatPeriodLabel(period)}
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink tracking-tight mt-0.5">
            {shop.shopName}
          </h1>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5">
          <button
            type="button"
            onClick={() => onOpenInvoiceModal('purchase')}
            className="h-11 px-4 rounded-xl bg-surface border border-border-hair text-ink text-sm font-semibold hover:bg-surface-subtle transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <ArrowDownLeft className="w-4 h-4 text-brand" />
            {t('purchase_bill')}
          </button>
          <button
            type="button"
            onClick={() => onOpenInvoiceModal('sale')}
            className="h-11 px-4 rounded-xl bg-brand text-white text-sm font-semibold hover:bg-brand-hover transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <ArrowUpRight className="w-4 h-4" />
            {t('sale_invoice')}
          </button>
        </div>
      </div>

      {/* Simple Monthly GST Due Reminder & One-Tap CA Export */}
      <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-brand-soft text-brand flex items-center justify-center shrink-0">
            <CalendarClock className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-ink-muted">
              {t('gst_due_title')} · {filingSchedule.periodLabel || formatPeriodLabel(filingSchedule.returnPeriod)}
              {filingSchedule.frequency === 'qrmp' ? ' (QRMP)' : ''}
            </p>
            <p className="font-display text-base sm:text-lg font-bold text-ink mt-0.5">
              {filingSchedule.nextForm} · {dueDateLabel}{' '}
              <span
                className={`text-sm font-semibold ${
                  filingSchedule.nextDaysLeft <= 3 ? 'text-danger' : 'text-brand'
                }`}
              >
                ({daysText})
              </span>
            </p>
            <p className="text-xs text-ink-muted mt-0.5">
              {stats.drafts.length > 0
                ? `${stats.drafts.length} ${t('unposted_drafts_label')}`
                : t('no_unposted_drafts')}{' '}
              · {exportTargetInvoices.length} posted ({formatPeriodLabel(exportTargetPeriod)}) ·{' '}
              <span
                className={
                  returnSnap?.filingStatus === 'filed'
                    ? 'text-brand font-semibold'
                    : returnSnap?.filingStatus === 'reviewed'
                      ? 'text-warn font-semibold'
                      : 'text-ink-muted font-medium'
                }
              >
                {returnSnap?.filingStatus === 'filed'
                  ? t('rec_status_filed')
                  : returnSnap?.filingStatus === 'reviewed'
                    ? t('rec_status_reviewed')
                    : t('rec_status_not_checked')}
              </span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('reconcile')}
            className="h-10 px-3.5 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover whitespace-nowrap"
          >
            {t('rec_compare_ca_cta')}
          </button>
          <button
            type="button"
            onClick={handleCaExport}
            className="h-10 px-3.5 rounded-xl bg-canvas border border-border-hair text-ink text-xs font-semibold hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-brand" />
            {t('export_for_ca')}
          </button>
        </div>
      </div>

      {/* Overdue Udhaar & 180-Day Supplier ITC Alert */}
      {(stats.itc180RiskCount > 0 || stats.overdue60Count > 0) && (
        <button
          type="button"
          onClick={() => onNavigate('ledger')}
          className={`w-full text-left flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-4 rounded-2xl border ${
            stats.itc180RiskCount > 0
              ? 'bg-danger-soft border-danger/20'
              : 'bg-warn-soft border-warn/20'
          }`}
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className={`w-4 h-4 mt-0.5 shrink-0 ${
                stats.itc180RiskCount > 0 ? 'text-danger' : 'text-warn'
              }`}
            />
            <div className="text-xs space-y-0.5">
              {stats.itc180RiskCount > 0 && (
                <p className="font-bold text-danger">
                  {lang === 'hi'
                    ? `${stats.itc180RiskCount} सप्लायर बिल 150–180 दिन के पास — ${formatINR(stats.itc180RiskAmount)} ITC जोखिम`
                    : `${stats.itc180RiskCount} supplier bill(s) near/past 180-day payment limit (${formatINR(stats.itc180RiskAmount)} ITC risk)`}
                </p>
              )}
              {stats.overdue60Count > 0 && (
                <p className="font-semibold text-ink">
                  {lang === 'hi'
                    ? `${stats.overdue60Count} ग्राहक उधार बिल 60 दिन से ज़्यादा बाकी`
                    : `${stats.overdue60Count} customer bill(s) overdue past 60 days`}
                </p>
              )}
            </div>
          </div>
          <span className="text-xs font-semibold text-ink whitespace-nowrap self-start sm:self-center inline-flex items-center gap-1">
            {lang === 'hi' ? 'खाता देखें' : 'Review Ledger'}
            <ChevronRight className="w-3.5 h-3.5" />
          </span>
        </button>
      )}

      {/* 4-Column Metric Strip (adapts cleanly for Composition / Unregistered shops) */}
      {shop.gstScheme === 'composition' ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5">
            <p className="text-xs text-ink-muted">
              {lang === 'hi' ? 'कंपोजिशन बिक्री (माह)' : 'Composition Sales'}
            </p>
            <p className="font-mono tabular-nums text-xl sm:text-2xl font-semibold text-ink mt-1.5">
              {formatINRCompact(stats.salesTurnover)}
            </p>
            <p className="text-xs text-ink-muted mt-1">{formatINR(stats.salesTurnover)}</p>
          </div>
          <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5">
            <p className="text-xs text-ink-muted">
              {lang === 'hi' ? 'अनुमानित 1% टैक्स (CMP-08)' : 'Est. 1% Tax (CMP-08)'}
            </p>
            <p className="font-mono tabular-nums text-xl sm:text-2xl font-semibold text-warn mt-1.5">
              {formatINRCompact(round2(Math.max(0, stats.salesTurnover) * 0.01))}
            </p>
            <p className="text-xs text-ink-muted mt-1">
              {lang === 'hi' ? 'ITC लागू नहीं' : 'No ITC claimable'}
            </p>
          </div>
          <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5">
            <p className="text-xs text-ink-muted">
              {lang === 'hi' ? 'पोस्ट किए बिल' : 'Posted Bills'}
            </p>
            <p className="font-mono tabular-nums text-xl sm:text-2xl font-semibold text-brand mt-1.5">
              {stats.periodPosted.length}
            </p>
            <p className="text-xs text-ink-muted mt-1">Bill of Supply mode</p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('invoices')}
            className="text-left bg-surface border border-border-hair rounded-2xl p-4 sm:p-5 hover:border-brand/40 transition-colors"
          >
            <p className="text-xs text-ink-muted">{t('saved_drafts')}</p>
            <p className="font-mono tabular-nums text-xl sm:text-2xl font-semibold text-ink mt-1.5">
              {stats.drafts.length}
            </p>
            <p className="text-xs text-brand font-medium mt-1">{t('tap_to_resume')}</p>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5">
            <p className="text-xs text-ink-muted">{t('output_gst_sales')}</p>
            <p className="font-mono tabular-nums text-xl sm:text-2xl font-semibold text-ink mt-1.5">
              {formatINRCompact(stats.outputGst)}
            </p>
            <p className="text-xs text-ink-muted mt-1">{formatINR(stats.outputGst)}</p>
          </div>

          <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5">
            <p className="text-xs text-ink-muted">{t('input_tax_credit')}</p>
            <p className="font-mono tabular-nums text-xl sm:text-2xl font-semibold text-brand mt-1.5">
              {formatINRCompact(stats.inputGst)}
            </p>
            <p className="text-xs text-ink-muted mt-1">{formatINR(stats.inputGst)}</p>
          </div>

          <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5">
            <p className="text-xs text-ink-muted">
              {stats.netGst >= 0 || stats.rcmGst > 0 ? t('net_gst_payable') : t('excess_itc_credit')}
            </p>
            <p
              className={`font-mono tabular-nums text-xl sm:text-2xl font-semibold mt-1.5 ${
                stats.estimatedCashPayable > 0 ? 'text-warn' : 'text-brand'
              }`}
            >
              {formatINRCompact(
                stats.netGst >= 0 || stats.rcmGst > 0
                  ? stats.estimatedCashPayable
                  : Math.abs(stats.netGst),
              )}
            </p>
            <p className="text-xs text-ink-muted mt-1">
              {stats.rcmGst > 0
                ? `${lang === 'hi' ? 'RCM शामिल' : 'incl. RCM'} ${formatINRCompact(stats.rcmGst)}`
                : `${stats.matchedCount}/${stats.periodPosted.length} ${t('matched').toLowerCase()}`}
            </p>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('invoices')}
            className="text-left bg-surface border border-border-hair rounded-2xl p-4 sm:p-5 hover:border-brand/40 transition-colors"
          >
            <p className="text-xs text-ink-muted">{t('saved_drafts')}</p>
            <p className="font-mono tabular-nums text-xl sm:text-2xl font-semibold text-ink mt-1.5">
              {stats.drafts.length}
            </p>
            <p className="text-xs text-brand font-medium mt-1">{t('tap_to_resume')}</p>
          </button>
        </div>
      )}

      {/* Daily Galla & Profit Snapshot */}
      <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-bold text-ink">
            {lang === 'hi' ? 'आज का गल्ला और मुनाफ़ा' : "Today's Galla & Profit"}
          </p>
          <span className="font-mono tabular-nums text-xs text-ink-muted">{todayISO()}</span>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-3 border-t border-border-hair">
          <div>
            <p className="text-[11px] text-ink-muted">{lang === 'hi' ? 'आज की बिक्री' : "Today's Sales"}</p>
            <p className="font-mono tabular-nums text-lg font-semibold text-ink mt-0.5">
              {formatINR(stats.todaySales)}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-ink-muted">{lang === 'hi' ? 'आज की खरीद' : "Today's Purchases"}</p>
            <p className="font-mono tabular-nums text-lg font-semibold text-ink mt-0.5">
              {formatINR(stats.todayPurchases)}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-ink-muted">
              {lang === 'hi' ? 'अनुमानित मुनाफ़ा' : 'Est. Gross Profit'}
            </p>
            <p
              className={`font-mono tabular-nums text-lg font-semibold mt-0.5 ${
                stats.todayProfit >= 0 ? 'text-brand' : 'text-danger'
              }`}
            >
              {stats.hasCostData ? formatINR(stats.todayProfit) : '—'}
            </p>
            {!stats.hasCostData && (
              <p className="text-[10px] text-ink-muted">
                {lang === 'hi' ? 'स्टॉक में खरीद भाव जोड़ें' : 'Link stock items w/ cost'}
              </p>
            )}
          </div>
          <div>
            <p className="text-[11px] text-ink-muted">{lang === 'hi' ? 'आज की वसूली' : 'Collected Today'}</p>
            <p className="font-mono tabular-nums text-lg font-semibold text-brand mt-0.5">
              {formatINR(stats.collectedToday)}
            </p>
            <p className="font-mono tabular-nums text-[10px] text-ink-muted">
              Cash {formatINRCompact(stats.collectedCash)} · UPI {formatINRCompact(stats.collectedUpi)}
            </p>
          </div>
        </div>
      </div>

      {/* Udhaar Payment Balance Shortcut */}
      <button
        type="button"
        onClick={() => onNavigate('ledger')}
        className="w-full text-left bg-surface border border-border-hair rounded-2xl px-4 sm:px-5 py-3.5 hover:border-brand/40 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-brand-soft text-brand flex items-center justify-center shrink-0">
            <IndianRupee className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink">{t('ledger_title')}</p>
            <p className="text-xs text-ink-muted truncate">{t('ledger_sub')}</p>
          </div>
        </div>
        <div className="flex items-center gap-5 shrink-0">
          <div>
            <p className="text-[11px] text-ink-muted">{t('tab_customers')}</p>
            <p className="font-mono tabular-nums text-sm font-bold text-brand">
              {formatINRCompact(stats.toCollect)}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-ink-muted">{t('tab_suppliers')}</p>
            <p className="font-mono tabular-nums text-sm font-bold text-warn">
              {formatINRCompact(stats.toPay)}
            </p>
          </div>
          <ChevronRight className="w-4 h-4 text-ink-muted hidden sm:block" />
        </div>
      </button>

      {/* Main Split Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-surface border border-border-hair rounded-2xl p-5 flex flex-col justify-between space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-ink">{t('gst_position')}</h2>
              <p className="text-xs text-ink-muted mt-0.5">{formatPeriodLabel(period)}</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reconcile')}
              className="text-xs font-semibold text-brand hover:underline whitespace-nowrap shrink-0 min-h-[36px] inline-flex items-center"
            >
              {t('reconcile_link')}
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="font-medium text-ink">{t('output_gst_sales')}</span>
                <span className="font-mono tabular-nums text-ink">{formatINR(stats.outputGst)}</span>
              </div>
              <div className="h-3 rounded-full bg-surface-subtle overflow-hidden">
                <div
                  className="h-full rounded-full bg-ink transition-all duration-300"
                  style={{ width: `${Math.max(stats.outputGst > 0 ? 4 : 0, (stats.outputGst / maxTax) * 100)}%` }}
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="font-medium text-ink">{t('input_tax_credit')}</span>
                <span className="font-mono tabular-nums text-brand">{formatINR(stats.inputGst)}</span>
              </div>
              <div className="h-3 rounded-full bg-surface-subtle overflow-hidden">
                <div
                  className="h-full rounded-full bg-brand transition-all duration-300"
                  style={{ width: `${Math.max(stats.inputGst > 0 ? 4 : 0, (stats.inputGst / maxTax) * 100)}%` }}
                />
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-border-hair flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <FileSpreadsheet className="w-4 h-4 text-brand" />
              <span>{t('match_rate_label')}</span>
            </div>
            <span className="font-mono tabular-nums text-sm font-semibold text-ink">
              {stats.matchPct}%
            </span>
          </div>
        </div>

        {/* Saved Drafts & Recent Activity */}
        <div className="lg:col-span-7 bg-surface border border-border-hair rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-border-hair flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-ink">
              {stats.drafts.length > 0 ? t('saved_drafts_recent') : t('recent_invoices')}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('invoices')}
              className="text-xs font-semibold text-brand hover:underline whitespace-nowrap shrink-0 min-h-[36px] inline-flex items-center"
            >
              {t('view_all')}
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {invoices.length === 0 ? (
            <div className="p-8 text-center">
              <FileClock className="w-8 h-8 text-ink-muted/60 mx-auto mb-3" />
              <p className="text-sm font-semibold text-ink">{t('no_invoices_yet')}</p>
              <button
                type="button"
                onClick={() => onOpenInvoiceModal('purchase')}
                className="mt-4 h-10 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover transition-colors"
              >
                {t('upload_first_purchase')}
              </button>
            </div>
          ) : (
            <div className="divide-y divide-border-hair">
              {invoices.slice(0, 6).map((inv) => {
                const isDraft = inv.status === 'draft';
                return (
                  <button
                    key={inv.id}
                    type="button"
                    onClick={() => (isDraft ? onResumeDraft(inv) : onNavigate('invoices'))}
                    className="w-full px-5 py-3.5 text-left hover:bg-canvas transition-colors flex items-center justify-between gap-4 min-h-[60px]"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-ink truncate">
                        {inv.partyName || 'Untitled Party'}
                      </p>
                      <p className="text-xs text-ink-muted mt-0.5 truncate">
                        <span className="font-mono">{inv.invoiceNumber}</span> ·{' '}
                        <span className={isReturnNote(inv) ? 'text-warn font-semibold' : ''}>
                          {docKindLabel(inv, lang)}
                        </span>{' '}
                        · {inv.invoiceDate} ·{' '}
                        <span
                          className={
                            isDraft
                              ? 'text-warn font-medium'
                              : inv.reconcileStatus === 'matched'
                                ? 'text-brand font-medium'
                                : inv.reconcileStatus === 'mismatch'
                                  ? 'text-danger font-medium'
                                  : ''
                          }
                        >
                          {isDraft
                            ? t('saved_draft')
                            : inv.reconcileStatus === 'matched'
                              ? t('matched')
                              : inv.reconcileStatus === 'mismatch'
                                ? t('mismatch')
                                : t('pending')}
                        </span>
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono tabular-nums text-sm font-semibold text-ink">
                        {isReturnNote(inv) ? '-' : ''}
                        {formatINR(inv.grandTotal)}
                      </p>
                      <p className="font-mono tabular-nums text-[11px] text-ink-muted">
                        GST {isReturnNote(inv) ? '-' : ''}
                        {formatINRCompact(inv.gstTotal)}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Low Stock Watchlist */}
      <div className="bg-surface border border-border-hair rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-border-hair flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Package className="w-4 h-4 text-brand shrink-0" />
            <h2 className="font-display text-lg font-bold text-ink truncate">{t('stock_watchlist')}</h2>
            {items.length > 0 && (
              <span className="hidden sm:inline text-xs text-ink-muted whitespace-nowrap">
                · {items.length} {items.length === 1 ? 'item' : 'items'}
                {stats.totalStockValue > 0 && (
                  <>
                    {' '}·{' '}
                    <span className="font-mono tabular-nums text-ink font-medium">
                      {formatINRCompact(stats.totalStockValue)}
                    </span>
                  </>
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('stock')}
            className="text-xs font-semibold text-brand hover:underline whitespace-nowrap shrink-0 min-h-[36px] inline-flex items-center"
          >
            {t('manage_stock')}
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {items.length === 0 ? (
          <div className="p-6 text-center text-sm text-ink-muted">{t('no_items_yet')}</div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:gap-px bg-border-hair">
            {[...stats.lowStock, ...items.filter((i) => i.currentStock > i.reorderLevel)]
              .slice(0, 4)
              .map((item) => {
                const isLow = item.currentStock <= item.reorderLevel;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigate('stock')}
                    className="bg-surface p-4 text-left hover:bg-canvas transition-colors"
                  >
                    <p className="text-sm font-semibold text-ink truncate">{item.name}</p>
                    <p className="font-mono tabular-nums text-xs text-ink-muted mt-1">
                      {item.currentStock} / {item.reorderLevel} {item.unit}
                    </p>
                    <p
                      className={`text-xs font-semibold mt-2 ${
                        item.currentStock === 0
                          ? 'text-danger'
                          : isLow
                            ? 'text-warn'
                            : 'text-brand'
                      }`}
                    >
                      {item.currentStock === 0
                        ? t('out_of_stock')
                        : isLow
                          ? t('reorder_needed')
                          : t('healthy_stock')}
                    </p>
                  </button>
                );
              })}
          </div>
        )}
      </div>
    </div>
  );
};
