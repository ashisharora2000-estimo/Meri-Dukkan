import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  linkWithPopup,
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  signOut as firebaseSignOut,
  User,
} from 'firebase/auth';
import {
  FileSpreadsheet,
  FileText,
  Home,
  IndianRupee,
  Package,
  Plus,
  Repeat,
  UserCog,
} from 'lucide-react';
import {
  AppTab,
  AuditLogEntry,
  InventoryItem,
  Invoice,
  InvoiceType,
  PaymentRecord,
  ReconciliationPeriod,
  Shop,
} from './types/domain';
import { auth, googleProvider, testConnection } from './lib/firebase';
import {
  adjustItemStock,
  createItem,
  createShop,
  CreatePaymentInput,
  CreateShopInput,
  deleteDraftInvoice,
  deleteInvoice,
  deleteItem,
  deletePayment,
  deleteShop,
  fetchAllReconciliationPeriods,
  fetchShopAuditLogs,
  fetchShopInvoices,
  fetchShopItems,
  fetchShopPayments,
  fetchUserShops,
  importOpeningStockBatch,
  OpeningStockImportRow,
  recordPayment,
  saveInvoice,
  SaveInvoiceInput,
  SaveInvoiceResult,
  seedStarterItems,
  syncPendingInvoicesStock,
  updateItem,
  updateShopMpin,
  updateShopProfile,
  UpsertItemInput,
} from './lib/firestoreService';
import { exportFullShopBackupJson } from './lib/csv';
import { LanguageProvider, TranslationKey, useLanguage } from './lib/i18n';
import { deleteLocalAttachment } from './lib/localAttachmentStore';
import { AuthGate } from './components/AuthGate';
import { BrandMark } from './components/BrandMark';
import { DashboardView } from './components/DashboardView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { InvoicesView } from './components/InvoicesView';
import { InvoiceUploadModal } from './components/InvoiceUploadModal';
import { ProfileSettingsView } from './components/ProfileSettingsView';
import { ReconciliationView } from './components/ReconciliationView';
import { ReorderWhatsAppModal } from './components/ReorderWhatsAppModal';
import { StockView } from './components/StockView';
import { TaxInvoicePrintModal } from './components/TaxInvoicePrintModal';
import { ToastProvider, useToast } from './components/ToastProvider';
import { UdhaarLedgerView } from './components/UdhaarLedgerView';

const NAV_ITEMS: {
  key: AppTab;
  labelKey: TranslationKey;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { key: 'dashboard', labelKey: 'nav_home', icon: Home },
  { key: 'invoices', labelKey: 'nav_invoices', icon: FileText },
  { key: 'ledger', labelKey: 'nav_ledger', icon: IndianRupee },
  { key: 'reconcile', labelKey: 'nav_gst', icon: FileSpreadsheet },
  { key: 'stock', labelKey: 'nav_stock', icon: Package },
  { key: 'profile', labelKey: 'nav_shop', icon: UserCog },
];

function isAnonDisabledError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === 'auth/operation-not-allowed' ||
    code === 'auth/admin-restricted-operation' ||
    msg.includes('operation-not-allowed') ||
    msg.includes('admin-restricted-operation')
  );
}

