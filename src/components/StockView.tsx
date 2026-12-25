import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Edit3,
  MessageCircle,
  Minus,
  Package,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { GST_RATES, GstRate, InventoryItem, Invoice, ITEM_UNITS, Shop } from '../types/domain';
import { exportStockCsv } from '../lib/csv';
import { formatINR } from '../lib/format';
import { SyncPendingStockResult, UpsertItemInput } from '../lib/firestoreService';
import { useLanguage } from '../lib/i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { ReorderWhatsAppModal } from './ReorderWhatsAppModal';
import { useToast } from './ToastProvider';

interface StockViewProps {
  shop: Shop;
  items: InventoryItem[];
  invoices?: Invoice[];
  lockedPeriods?: Set<string>;
  onCreateItem: (input: UpsertItemInput) => Promise<void>;
  onUpdateItem: (itemId: string, input: UpsertItemInput) => Promise<void>;
  onAdjustStock: (itemId: string, nextStock: number) => Promise<void>;
  onDeleteItem: (itemId: string) => Promise<void>;
  onLoadStarterItems: () => Promise<void>;
  onSyncPendingStock?: () => Promise<SyncPendingStockResult>;
}

type StockFilter = 'all' | 'alarm' | 'healthy';

export const StockView: React.FC<StockViewProps> = ({
  shop,
  items,
  invoices = [],
  lockedPeriods,
  onCreateItem,
  onUpdateItem,
  onAdjustStock,
  onDeleteItem,
  onLoadStarterItems,
  onSyncPendingStock,
}) => {
  const { t, lang } = useLanguage();
  const { showToast } = useToast();

  const [filter, setFilter] = useState<StockFilter>('all');
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<InventoryItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [syncingBills, setSyncingBills] = useState(false);
  const [reorderModalOpen, setReorderModalOpen] = useState(false);

  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [hsnCode, setHsnCode] = useState('');
  const [category, setCategory] = useState('');
  const [unit, setUnit] = useState('pcs');
  const [currentStock, setCurrentStock] = useState('0');
  const [reorderLevel, setReorderLevel] = useState(String(shop.defaultReorderLevel ?? 10));
  const [purchasePrice, setPurchasePrice] = useState('0');
  const [salePrice, setSalePrice] = useState('0');
  const [gstRate, setGstRate] = useState<GstRate>(18);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) setModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen, saving]);

  const alarmItems = useMemo(
    () => items.filter((it) => it.currentStock <= it.reorderLevel),
    [items],
  );

  const pendingStockBills = useMemo(
    () =>
      invoices.filter(
        (inv) =>
          inv.status === 'posted' &&
          !inv.stockApplied &&
          !(lockedPeriods && lockedPeriods.has(inv.taxPeriod)),
      ),
    [invoices, lockedPeriods],
  );

  const handleSyncPendingBills = async () => {
    if (!onSyncPendingStock) return;
    setSyncingBills(true);
    try {
      const res = await onSyncPendingStock();
      if (res.syncedInvoices === 0) {
        showToast(
          lang === 'hi'
            ? 'सिंक करने के लिए कोई पेंडिंग बिल नहीं मिला।'
            : 'No pending bills needed stock sync.',
          'info',
        );
      } else {
        showToast(
          lang === 'hi'
            ? `${res.syncedInvoices} बिल सिंक हुए — ${res.updatedItems} आइटम अपडेट, ${res.createdItems} नए आइटम जुड़े।`
            : `Synced ${res.syncedInvoices} ${res.syncedInvoices === 1 ? 'bill' : 'bills'} — ${res.updatedItems} updated, ${res.createdItems} new added.`,
          'success',
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to sync stock from bills.', 'error');
    } finally {
      setSyncingBills(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      const isLow = it.currentStock <= it.reorderLevel;
      if (filter === 'alarm' && !isLow) return false;
      if (filter === 'healthy' && isLow) return false;
      if (!q) return true;
      return (
        it.name.toLowerCase().includes(q) ||
        it.sku.toLowerCase().includes(q) ||
        it.hsnCode.toLowerCase().includes(q) ||
        it.category.toLowerCase().includes(q)
      );
    });
  }, [items, filter, search]);

  const openCreateModal = () => {
    setEditingItem(null);
    setSku(`SKU-${Math.floor(1000 + Math.random() * 8999)}`);
    setName('');
    setHsnCode('');
    setCategory('');
    setUnit('pcs');
    setCurrentStock('0');
    setReorderLevel(String(shop.defaultReorderLevel ?? 10));
    setPurchasePrice('0');
    setSalePrice('0');
    setGstRate(18);
    setFormError('');
    setModalOpen(true);
  };

  const openEditModal = (it: InventoryItem) => {
    setEditingItem(it);
    setSku(it.sku);
    setName(it.name);
    setHsnCode(it.hsnCode);
    setCategory(it.category);
    setUnit(it.unit);
    setCurrentStock(String(it.currentStock));
    setReorderLevel(String(it.reorderLevel));
    setPurchasePrice(String(it.purchasePrice));
    setSalePrice(String(it.salePrice));
    setGstRate(it.gstRate);
    setFormError('');
    setModalOpen(true);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!name.trim()) {
      setFormError('Please enter item name.');
      return;
    }
    if (!sku.trim()) {
      setFormError('Please enter SKU code.');
      return;
    }
    const payload: UpsertItemInput = {
      sku: sku.trim().toUpperCase(),
      name: name.trim(),
      hsnCode: hsnCode.trim(),
      category: category.trim() || 'General',
      unit,
      currentStock: Math.max(0, parseFloat(currentStock) || 0),
      reorderLevel: Math.max(0, parseFloat(reorderLevel) || 0),
      purchasePrice: Math.max(0, parseFloat(purchasePrice) || 0),
      salePrice: Math.max(0, parseFloat(salePrice) || 0),
      gstRate,
    };
    setSaving(true);
    try {
      if (editingItem) {
        await onUpdateItem(editingItem.id, payload);
        showToast(lang === 'hi' ? 'आइटम अपडेट हो गया।' : 'Stock item updated.', 'success');
      } else {
        await onCreateItem(payload);
        showToast(lang === 'hi' ? 'नया आइटम जोड़ा गया।' : 'Stock item added.', 'success');
      }
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save item.');
    } finally {
      setSaving(false);
    }
  };

  const handleStep = async (it: InventoryItem, delta: number) => {
    const next = Math.max(0, Math.round((it.currentStock + delta) * 100) / 100);
    setBusyId(it.id);
    try {
      await onAdjustStock(it.id, next);
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await onDeleteItem(pendingDelete.id);
      showToast(lang === 'hi' ? 'आइटम हटाया गया।' : 'Stock item deleted.', 'info');
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleSeed = async () => {
    setSeeding(true);
    try {
      await onLoadStarterItems();
      showToast(lang === 'hi' ? '4 नमूना आइटम जोड़े गए।' : 'Added 4 sample grocery items.', 'success');
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink tracking-tight">
            {t('stock_title')}
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">{t('stock_sub')}</p>
        </div>
        <div className="flex items-center gap-2">
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                exportStockCsv(items);
                showToast(lang === 'hi' ? 'स्टॉक CSV डाउनलोड हो गई।' : 'Stock report exported.', 'success');
              }}
              className="h-11 px-4 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-4 h-4 text-brand" />
              {t('export_btn')}
            </button>
          )}
          <button
            type="button"
            onClick={openCreateModal}
            className="h-11 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {t('add_item_btn')}
          </button>
        </div>
      </div>

      {pendingStockBills.length > 0 && onSyncPendingStock && (
        <div className="p-4 rounded-2xl bg-warn-soft border border-warn/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <RefreshCw className="w-5 h-5 text-warn shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm min-w-0">
              <span className="font-semibold text-ink">
                {lang === 'hi'
                  ? `${pendingStockBills.length} पोस्ट किए गए बिलों से अभी स्टॉक अपडेट नहीं हुआ है`
                  : `${pendingStockBills.length} posted ${pendingStockBills.length === 1 ? 'bill has' : 'bills have'} not updated stock yet`}
              </span>
              <p className="text-xs text-ink-muted mt-0.5">
                {lang === 'hi'
                  ? 'सिंक करने पर खरीद/बिक्री की मात्रा स्टॉक में जुड़/घट जाएगी और नए आइटम अपने आप बन जाएँगे।'
                  : 'Syncing adds purchases, deducts sales, and creates missing items so reorder alerts stay accurate.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={syncingBills}
            onClick={handleSyncPendingBills}
            className="h-10 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            <RefreshCw className={`w-4 h-4 ${syncingBills ? 'animate-spin' : ''}`} />
            {syncingBills
              ? lang === 'hi'
                ? 'सिंक हो रहा है...'
                : 'Syncing...'
              : lang === 'hi'
                ? 'स्टॉक सिंक करें'
                : 'Sync Stock Now'}
          </button>
        </div>
      )}

      {alarmItems.length > 0 && (
        <div className="p-4 rounded-2xl bg-danger-soft border border-danger/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm min-w-0">
              <span className="font-semibold text-danger">
                {alarmItems.length} {t('reorder_alarm_prefix')}:
              </span>{' '}
              <span className="text-ink-muted">
                {alarmItems.map((i) => `${i.name} (${i.currentStock})`).join(' · ')}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setReorderModalOpen(true)}
            className="h-10 px-4 rounded-xl bg-[#167A4B] text-white text-xs font-semibold hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            <MessageCircle className="w-4 h-4" />
            {t('whatsapp_reorder')}
          </button>
        </div>
      )}

      <div className="grid grid-cols-3 p-1 rounded-xl bg-surface-subtle gap-1">
        {(
          [
            ['all', `${t('tab_all')} (${items.length})`],
            ['alarm', `${t('tab_alarm')} (${alarmItems.length})`],
            ['healthy', `${t('tab_healthy')} (${items.length - alarmItems.length})`],
          ] as [StockFilter, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`h-10 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate px-2 ${
              filter === key ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="relative">
        <Search className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('search_stock')}
          className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
        />
      </div>

      <div className="bg-surface border border-border-hair rounded-2xl overflow-hidden">
        {items.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <Package className="w-9 h-9 text-ink-muted/60 mx-auto" />
            <p className="text-sm font-semibold text-ink">{t('no_items_yet')}</p>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={openCreateModal}
                className="h-10 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover"
              >
                {t('add_item_btn')}
              </button>
              <button
                type="button"
                disabled={seeding}
                onClick={handleSeed}
                className="h-10 px-4 rounded-xl bg-canvas border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle disabled:opacity-50"
              >
                {seeding ? '...' : t('load_sample_items')}
              </button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-ink-muted">No matching items.</div>
        ) : (
          <div className="divide-y divide-border-hair">
            {filtered.map((item) => {
              const isOut = item.currentStock === 0;
              const isLow = item.currentStock <= item.reorderLevel;
              const barDenom = Math.max(item.reorderLevel * 2, item.currentStock, 1);
              const pct = Math.min(100, Math.round((item.currentStock / barDenom) * 100));
              const busy = busyId === item.id;
              return (
                <div
                  key={item.id}
                  className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink truncate">{item.name}</p>
                        <p className="text-xs text-ink-muted mt-0.5 truncate">
                          <span className="font-mono">{item.sku}</span> · {item.category} · HSN{' '}
                          <span className="font-mono">{item.hsnCode || '—'}</span> · GST {item.gstRate}% · Sell{' '}
                          <span className="font-mono tabular-nums">{formatINR(item.salePrice)}</span>
                        </p>
                      </div>
                      <span
                        className={`text-xs font-semibold whitespace-nowrap shrink-0 ${
                          isOut ? 'text-danger' : isLow ? 'text-warn' : 'text-brand'
                        }`}
                      >
                        {isOut ? t('out_of_stock') : isLow ? t('reorder_alarm_badge') : t('healthy_badge')}
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="flex-1 h-2 rounded-full bg-surface-subtle overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-200 ${
                            isOut ? 'bg-danger' : isLow ? 'bg-warn' : 'bg-brand'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="font-mono tabular-nums text-xs text-ink-muted shrink-0">
                        Min {item.reorderLevel} {item.unit}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between lg:justify-end gap-2 shrink-0">
                    <div className="flex items-center border border-border-hair rounded-xl overflow-hidden bg-canvas">
                      <button
                        type="button"
                        disabled={busy || item.currentStock <= 0}
                        onClick={() => handleStep(item, -1)}
                        aria-label={`Decrease stock for ${item.name}`}
                        className="w-11 h-11 flex items-center justify-center text-ink hover:bg-surface-subtle disabled:opacity-35"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="min-w-[68px] text-center font-mono tabular-nums text-sm font-bold text-ink px-2">
                        {item.currentStock}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleStep(item, 1)}
                        aria-label={`Increase stock for ${item.name}`}
                        className="w-11 h-11 flex items-center justify-center text-ink hover:bg-surface-subtle disabled:opacity-35"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => openEditModal(item)}
                      aria-label={`Edit ${item.name}`}
                      className="w-11 h-11 rounded-xl border border-border-hair text-ink-muted hover:text-ink hover:bg-surface-subtle flex items-center justify-center"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(item)}
                      aria-label={`Delete ${item.name}`}
                      className="w-11 h-11 rounded-xl border border-border-hair text-ink-muted hover:text-danger hover:bg-danger-soft flex items-center justify-center"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={lang === 'hi' ? 'आइटम हटाएँ?' : 'Delete stock item?'}
        description={
          pendingDelete
            ? lang === 'hi'
              ? `"${pendingDelete.name}" स्टॉक सूची से हट जाएगा।`
              : `"${pendingDelete.name}" will be removed from your inventory list.`
            : ''
        }
        confirmLabel={t('delete_btn')}
        cancelLabel={t('cancel')}
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setPendingDelete(null)}
      />

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-surface w-full sm:max-w-lg max-h-[92vh] rounded-t-3xl sm:rounded-2xl border border-border-hair flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-border-hair flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-ink">
                {editingItem ? 'Edit Stock Item' : t('add_item_btn')}
              </h2>
              <button
                type="button"
                aria-label="Close item form"
                onClick={() => setModalOpen(false)}
                className="w-10 h-10 rounded-xl hover:bg-surface-subtle flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveItem} className="p-5 overflow-y-auto space-y-4">
              {formError && (
                <div className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-ink mb-1">Item Name</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Basmati Rice 5kg"
                    maxLength={120}
                    required
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">SKU Code</label>
                  <input
                    type="text"
                    value={sku}
                    onChange={(e) => setSku(e.target.value.toUpperCase())}
                    maxLength={40}
                    required
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">HSN Code</label>
                  <input
                    type="text"
                    value={hsnCode}
                    onChange={(e) => setHsnCode(e.target.value)}
                    placeholder="1006"
                    maxLength={12}
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">Category</label>
                  <input
                    type="text"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    placeholder="Grains & Staples"
                    maxLength={60}
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">Unit</label>
                  <select
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair text-sm text-ink"
                  >
                    {ITEM_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">Current Stock</label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={currentStock}
                    onChange={(e) => setCurrentStock(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono tabular-nums text-sm text-ink"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">
                    Reorder Alarm Level
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={reorderLevel}
                    onChange={(e) => setReorderLevel(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono tabular-nums text-sm text-ink"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">Purchase Price (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={purchasePrice}
                    onChange={(e) => setPurchasePrice(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono tabular-nums text-sm text-ink"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">Sale Price (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={salePrice}
                    onChange={(e) => setSalePrice(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono tabular-nums text-sm text-ink"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-ink mb-1">GST Rate</label>
                  <select
                    value={gstRate}
                    onChange={(e) => setGstRate(Number(e.target.value) as GstRate)}
                    className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink"
                  >
                    {GST_RATES.map((r) => (
                      <option key={r} value={r}>
                        {r}% GST
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="w-full h-12 rounded-xl bg-brand text-white text-sm font-semibold hover:bg-brand-hover disabled:opacity-50"
              >
                {saving ? t('saving') : editingItem ? 'Update Item' : t('add_item_btn')}
              </button>
            </form>
          </div>
        </div>
      )}
      {reorderModalOpen && (
        <ReorderWhatsAppModal
          shop={shop}
          lowStockItems={alarmItems}
          onClose={() => setReorderModalOpen(false)}
        />
      )}
    </div>
  );
};
