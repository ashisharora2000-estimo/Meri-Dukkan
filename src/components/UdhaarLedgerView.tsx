import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  IndianRupee,
  MessageCircle,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { GSTIN_REGEX, Invoice, PaymentMethod, PaymentRecord, Shop } from '../types/domain';
import {
  buildWhatsAppUrl,
  daysSinceDate,
  formatINR,
  formatINRCompact,
  round2,
  todayISO,
} from '../lib/format';
import { CreatePaymentInput } from '../lib/firestoreService';
import { exportSupplierMasterCsv, SupplierMasterRow } from '../lib/csv';
import { docKindLabel, docSign, isReturnNote } from '../lib/invoiceMath';
import { hasValidUpiId } from '../lib/upi';
import { useLanguage } from '../lib/i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { useToast } from './ToastProvider';

interface UdhaarLedgerViewProps {
  shop: Shop;
  invoices: Invoice[];
  payments: PaymentRecord[];
  onRecordPayment: (input: CreatePaymentInput) => Promise<void>;
  onDeletePayment: (paymentId: string) => Promise<void>;
}

type LedgerTab = 'customers' | 'suppliers' | 'history';
type AgeingBucket = 'all' | '0-30' | '31-60' | '61-90' | '90+';

function getAgeingBucket(ageDays: number): Exclude<AgeingBucket, 'all'> {
  if (ageDays <= 30) return '0-30';
  if (ageDays <= 60) return '31-60';
  if (ageDays <= 90) return '61-90';
  return '90+';
}

const METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'upi', label: 'UPI' },
  { value: 'cash', label: 'Cash' },
  { value: 'bank', label: 'Bank Transfer' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'card', label: 'Card' },
];

