import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileCheck2,
  FileSpreadsheet,
  History,
  Loader2,
  Lock,
  MessageCircle,
  Save,
  Search,
  Upload,
} from 'lucide-react';
import {
  AuditAction,
  AuditLogEntry,
  FilingStatus,
  Invoice,
  ReconcileStatus,
  ReconciliationPeriod,
  Shop,
} from '../types/domain';
import {
  exportCaComparisonCsv,
  exportGstr1PackCsv,
  exportGstr3bSummaryCsv,
  exportTallyRegisterCsv,
} from '../lib/csv';
import {
  buildWhatsAppUrl,
  currentPeriod,
  formatINR,
  formatINRCompact,
  formatPeriodLabel,
  getQuarterInfoForPeriod,
  getRecentPeriods,
  GST_ROUND_OFF_TOLERANCE,
  round2,
} from '../lib/format';
import {
  saveReconciliationPeriod,
  updateInvoiceReconciliation,
} from '../lib/firestoreService';
import {
  extractGstr2bFromFile,
  Gstr2bMatchResult,
  matchGstr2bWithPurchases,
} from '../lib/gstr2bMatcher';
import { docKindLabel, docSign } from '../lib/invoiceMath';
import { useLanguage } from '../lib/i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { useToast } from './ToastProvider';

interface ReconciliationViewProps {
  shop: Shop;
  invoices: Invoice[];
  reconciliations: ReconciliationPeriod[];
  auditLogs?: AuditLogEntry[];
  onRefreshInvoices: () => Promise<void>;
  onRefreshReconciliations: () => Promise<void>;
  onNavigateInvoices: () => void;
}

type StepTab = 'compare' | 'bills' | 'history';
type BillFilter = 'all' | 'purchase' | 'sale' | 'pending' | 'mismatch';