function HamariDukkanShell() {
  const { lang, setLang, t } = useLanguage();
  const { showToast } = useToast();

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState('');
  const [anonSetupRequired, setAnonSetupRequired] = useState(false);
  const anonAttemptedRef = useRef(false);

  const [shops, setShops] = useState<Shop[]>([]);
  const [loadingShops, setLoadingShops] = useState(false);
  const [activeShop, setActiveShop] = useState<Shop | null>(null);

  const [items, setItems] = useState<InventoryItem[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [reconciliations, setReconciliations] = useState<ReconciliationPeriod[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loadingLedger, setLoadingLedger] = useState(false);

  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [invoiceModalType, setInvoiceModalType] = useState<InvoiceType>('purchase');
  const [draftToResume, setDraftToResume] = useState<Invoice | null>(null);
  const [returnFromInvoice, setReturnFromInvoice] = useState<Invoice | null>(null);
  const [printTarget, setPrintTarget] = useState<{ invoice: Invoice; paidAmount: number } | null>(null);
  const [reorderModalOpen, setReorderModalOpen] = useState(false);

  const startDirectSession = useCallback(async () => {
    setAuthError('');
    setAnonSetupRequired(false);
    try {
      await signInAnonymously(auth);
    } catch (err) {
      if (isAnonDisabledError(err)) {
        setAnonSetupRequired(true);
        setAuthError(
          'Direct shop creation requires enabling Anonymous sign-in in your Firebase Console (Authentication → Sign-in method → Anonymous → Enable).',
        );
      } else {
        setAuthError(
          err instanceof Error
            ? err.message.replace('Firebase: ', '')
            : 'Could not start your direct shop session. Please retry.',
        );
      }
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(auth, (u) => {
      if (u) {
        setUser(u);
        setAuthError('');
        setAnonSetupRequired(false);
        setAuthReady(true);
        return;
      }

      setUser(null);
      setShops([]);
      setActiveShop(null);
      setItems([]);
      setInvoices([]);
      setPayments([]);
      setReconciliations([]);
      setAuditLogs([]);

      if (!anonAttemptedRef.current) {
        anonAttemptedRef.current = true;
        void startDirectSession();
      } else {
        setAuthReady(true);
      }
    });
    return unsub;
  }, [startDirectSession]);

  const loadShops = useCallback(async () => {
    if (!auth.currentUser) return;
    setLoadingShops(true);
    try {
      const list = await fetchUserShops();
      setShops(list);
    } finally {
      setLoadingShops(false);
    }
  }, []);

  useEffect(() => {
    if (authReady && user) {
      loadShops();
    }
  }, [authReady, user, loadShops]);

  const loadShopLedger = useCallback(async (shopId: string) => {
    setLoadingLedger(true);
    try {
      const [invList, itemList, payList, recList, logList] = await Promise.all([
        fetchShopInvoices(shopId),
        fetchShopItems(shopId),
        fetchShopPayments(shopId),
        fetchAllReconciliationPeriods(shopId),
        fetchShopAuditLogs(shopId),
      ]);
      setInvoices(invList);
      setItems(itemList);
      setPayments(payList);
      setReconciliations(recList);
      setAuditLogs(logList);
    } finally {
      setLoadingLedger(false);
    }
  }, []);

  const refreshReconciliations = useCallback(async () => {
    if (!activeShop) return;
    const [recList, logList] = await Promise.all([
      fetchAllReconciliationPeriods(activeShop.id),
      fetchShopAuditLogs(activeShop.id),
    ]);
    setReconciliations(recList);
    setAuditLogs(logList);
  }, [activeShop]);

  const lockedPeriods = useMemo(
    () =>
      new Set(
        reconciliations
          .filter((r) => r.filingStatus === 'filed')
          .map((r) => r.period),
      ),
    [reconciliations],
  );

  useEffect(() => {
    if (activeShop) {
      loadShopLedger(activeShop.id);
    }
  }, [activeShop, loadShopLedger]);

  const navigateTab = (tab: AppTab) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const lowStockItems = useMemo(
    () => items.filter((i) => i.currentStock <= i.reorderLevel),
    [items],
  );
  const lowStockCount = lowStockItems.length;

  const handleGoogleSignIn = async () => {
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
      showToast(
        lang === 'hi' ? 'Google खाते से लॉगिन हो गया।' : 'Signed in with Google.',
        'success',
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message.replace('Firebase: ', '')
          : 'Could not complete Google sign-in.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    }
  };

  const handleLinkGoogle = async () => {
    setAuthError('');
    const current = auth.currentUser;
    if (!current || !current.isAnonymous) {
      await handleGoogleSignIn();
      return;
    }
    try {
      const result = await linkWithPopup(current, googleProvider);
      setUser(result.user);
      showToast(
        lang === 'hi'
          ? 'आपकी दुकान Google खाते से बैकअप हो गई।'
          : 'Your shops are now backed up to your Google account.',
        'success',
      );
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/credential-already-in-use') {
        setAuthError(
          lang === 'hi'
            ? 'यह Google खाता पहले से दूसरी दुकान से जुड़ा है। नीचे "Google से लॉगिन करें" से उसे खोलें।'
            : 'That Google account already has saved shops. Use "Sign in with Google" to switch to it.',
        );
        showToast(
          lang === 'hi'
            ? 'यह Google खाता पहले से उपयोग में है।'
            : 'This Google account already has existing shops.',
          'info',
        );
      } else if (code !== 'auth/popup-closed-by-user') {
        const msg =
          err instanceof Error
            ? err.message.replace('Firebase: ', '')
            : 'Could not link Google account.';
        setAuthError(msg);
        showToast(msg, 'error');
      }
    }
  };

  const handleSignOut = async () => {
    anonAttemptedRef.current = false;
    await firebaseSignOut(auth);
    setActiveShop(null);
    setActiveTab('dashboard');
  };

  const handleCreateShop = async (data: CreateShopInput): Promise<Shop> => {
    const created = await createShop(data);
    setShops((prev) => [...prev, created].sort((a, b) => a.shopName.localeCompare(b.shopName)));
    showToast(lang === 'hi' ? 'दुकान सफलतापूर्वक रजिस्टर हो गई।' : 'Shop registered successfully.', 'success');
    return created;
  };

  const handleUpdateShopProfile = async (
    data: Omit<CreateShopInput, 'vendorId' | 'mpin'>,
  ) => {
    if (!activeShop) return;
    await updateShopProfile(activeShop.id, data);
    const updated: Shop = { ...activeShop, ...data };
    setActiveShop(updated);
    setShops((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const handleChangeMpin = async (newMpin: string) => {
    if (!activeShop) return;
    const mpinHash = await updateShopMpin(activeShop.id, newMpin);
    const updated: Shop = { ...activeShop, mpinHash, isDefaultMpin: newMpin === '0000' };
    setActiveShop(updated);
    setShops((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const handleOpenInvoiceModal = (type: InvoiceType) => {
    setDraftToResume(null);
    setReturnFromInvoice(null);
    setInvoiceModalType(type);
    setInvoiceModalOpen(true);
  };

  const handleResumeDraft = (invoice: Invoice) => {
    setDraftToResume(invoice);
    setReturnFromInvoice(null);
    setInvoiceModalType(invoice.type);
    setInvoiceModalOpen(true);
  };

  const handleCreateReturn = (invoice: Invoice) => {
    setDraftToResume(null);
    setReturnFromInvoice(invoice);
    setInvoiceModalType(invoice.type);
    setInvoiceModalOpen(true);
  };

  const handleSaveInvoice = async (input: SaveInvoiceInput): Promise<SaveInvoiceResult> => {
    if (!activeShop) throw new Error('No active shop selected.');
    const previousTotal =
      draftToResume && input.id === draftToResume.id
        ? draftToResume.grandTotal
        : undefined;
    const result = await saveInvoice(activeShop.id, input, items, previousTotal);
    await loadShopLedger(activeShop.id);
    return result;
  };

  const handleSyncPendingStock = async () => {
    if (!activeShop) throw new Error('No active shop selected.');
    const result = await syncPendingInvoicesStock(
      activeShop.id,
      invoices,
      items,
      activeShop.defaultReorderLevel ?? 10,
      lockedPeriods,
    );
    await loadShopLedger(activeShop.id);
    return result;
  };

  const handleImportOpeningStock = async (
    rows: OpeningStockImportRow[],
    mode: 'replace' | 'add',
  ) => {
    if (!activeShop) throw new Error('No active shop selected.');
    const result = await importOpeningStockBatch(
      activeShop.id,
      rows,
      items,
      mode,
      activeShop.defaultReorderLevel ?? 10,
    );
    await loadShopLedger(activeShop.id);
    return result;
  };

  const handleDeleteShop = async (shop: Shop) => {
    await deleteShop(shop.id);
    setShops((prev) => prev.filter((s) => s.id !== shop.id));
    if (activeShop?.id === shop.id) setActiveShop(null);
    showToast(
      lang === 'hi' ? `"${shop.shopName}" हटा दी गई।` : `Shop "${shop.shopName}" deleted.`,
      'info',
    );
  };

  const handleDeleteInvoice = async (invoice: Invoice) => {
    if (!activeShop) return;
    if (invoice.status === 'draft') {
      await deleteDraftInvoice(activeShop.id, invoice.id, {
        invoiceNumber: invoice.invoiceNumber,
        partyName: invoice.partyName,
        taxPeriod: invoice.taxPeriod,
        grandTotal: invoice.grandTotal,
      });
    } else {
      await deleteInvoice(activeShop.id, invoice, items, payments);
    }
    await deleteLocalAttachment(invoice.id);
    await loadShopLedger(activeShop.id);
  };

  const handleCreateItem = async (input: UpsertItemInput) => {
    if (!activeShop) return;
    const created = await createItem(activeShop.id, input);
    setItems((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
  };

  const handleUpdateItem = async (itemId: string, input: UpsertItemInput) => {
    if (!activeShop) return;
    await updateItem(activeShop.id, itemId, input);
    setItems((prev) =>
      prev
        .map((i) => (i.id === itemId ? { ...i, ...input } : i))
        .sort((a, b) => a.name.localeCompare(b.name)),
    );
  };

  const handleAdjustStock = async (itemId: string, nextStock: number) => {
    if (!activeShop) return;
    await adjustItemStock(activeShop.id, itemId, nextStock);
    setItems((prev) =>
      prev.map((i) => (i.id === itemId ? { ...i, currentStock: nextStock } : i)),
    );
  };

  const handleDeleteItem = async (itemId: string) => {
    if (!activeShop) return;
    await deleteItem(activeShop.id, itemId);
    setItems((prev) => prev.filter((i) => i.id !== itemId));
  };

  const handleLoadStarterItems = async () => {
    if (!activeShop) return;
    const created = await seedStarterItems(activeShop.id, activeShop.defaultReorderLevel);
    setItems((prev) => [...prev, ...created].sort((a, b) => a.name.localeCompare(b.name)));
  };

  const handleRecordPayment = async (input: CreatePaymentInput) => {
    if (!activeShop) return;
    const created = await recordPayment(activeShop.id, input);
    setPayments((prev) => [created, ...prev]);
  };

  const handleDeletePayment = async (paymentId: string) => {
    if (!activeShop) return;
    await deletePayment(activeShop.id, paymentId);
    setPayments((prev) => prev.filter((p) => p.id !== paymentId));
  };

  if (!authReady || !user || !activeShop) {
    return (
      <AuthGate
        authReady={authReady}
        userEmail={user?.email || null}
        isSignedIn={Boolean(user)}
        isAnonymous={Boolean(user?.isAnonymous)}
        anonSetupRequired={anonSetupRequired}
        shops={shops}
        loadingShops={loadingShops}
        authError={authError}
        onGoogleSignIn={handleGoogleSignIn}
        onLinkGoogle={handleLinkGoogle}
        onRetryDirectSession={startDirectSession}
        onSignOut={handleSignOut}
        onCreateShop={handleCreateShop}
        onDeleteShop={handleDeleteShop}
        onUnlockShop={(shop) => {
          setActiveShop(shop);
          setActiveTab('dashboard');
        }}
      />
    );
  }

  const activeNav = NAV_ITEMS.find((n) => n.key === activeTab);

  return (
    <>
    <div className="min-h-screen bg-canvas flex flex-col lg:flex-row print-hide">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-surface border-r border-border-hair sticky top-0 h-screen">
        <div className="px-6 py-5 border-b border-border-hair flex items-center gap-3">
          <BrandMark size="md" />
          <span className="font-display text-lg font-bold tracking-tight text-ink whitespace-nowrap">
            Hamari Dukkan
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map(({ key, labelKey, icon: Icon }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => navigateTab(key)}
                className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between text-sm font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-brand-soft text-brand'
                    : 'text-ink-muted hover:bg-canvas hover:text-ink'
                }`}
              >
                <span className="inline-flex items-center gap-3">
                  <Icon className="w-4 h-4 shrink-0" />
                  {t(labelKey)}
                </span>
                {key === 'stock' && lowStockCount > 0 && (
                  <span className="font-mono tabular-nums text-xs text-danger font-bold">
                    {lowStockCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-border-hair space-y-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink truncate">{activeShop.shopName}</p>
            <p className="text-xs text-ink-muted truncate mt-0.5">
              <span className="font-mono">{activeShop.vendorId}</span>
              {' · '}
              <span>
                {activeShop.gstScheme === 'composition'
                  ? 'Composition'
                  : activeShop.gstScheme === 'unregistered'
                    ? 'Unregistered'
                    : 'Regular GST'}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveShop(null)}
            className="w-full h-10 rounded-xl border border-border-hair bg-canvas text-xs font-semibold text-ink hover:bg-surface-subtle transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Repeat className="w-3.5 h-3.5" />
            {t('switch_shop')}
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 h-14 bg-surface/95 backdrop-blur-md border-b border-border-hair px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0 lg:hidden">
            <BrandMark size="sm" />
            <span className="font-display text-base font-bold text-ink truncate whitespace-nowrap">
              Hamari Dukkan
            </span>
          </div>

          <div className="hidden lg:flex items-center gap-2 text-sm text-ink-muted whitespace-nowrap min-w-0">
            <span className="truncate max-w-[260px]">{activeShop.shopName}</span>
            <span aria-hidden="true" className="text-ink-muted/60">/</span>
            <span className="text-ink font-semibold">
              {activeNav ? t(activeNav.labelKey) : ''}
            </span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="flex items-center p-0.5 rounded-lg bg-surface-subtle border border-border-hair text-xs font-semibold">
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`px-2.5 h-7 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  lang === 'en' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLang('hi')}
                className={`px-2.5 h-7 rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  lang === 'hi' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
                }`}
              >
                हिंदी
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleOpenInvoiceModal('purchase')}
              className="h-9 px-3.5 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="sm:hidden">{lang === 'hi' ? 'बिल' : 'Bill'}</span>
              <span className="hidden sm:inline">{t('upload_invoice')}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-12">
          {loadingLedger ? (
            <div className="space-y-5 animate-pulse" aria-label={t('syncing_ledger')}>
              <div className="flex items-end justify-between gap-4">
                <div className="space-y-2">
                  <div className="h-3 w-36 rounded bg-surface-subtle" />
                  <div className="h-7 w-60 rounded-lg bg-surface-subtle" />
                </div>
                <div className="hidden sm:flex gap-2">
                  <div className="h-10 w-32 rounded-xl bg-surface-subtle" />
                  <div className="h-10 w-32 rounded-xl bg-surface-subtle" />
                </div>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                {[0, 1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="bg-surface border border-border-hair rounded-2xl p-5 space-y-2.5"
                  >
                    <div className="h-3 w-24 rounded bg-surface-subtle" />
                    <div className="h-7 w-28 rounded bg-surface-subtle" />
                    <div className="h-3 w-20 rounded bg-surface-subtle" />
                  </div>
                ))}
              </div>
              <div className="bg-surface border border-border-hair rounded-2xl divide-y divide-border-hair">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="p-5 flex items-center justify-between gap-4">
                    <div className="space-y-2 flex-1">
                      <div className="h-4 w-48 rounded bg-surface-subtle" />
                      <div className="h-3 w-64 rounded bg-surface-subtle" />
                    </div>
                    <div className="h-5 w-20 rounded bg-surface-subtle" />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div key={activeTab} className="animate-panel">
              {activeTab === 'dashboard' ? (
                <DashboardView
                  shop={activeShop}
                  items={items}
                  invoices={invoices}
                  payments={payments}
                  reconciliations={reconciliations}
                  onNavigate={navigateTab}
                  onOpenInvoiceModal={handleOpenInvoiceModal}
                  onResumeDraft={handleResumeDraft}
                  onOpenReorderModal={() => setReorderModalOpen(true)}
                />
              ) : activeTab === 'invoices' ? (
                <InvoicesView
                  invoices={invoices}
                  payments={payments}
                  lockedPeriods={lockedPeriods}
                  onOpenInvoiceModal={handleOpenInvoiceModal}
                  onResumeDraft={handleResumeDraft}
                  onDeleteInvoice={handleDeleteInvoice}
                  onPrintInvoice={(invoice, paidAmount) => setPrintTarget({ invoice, paidAmount })}
                  onCreateReturn={handleCreateReturn}
                />
              ) : activeTab === 'ledger' ? (
                <UdhaarLedgerView
                  shop={activeShop}
                  invoices={invoices}
                  payments={payments}
                  onRecordPayment={handleRecordPayment}
                  onDeletePayment={handleDeletePayment}
                />
              ) : activeTab === 'reconcile' ? (
                <ReconciliationView
                  shop={activeShop}
                  invoices={invoices}
                  reconciliations={reconciliations}
                  auditLogs={auditLogs}
                  onRefreshInvoices={() => loadShopLedger(activeShop.id)}
                  onRefreshReconciliations={refreshReconciliations}
                  onNavigateInvoices={() => navigateTab('invoices')}
                />
              ) : activeTab === 'stock' ? (
                <StockView
                  shop={activeShop}
                  items={items}
                  invoices={invoices}
                  lockedPeriods={lockedPeriods}
                  onCreateItem={handleCreateItem}
                  onUpdateItem={handleUpdateItem}
                  onAdjustStock={handleAdjustStock}
                  onDeleteItem={handleDeleteItem}
                  onLoadStarterItems={handleLoadStarterItems}
                  onSyncPendingStock={handleSyncPendingStock}
                  onImportOpeningStock={handleImportOpeningStock}
                />
              ) : (
                <ProfileSettingsView
                  shop={activeShop}
                  existingShops={shops}
                  isAnonymous={Boolean(user?.isAnonymous)}
                  userEmail={user?.email || null}
                  onUpdateProfile={handleUpdateShopProfile}
                  onChangeMpin={handleChangeMpin}
                  onLinkGoogle={handleLinkGoogle}
                  onDownloadBackup={() =>
                    exportFullShopBackupJson({
                      shopName: activeShop.shopName,
                      vendorId: activeShop.vendorId,
                      data: {
                        shop: { ...activeShop, mpinHash: '[REDACTED]' },
                        items,
                        invoices,
                        payments,
                        reconciliations,
                        auditLogs,
                      },
                    })
                  }
                  onSwitchShop={() => setActiveShop(null)}
                  onSignOut={handleSignOut}
                />
              )}
            </div>
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Primary navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-surface/95 backdrop-blur-md border-t border-border-hair pb-safe"
      >
        <div className="grid grid-cols-6 h-16">
          {NAV_ITEMS.map(({ key, labelKey, icon: Icon }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => navigateTab(key)}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] px-0.5 transition-colors relative ${
                  active ? 'text-brand' : 'text-ink-muted'
                }`}
              >
                <Icon className="w-[18px] h-[18px]" />
                <span className="text-[10px] leading-tight font-semibold tracking-tight whitespace-nowrap truncate max-w-full">
                  {t(labelKey)}
                </span>
                {key === 'stock' && lowStockCount > 0 && (
                  <span
                    aria-label={`${lowStockCount} reorder alerts`}
                    className="absolute top-2 right-[14%] min-w-[16px] h-4 px-1 rounded-full bg-danger text-white text-[9px] font-mono font-bold flex items-center justify-center"
                  >
                    {lowStockCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {invoiceModalOpen && (
        <InvoiceUploadModal
          shop={activeShop}
          items={items}
          existingInvoices={invoices}
          lockedPeriods={lockedPeriods}
          initialType={invoiceModalType}
          draftInvoice={draftToResume}
          returnFromInvoice={returnFromInvoice}
          onClose={() => {
            setInvoiceModalOpen(false);
            setDraftToResume(null);
            setReturnFromInvoice(null);
          }}
          onSave={handleSaveInvoice}
          onDeleteExisting={handleDeleteInvoice}
        />
      )}
    </div>

    {reorderModalOpen && lowStockItems.length > 0 && (
      <ReorderWhatsAppModal
        shop={activeShop}
        lowStockItems={lowStockItems}
        onClose={() => setReorderModalOpen(false)}
      />
    )}

    {printTarget && (
      <TaxInvoicePrintModal
        shop={activeShop}
        invoice={printTarget.invoice}
        paidAmount={printTarget.paidAmount}
        onClose={() => setPrintTarget(null)}
      />
    )}
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <LanguageProvider>
        <ToastProvider>
          <HamariDukkanShell />
        </ToastProvider>
      </LanguageProvider>
    </ErrorBoundary>
  );
}