export const UdhaarLedgerView: React.FC<UdhaarLedgerViewProps> = ({
  shop,
  invoices,
  payments,
  onRecordPayment,
  onDeletePayment,
}) => {
  const { t, lang } = useLanguage();
  const { showToast } = useToast();

  const [tab, setTab] = useState<LedgerTab>('customers');
  const [supplierMode, setSupplierMode] = useState<'master' | 'bills'>('master');
  const [expandedSupplierKey, setExpandedSupplierKey] = useState<string | null>(null);
  const [onlyPending, setOnlyPending] = useState(false);
  const [ageingBucket, setAgeingBucket] = useState<AgeingBucket>('all');
  const [search, setSearch] = useState('');

  // Record payment modal
  const [targetInvoice, setTargetInvoice] = useState<Invoice | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('upi');
  const [paymentDate, setPaymentDate] = useState(todayISO());
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const [pendingDelete, setPendingDelete] = useState<PaymentRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const paidByInvoice = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of payments) {
      map.set(p.invoiceId, round2((map.get(p.invoiceId) || 0) + p.amount));
    }
    return map;
  }, [payments]);

  const postedInvoices = useMemo(
    () => invoices.filter((i) => i.status !== 'draft'),
    [invoices],
  );

  const totals = useMemo(() => {
    let receivable = 0;
    let payable = 0;
    for (const inv of postedInvoices) {
      if (isReturnNote(inv)) {
        if (inv.type === 'sale') receivable = round2(receivable - inv.grandTotal);
        else payable = round2(payable - inv.grandTotal);
        continue;
      }
      const paid = paidByInvoice.get(inv.id) || 0;
      const due = Math.max(0, round2(inv.grandTotal - paid));
      if (inv.type === 'sale') receivable = round2(receivable + due);
      else payable = round2(payable + due);
    }
    receivable = Math.max(0, receivable);
    payable = Math.max(0, payable);
    const recorded = round2(payments.reduce((s, p) => s + p.amount, 0));
    return { receivable, payable, recorded };
  }, [postedInvoices, paidByInvoice, payments]);

  const ageingSummary = useMemo(() => {
    const targetType = tab === 'suppliers' ? 'purchase' : 'sale';
    const buckets: Record<Exclude<AgeingBucket, 'all'>, { count: number; amount: number }> = {
      '0-30': { count: 0, amount: 0 },
      '31-60': { count: 0, amount: 0 },
      '61-90': { count: 0, amount: 0 },
      '90+': { count: 0, amount: 0 },
    };
    let itcRisk180Count = 0;
    let itcRisk180Amount = 0;
    let itcWarn150Count = 0;

    for (const inv of postedInvoices) {
      if (isReturnNote(inv)) continue;
      const paid = paidByInvoice.get(inv.id) || 0;
      const due = Math.max(0, round2(inv.grandTotal - paid));
      if (due <= 0.01) continue;
      const age = daysSinceDate(inv.invoiceDate);

      if (inv.type === 'purchase' && inv.gstTotal > 0 && inv.itcEligible !== false) {
        if (age >= 180) {
          itcRisk180Count += 1;
          itcRisk180Amount = round2(itcRisk180Amount + inv.gstTotal);
        } else if (age >= 150) {
          itcWarn150Count += 1;
        }
      }

      if (inv.type !== targetType) continue;
      const b = getAgeingBucket(age);
      buckets[b].count += 1;
      buckets[b].amount = round2(buckets[b].amount + due);
    }

    return { buckets, itcRisk180Count, itcRisk180Amount, itcWarn150Count };
  }, [postedInvoices, paidByInvoice, tab]);

  const filteredBills = useMemo(() => {
    const q = search.trim().toLowerCase();
    const targetType = tab === 'customers' ? 'sale' : 'purchase';
    return postedInvoices
      .filter((inv) => inv.type === targetType)
      .map((inv) => {
        const isRet = isReturnNote(inv);
        const paid = isRet ? 0 : paidByInvoice.get(inv.id) || 0;
        const due = isRet ? 0 : Math.max(0, round2(inv.grandTotal - paid));
        const ageDays = isRet || due <= 0.01 ? 0 : daysSinceDate(inv.invoiceDate);
        return { inv, paid, due, isRet, ageDays };
      })
      .filter(({ inv, due, isRet, ageDays }) => {
        if (onlyPending && (isRet || due <= 0.01)) return false;
        if (ageingBucket !== 'all') {
          if (isRet || due <= 0.01) return false;
          if (getAgeingBucket(ageDays) !== ageingBucket) return false;
        }
        if (!q) return true;
        return (
          inv.partyName.toLowerCase().includes(q) ||
          inv.invoiceNumber.toLowerCase().includes(q)
        );
      });
  }, [postedInvoices, tab, paidByInvoice, onlyPending, ageingBucket, search]);

  const supplierMaster = useMemo(() => {
    type SupplierEntry = SupplierMasterRow & {
      key: string;
      bills: { inv: Invoice; paid: number; due: number }[];
    };
    const map = new Map<string, SupplierEntry>();

    for (const inv of postedInvoices) {
      if (inv.type !== 'purchase') continue;
      const cleanGstin = (inv.partyGstin || '').trim().toUpperCase();
      const validGstin = Boolean(cleanGstin && GSTIN_REGEX.test(cleanGstin));
      const normName = inv.partyName.trim().toLowerCase() || 'unknown supplier';
      const key = validGstin ? `gstin:${cleanGstin}` : `name:${normName}`;

      const sign = docSign(inv);
      const isRet = isReturnNote(inv);
      const paid = isRet ? 0 : paidByInvoice.get(inv.id) || 0;
      const due = isRet ? 0 : Math.max(0, round2(inv.grandTotal - paid));

      let entry = map.get(key);
      if (!entry) {
        entry = {
          key,
          supplierName: inv.partyName.trim() || 'Unknown Supplier',
          gstin: validGstin ? cleanGstin : '',
          billCount: 0,
          lastBillDate: inv.invoiceDate,
          taxableTotal: 0,
          cgstTotal: 0,
          sgstTotal: 0,
          igstTotal: 0,
          gstTotal: 0,
          grandTotal: 0,
          paidAmount: 0,
          dueAmount: 0,
          bills: [],
        };
        map.set(key, entry);
      }

      if (inv.invoiceDate >= entry.lastBillDate) {
        entry.lastBillDate = inv.invoiceDate;
        if (inv.partyName.trim()) entry.supplierName = inv.partyName.trim();
      }
      if (!isRet) entry.billCount += 1;
      entry.taxableTotal = round2(entry.taxableTotal + sign * inv.taxableTotal);
      entry.cgstTotal = round2(entry.cgstTotal + sign * inv.cgstTotal);
      entry.sgstTotal = round2(entry.sgstTotal + sign * inv.sgstTotal);
      entry.igstTotal = round2(entry.igstTotal + sign * inv.igstTotal);
      entry.gstTotal = round2(entry.gstTotal + sign * inv.gstTotal);
      entry.grandTotal = round2(entry.grandTotal + sign * inv.grandTotal);
      if (!isRet) {
        entry.paidAmount = round2(entry.paidAmount + Math.min(paid, inv.grandTotal));
      }
      entry.dueAmount = Math.max(0, round2(entry.grandTotal - entry.paidAmount));
      entry.bills.push({ inv, paid, due });
    }

    const all = Array.from(map.values()).map((entry) => ({
      ...entry,
      bills: [...entry.bills].sort((a, b) => b.inv.invoiceDate.localeCompare(a.inv.invoiceDate)),
    }));

    all.sort((a, b) => {
      if (Math.abs(b.dueAmount - a.dueAmount) > 0.01) return b.dueAmount - a.dueAmount;
      return b.grandTotal - a.grandTotal;
    });

    return all;
  }, [postedInvoices, paidByInvoice]);

  const filteredSuppliers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return supplierMaster.filter((s) => {
      if (onlyPending && s.dueAmount <= 0.01) return false;
      if (!q) return true;
      return (
        s.supplierName.toLowerCase().includes(q) ||
        s.gstin.toLowerCase().includes(q) ||
        s.bills.some((b) => b.inv.invoiceNumber.toLowerCase().includes(q))
      );
    });
  }, [supplierMaster, onlyPending, search]);

  const supplierGstPaidSummary = useMemo(() => {
    let totalGst = 0;
    let totalPurchased = 0;
    for (const s of filteredSuppliers) {
      totalGst = round2(totalGst + s.gstTotal);
      totalPurchased = round2(totalPurchased + s.grandTotal);
    }
    return { totalGst, totalPurchased };
  }, [filteredSuppliers]);

  const filteredPayments = useMemo(() => {
    const q = search.trim().toLowerCase();
    return payments.filter((p) => {
      if (!q) return true;
      return (
        p.partyName.toLowerCase().includes(q) ||
        p.invoiceNumber.toLowerCase().includes(q) ||
        p.reference.toLowerCase().includes(q)
      );
    });
  }, [payments, search]);

  const openPaymentModal = (inv: Invoice) => {
    const paid = paidByInvoice.get(inv.id) || 0;
    const due = Math.max(0, round2(inv.grandTotal - paid));
    setTargetInvoice(inv);
    setAmount(due > 0 ? due.toFixed(2) : '');
    setMethod('upi');
    setPaymentDate(todayISO());
    setReference('');
    setNotes('');
    setFormError('');
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetInvoice) return;
    setFormError('');
    const numAmt = parseFloat(amount);
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      setFormError('Enter a payment amount greater than ₹0.');
      return;
    }
    setSaving(true);
    try {
      await onRecordPayment({
        invoiceId: targetInvoice.id,
        invoiceNumber: targetInvoice.invoiceNumber,
        partyName: targetInvoice.partyName,
        type: targetInvoice.type === 'sale' ? 'received' : 'paid',
        amount: numAmt,
        method,
        paymentDate,
        reference,
        notes,
      });
      showToast(
        lang === 'hi'
          ? `${formatINR(numAmt)} का भुगतान दर्ज हुआ।`
          : `Recorded ${formatINR(numAmt)} payment.`,
        'success',
      );
      setTargetInvoice(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to record payment.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await onDeletePayment(pendingDelete.id);
      showToast(lang === 'hi' ? 'भुगतान एंट्री हटाई गई।' : 'Payment entry removed.', 'info');
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl sm:text-[28px] font-bold text-ink tracking-tight">
          {t('ledger_title')}
        </h1>
        <p className="text-xs text-ink-muted mt-0.5">{t('ledger_sub')}</p>
      </div>

      {/* 3-KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
        <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5">
          <p className="text-xs text-ink-muted">{t('to_collect')}</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-brand mt-1">
            {formatINRCompact(totals.receivable)}
          </p>
          <p className="font-mono tabular-nums text-[11px] text-ink-muted mt-0.5">
            {formatINR(totals.receivable)}
          </p>
        </div>
        <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5">
          <p className="text-xs text-ink-muted">{t('to_pay')}</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-warn mt-1">
            {formatINRCompact(totals.payable)}
          </p>
          <p className="font-mono tabular-nums text-[11px] text-ink-muted mt-0.5">
            {formatINR(totals.payable)}
          </p>
        </div>
        <div className="bg-surface border border-border-hair rounded-2xl p-4 sm:p-5">
          <p className="text-xs text-ink-muted">{t('recorded_payments')}</p>
          <p className="font-mono tabular-nums text-2xl font-semibold text-ink mt-1">
            {formatINRCompact(totals.recorded)}
          </p>
          <p className="text-[11px] text-ink-muted mt-0.5">
            {payments.length} {payments.length === 1 ? 'receipt' : 'receipts'}
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-3 p-1 rounded-xl bg-surface-subtle gap-1">
        {(
          [
            ['customers', t('tab_customers')],
            ['suppliers', t('tab_suppliers')],
            ['history', `${t('tab_history')} (${payments.length})`],
          ] as [LedgerTab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setTab(key);
              setAgeingBucket('all');
            }}
            className={`h-10 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate px-2 ${
              tab === key ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Sec 16(2) 180-Day Supplier ITC Reversal Warning */}
      {(ageingSummary.itcRisk180Count > 0 || ageingSummary.itcWarn150Count > 0) && (
        <div
          className={`p-3.5 rounded-2xl border flex items-start gap-3 text-xs ${
            ageingSummary.itcRisk180Count > 0
              ? 'bg-danger-soft border-danger/25 text-danger'
              : 'bg-warn-soft border-warn/25 text-warn'
          }`}
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-bold">
              {ageingSummary.itcRisk180Count > 0
                ? lang === 'hi'
                  ? `चेतावनी: ${ageingSummary.itcRisk180Count} सप्लायर बिल 180 दिन से ज़्यादा बाकी (${formatINR(ageingSummary.itcRisk180Amount)} GST क्रेडिट जोखिम)`
                  : `Alert: ${ageingSummary.itcRisk180Count} supplier bill(s) unpaid past 180 days (${formatINR(ageingSummary.itcRisk180Amount)} ITC at risk)`
                : lang === 'hi'
                  ? `${ageingSummary.itcWarn150Count} सप्लायर बिल 150 दिन से ज़्यादा बाकी — जल्द भुगतान करें`
                  : `${ageingSummary.itcWarn150Count} supplier bill(s) nearing 180-day payment limit`}
            </p>
            <p className="text-ink-muted">
              {lang === 'hi'
                ? 'GST नियम (Sec 16(2)): 180 दिन में सप्लायर को भुगतान न करने पर ITC वापस करना पड़ सकता है।'
                : 'GST Rule (Sec 16(2) / Rule 37): Supplier GST bills unpaid past 180 days require ITC reversal with interest.'}
            </p>
          </div>
        </div>
      )}

      {/* Clickable Udhaar Ageing Strip (Customers & Suppliers Bills) */}
      {tab !== 'history' && !(tab === 'suppliers' && supplierMode === 'master') && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {(
            [
              ['0-30', lang === 'hi' ? '0–30 दिन' : '0–30 days'],
              ['31-60', lang === 'hi' ? '31–60 दिन' : '31–60 days'],
              ['61-90', lang === 'hi' ? '61–90 दिन' : '61–90 days'],
              ['90+', lang === 'hi' ? '90+ दिन' : '90+ days'],
            ] as [Exclude<AgeingBucket, 'all'>, string][]
          ).map(([key, label]) => {
            const b = ageingSummary.buckets[key];
            const active = ageingBucket === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setAgeingBucket(active ? 'all' : key)}
                className={`p-3 rounded-xl border text-left transition-colors ${
                  active
                    ? 'bg-brand-soft border-brand text-brand'
                    : 'bg-surface border-border-hair hover:bg-surface-subtle'
                }`}
              >
                <p className="text-[11px] font-medium text-ink-muted">
                  {label} · {b.count}
                </p>
                <p
                  className={`font-mono tabular-nums text-sm font-bold mt-0.5 ${
                    key === '90+' && b.amount > 0
                      ? 'text-danger'
                      : key === '61-90' && b.amount > 0
                        ? 'text-warn'
                        : 'text-ink'
                  }`}
                >
                  {formatINRCompact(b.amount)}
                </p>
              </button>
            );
          })}
        </div>
      )}

      {/* Suppliers Sub-toggle + Export CSV */}
      {tab === 'suppliers' && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="inline-flex p-1 rounded-xl bg-surface-subtle gap-1">
            <button
              type="button"
              onClick={() => setSupplierMode('master')}
              className={`h-9 px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                supplierMode === 'master'
                  ? 'bg-surface text-ink shadow-sm'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              {t('supplier_master')} ({supplierMaster.length})
            </button>
            <button
              type="button"
              onClick={() => setSupplierMode('bills')}
              className={`h-9 px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                supplierMode === 'bills'
                  ? 'bg-surface text-ink shadow-sm'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              {t('supplier_bills')}
            </button>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs text-ink-muted hidden sm:inline">
              {t('gst_paid_total')}:{' '}
              <span className="font-mono tabular-nums font-semibold text-brand">
                {formatINR(supplierGstPaidSummary.totalGst)}
              </span>
            </span>
            <button
              type="button"
              onClick={() => exportSupplierMasterCsv(filteredSuppliers)}
              disabled={filteredSuppliers.length === 0}
              className="h-9 px-3 rounded-lg bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              {t('export_suppliers')}
            </button>
          </div>
        </div>
      )}

      {/* Search & Pending toggle */}
      <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              tab === 'suppliers' && supplierMode === 'master'
                ? 'Search supplier name, GSTIN, or invoice #...'
                : 'Search party name, invoice #, or payment ref...'
            }
            className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
        </div>
        {tab !== 'history' && (
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-ink px-3 h-11 rounded-xl bg-surface border border-border-hair cursor-pointer whitespace-nowrap shrink-0">
            <input
              type="checkbox"
              checked={onlyPending}
              onChange={(e) => setOnlyPending(e.target.checked)}
              className="w-4 h-4 accent-[#0F5C45]"
            />
            {lang === 'hi' ? 'केवल बाकी बिल' : 'Only pending due'}
          </label>
        )}
      </div>

      {/* List Content */}
      <div className="bg-surface border border-border-hair rounded-2xl overflow-hidden">
        {tab === 'history' ? (
          filteredPayments.length === 0 ? (
            <div className="p-10 text-center text-sm text-ink-muted">
              No payments recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-border-hair">
              {filteredPayments.map((p) => (
                <div
                  key={p.id}
                  className="p-4 sm:px-5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink truncate">
                      {p.partyName}{' '}
                      <span
                        className={`text-xs font-semibold ${
                          p.type === 'received' ? 'text-brand' : 'text-warn'
                        }`}
                      >
                        · {p.type === 'received' ? 'Received' : 'Paid'}
                      </span>
                    </p>
                    <p className="text-xs text-ink-muted mt-0.5 truncate">
                      <span className="font-mono">{p.invoiceNumber}</span> · {p.paymentDate} ·{' '}
                      {p.method.toUpperCase()}
                      {p.reference ? ` · Ref ${p.reference}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <p
                      className={`font-mono tabular-nums text-sm font-bold ${
                        p.type === 'received' ? 'text-brand' : 'text-ink'
                      }`}
                    >
                      {p.type === 'received' ? '+' : '-'}
                      {formatINR(p.amount)}
                    </p>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(p)}
                      aria-label="Delete payment"
                      className="w-9 h-9 rounded-lg border border-border-hair text-ink-muted hover:text-danger hover:bg-danger-soft flex items-center justify-center"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : tab === 'suppliers' && supplierMode === 'master' ? (
          filteredSuppliers.length === 0 ? (
            <div className="p-10 text-center">
              <IndianRupee className="w-8 h-8 text-ink-muted/60 mx-auto mb-2" />
              <p className="text-sm font-semibold text-ink">{t('no_suppliers_yet')}</p>
              <p className="text-xs text-ink-muted mt-1 max-w-sm mx-auto">
                {t('no_suppliers_sub')}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border-hair">
              {filteredSuppliers.map((sup) => {
                const isExpanded = expandedSupplierKey === sup.key;
                const status =
                  sup.dueAmount <= 0.01 ? 'settled' : sup.paidAmount > 0 ? 'partial' : 'unpaid';
                const summaryText =
                  lang === 'hi'
                    ? `नमस्ते ${sup.supplierName},\n*${shop.shopName}* से खरीद खाता सारांश:\nकुल बिल: ${sup.billCount}\nकुल खरीद: ${formatINR(sup.grandTotal)}\nचुकाया गया GST: ${formatINR(sup.gstTotal)}\nअब तक भुगतान: ${formatINR(sup.paidAmount)}\n*बाकी रकम: ${formatINR(sup.dueAmount)}*\nकृपया मिलान करके पुष्टि करें। धन्यवाद!`
                    : `Hello ${sup.supplierName},\nPurchase account summary from *${shop.shopName}*:\nTotal Bills: ${sup.billCount}\nTotal Purchased: ${formatINR(sup.grandTotal)}\nGST Paid (ITC): ${formatINR(sup.gstTotal)}\nPaid So Far: ${formatINR(sup.paidAmount)}\n*Balance Due: ${formatINR(sup.dueAmount)}*\nPlease review and confirm. Thank you!`;

                return (
                  <div key={sup.key}>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedSupplierKey(isExpanded ? null : sup.key)
                      }
                      className="w-full text-left p-4 sm:px-5 hover:bg-surface-subtle/60 transition-colors"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <p className="text-sm font-semibold text-ink truncate">
                              {sup.supplierName}
                            </p>
                            <span
                              className={`text-xs font-semibold whitespace-nowrap ${
                                status === 'settled'
                                  ? 'text-brand'
                                  : status === 'partial'
                                    ? 'text-warn'
                                    : 'text-danger'
                              }`}
                            >
                              ·{' '}
                              {status === 'settled'
                                ? t('status_settled')
                                : status === 'partial'
                                  ? t('status_partial')
                                  : t('status_unpaid')}
                            </span>
                          </div>
                          <p className="text-xs text-ink-muted mt-0.5 font-mono truncate">
                            {sup.gstin || 'Unregistered'} · {sup.billCount}{' '}
                            {sup.billCount === 1
                              ? t('bill_count_single')
                              : t('bills_count_label')}{' '}
                            · Last {sup.lastBillDate}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right">
                            <p className="text-[11px] text-ink-muted">{t('balance_due')}</p>
                            <p
                              className={`font-mono tabular-nums text-sm font-bold ${
                                sup.dueAmount > 0.01 ? 'text-danger' : 'text-brand'
                              }`}
                            >
                              {formatINR(sup.dueAmount)}
                            </p>
                          </div>
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4 text-ink-muted" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-ink-muted" />
                          )}
                        </div>
                      </div>

                      {/* Compact 3-metric Supplier Summary */}
                      <div className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-border-hair/60">
                        <div>
                          <p className="text-[11px] text-ink-muted">{t('total_purchased')}</p>
                          <p className="font-mono tabular-nums text-xs font-semibold text-ink mt-0.5">
                            {formatINR(sup.grandTotal)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-ink-muted">{t('gst_paid_total')}</p>
                          <p className="font-mono tabular-nums text-xs font-semibold text-brand mt-0.5">
                            {formatINR(sup.gstTotal)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-ink-muted">{t('paid_so_far')}</p>
                          <p className="font-mono tabular-nums text-xs font-semibold text-ink mt-0.5">
                            {formatINR(sup.paidAmount)}
                          </p>
                        </div>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="bg-surface-subtle/50 border-t border-border-hair px-4 sm:px-5 py-3.5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-mono text-ink-muted">
                            Taxable {formatINR(sup.taxableTotal)} · CGST{' '}
                            {formatINR(sup.cgstTotal)} · SGST {formatINR(sup.sgstTotal)} · IGST{' '}
                            {formatINR(sup.igstTotal)}
                          </p>
                          <a
                            href={buildWhatsAppUrl(summaryText)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="h-8 px-3 rounded-lg bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <MessageCircle className="w-3.5 h-3.5 text-[#167A4B]" />
                            {t('send_supplier_summary')}
                          </a>
                        </div>

                        <div className="rounded-xl border border-border-hair bg-surface divide-y divide-border-hair overflow-hidden">
                          {sup.bills.map(({ inv, paid, due }) => {
                            const isRet = isReturnNote(inv);
                            return (
                            <div
                              key={inv.id}
                              className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-mono font-semibold text-ink">
                                  {inv.invoiceNumber} · {inv.invoiceDate}
                                  {isRet && (
                                    <span className="ml-1.5 text-warn font-sans">
                                      · {docKindLabel(inv, lang)}
                                    </span>
                                  )}
                                </p>
                                <p className="text-[11px] text-ink-muted font-mono mt-0.5">
                                  {isRet ? 'Return ' : 'Bill '}
                                  {isRet ? '-' : ''}
                                  {formatINR(inv.grandTotal)} · GST {isRet ? '-' : ''}
                                  {formatINR(inv.gstTotal)}
                                  {!isRet && ` · Paid ${formatINR(paid)}`}
                                </p>
                              </div>
                              <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                                <span
                                  className={`font-mono tabular-nums text-xs font-bold ${
                                    isRet ? 'text-warn' : due > 0.01 ? 'text-danger' : 'text-brand'
                                  }`}
                                >
                                  {isRet
                                    ? `-${formatINR(inv.grandTotal)}`
                                    : due > 0.01
                                      ? `Due ${formatINR(due)}`
                                      : t('status_settled')}
                                </span>
                                {!isRet && due > 0.01 && (
                                  <button
                                    type="button"
                                    onClick={() => openPaymentModal(inv)}
                                    className="h-8 px-3 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover inline-flex items-center gap-1 whitespace-nowrap"
                                  >
                                    <Plus className="w-3 h-3" />
                                    {t('record_payment')}
                                  </button>
                                )}
                              </div>
                            </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : filteredBills.length === 0 ? (
          <div className="p-10 text-center">
            <IndianRupee className="w-8 h-8 text-ink-muted/60 mx-auto mb-2" />
            <p className="text-sm font-semibold text-ink">
              {tab === 'customers' ? 'No customer sale bills found' : 'No supplier purchase bills found'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border-hair">
            {filteredBills.map(({ inv, paid, due, isRet, ageDays }) => {
              const status =
                due <= 0.01 ? 'settled' : paid > 0 ? 'partial' : 'unpaid';
              const isOver180 =
                tab === 'suppliers' && !isRet && due > 0.01 && inv.gstTotal > 0 && inv.itcEligible !== false && ageDays >= 180;
              const isWarn150 =
                !isOver180 && tab === 'suppliers' && !isRet && due > 0.01 && inv.gstTotal > 0 && inv.itcEligible !== false && ageDays >= 150;
              const upiLine = hasValidUpiId(shop.upiId) && shop.upiId
                ? lang === 'hi'
                  ? `\nUPI ID से तुरंत भुगतान करें: ${shop.upiId}`
                  : `\nPay via UPI: ${shop.upiId}`
                : '';
              const reminderText =
                lang === 'hi'
                  ? `नमस्ते ${inv.partyName},\n*${shop.shopName}* से विनम्र स्मरण:\nबिल नंबर: ${inv.invoiceNumber} (${inv.invoiceDate})\nकुल राशि: ${formatINR(inv.grandTotal)}\nभुगतान प्राप्त: ${formatINR(paid)}\n*बाकी रकम: ${formatINR(due)}*${upiLine}\nकृपया सुविधा अनुसार भुगतान करें। धन्यवाद!`
                  : `Hello ${inv.partyName},\nFriendly payment reminder from *${shop.shopName}*:\nInvoice: ${inv.invoiceNumber} (${inv.invoiceDate})\nBill Total: ${formatINR(inv.grandTotal)}\nPaid: ${formatINR(paid)}\n*Balance Due: ${formatINR(due)}*${upiLine}\nPlease share payment update at your convenience. Thank you!`;
              return (
                <div
                  key={inv.id}
                  className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <p className="text-sm font-semibold text-ink truncate">{inv.partyName}</p>
                      <span
                        className={`text-xs font-semibold whitespace-nowrap ${
                          isRet
                            ? 'text-warn'
                            : status === 'settled'
                              ? 'text-brand'
                              : status === 'partial'
                                ? 'text-warn'
                                : 'text-danger'
                        }`}
                      >
                        · {isRet ? docKindLabel(inv, lang) : status === 'settled' ? t('status_settled') : status === 'partial' ? t('status_partial') : t('status_unpaid')}
                      </span>
                      {!isRet && due > 0.01 && ageDays >= 31 && (
                        <span
                          className={`text-[11px] font-mono font-semibold whitespace-nowrap ${
                            isOver180 || ageDays > 90
                              ? 'text-danger'
                              : isWarn150 || ageDays > 60
                                ? 'text-warn'
                                : 'text-ink-muted'
                          }`}
                        >
                          · {ageDays}d{isOver180 ? ' (180d ITC!)' : isWarn150 ? ' (near 180d)' : ' due'}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-ink-muted mt-0.5 font-mono">
                      {inv.invoiceNumber} · {inv.invoiceDate} · {isRet ? 'Return -' : 'Bill '}
                      {formatINR(inv.grandTotal)}
                      {!isRet && ` · Paid ${formatINR(paid)}`}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2.5 shrink-0">
                    <div className="lg:text-right mr-1">
                      <p className="text-[11px] text-ink-muted">
                        {isRet ? (lang === 'hi' ? 'क्रेडिट समायोजन' : 'Credit Adj.') : t('balance_due')}
                      </p>
                      <p
                        className={`font-mono tabular-nums text-sm font-bold ${
                          isRet ? 'text-warn' : due > 0.01 ? 'text-danger' : 'text-brand'
                        }`}
                      >
                        {isRet ? `-${formatINR(inv.grandTotal)}` : formatINR(due)}
                      </p>
                    </div>
                    {!isRet && due > 0.01 && tab === 'customers' && (
                      <a
                        href={buildWhatsAppUrl(reminderText)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-9 px-3 rounded-lg bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <MessageCircle className="w-3.5 h-3.5 text-[#167A4B]" />
                        {t('send_reminder')}
                      </a>
                    )}
                    {!isRet && due > 0.01 && (
                      <button
                        type="button"
                        onClick={() => openPaymentModal(inv)}
                        className="h-9 px-3.5 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {t('record_payment')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Record Payment Modal */}
      {targetInvoice && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-surface w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl border border-border-hair overflow-hidden">
            <div className="px-5 py-4 border-b border-border-hair flex items-center justify-between">
              <div>
                <h2 className="font-display text-lg font-bold text-ink">{t('record_payment')}</h2>
                <p className="text-xs text-ink-muted font-mono">
                  {targetInvoice.partyName} · {targetInvoice.invoiceNumber}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close payment modal"
                onClick={() => setTargetInvoice(null)}
                className="w-10 h-10 rounded-xl hover:bg-surface-subtle flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitPayment} className="p-5 space-y-4">
              {formError && (
                <div className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">Amount (₹)</label>
                  <input
                    type="number"
                    min={0.01}
                    step="any"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    required
                    className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono tabular-nums text-sm text-ink"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">Date</label>
                  <input
                    type="date"
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    required
                    className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-ink mb-1">Payment Method</label>
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value as PaymentMethod)}
                  className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair text-sm text-ink"
                >
                  {METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-ink mb-1">
                  Reference / UPI ID (Optional)
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="e.g. UTR42938102"
                  className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-ink mb-1">Notes (Optional)</label>
                <input
                  type="text"
                  maxLength={240}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair text-sm text-ink"
                />
              </div>

              <button
                type="submit"
                disabled={saving}
                className="w-full h-12 rounded-xl bg-brand text-white text-sm font-semibold hover:bg-brand-hover disabled:opacity-50"
              >
                {saving ? t('saving') : t('record_payment')}
              </button>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Delete payment entry?"
        description={
          pendingDelete
            ? `${formatINR(pendingDelete.amount)} (${pendingDelete.invoiceNumber}) will be removed from the payment ledger.`
            : ''
        }
        confirmLabel={t('delete_btn')}
        cancelLabel={t('cancel')}
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
};