function shiftPeriod(period: string, deltaMonths: number): string {
  const [y, m] = period.split('-').map(Number);
  if (!y || !m) return currentPeriod();
  const d = new Date(y, m - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatAuditActionLabel(action: AuditAction, lang: 'en' | 'hi'): string {
  const labels: Record<AuditAction, { en: string; hi: string }> = {
    invoice_created: { en: 'Bill Added', hi: 'बिल जोड़ा गया' },
    invoice_updated: { en: 'Bill Edited', hi: 'बिल बदला गया' },
    invoice_locked: { en: 'Bill Locked', hi: 'बिल लॉक किया' },
    invoice_deleted: { en: 'Bill Deleted', hi: 'बिल हटाया गया' },
    period_filed: { en: 'Month Filed & Locked', hi: 'महीना फाइल व लॉक' },
  };
  return labels[action]?.[lang] || action;
}

function formatAuditTime(ts?: AuditLogEntry['createdAt']): string {
  const d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
  if (!d || Number.isNaN(d.getTime())) return 'Just now';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ReconciliationView: React.FC<ReconciliationViewProps> = ({
  shop,
  invoices,
  reconciliations,
  auditLogs = [],
  onRefreshInvoices,
  onRefreshReconciliations,
  onNavigateInvoices,
}) => {
  const { t, lang } = useLanguage();
  const { showToast } = useToast();

  const [period, setPeriod] = useState(currentPeriod());
  const [step, setStep] = useState<StepTab>('compare');
  const [exportScope, setExportScope] = useState<'month' | 'quarter'>(
    shop.filingFrequency === 'qrmp' ? 'quarter' : 'month',
  );
  const periods = useMemo(() => getRecentPeriods(18), []);

  // CA Comparison Form state
  const [gstr2bItcClaimed, setGstr2bItcClaimed] = useState('0');
  const [gstr1OutputReported, setGstr1OutputReported] = useState('0');
  const [gstr3bNetPaid, setGstr3bNetPaid] = useState('0');
  const [caName, setCaName] = useState('');
  const [caFiledDate, setCaFiledDate] = useState('');
  const [caArn, setCaArn] = useState('');
  const [remarks, setRemarks] = useState('');
  const [savingSnap, setSavingSnap] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);

  // Bill review state
  const [billFilter, setBillFilter] = useState<BillFilter>('all');
  const [billSearch, setBillSearch] = useState('');
  const [updatingInvId, setUpdatingInvId] = useState<string | null>(null);
  const [bulkMatching, setBulkMatching] = useState(false);
  const [editingRefId, setEditingRefId] = useState<string | null>(null);
  const [refInput, setRefInput] = useState('');
  const [noteInput, setNoteInput] = useState('');

  // GSTR-2B Auto-Match state
  const gstr2bInputRef = useRef<HTMLInputElement>(null);
  const [reading2b, setReading2b] = useState(false);
  const [applying2b, setApplying2b] = useState(false);
  const [gstr2bFileName, setGstr2bFileName] = useState('');
  const [gstr2bResult, setGstr2bResult] = useState<Gstr2bMatchResult | null>(null);
  const [gstr2bError, setGstr2bError] = useState('');

  // Dialogs
  const [confirmFilePeriod, setConfirmFilePeriod] = useState(false);
  const [invoiceToLock, setInvoiceToLock] = useState<Invoice | null>(null);

  const snapshot = useMemo(
    () => reconciliations.find((r) => r.period === period) || null,
    [reconciliations, period],
  );

  const periodInvoices = useMemo(
    () => invoices.filter((inv) => inv.taxPeriod === period && inv.status !== 'draft'),
    [invoices, period],
  );

  const isQrmp = shop.filingFrequency === 'qrmp';
  const quarterInfo = useMemo(() => getQuarterInfoForPeriod(period), [period]);
  const effectiveExportScope: 'month' | 'quarter' = isQrmp ? exportScope : 'month';

  const exportInvoices = useMemo(() => {
    if (effectiveExportScope === 'quarter') {
      const mSet = new Set(quarterInfo.months);
      return invoices.filter((inv) => mSet.has(inv.taxPeriod) && inv.status !== 'draft');
    }
    return periodInvoices;
  }, [effectiveExportScope, quarterInfo, invoices, periodInvoices]);

  const exportLabel =
    effectiveExportScope === 'quarter' ? quarterInfo.label : formatPeriodLabel(period);
  const exportFileKey = effectiveExportScope === 'quarter' ? quarterInfo.fileKey : period;

  const periodDrafts = useMemo(
    () => invoices.filter((inv) => inv.taxPeriod === period && inv.status === 'draft'),
    [invoices, period],
  );

  const summary = useMemo(() => {
    const purchases = periodInvoices.filter((i) => i.type === 'purchase');
    const sales = periodInvoices.filter((i) => i.type === 'sale');
    const eligiblePurchases = purchases.filter((i) => i.itcEligible !== false);
    const blockedPurchases = purchases.filter((i) => i.itcEligible === false);
    const rcmPurchases = purchases.filter((i) => Boolean(i.isRcm));
    const inputGst = round2(eligiblePurchases.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));
    const blockedItc = round2(blockedPurchases.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));
    const rcmGst = round2(rcmPurchases.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));
    const outputGst = round2(sales.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));
    const netGst = round2(outputGst - inputGst);
    const matched = periodInvoices.filter((i) => i.reconcileStatus === 'matched').length;
    const mismatch = periodInvoices.filter((i) => i.reconcileStatus === 'mismatch').length;
    const pending = periodInvoices.filter((i) => i.reconcileStatus === 'pending').length;
    const unlockedPending = periodInvoices.filter(
      (i) => i.status !== 'reconciled' && i.reconcileStatus === 'pending',
    );
    const matchRate = periodInvoices.length
      ? Math.round((matched / periodInvoices.length) * 100)
      : 0;
    const missingGstinPurchases = eligiblePurchases.filter(
      (i) => i.gstTotal > 0 && !i.partyGstin.trim(),
    );
    const seenInvKeys = new Set<string>();
    const dupInvNumbers = new Set<string>();
    for (const inv of periodInvoices) {
      const key = `${inv.type}::${inv.invoiceNumber.trim().toLowerCase()}`;
      if (seenInvKeys.has(key)) dupInvNumbers.add(key);
      else seenInvKeys.add(key);
    }
    const matchedEligible = eligiblePurchases.filter((i) => i.reconcileStatus === 'matched');
    const unmatchedEligible = eligiblePurchases.filter((i) => i.reconcileStatus !== 'matched');
    const safeItc = round2(matchedEligible.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));
    const atRiskItc = round2(unmatchedEligible.reduce((s, i) => s + docSign(i) * i.gstTotal, 0));
    return {
      inputGst,
      blockedItc,
      rcmGst,
      outputGst,
      netGst,
      safeItc,
      atRiskItc,
      matched,
      mismatch,
      pending,
      unlockedPending,
      matchRate,
      purchaseCount: purchases.length,
      saleCount: sales.length,
      missingGstinPurchases,
      dupInvNumbers,
    };
  }, [periodInvoices]);

  // Live Safe vs At-Risk ITC & Cash GST Forecast (prefers uploaded GSTR-2B match when available)
  const itcForecast = useMemo(() => {
    let safeItc = summary.safeItc;
    let atRiskItc = summary.atRiskItc;
    let source: '2b' | 'books' = 'books';
    if (gstr2bResult) {
      source = '2b';
      const matched2b = round2(
        gstr2bResult.matched.reduce((s, m) => s + (m.inv.itcEligible !== false ? m.inv.gstTotal : 0), 0),
      );
      const mismatch2b = round2(
        gstr2bResult.amountMismatch.reduce((s, m) => s + (m.inv.itcEligible !== false ? m.inv.gstTotal : 0), 0),
      );
      const missing2b = round2(
        gstr2bResult.missingIn2b.reduce((s, inv) => s + (inv.itcEligible !== false ? inv.gstTotal : 0), 0),
      );
      safeItc = matched2b;
      atRiskItc = round2(mismatch2b + missing2b);
    }
    const booksCashNeeded = Math.max(0, summary.netGst);
    const safeCashNeeded = Math.max(0, round2(summary.outputGst - safeItc));
    const extraCashRisk = Math.max(0, round2(safeCashNeeded - booksCashNeeded));
    return { safeItc, atRiskItc, booksCashNeeded, safeCashNeeded, extraCashRisk, source };
  }, [summary.safeItc, summary.atRiskItc, summary.netGst, summary.outputGst, gstr2bResult]);

  // Sec 16(4) old-ITC deadline catcher across all earlier months
  const oldItcAlert = useMemo(() => {
    const today = new Date();
    const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const olderUnclaimed = invoices.filter(
      (inv) =>
        inv.type === 'purchase' &&
        inv.status !== 'draft' &&
        inv.itcEligible !== false &&
        inv.gstTotal > 0 &&
        inv.taxPeriod < period &&
        (inv.reconcileStatus === 'pending' || inv.reconcileStatus === 'mismatch'),
    );
    if (olderUnclaimed.length === 0) return null;

    let totalGst = 0;
    let oldestPeriod = olderUnclaimed[0].taxPeriod;
    let nearestDeadline: Date | null = null;

    for (const inv of olderUnclaimed) {
      totalGst += docSign(inv) * inv.gstTotal;
      if (inv.taxPeriod < oldestPeriod) oldestPeriod = inv.taxPeriod;
      const [yStr, mStr] = inv.invoiceDate.split('-');
      const y = Number(yStr);
      const m = Number(mStr);
      if (y && m) {
        // Indian GST Sec 16(4): 30th November following the end of the financial year
        const fyEndYear = m >= 4 ? y + 1 : y;
        const deadline = new Date(fyEndYear, 10, 30); // Nov 30
        if (!nearestDeadline || deadline.getTime() < nearestDeadline.getTime()) {
          nearestDeadline = deadline;
        }
      }
    }
    const cleanGst = round2(Math.max(0, totalGst));
    if (cleanGst <= 0) return null;
    const daysLeft = nearestDeadline
      ? Math.round((nearestDeadline.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24))
      : null;
    const deadlineLabel = nearestDeadline
      ? nearestDeadline.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
      : '';
    return {
      count: olderUnclaimed.length,
      totalGst: cleanGst,
      oldestPeriod,
      deadlineLabel,
      daysLeft,
      urgent: daysLeft !== null && daysLeft <= 60,
    };
  }, [invoices, period]);

  const buildSupplierFollowUpUrl = (
    inv: Invoice,
    reason: 'missing_2b' | 'mismatch',
    gstDiff?: number,
  ): string => {
    const shopLabel = shop.shopName || 'Our Shop';
    const invGst = formatINR(inv.gstTotal);
    const diffStr = gstDiff !== undefined ? formatINR(Math.abs(gstDiff)) : '';
    const msg =
      lang === 'hi'
        ? reason === 'missing_2b'
          ? `नमस्ते ${inv.partyName},\n${shopLabel} की ओर से अनुरोध है कि कृपया हमारे खरीद बिल ${inv.invoiceNumber} (तारीख: ${inv.invoiceDate}, GST: ${invGst}) को अपने GSTR-1 में अपलोड करें ताकि हमें इसका GST इनपुट क्रेडिट (ITC) समय पर मिल सके। धन्यवाद।`
          : `नमस्ते ${inv.partyName},\nबिल ${inv.invoiceNumber} (तारीख: ${inv.invoiceDate}) में हमारी बुक्स का GST ${invGst} है, जबकि GSTR-2B में ${diffStr} का अंतर दिख रहा है। कृपया अपना GSTR-1 चेक करके सही जानकारी अपडेट करें। धन्यवाद — ${shopLabel}।`
        : reason === 'missing_2b'
          ? `Hi ${inv.partyName},\nGreetings from ${shopLabel}. Purchase bill ${inv.invoiceNumber} (Date: ${inv.invoiceDate}, GST: ${invGst}) is not yet showing in our GSTR-2B. Please upload it in your GSTR-1 so we can claim eligible ITC on time. Thank you.`
          : `Hi ${inv.partyName},\nGreetings from ${shopLabel}. For bill ${inv.invoiceNumber} (Date: ${inv.invoiceDate}), our books show GST ${invGst}, which differs by ${diffStr} in GSTR-2B. Please verify and update your GSTR-1. Thank you.`;
    return buildWhatsAppUrl(msg);
  };

  useEffect(() => {
    if (snapshot) {
      setGstr2bItcClaimed(snapshot.gstr2bItcClaimed.toFixed(2));
      setGstr1OutputReported(snapshot.gstr1OutputReported.toFixed(2));
      const fallbackNet = Math.max(0, round2(snapshot.gstr1OutputReported - snapshot.gstr2bItcClaimed));
      setGstr3bNetPaid(
        (typeof snapshot.gstr3bNetPaid === 'number' ? snapshot.gstr3bNetPaid : fallbackNet).toFixed(2),
      );
      setCaName(snapshot.caName || '');
      setCaFiledDate(snapshot.caFiledDate || '');
      setCaArn(snapshot.caArn || '');
      setRemarks(snapshot.remarks || '');
    } else {
      setGstr2bItcClaimed(Math.max(0, summary.inputGst).toFixed(2));
      setGstr1OutputReported(Math.max(0, summary.outputGst).toFixed(2));
      setGstr3bNetPaid(Math.max(0, summary.netGst).toFixed(2));
      setCaName('');
      setCaFiledDate('');
      setCaArn('');
      setRemarks('');
    }
    setEditingRefId(null);
    setGstr2bResult(null);
    setGstr2bError('');
    setGstr2bFileName('');
  }, [snapshot, period, summary.inputGst, summary.outputGst, summary.netGst]);

  const caItcNum = Math.max(0, parseFloat(gstr2bItcClaimed) || 0);
  const caOutputNum = Math.max(0, parseFloat(gstr1OutputReported) || 0);
  const caNetNum = Math.max(0, parseFloat(gstr3bNetPaid) || 0);
  const booksNetPayable = Math.max(0, summary.netGst);

  const itcDiff = round2(caItcNum - summary.inputGst);
  const outputDiff = round2(caOutputNum - summary.outputGst);
  const netDiff = round2(caNetNum - booksNetPayable);

  const hasItcVariance = Math.abs(itcDiff) > GST_ROUND_OFF_TOLERANCE;
  const hasOutputVariance = Math.abs(outputDiff) > GST_ROUND_OFF_TOLERANCE;
  const hasNetVariance = Math.abs(netDiff) > GST_ROUND_OFF_TOLERANCE;
  const hasAnyDiff = hasItcVariance || hasOutputVariance || hasNetVariance || summary.mismatch > 0;
  const isFiled = snapshot?.filingStatus === 'filed';

  const explainVariance = (kind: 'itc' | 'output' | 'net', diff: number): string => {
    if (Math.abs(diff) <= GST_ROUND_OFF_TOLERANCE) {
      if (Math.abs(diff) >= 0.01) {
        const signed = `${diff > 0 ? '+' : ''}${formatINR(diff)}`;
        return lang === 'hi'
          ? `सही मेल खाता है (${signed} राउंड-ऑफ के अंदर)।`
          : `Matches your records (within ${signed} round-off).`;
      }
      return lang === 'hi' ? 'सही मेल खाता है।' : 'Matches your records.';
    }
    if (kind === 'itc') {
      if (diff < 0) {
        return lang === 'hi'
          ? `CA ने ${formatINR(Math.abs(diff))} कम ITC लिया है — सप्लायर ने बिल अपलोड नहीं किया हो सकता है।`
          : `CA claimed ${formatINR(Math.abs(diff))} less ITC — check if a supplier missed uploading their bill.`;
      }
      return lang === 'hi'
        ? `CA ने ${formatINR(diff)} ज़्यादा ITC दिखाया है — नोटिस से बचने के लिए CA से बिल पक्का करें।`
        : `CA claimed ${formatINR(diff)} more ITC than your bills — verify with CA to avoid GST notice.`;
    }
    if (kind === 'output') {
      if (diff < 0) {
        return lang === 'hi'
          ? `CA ने बिक्री पर ${formatINR(Math.abs(diff))} कम GST रिपोर्ट किया है — छूटा हुआ बिक्री बिल जाँचें।`
          : `CA reported ${formatINR(Math.abs(diff))} less sales GST — verify no sale bill was missed.`;
      }
      return lang === 'hi'
        ? `CA ने बिक्री पर ${formatINR(diff)} ज़्यादा GST रिपोर्ट किया है — डुप्लीकेट या अतिरिक्त बिल जाँचें।`
        : `CA reported ${formatINR(diff)} more sales GST than your books — check for extra/duplicate entry.`;
    }
    return diff > 0
      ? lang === 'hi'
        ? `CA द्वारा ${formatINR(diff)} ज़्यादा नकद GST भरा गया है।`
        : `CA paid ${formatINR(diff)} more net tax than your books show.`
      : lang === 'hi'
        ? `CA द्वारा ${formatINR(Math.abs(diff))} कम नकद GST भरा गया है — पिछला क्रेडिट जाँचें।`
        : `CA paid ${formatINR(Math.abs(diff))} less net tax — confirm if old ITC credit was adjusted.`;
  };

  const waMessage = useMemo(() => {
    const flagged = periodInvoices.filter((i) => i.reconcileStatus === 'mismatch');
    const lines =
      lang === 'hi'
        ? [
            `नमस्ते${caName.trim() ? ` ${caName.trim()}` : ''},`,
            `*${shop.shopName}* — GST मिलान जाँच (${formatPeriodLabel(period)})`,
            shop.gstin ? `GSTIN: ${shop.gstin}` : null,
            '',
            `• खरीद ITC (GSTR-2B): मेरा खाता ${formatINR(summary.inputGst)} | CA ${formatINR(caItcNum)} | अंतर ${itcDiff >= 0 ? '+' : ''}${formatINR(itcDiff)}`,
            `• बिक्री GST (GSTR-1): मेरा खाता ${formatINR(summary.outputGst)} | CA ${formatINR(caOutputNum)} | अंतर ${outputDiff >= 0 ? '+' : ''}${formatINR(outputDiff)}`,
            `• देय GST (GSTR-3B): मेरा खाता ${formatINR(booksNetPayable)} | CA ${formatINR(caNetNum)} | अंतर ${netDiff >= 0 ? '+' : ''}${formatINR(netDiff)}`,
            caArn ? `ARN: ${caArn}` : null,
            flagged.length > 0 ? '' : null,
            flagged.length > 0 ? `अंतर वाले बिल (${flagged.length}):` : null,
            ...flagged.slice(0, 8).map(
              (f) => `- ${f.invoiceNumber} (${f.partyName}): GST ${formatINR(f.gstTotal)}${f.notes ? ` — ${f.notes}` : ''}`,
            ),
            '',
            hasAnyDiff
              ? 'कृपया इन अंतरों को स्पष्ट करें ताकि भविष्य में कोई समस्या न हो। धन्यवाद!'
              : 'सब कुछ सही मेल खा रहा है। धन्यवाद!',
          ]
        : [
            `Hello${caName.trim() ? ` ${caName.trim()}` : ''},`,
            `*${shop.shopName}* — GST Reconciliation Check (${formatPeriodLabel(period)})`,
            shop.gstin ? `GSTIN: ${shop.gstin}` : null,
            '',
            `• Purchase ITC (GSTR-2B): Books ${formatINR(summary.inputGst)} | CA ${formatINR(caItcNum)} | Diff ${itcDiff >= 0 ? '+' : ''}${formatINR(itcDiff)}`,
            `• Sales GST (GSTR-1): Books ${formatINR(summary.outputGst)} | CA ${formatINR(caOutputNum)} | Diff ${outputDiff >= 0 ? '+' : ''}${formatINR(outputDiff)}`,
            `• Net Tax (GSTR-3B): Books ${formatINR(booksNetPayable)} | CA ${formatINR(caNetNum)} | Diff ${netDiff >= 0 ? '+' : ''}${formatINR(netDiff)}`,
            caArn ? `ARN: ${caArn}` : null,
            flagged.length > 0 ? '' : null,
            flagged.length > 0 ? `Flagged bills (${flagged.length}):` : null,
            ...flagged.slice(0, 8).map(
              (f) => `- ${f.invoiceNumber} (${f.partyName}): GST ${formatINR(f.gstTotal)}${f.notes ? ` — ${f.notes}` : ''}`,
            ),
            '',
            hasAnyDiff
              ? 'Please review these differences and confirm before filing. Thank you!'
              : 'Everything matches our books. Thank you!',
          ];
    return lines.filter((x): x is string => x !== null).join('\n');
  }, [
    lang,
    caName,
    shop.shopName,
    shop.gstin,
    period,
    summary.inputGst,
    summary.outputGst,
    caItcNum,
    caOutputNum,
    caNetNum,
    booksNetPayable,
    itcDiff,
    outputDiff,
    netDiff,
    caArn,
    periodInvoices,
    hasAnyDiff,
  ]);

  const handleCopySummary = async () => {
    try {
      await navigator.clipboard.writeText(waMessage);
      setCopiedSummary(true);
      showToast(lang === 'hi' ? 'सारांश कॉपी हो गया।' : 'Summary copied.', 'success');
      window.setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      // clipboard blocked
    }
  };

  const handleSaveSnapshot = async (nextStatus: FilingStatus) => {
    setSavingSnap(true);
    try {
      await saveReconciliationPeriod(shop.id, period, {
        gstr2bItcClaimed: caItcNum,
        gstr1OutputReported: caOutputNum,
        gstr3bNetPaid: caNetNum,
        caName,
        caFiledDate,
        caArn,
        filingStatus: nextStatus,
        remarks,
        isExisting: Boolean(snapshot),
      });
      await onRefreshReconciliations();
      setConfirmFilePeriod(false);
      showToast(
        nextStatus === 'filed'
          ? lang === 'hi'
            ? `${formatPeriodLabel(period)} फाइल व लॉक हो गया।`
            : `${formatPeriodLabel(period)} saved as filed & locked.`
          : lang === 'hi'
            ? 'CA मिलान प्रगति सेव हो गई।'
            : 'CA reconciliation progress saved.',
        'success',
      );
    } finally {
      setSavingSnap(false);
    }
  };

  const handleExport = () => {
    exportCaComparisonCsv({
      shopName: shop.shopName,
      gstin: shop.gstin,
      period,
      booksInputItc: summary.inputGst,
      booksOutputGst: summary.outputGst,
      booksNetPayable,
      caGstr2bItc: caItcNum,
      caGstr1Output: caOutputNum,
      caGstr3bNetPaid: caNetNum,
      caName,
      caFiledDate,
      caArn,
      filingStatus: snapshot?.filingStatus || 'not_checked',
      remarks,
      invoices: periodInvoices,
    });
    showToast(
      lang === 'hi' ? 'CA तुलना रिपोर्ट डाउनलोड हो गई।' : 'CA comparison CSV exported.',
      'success',
    );
  };

  const handleExportGstr1 = () => {
    exportGstr1PackCsv({
      shopName: shop.shopName,
      gstin: shop.gstin,
      periodLabel: exportLabel,
      fileKey: exportFileKey,
      invoices: exportInvoices,
    });
    showToast(
      lang === 'hi'
        ? `GSTR-1 और HSN रिपोर्ट (${exportLabel}) डाउनलोड हो गई।`
        : `GSTR-1 + HSN Pack (${exportLabel}) downloaded for Excel.`,
      'success',
    );
  };

  const handleExportGstr3b = () => {
    exportGstr3bSummaryCsv({
      shopName: shop.shopName,
      gstin: shop.gstin,
      periodLabel: exportLabel,
      fileKey: exportFileKey,
      filingFrequency: shop.filingFrequency || 'monthly',
      invoices: exportInvoices,
      caArn: effectiveExportScope === 'month' ? caArn : undefined,
      caName: effectiveExportScope === 'month' ? caName : undefined,
    });
    showToast(
      lang === 'hi'
        ? `GSTR-3B सारांश (${exportLabel}) डाउनलोड हो गया।`
        : `GSTR-3B Summary (${exportLabel}) downloaded for Excel.`,
      'success',
    );
  };

  const handleExportTally = () => {
    exportTallyRegisterCsv(exportLabel, exportFileKey, exportInvoices);
    showToast(
      lang === 'hi'
        ? `Tally / Excel बिल रजिस्टर (${exportLabel}) डाउनलोड हो गया।`
        : `Tally / Excel Register (${exportLabel}) downloaded.`,
      'success',
    );
  };

  const handleInvoiceMatchUpdate = async (
    inv: Invoice,
    nextReconcile: ReconcileStatus,
    lock = false,
    overrideRef?: string,
    overrideNotes?: string,
  ) => {
    if (isFiled) {
      showToast(
        lang === 'hi'
          ? 'यह महीना फाइल व लॉक है — अब बिल नहीं बदल सकते।'
          : 'This month is filed & locked — bills cannot be changed.',
        'error',
      );
      return;
    }
    setUpdatingInvId(inv.id);
    try {
      await updateInvoiceReconciliation(
        shop.id,
        inv.id,
        lock ? 'reconciled' : 'posted',
        nextReconcile,
        overrideRef !== undefined ? overrideRef : inv.gstrRef,
        overrideNotes !== undefined ? overrideNotes : inv.notes,
        {
          invoiceNumber: inv.invoiceNumber,
          partyName: inv.partyName,
          taxPeriod: inv.taxPeriod,
          grandTotal: inv.grandTotal,
        },
      );
      await onRefreshInvoices();
      setInvoiceToLock(null);
      setEditingRefId(null);
      if (lock) {
        showToast(
          lang === 'hi'
            ? `${inv.invoiceNumber} लॉक हो गया।`
            : `${inv.invoiceNumber} reconciled & locked.`,
          'success',
        );
      } else if (overrideRef !== undefined || overrideNotes !== undefined) {
        showToast(lang === 'hi' ? 'रेफ़रेंस व नोट सेव हुए।' : 'Reference & note saved.', 'success');
      }
    } finally {
      setUpdatingInvId(null);
    }
  };

  const handleBulkMatchPending = async () => {
    if (isFiled || summary.unlockedPending.length === 0) return;
    setBulkMatching(true);
    try {
      await Promise.all(
        summary.unlockedPending.map((inv) =>
          updateInvoiceReconciliation(shop.id, inv.id, 'posted', 'matched', inv.gstrRef, inv.notes),
        ),
      );
      await onRefreshInvoices();
      showToast(
        lang === 'hi'
          ? `${summary.unlockedPending.length} बिल मिलान चिह्नित हुए।`
          : `Marked ${summary.unlockedPending.length} pending bills as matched.`,
        'success',
      );
    } finally {
      setBulkMatching(false);
    }
  };

  const handleGstr2bUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setGstr2bError('');
    setGstr2bResult(null);
    setReading2b(true);
    setGstr2bFileName(file.name);
    try {
      const entries = await extractGstr2bFromFile(file);
      const result = matchGstr2bWithPurchases(entries, periodInvoices);
      setGstr2bResult(result);
      setStep('bills');
      showToast(
        lang === 'hi'
          ? `GSTR-2B पढ़ा गया: ${result.matched.length} मेल खाए, ${result.amountMismatch.length + result.missingIn2b.length} की जाँच करें।`
          : `GSTR-2B matched: ${result.matched.length} matched, ${result.amountMismatch.length + result.missingIn2b.length} flagged.`,
        'success',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not read GSTR-2B file.';
      setGstr2bError(msg);
      showToast(msg, 'error');
    } finally {
      setReading2b(false);
    }
  };

  const handleApplyGstr2bMatches = async () => {
    if (isFiled || !gstr2bResult) return;
    setApplying2b(true);
    try {
      const updates: Promise<void>[] = [];
      for (const m of gstr2bResult.matched) {
        if (m.inv.status === 'reconciled') continue;
        updates.push(
          updateInvoiceReconciliation(
            shop.id,
            m.inv.id,
            'posted',
            'matched',
            m.inv.gstrRef || `GSTR-2B:${period}`,
            m.inv.notes || 'Auto-matched with GSTR-2B',
          ),
        );
      }
      for (const m of gstr2bResult.amountMismatch) {
        if (m.inv.status === 'reconciled') continue;
        updates.push(
          updateInvoiceReconciliation(
            shop.id,
            m.inv.id,
            'posted',
            'mismatch',
            m.inv.gstrRef || `GSTR-2B:${period}`,
            `GSTR-2B GST is ${formatINR(m.entry.totalGst)} (diff ${m.gstDiff > 0 ? '+' : ''}${formatINR(m.gstDiff)})`,
          ),
        );
      }
      for (const inv of gstr2bResult.missingIn2b) {
        if (inv.status === 'reconciled') continue;
        updates.push(
          updateInvoiceReconciliation(
            shop.id,
            inv.id,
            'posted',
            'mismatch',
            inv.gstrRef || '',
            'Not found in GSTR-2B — ITC at risk, check with supplier',
          ),
        );
      }
      await Promise.all(updates);
      setGstr2bItcClaimed(gstr2bResult.total2bGst.toFixed(2));
      await onRefreshInvoices();
      showToast(
        lang === 'hi'
          ? `GSTR-2B मिलान लागू हुआ (${updates.length} बिल अपडेट)।`
          : `Applied GSTR-2B matching to ${updates.length} purchase bills.`,
        'success',
      );
    } finally {
      setApplying2b(false);
    }
  };

  const filteredBills = useMemo(() => {
    const q = billSearch.trim().toLowerCase();
    return periodInvoices.filter((inv) => {
      if (billFilter === 'purchase' && inv.type !== 'purchase') return false;
      if (billFilter === 'sale' && inv.type !== 'sale') return false;
      if (billFilter === 'pending' && inv.reconcileStatus !== 'pending') return false;
      if (billFilter === 'mismatch' && inv.reconcileStatus !== 'mismatch') return false;
      if (!q) return true;
      return (
        inv.partyName.toLowerCase().includes(q) ||
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.partyGstin.toLowerCase().includes(q) ||
        inv.gstrRef.toLowerCase().includes(q)
      );
    });
  }, [periodInvoices, billFilter, billSearch]);

  // History rows: combine saved snapshots + any month with posted invoices
  const historyRows = useMemo(() => {
    const periodSet = new Set<string>();
    for (const r of reconciliations) periodSet.add(r.period);
    for (const inv of invoices) {
      if (inv.status !== 'draft') periodSet.add(inv.taxPeriod);
    }
    return Array.from(periodSet)
      .sort((a, b) => b.localeCompare(a))
      .map((p) => {
        const snap = reconciliations.find((r) => r.period === p) || null;
        const pInvs = invoices.filter((i) => i.taxPeriod === p && i.status !== 'draft');
        const input = round2(
          pInvs.filter((i) => i.type === 'purchase').reduce((s, i) => s + docSign(i) * i.gstTotal, 0),
        );
        const output = round2(
          pInvs.filter((i) => i.type === 'sale').reduce((s, i) => s + docSign(i) * i.gstTotal, 0),
        );
        const booksNet = Math.max(0, round2(output - input));
        const caNet = snap
          ? typeof snap.gstr3bNetPaid === 'number'
            ? snap.gstr3bNetPaid
            : Math.max(0, round2(snap.gstr1OutputReported - snap.gstr2bItcClaimed))
          : null;
        const diff = caNet !== null ? round2(caNet - booksNet) : null;
        const mismatchBills = pInvs.filter((i) => i.reconcileStatus === 'mismatch').length;
        return {
          period: p,
          snap,
          billCount: pInvs.length,
          mismatchBills,
          booksNet,
          caNet,
          diff,
        };
      });
  }, [reconciliations, invoices]);

  const activePeriodOptions = useMemo(() => {
    const s = new Set(periods);
    s.add(period);
    return Array.from(s).sort((a, b) => b.localeCompare(a));
  }, [periods, period]);

  return (
    <div className="space-y-5">
      {/* Header & Simple Month Navigation */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink tracking-tight">
            {t('gst_reconcile_title')}
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">{t('gst_reconcile_sub')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center bg-surface border border-border-hair rounded-xl h-11 overflow-hidden">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => setPeriod((p) => shiftPeriod(p, -1))}
              className="w-10 h-11 flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-subtle transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              aria-label="Select GST month"
              className="h-11 px-2 bg-transparent text-sm font-semibold text-ink focus:outline-none cursor-pointer"
            >
              {activePeriodOptions.map((p) => (
                <option key={p} value={p}>
                  {formatPeriodLabel(p)}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => setPeriod((p) => shiftPeriod(p, 1))}
              className="w-10 h-11 flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-subtle transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <input
            ref={gstr2bInputRef}
            type="file"
            accept=".csv,text/csv,application/pdf,image/jpeg,image/png,image/webp"
            onChange={handleGstr2bUpload}
            className="hidden"
          />
          <button
            type="button"
            disabled={reading2b}
            onClick={() => gstr2bInputRef.current?.click()}
            className="h-11 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {reading2b ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {reading2b
              ? lang === 'hi'
                ? 'GSTR-2B पढ़ा जा रहा...'
                : 'Reading GSTR-2B...'
              : lang === 'hi'
                ? 'GSTR-2B अपलोड'
                : 'Upload GSTR-2B'}
          </button>

          <button
            type="button"
            onClick={handleExport}
            className="h-11 px-4 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4 text-brand" />
            {t('export_csv')}
          </button>
        </div>
      </div>

      {/* GSTR-2B Upload Error or Match Results Panel */}
      {gstr2bError && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-danger-soft text-danger text-xs font-medium border border-danger/20"
        >
          {gstr2bError}
        </div>
      )}

      {gstr2bResult && (
        <div className="bg-surface border border-brand/25 rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-ink">
                {lang === 'hi' ? 'GSTR-2B ऑटो-मिलान रिपोर्ट' : 'GSTR-2B Auto-Match Summary'}
              </p>
              <p className="text-xs text-ink-muted mt-0.5 font-mono">
                {gstr2bFileName} · {gstr2bResult.total2bCount} bills · Total GST{' '}
                {formatINR(gstr2bResult.total2bGst)}
              </p>
            </div>
            {!isFiled && (
              <button
                type="button"
                disabled={applying2b}
                onClick={handleApplyGstr2bMatches}
                className="h-10 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-50 whitespace-nowrap self-start sm:self-center"
              >
                {applying2b
                  ? lang === 'hi'
                    ? 'लागू हो रहा...'
                    : 'Applying...'
                  : lang === 'hi'
                    ? 'मिलान बिलों पर लागू करें'
                    : 'Apply Matches to Books'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-3 rounded-xl bg-brand-soft/60 border border-brand/20">
              <p className="text-ink-muted">{lang === 'hi' ? 'सही मिलान' : 'Matched'}</p>
              <p className="font-mono tabular-nums text-lg font-bold text-brand mt-0.5">
                {gstr2bResult.matched.length}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-warn-soft/70 border border-warn/25">
              <p className="text-ink-muted">{lang === 'hi' ? 'GST अंतर' : 'Tax Mismatch'}</p>
              <p className="font-mono tabular-nums text-lg font-bold text-warn mt-0.5">
                {gstr2bResult.amountMismatch.length}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-danger-soft/70 border border-danger/20">
              <p className="text-ink-muted">
                {lang === 'hi' ? 'GSTR-2B में नहीं' : 'Missing in 2B'}
              </p>
              <p className="font-mono tabular-nums text-lg font-bold text-danger mt-0.5">
                {gstr2bResult.missingIn2b.length}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-surface-subtle border border-border-hair">
              <p className="text-ink-muted">
                {lang === 'hi' ? 'खाते में नहीं' : 'Missing in Books'}
              </p>
              <p className="font-mono tabular-nums text-lg font-bold text-ink mt-0.5">
                {gstr2bResult.missingInBooks.length}
              </p>
            </div>
          </div>

          {gstr2bResult.amountMismatch.length > 0 && (
            <div className="pt-2 border-t border-border-hair space-y-1.5">
              <p className="text-xs font-semibold text-warn">
                {lang === 'hi'
                  ? 'GST अंतर वाले बिल (सप्लायर से सुधारने के लिए WhatsApp करें):'
                  : 'Tax mismatch bills (one-tap WhatsApp follow-up):'}
              </p>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {gstr2bResult.amountMismatch.slice(0, 15).map((m) => (
                  <div
                    key={m.inv.id}
                    className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-lg bg-warn-soft/50 border border-warn/20 text-[11px]"
                  >
                    <span className="font-mono text-ink min-w-0 truncate">
                      {m.inv.invoiceNumber} · {m.inv.partyName} · diff {m.gstDiff > 0 ? '+' : ''}
                      {formatINR(m.gstDiff)}
                    </span>
                    <a
                      href={buildSupplierFollowUpUrl(m.inv, 'mismatch', m.gstDiff)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-7 px-2.5 rounded-lg bg-[#167A4B] text-white text-[11px] font-semibold inline-flex items-center gap-1 hover:opacity-90 whitespace-nowrap shrink-0"
                    >
                      <MessageCircle className="w-3 h-3" />
                      {lang === 'hi' ? 'सप्लायर को भेजें' : 'Ask Supplier'}
                    </a>
                  </div>
                ))}
              </div>
            </div>
          )}

          {gstr2bResult.missingIn2b.length > 0 && (
            <div className="pt-2 border-t border-border-hair space-y-1.5">
              <p className="text-xs font-semibold text-danger">
                {lang === 'hi'
                  ? 'ये बिल GSTR-2B में नहीं दिखे (फंसा हुआ ITC वापस पाएँ):'
                  : 'Missing in GSTR-2B (claim stuck ITC via WhatsApp):'}
              </p>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {gstr2bResult.missingIn2b.slice(0, 15).map((inv) => (
                  <div
                    key={inv.id}
                    className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-lg bg-danger-soft/50 border border-danger/20 text-[11px]"
                  >
                    <span className="font-mono text-ink min-w-0 truncate">
                      {inv.invoiceNumber} · {inv.partyName} · GST {formatINR(inv.gstTotal)}
                    </span>
                    <a
                      href={buildSupplierFollowUpUrl(inv, 'missing_2b')}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-7 px-2.5 rounded-lg bg-[#167A4B] text-white text-[11px] font-semibold inline-flex items-center gap-1 hover:opacity-90 whitespace-nowrap shrink-0"
                    >
                      <MessageCircle className="w-3 h-3" />
                      {lang === 'hi' ? 'फ़ाइल करने को कहें' : 'Follow up'}
                    </a>
                  </div>
                ))}
              </div>
            </div>
          )}

          {gstr2bResult.missingInBooks.length > 0 && (
            <div className="pt-2 border-t border-border-hair space-y-1.5">
              <p className="text-xs font-semibold text-ink">
                {lang === 'hi'
                  ? 'ये बिल GSTR-2B में हैं पर आपके खाते में नहीं:'
                  : 'Present in GSTR-2B but not yet uploaded to your books:'}
              </p>
              <div className="space-y-1 max-h-36 overflow-y-auto">
                {gstr2bResult.missingInBooks.slice(0, 15).map((e, i) => (
                  <p key={i} className="text-[11px] font-mono text-ink-muted">
                    • {e.invoiceNumber} · {e.supplierName || e.supplierGstin || 'Supplier'} · GST{' '}
                    {formatINR(e.totalGst)}
                  </p>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sec 16(4) Old Unclaimed ITC Miss Catcher */}
      {oldItcAlert && (
        <div
          role="status"
          className={`p-3.5 sm:px-5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            oldItcAlert.urgent
              ? 'bg-danger-soft border-danger/25 text-danger'
              : 'bg-warn-soft border-warn/30 text-warn'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="text-xs min-w-0">
              <p className="font-semibold text-ink">
                {lang === 'hi'
                  ? `पुराने महीनों का ${formatINR(oldItcAlert.totalGst)} ITC अभी अन-मैच्ड है (${oldItcAlert.count} बिल)`
                  : `${formatINR(oldItcAlert.totalGst)} ITC from earlier months is still unclaimed (${oldItcAlert.count} ${oldItcAlert.count === 1 ? 'bill' : 'bills'})`}
              </p>
              <p className="text-[11px] text-ink-muted mt-0.5">
                {oldItcAlert.daysLeft !== null
                  ? oldItcAlert.daysLeft < 0
                    ? lang === 'hi'
                      ? `ध्यान दें: Sec 16(4) अंतिम तारीख (${oldItcAlert.deadlineLabel}) बीत चुकी है — CA से तुरंत जाँच कराएँ।`
                      : `Sec 16(4) claim deadline (${oldItcAlert.deadlineLabel}) has passed — check with your CA immediately.`
                    : lang === 'hi'
                      ? `Sec 16(4) अंतिम तारीख: ${oldItcAlert.deadlineLabel} (${oldItcAlert.daysLeft} दिन बाकी) — समय रहते बिल मिलाएँ।`
                      : `Sec 16(4) claim deadline: ${oldItcAlert.deadlineLabel} (${oldItcAlert.daysLeft} days left) — match before ITC expires.`
                  : lang === 'hi'
                    ? 'पुराने पेंडिंग खरीद बिलों को CA के साथ समय रहते मिलाएँ।'
                    : 'Match pending older purchase bills before the statutory claim window closes.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setPeriod(oldItcAlert.oldestPeriod);
              setStep('bills');
              setBillFilter('purchase');
            }}
            className="h-9 px-3.5 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            {lang === 'hi'
              ? `${formatPeriodLabel(oldItcAlert.oldestPeriod)} देखें`
              : `Review ${formatPeriodLabel(oldItcAlert.oldestPeriod)}`}
          </button>
        </div>
      )}

      {/* Clear Plain-Language Verdict Banner */}
      {periodInvoices.length === 0 && !snapshot ? (
        <div className="p-4 sm:p-5 rounded-2xl bg-surface border border-border-hair flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <FileCheck2 className="w-5 h-5 text-ink-muted shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-ink">{t('rec_verdict_empty')}</p>
              <p className="text-xs text-ink-muted mt-0.5">{t('rec_verdict_empty_sub')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onNavigateInvoices}
            className="h-10 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            {t('upload_invoice')}
          </button>
        </div>
      ) : isFiled ? (
        <div className="p-4 sm:p-5 rounded-2xl bg-brand-soft border border-brand/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-brand shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-brand">
                {t('rec_status_filed')} · {formatPeriodLabel(period)}
              </p>
              <p className="text-xs text-ink mt-0.5 font-mono">
                {caArn ? `ARN: ${caArn}` : 'No ARN saved'}
                {caFiledDate ? ` · Filed ${caFiledDate}` : ''}
                {caName ? ` · CA: ${caName}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCopySummary}
            className="h-10 px-3.5 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            {copiedSummary ? <Check className="w-3.5 h-3.5 text-brand" /> : <Copy className="w-3.5 h-3.5" />}
            Copy Proof
          </button>
        </div>
      ) : hasAnyDiff ? (
        <div className="p-4 sm:p-5 rounded-2xl bg-danger-soft border border-danger/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-danger">{t('rec_verdict_diff')}</p>
              <p className="text-xs text-ink-muted mt-0.5">{t('rec_verdict_diff_sub')}</p>
            </div>
          </div>
          <a
            href={buildWhatsAppUrl(waMessage)}
            target="_blank"
            rel="noopener noreferrer"
            className="h-10 px-4 rounded-xl bg-[#167A4B] text-white text-xs font-semibold hover:opacity-90 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            <MessageCircle className="w-4 h-4" />
            {t('rec_ask_ca_wa')}
          </a>
        </div>
      ) : (
        <div className="p-4 sm:p-5 rounded-2xl bg-brand-soft border border-brand/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-brand shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-brand">{t('rec_verdict_all_good')}</p>
              <p className="text-xs text-ink-muted mt-0.5">{t('rec_verdict_all_good_sub')}</p>
            </div>
          </div>
          <span className="font-mono tabular-nums text-xs font-semibold text-brand whitespace-nowrap shrink-0">
            {summary.matched}/{periodInvoices.length} {t('matched')}
          </span>
        </div>
      )}

      {/* Unposted Drafts Warning */}
      {periodDrafts.length > 0 && (
        <div className="px-4 py-3 rounded-xl bg-warn-soft border border-warn/20 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <span className="text-ink font-medium">
            <span className="font-mono font-bold text-warn">{periodDrafts.length}</span>{' '}
            {t('rec_drafts_warn')}
          </span>
          <button
            type="button"
            onClick={onNavigateInvoices}
            className="font-semibold text-warn hover:underline whitespace-nowrap self-start sm:self-center"
          >
            {t('review_drafts')}
          </button>
        </div>
      )}

      {/* Simple 3-Step Navigation Tabs */}
      <div className="grid grid-cols-3 p-1 rounded-xl bg-surface-subtle gap-1">
        <button
          type="button"
          onClick={() => setStep('compare')}
          className={`h-11 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate px-2 ${
            step === 'compare' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
          }`}
        >
          {t('rec_step_compare')}
        </button>
        <button
          type="button"
          onClick={() => setStep('bills')}
          className={`h-11 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate px-2 ${
            step === 'bills' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
          }`}
        >
          {t('rec_step_bills')}
          {summary.pending + summary.mismatch > 0 ? ` (${summary.pending + summary.mismatch})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setStep('history')}
          className={`h-11 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate px-2 ${
            step === 'history' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
          }`}
        >
          {t('rec_step_history')} ({historyRows.length})
        </button>
      </div>

      {/* STEP 1: My Books vs CA Filed Return */}
      {step === 'compare' && (
        <div className="bg-surface border border-border-hair rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-border-hair flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-ink">
                {t('portal_vs_books')}
              </h2>
              <p className="text-xs text-ink-muted mt-0.5">
                {formatPeriodLabel(period)} · {summary.purchaseCount} {t('tab_purchase')} ·{' '}
                {summary.saleCount} {t('tab_sale')}
              </p>
            </div>
            {!isFiled && (
              <button
                type="button"
                onClick={() => {
                  setGstr2bItcClaimed(Math.max(0, summary.inputGst).toFixed(2));
                  setGstr1OutputReported(Math.max(0, summary.outputGst).toFixed(2));
                  setGstr3bNetPaid(Math.max(0, summary.netGst).toFixed(2));
                }}
                className="h-9 px-3 rounded-lg bg-canvas border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle whitespace-nowrap self-start sm:self-center"
              >
                {t('rec_copy_books')}
              </button>
            )}
          </div>

          {/* Safe vs At-Risk ITC + Cash GST Forecast + 3-Point Pre-Filing Health Check */}
          {periodInvoices.length > 0 && (
            <div className="px-5 py-4 border-b border-border-hair bg-canvas/50 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-surface border border-brand/20">
                  <p className="text-[11px] text-ink-muted">
                    {lang === 'hi' ? 'सुरक्षित ITC (मैच्ड)' : 'Safe ITC (Matched)'}
                  </p>
                  <p className="font-mono tabular-nums text-base font-bold text-brand mt-0.5">
                    {formatINR(itcForecast.safeItc)}
                  </p>
                  <p className="text-[10px] text-ink-muted mt-0.5">
                    {itcForecast.source === '2b'
                      ? lang === 'hi'
                        ? 'अपलोड किए गए GSTR-2B के आधार पर'
                        : 'Confirmed in uploaded GSTR-2B'
                      : lang === 'hi'
                        ? 'मैच मार्क किए गए खरीद बिलों से'
                        : 'From bills marked Matched'}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-surface border border-warn/30">
                  <p className="text-[11px] text-ink-muted">
                    {lang === 'hi' ? 'जोखिम / फंसा हुआ ITC' : 'At-Risk ITC (Unmatched)'}
                  </p>
                  <p
                    className={`font-mono tabular-nums text-base font-bold mt-0.5 ${
                      itcForecast.atRiskItc > 0 ? 'text-warn' : 'text-ink'
                    }`}
                  >
                    {formatINR(itcForecast.atRiskItc)}
                  </p>
                  <p className="text-[10px] text-ink-muted mt-0.5">
                    {itcForecast.atRiskItc > 0
                      ? lang === 'hi'
                        ? 'सप्लायर द्वारा GSTR-1 डालने पर मिलेगा'
                        : 'Follow up with suppliers to unlock'
                      : lang === 'hi'
                        ? 'कोई अन-मैच्ड ITC बाकी नहीं'
                        : 'All eligible ITC is matched'}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-surface border border-border-hair">
                  <p className="text-[11px] text-ink-muted">
                    {lang === 'hi' ? 'अनुमानित नकद GST तैयार रखें' : 'Cash GST to Keep Ready'}
                  </p>
                  <p className="font-mono tabular-nums text-base font-bold text-ink mt-0.5">
                    {formatINR(itcForecast.safeCashNeeded)}
                  </p>
                  <p className="text-[10px] text-ink-muted mt-0.5">
                    {itcForecast.extraCashRisk > 0
                      ? lang === 'hi'
                        ? `यदि बिल न मिलें तो +${formatINR(itcForecast.extraCashRisk)} अतिरिक्त नकद`
                        : `+${formatINR(itcForecast.extraCashRisk)} extra cash if unmatched bills stay missing`
                      : lang === 'hi'
                        ? 'कोई अतिरिक्त नकद सरप्राइज नहीं'
                        : 'Sales GST minus matched ITC'}
                  </p>
                </div>
              </div>

              {/* 3-Point Pre-Filing Confidence Health Check */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-[11px]">
                {(
                  [
                    {
                      ok: summary.dupInvNumbers.size === 0,
                      label:
                        summary.dupInvNumbers.size === 0
                          ? lang === 'hi'
                            ? 'कोई डुप्लीकेट बिल नहीं'
                            : 'No duplicate bills'
                          : lang === 'hi'
                            ? `${summary.dupInvNumbers.size} डुप्लीकेट बिल जाँचें`
                            : `${summary.dupInvNumbers.size} duplicate bill # found`,
                      goBills: true,
                    },
                    {
                      ok: summary.missingGstinPurchases.length === 0,
                      label:
                        summary.missingGstinPurchases.length === 0
                          ? lang === 'hi'
                            ? 'सभी सप्लायर GSTIN भरे हैं'
                            : 'All supplier GSTINs present'
                          : lang === 'hi'
                            ? `${summary.missingGstinPurchases.length} बिलों में GSTIN खाली`
                            : `${summary.missingGstinPurchases.length} bill(s) missing GSTIN`,
                      goBills: true,
                    },
                    {
                      ok: !hasItcVariance && !hasOutputVariance && !hasNetVariance,
                      label:
                        !hasItcVariance && !hasOutputVariance && !hasNetVariance
                          ? lang === 'hi'
                            ? `CA मिलान सही (₹${GST_ROUND_OFF_TOLERANCE} राउंड-ऑफ के अंदर)`
                            : `Books vs CA matched (within ₹${GST_ROUND_OFF_TOLERANCE} round-off)`
                          : lang === 'hi'
                            ? 'Books बनाम CA अंतर देखें'
                            : 'Books vs CA has variance',
                      goBills: false,
                    },
                  ] as const
                ).map((chk, idx) =>
                  chk.goBills && !chk.ok ? (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setStep('bills')}
                      className="inline-flex items-center gap-1.5 font-semibold text-warn hover:underline"
                    >
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      {chk.label}
                    </button>
                  ) : (
                    <span
                      key={idx}
                      className={`inline-flex items-center gap-1.5 font-semibold ${
                        chk.ok ? 'text-brand' : 'text-danger'
                      }`}
                    >
                      {chk.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      {chk.label}
                    </span>
                  ),
                )}
              </div>
            </div>
          )}

          {/* Desktop / Tablet Column Headers */}
          <div className="hidden md:grid md:grid-cols-12 gap-4 px-5 py-2.5 bg-canvas border-b border-border-hair text-xs font-semibold text-ink-muted">
            <div className="col-span-4">{t('rec_col_item')}</div>
            <div className="col-span-2 text-right">{t('rec_col_books')}</div>
            <div className="col-span-3 text-right">{t('rec_col_ca')} (₹)</div>
            <div className="col-span-3 text-right">{t('rec_col_diff')}</div>
          </div>

          {/* 3 Clean Comparison Rows */}
          <div className="divide-y divide-border-hair">
            {(
              [
                {
                  key: 'itc' as const,
                  label: t('rec_row_itc'),
                  sub:
                    summary.blockedItc > 0 || summary.rcmGst > 0
                      ? lang === 'hi'
                        ? `योग्य खरीद ITC${summary.blockedItc > 0 ? ` (${formatINR(summary.blockedItc)} ब्लॉक 17(5) हटाया)` : ''}${summary.rcmGst > 0 ? ` · RCM ${formatINR(summary.rcmGst)}` : ''}`
                        : `Eligible purchase ITC${summary.blockedItc > 0 ? ` (excludes ${formatINR(summary.blockedItc)} blocked 17(5))` : ''}${summary.rcmGst > 0 ? ` · RCM ${formatINR(summary.rcmGst)}` : ''}`
                      : lang === 'hi'
                        ? 'आपके पोस्ट किए खरीद बिल से'
                        : 'From your posted purchase bills',
                  books: summary.inputGst,
                  caValue: gstr2bItcClaimed,
                  setCaValue: setGstr2bItcClaimed,
                  diff: itcDiff,
                  hasVar: hasItcVariance,
                },
                {
                  key: 'output' as const,
                  label: t('rec_row_output'),
                  sub: lang === 'hi' ? 'आपके पोस्ट किए बिक्री बिल से' : 'From your posted sale bills',
                  books: summary.outputGst,
                  caValue: gstr1OutputReported,
                  setCaValue: setGstr1OutputReported,
                  diff: outputDiff,
                  hasVar: hasOutputVariance,
                },
                {
                  key: 'net' as const,
                  label: t('rec_row_net'),
                  sub:
                    summary.netGst < 0
                      ? lang === 'hi'
                        ? `अतिरिक्त ITC क्रेडिट: ${formatINR(Math.abs(summary.netGst))}`
                        : `Excess ITC credit carry-forward: ${formatINR(Math.abs(summary.netGst))}`
                      : lang === 'hi'
                        ? 'बिक्री GST घटा खरीद ITC'
                        : 'Output GST minus Purchase ITC',
                  books: booksNetPayable,
                  caValue: gstr3bNetPaid,
                  setCaValue: setGstr3bNetPaid,
                  diff: netDiff,
                  hasVar: hasNetVariance,
                },
              ]
            ).map((row) => (
              <div
                key={row.key}
                className={`p-4 sm:px-5 grid grid-cols-1 md:grid-cols-12 gap-3 md:gap-4 md:items-center ${
                  row.hasVar ? 'bg-warn-soft/45' : ''
                }`}
              >
                <div className="md:col-span-4 min-w-0">
                  <p className="text-sm font-semibold text-ink">{row.label}</p>
                  <p className="text-xs text-ink-muted mt-0.5">{row.sub}</p>
                </div>

                <div className="flex items-center justify-between md:block md:col-span-2 md:text-right">
                  <span className="text-xs text-ink-muted md:hidden">{t('rec_col_books')}</span>
                  <span className="font-mono tabular-nums text-sm font-semibold text-ink">
                    {formatINR(row.books)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 md:block md:col-span-3 md:text-right">
                  <span className="text-xs text-ink-muted md:hidden shrink-0">{t('rec_col_ca')}</span>
                  <input
                    type="number"
                    step="any"
                    min={0}
                    disabled={isFiled}
                    value={row.caValue}
                    onChange={(e) => row.setCaValue(e.target.value)}
                    aria-label={`${row.label} CA filed amount`}
                    className="w-40 md:w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono tabular-nums text-sm text-right text-ink disabled:bg-surface-subtle focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                  />
                </div>

                <div className="md:col-span-3 md:text-right">
                  <p
                    className={`font-mono tabular-nums text-sm font-bold inline-flex items-center gap-1 md:justify-end ${
                      row.hasVar ? 'text-danger' : 'text-brand'
                    }`}
                  >
                    {row.hasVar ? (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    )}
                    {Math.abs(row.diff) <= GST_ROUND_OFF_TOLERANCE
                      ? Math.abs(row.diff) >= 0.01
                        ? `${t('matched')} (${row.diff > 0 ? '+' : ''}${formatINR(row.diff)})`
                        : t('matched')
                      : `${row.diff > 0 ? '+' : ''}${formatINR(row.diff)}`}
                  </p>
                  <p className="text-[11px] text-ink-muted mt-0.5 leading-snug">
                    {explainVariance(row.key, row.diff)}
                  </p>
                </div>
              </div>
            ))}
          </div>

          {/* CA Filing Proof Details */}
          <div className="p-5 border-t border-border-hair bg-canvas/60 space-y-4">
            <h3 className="text-sm font-bold text-ink">{t('rec_ca_proof_title')}</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-ink mb-1">
                  {t('rec_ca_name')}
                </label>
                <input
                  type="text"
                  maxLength={100}
                  disabled={isFiled}
                  value={caName}
                  onChange={(e) => setCaName(e.target.value)}
                  placeholder="e.g. CA Rajesh Sharma"
                  className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair text-sm text-ink disabled:bg-surface-subtle"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-ink mb-1">
                  {t('rec_ca_date')}
                </label>
                <input
                  type="date"
                  disabled={isFiled}
                  value={caFiledDate}
                  onChange={(e) => setCaFiledDate(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink disabled:bg-surface-subtle"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-ink mb-1">
                  {t('rec_ca_arn')}
                </label>
                <input
                  type="text"
                  maxLength={60}
                  disabled={isFiled}
                  value={caArn}
                  onChange={(e) => setCaArn(e.target.value.toUpperCase())}
                  placeholder="e.g. AA2712260001234"
                  className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink disabled:bg-surface-subtle"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink mb-1">{t('notes_label')}</label>
              <input
                type="text"
                maxLength={500}
                disabled={isFiled}
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder={
                  lang === 'hi'
                    ? 'अंतर का कारण, चालान नंबर या CA से हुई बात लिखें...'
                    : 'Record reason for any difference, challan #, or CA confirmation note...'
                }
                className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink disabled:bg-surface-subtle"
              />
            </div>

            {/* Pre-Filing Confidence Checklist (computed automatically, zero extra effort) */}
            {periodInvoices.length > 0 && (
              <div className="pt-3 border-t border-border-hair">
                <p className="text-xs font-bold text-ink mb-2.5">
                  {lang === 'hi'
                    ? 'फाइलिंग से पहले 4 ज़रूरी जाँच'
                    : 'Pre-Filing Safety Check'}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-xs">
                  {(
                    [
                      {
                        ok: periodDrafts.length === 0,
                        label:
                          periodDrafts.length === 0
                            ? lang === 'hi'
                              ? 'इस महीने कोई अधूरा ड्राफ्ट नहीं'
                              : 'No unposted drafts this month'
                            : lang === 'hi'
                              ? `${periodDrafts.length} अधूरे ड्राफ्ट पोस्ट करना बाकी`
                              : `${periodDrafts.length} unposted draft bill(s)`,
                        actionLabel: periodDrafts.length > 0 ? t('review_drafts') : undefined,
                        onAction: () => onNavigateInvoices(),
                      },
                      {
                        ok: summary.missingGstinPurchases.length === 0,
                        label:
                          summary.missingGstinPurchases.length === 0
                            ? lang === 'hi'
                              ? 'सभी खरीद GST बिलों पर सप्लायर GSTIN है'
                              : 'All taxable purchase bills have GSTIN'
                            : lang === 'hi'
                              ? `${summary.missingGstinPurchases.length} खरीद बिल में GSTIN खाली है`
                              : `${summary.missingGstinPurchases.length} purchase bill(s) missing GSTIN`,
                        actionLabel:
                          summary.missingGstinPurchases.length > 0
                            ? lang === 'hi'
                              ? 'देखें'
                              : 'Check'
                            : undefined,
                        onAction: () => {
                          setBillFilter('purchase');
                          setStep('bills');
                        },
                      },
                      {
                        ok: summary.dupInvNumbers.size === 0,
                        label:
                          summary.dupInvNumbers.size === 0
                            ? lang === 'hi'
                              ? 'कोई डुप्लीकेट बिल नंबर नहीं मिला'
                              : 'No duplicate invoice numbers found'
                            : lang === 'hi'
                              ? `${summary.dupInvNumbers.size} डुप्लीकेट बिल नंबर मिले`
                              : `${summary.dupInvNumbers.size} duplicate invoice number(s)`,
                        actionLabel:
                          summary.dupInvNumbers.size > 0
                            ? lang === 'hi'
                              ? 'देखें'
                              : 'Review'
                            : undefined,
                        onAction: () => {
                          setBillFilter('all');
                          setStep('bills');
                        },
                      },
                      {
                        ok: summary.pending === 0 && summary.mismatch === 0,
                        label:
                          summary.pending === 0 && summary.mismatch === 0
                            ? lang === 'hi'
                              ? `सभी ${periodInvoices.length} बिल मिलान हो चुके हैं`
                              : `All ${periodInvoices.length} bills verified & matched`
                            : lang === 'hi'
                              ? `${summary.pending} बाकी · ${summary.mismatch} अंतर वाले बिल`
                              : `${summary.pending} pending · ${summary.mismatch} flagged bill(s)`,
                        actionLabel:
                          summary.pending > 0 || summary.mismatch > 0
                            ? lang === 'hi'
                              ? 'बिल जाँचें'
                              : 'Verify'
                            : undefined,
                        onAction: () => {
                          setBillFilter(summary.mismatch > 0 ? 'mismatch' : 'pending');
                          setStep('bills');
                        },
                      },
                    ]
                  ).map((check, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2 py-0.5">
                      <span
                        className={`inline-flex items-center gap-2 min-w-0 ${
                          check.ok ? 'text-ink-muted' : 'text-ink font-medium'
                        }`}
                      >
                        {check.ok ? (
                          <CheckCircle2 className="w-4 h-4 text-brand shrink-0" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
                        )}
                        <span className="truncate">{check.label}</span>
                      </span>
                      {check.actionLabel && (
                        <button
                          type="button"
                          onClick={check.onAction}
                          className="text-brand font-semibold hover:underline whitespace-nowrap shrink-0"
                        >
                          {check.actionLabel}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              {!isFiled && (
                <>
                  <button
                    type="button"
                    disabled={savingSnap}
                    onClick={() => handleSaveSnapshot('reviewed')}
                    className="h-11 px-4 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Save className="w-4 h-4" />
                    {t('save_summary')}
                  </button>
                  <button
                    type="button"
                    disabled={savingSnap}
                    onClick={() => setConfirmFilePeriod(true)}
                    className="h-11 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {t('mark_filed_lock')}
                  </button>
                </>
              )}
              <a
                href={buildWhatsAppUrl(waMessage)}
                target="_blank"
                rel="noopener noreferrer"
                className="h-11 px-4 rounded-xl bg-[#167A4B] text-white text-xs font-semibold hover:opacity-90 inline-flex items-center gap-2 whitespace-nowrap"
              >
                <MessageCircle className="w-4 h-4" />
                {t('rec_ask_ca_wa')}
              </a>
              <button
                type="button"
                onClick={handleCopySummary}
                className="h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {copiedSummary ? <Check className="w-4 h-4 text-brand" /> : <Copy className="w-4 h-4" />}
                {copiedSummary ? 'Copied' : t('copy_message')}
              </button>
            </div>
          </div>

          {/* Simple CA-Ready Export Pack */}
          <div className="p-5 border-t border-border-hair bg-surface space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h3 className="text-sm font-bold text-ink inline-flex items-center gap-1.5">
                  <FileSpreadsheet className="w-4 h-4 text-brand" />
                  {lang === 'hi' ? 'CA को भेजने के लिए रिपोर्ट डाउनलोड करें' : 'Download Pack for Your CA'}
                </h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  {lang === 'hi'
                    ? `${exportLabel} · ${exportInvoices.length} पोस्ट किए बिल · Excel और Tally में सीधे खुलती है`
                    : `${exportLabel} · ${exportInvoices.length} posted bill(s) · Opens cleanly in Excel & Tally`}
                </p>
              </div>
              {isQrmp && (
                <div className="inline-flex p-0.5 rounded-lg bg-surface-subtle border border-border-hair self-start sm:self-center">
                  <button
                    type="button"
                    onClick={() => setExportScope('month')}
                    className={`h-8 px-2.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                      exportScope === 'month' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted'
                    }`}
                  >
                    {lang === 'hi' ? 'यह महीना' : 'This Month'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportScope('quarter')}
                    className={`h-8 px-2.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                      exportScope === 'quarter' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted'
                    }`}
                  >
                    {lang === 'hi' ? `पूरा तिमाही (${quarterInfo.label})` : `Full Quarter (${quarterInfo.label})`}
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                type="button"
                disabled={exportInvoices.length === 0}
                onClick={handleExportGstr1}
                className="p-3.5 rounded-xl bg-canvas border border-border-hair hover:border-brand/40 hover:bg-brand-soft/40 disabled:opacity-50 text-left transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-ink">
                    {lang === 'hi' ? 'GSTR-1 + HSN पैक' : 'GSTR-1 + HSN Pack'}
                  </span>
                  <Download className="w-3.5 h-3.5 text-brand shrink-0" />
                </div>
                <p className="text-[11px] text-ink-muted mt-1 leading-snug">
                  {lang === 'hi'
                    ? 'B2B, B2CS, रिटर्न और HSN सारांश अलग-अलग'
                    : 'Sales split: B2B, B2CS, Returns & HSN Summary'}
                </p>
              </button>

              <button
                type="button"
                disabled={exportInvoices.length === 0}
                onClick={handleExportGstr3b}
                className="p-3.5 rounded-xl bg-canvas border border-border-hair hover:border-brand/40 hover:bg-brand-soft/40 disabled:opacity-50 text-left transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-ink">
                    {lang === 'hi' ? 'GSTR-3B सारांश' : 'GSTR-3B Summary'}
                  </span>
                  <Download className="w-3.5 h-3.5 text-brand shrink-0" />
                </div>
                <p className="text-[11px] text-ink-muted mt-1 leading-snug">
                  {lang === 'hi'
                    ? 'बिक्री GST, खरीद ITC और अनुमानित देय कर'
                    : 'Sales GST, Purchase ITC & estimated net tax'}
                </p>
              </button>

              <button
                type="button"
                disabled={exportInvoices.length === 0}
                onClick={handleExportTally}
                className="p-3.5 rounded-xl bg-canvas border border-border-hair hover:border-brand/40 hover:bg-brand-soft/40 disabled:opacity-50 text-left transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-ink">
                    {lang === 'hi' ? 'Tally / Excel रजिस्टर' : 'Tally / Excel Register'}
                  </span>
                  <Download className="w-3.5 h-3.5 text-brand shrink-0" />
                </div>
                <p className="text-[11px] text-ink-muted mt-1 leading-snug">
                  {lang === 'hi'
                    ? 'सभी बिल, GST और राउंड-ऑफ की पूरी सूची'
                    : 'Every bill with CGST, SGST, IGST & Round-Off'}
                </p>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2: Bill-by-Bill Check */}
      {step === 'bills' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-surface-subtle">
              {(
                [
                  ['all', `${t('tab_all')} (${periodInvoices.length})`],
                  ['purchase', `${t('tab_purchase')} (${summary.purchaseCount})`],
                  ['sale', `${t('tab_sale')} (${summary.saleCount})`],
                  ['pending', `${t('pending')} (${summary.pending})`],
                  ['mismatch', `${t('rec_filter_flagged')} (${summary.mismatch})`],
                ] as [BillFilter, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setBillFilter(key)}
                  className={`h-9 px-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    billFilter === key
                      ? 'bg-surface text-ink shadow-sm'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {!isFiled && summary.unlockedPending.length > 0 && (
              <button
                type="button"
                disabled={bulkMatching}
                onClick={handleBulkMatchPending}
                className="h-10 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-50 whitespace-nowrap self-start sm:self-center"
              >
                {bulkMatching ? '...' : `${t('rec_mark_all_matched')} (${summary.unlockedPending.length})`}
              </button>
            )}
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={billSearch}
              onChange={(e) => setBillSearch(e.target.value)}
              placeholder={t('search_invoices')}
              className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
            />
          </div>

          <div className="bg-surface border border-border-hair rounded-2xl overflow-hidden">
            {filteredBills.length === 0 ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                {t('no_matching_invoices')}
              </div>
            ) : (
              <div className="divide-y divide-border-hair">
                {filteredBills.map((inv) => {
                  const locked = inv.status === 'reconciled';
                  const busy = updatingInvId === inv.id;
                  const editing = editingRefId === inv.id;
                  return (
                    <div key={inv.id} className="p-4 sm:px-5 space-y-3">
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <p className="text-sm font-semibold text-ink truncate">
                              {inv.partyName}
                            </p>
                            <span className="text-xs text-ink-muted">
                              · {docKindLabel(inv, lang)}
                            </span>
                            <span
                              className={`text-xs font-semibold ${
                                locked || inv.reconcileStatus === 'matched'
                                  ? 'text-brand'
                                  : inv.reconcileStatus === 'mismatch'
                                    ? 'text-danger'
                                    : 'text-ink-muted'
                              }`}
                            >
                              ·{' '}
                              {locked
                                ? 'Locked'
                                : inv.reconcileStatus === 'matched'
                                  ? t('matched')
                                  : inv.reconcileStatus === 'mismatch'
                                    ? t('mismatch')
                                    : t('pending')}
                            </span>
                          </div>
                          <p className="text-xs text-ink-muted mt-0.5 font-mono">
                            {inv.invoiceNumber} · {inv.invoiceDate} · GST {formatINR(inv.gstTotal)}
                            {inv.partyGstin ? ` · ${inv.partyGstin}` : ' · Unregistered'}
                          </p>
                          {(inv.type === 'purchase' && inv.gstTotal > 0 && !inv.partyGstin.trim()) ||
                          summary.dupInvNumbers.has(`${inv.type}::${inv.invoiceNumber.trim().toLowerCase()}`) ? (
                            <p className="text-[11px] font-medium text-warn mt-1 inline-flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              {summary.dupInvNumbers.has(`${inv.type}::${inv.invoiceNumber.trim().toLowerCase()}`)
                                ? lang === 'hi'
                                  ? 'डुप्लीकेट बिल नंबर — जाँच करें'
                                  : 'Duplicate bill # in this month'
                                : lang === 'hi'
                                  ? 'सप्लायर GSTIN नहीं है (ITC जोखिम)'
                                  : 'Missing supplier GSTIN (ITC risk)'}
                            </p>
                          ) : null}
                          {(inv.gstrRef || inv.notes) && !editing && (
                            <p className="text-xs text-ink-muted mt-1">
                              {inv.gstrRef ? `Portal Ref: ${inv.gstrRef}` : ''}
                              {inv.gstrRef && inv.notes ? ' · ' : ''}
                              {inv.notes}
                            </p>
                          )}
                        </div>

                        {locked || isFiled ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand shrink-0">
                            <Lock className="w-3.5 h-3.5" />
                            {lang === 'hi' ? 'लॉक' : 'Locked'}
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleInvoiceMatchUpdate(inv, 'matched')}
                              className={`h-9 px-3 rounded-lg text-xs font-semibold border transition-colors ${
                                inv.reconcileStatus === 'matched'
                                  ? 'bg-brand-soft border-brand text-brand'
                                  : 'bg-surface border-border-hair text-ink-muted hover:text-ink'
                              }`}
                            >
                              {t('matched')}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleInvoiceMatchUpdate(inv, 'mismatch')}
                              className={`h-9 px-3 rounded-lg text-xs font-semibold border transition-colors ${
                                inv.reconcileStatus === 'mismatch'
                                  ? 'bg-danger-soft border-danger text-danger'
                                  : 'bg-surface border-border-hair text-ink-muted hover:text-ink'
                              }`}
                            >
                              {t('mismatch')}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                if (editing) {
                                  setEditingRefId(null);
                                } else {
                                  setEditingRefId(inv.id);
                                  setRefInput(inv.gstrRef || '');
                                  setNoteInput(inv.notes || '');
                                }
                              }}
                              className="h-9 px-3 rounded-lg border border-border-hair bg-canvas text-xs font-semibold text-ink hover:bg-surface-subtle whitespace-nowrap"
                            >
                              Ref / Note
                            </button>
                            {inv.type === 'purchase' &&
                              inv.itcEligible !== false &&
                              inv.gstTotal > 0 &&
                              (inv.reconcileStatus === 'mismatch' ||
                                (inv.reconcileStatus === 'pending' && !inv.partyGstin.trim())) && (
                                <a
                                  href={buildSupplierFollowUpUrl(
                                    inv,
                                    inv.reconcileStatus === 'mismatch' ? 'mismatch' : 'missing_2b',
                                  )}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="h-9 px-3 rounded-lg bg-[#167A4B] text-white text-xs font-semibold hover:opacity-90 inline-flex items-center gap-1 whitespace-nowrap"
                                >
                                  <MessageCircle className="w-3.5 h-3.5" />
                                  {lang === 'hi' ? 'सप्लायर को कहें' : 'WhatsApp'}
                                </a>
                              )}
                            {inv.reconcileStatus === 'matched' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setInvoiceToLock(inv)}
                                className="h-9 px-3 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover inline-flex items-center gap-1"
                              >
                                <Lock className="w-3 h-3" />
                                {t('lock_btn')}
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {editing && !locked && (
                        <div className="p-3 rounded-xl bg-canvas border border-border-hair grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                          <div className="sm:col-span-4">
                            <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                              {t('gstr_ref')}
                            </label>
                            <input
                              type="text"
                              maxLength={60}
                              value={refInput}
                              onChange={(e) => setRefInput(e.target.value)}
                              placeholder="GSTR-2B / 1 Ref #"
                              className="w-full h-9 px-2.5 rounded-lg bg-surface border border-border-hair font-mono text-xs text-ink"
                            />
                          </div>
                          <div className="sm:col-span-5">
                            <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                              {lang === 'hi' ? 'अंतर का कारण / नोट' : 'Mismatch reason / note'}
                            </label>
                            <input
                              type="text"
                              maxLength={500}
                              value={noteInput}
                              onChange={(e) => setNoteInput(e.target.value)}
                              placeholder="e.g. Supplier missed upload"
                              className="w-full h-9 px-2.5 rounded-lg bg-surface border border-border-hair text-xs text-ink"
                            />
                          </div>
                          <div className="sm:col-span-3 flex gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                handleInvoiceMatchUpdate(
                                  inv,
                                  inv.reconcileStatus,
                                  false,
                                  refInput,
                                  noteInput,
                                )
                              }
                              className="flex-1 h-9 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover"
                            >
                              {t('rec_save_ref')}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* STEP 3: Monthly History & Immutable Change History */}
      {step === 'history' && (
        <div className="space-y-4">
          <div className="bg-surface border border-border-hair rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border-hair">
              <h2 className="font-display text-lg font-bold text-ink">{t('rec_step_history')}</h2>
              <p className="text-xs text-ink-muted mt-0.5">
                {lang === 'hi'
                  ? 'किसी भी महीने पर टैप करके उसके CA आंकड़े और ARN सबूत देखें।'
                  : 'Tap any month to review its Books vs CA comparison and ARN filing proof.'}
              </p>
            </div>

            {historyRows.length === 0 ? (
              <div className="p-10 text-center text-sm text-ink-muted">
                No monthly GST records yet.
              </div>
            ) : (
              <div className="divide-y divide-border-hair">
                {historyRows.map((row) => {
                  const status = row.snap?.filingStatus || 'not_checked';
                  const hasDiff =
                    (row.diff !== null && Math.abs(row.diff) > GST_ROUND_OFF_TOLERANCE) ||
                    row.mismatchBills > 0;
                  return (
                    <button
                      key={row.period}
                      type="button"
                      onClick={() => {
                        setPeriod(row.period);
                        setStep('compare');
                      }}
                      className="w-full text-left p-4 sm:px-5 hover:bg-canvas transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <p className="text-sm font-semibold text-ink">
                            {formatPeriodLabel(row.period)}
                          </p>
                          <span
                            className={`text-xs font-semibold ${
                              status === 'filed'
                                ? 'text-brand'
                                : hasDiff
                                  ? 'text-danger'
                                  : status === 'reviewed'
                                    ? 'text-warn'
                                    : 'text-ink-muted'
                            }`}
                          >
                            ·{' '}
                            {status === 'filed'
                              ? t('rec_status_filed')
                              : status === 'reviewed'
                                ? t('rec_status_reviewed')
                                : t('rec_status_not_checked')}
                          </span>
                        </div>
                        <p className="text-xs text-ink-muted mt-0.5 font-mono">
                          {row.billCount} bills
                          {row.snap?.caArn ? ` · ARN ${row.snap.caArn}` : ''}
                          {row.snap?.caFiledDate ? ` · Filed ${row.snap.caFiledDate}` : ''}
                          {row.mismatchBills > 0 ? ` · ${row.mismatchBills} flagged` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-5 shrink-0">
                        <div className="sm:text-right">
                          <p className="text-[11px] text-ink-muted">{t('rec_col_books')}</p>
                          <p className="font-mono tabular-nums text-sm font-semibold text-ink">
                            {formatINRCompact(row.booksNet)}
                          </p>
                        </div>
                        <div className="sm:text-right">
                          <p className="text-[11px] text-ink-muted">{t('rec_col_ca')}</p>
                          <p className="font-mono tabular-nums text-sm font-semibold text-ink">
                            {row.caNet !== null ? formatINRCompact(row.caNet) : '—'}
                          </p>
                        </div>
                        <div className="sm:text-right min-w-[68px]">
                          <p className="text-[11px] text-ink-muted">{t('rec_col_diff')}</p>
                          <p
                            className={`font-mono tabular-nums text-sm font-bold ${
                              row.diff === null
                                ? 'text-ink-muted'
                                : Math.abs(row.diff) <= GST_ROUND_OFF_TOLERANCE
                                  ? 'text-brand'
                                  : 'text-danger'
                            }`}
                          >
                            {row.diff === null
                              ? '—'
                              : Math.abs(row.diff) <= GST_ROUND_OFF_TOLERANCE
                                ? Math.abs(row.diff) >= 0.01
                                  ? `${row.diff > 0 ? '+' : ''}${formatINR(row.diff)}`
                                  : '₹0'
                                : `${row.diff > 0 ? '+' : ''}${formatINRCompact(row.diff)}`}
                          </p>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Immutable Change History (Audit Trail) */}
          <div className="bg-surface border border-border-hair rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border-hair">
              <h3 className="font-display text-base font-bold text-ink inline-flex items-center gap-2">
                <History className="w-4 h-4 text-brand" />
                {lang === 'hi' ? 'बदलाव इतिहास (ऑडिट रिकॉर्ड)' : 'Change History (Audit Trail)'}
              </h3>
              <p className="text-xs text-ink-muted mt-0.5">
                {lang === 'hi'
                  ? 'हर बिल जोड़ने, बदलने, हटाने या महीना लॉक करने का स्थायी रिकॉर्ड।'
                  : 'Permanent record of every bill added, edited, deleted, or month locked.'}
              </p>
            </div>

            {auditLogs.length === 0 ? (
              <div className="p-8 text-center text-xs text-ink-muted">
                {lang === 'hi'
                  ? 'अभी कोई बदलाव रिकॉर्ड नहीं है। नए बिल और लॉक किए गए महीने यहाँ दिखेंगे।'
                  : 'No change records yet. New bills, edits, and locked months will appear here automatically.'}
              </div>
            ) : (
              <div className="divide-y divide-border-hair max-h-96 overflow-y-auto">
                {auditLogs.slice(0, 50).map((log) => (
                  <div
                    key={log.id}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span
                          className={`font-semibold ${
                            log.action === 'invoice_deleted'
                              ? 'text-danger'
                              : log.action === 'period_filed' || log.action === 'invoice_locked'
                                ? 'text-brand'
                                : 'text-ink'
                          }`}
                        >
                          {formatAuditActionLabel(log.action, lang)}
                        </span>
                        {log.invoiceNumber && (
                          <span className="font-mono text-ink-muted">· {log.invoiceNumber}</span>
                        )}
                        {log.partyName && (
                          <span className="text-ink truncate">· {log.partyName}</span>
                        )}
                      </div>
                      <p className="text-[11px] text-ink-muted mt-0.5">
                        {log.summary}
                        {typeof log.oldTotal === 'number' &&
                        typeof log.newTotal === 'number' &&
                        Math.abs(log.oldTotal - log.newTotal) >= 0.01 ? (
                          <span className="font-mono ml-1.5 text-ink">
                            ({formatINR(log.oldTotal)} → {formatINR(log.newTotal)})
                          </span>
                        ) : typeof log.newTotal === 'number' && log.action !== 'period_filed' ? (
                          <span className="font-mono ml-1.5 text-ink">
                            ({formatINR(log.newTotal)})
                          </span>
                        ) : null}
                      </p>
                    </div>
                    <div className="sm:text-right shrink-0 text-[11px] text-ink-muted font-mono">
                      <div>{formatAuditTime(log.createdAt)}</div>
                      <div>{formatPeriodLabel(log.taxPeriod)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmFilePeriod}
        tone="primary"
        title={
          lang === 'hi'
            ? `${formatPeriodLabel(period)} फाइल कन्फर्म व लॉक करें?`
            : `Confirm ${formatPeriodLabel(period)} filed & lock?`
        }
        description={
          lang === 'hi'
            ? hasAnyDiff
              ? 'चेतावनी: अभी आपके खाते और CA रिटर्न में अंतर है। लॉक होने के बाद इसमें बदलाव नहीं होगा।'
              : 'लॉक होने के बाद इस महीने का CA मिलान रिकॉर्ड और ARN हमेशा के लिए सुरक्षित हो जाएगा।'
            : hasAnyDiff
              ? 'Note: There is still a difference between your books and CA numbers. Once locked, this month cannot be edited.'
              : 'Once locked, this month’s CA comparison and ARN proof will be permanently preserved for future audits.'
        }
        confirmLabel={t('mark_filed_lock')}
        cancelLabel={t('cancel')}
        busy={savingSnap}
        onConfirm={() => handleSaveSnapshot('filed')}
        onCancel={() => setConfirmFilePeriod(false)}
      />

      <ConfirmDialog
        open={Boolean(invoiceToLock)}
        tone="primary"
        title={lang === 'hi' ? 'बिल लॉक करें?' : 'Lock reconciled invoice?'}
        description={
          invoiceToLock
            ? `${invoiceToLock.invoiceNumber} will be locked as permanently reconciled.`
            : ''
        }
        confirmLabel={t('lock_btn')}
        cancelLabel={t('cancel')}
        busy={Boolean(updatingInvId)}
        onConfirm={() =>
          invoiceToLock && handleInvoiceMatchUpdate(invoiceToLock, 'matched', true)
        }
        onCancel={() => setInvoiceToLock(null)}
      />
    </div>
  );
};
