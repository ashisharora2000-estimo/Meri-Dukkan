import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  MessageCircle,
  Minus,
  Package,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import { GST_RATES, GstRate, InventoryItem, Invoice, ITEM_UNITS, Shop } from '../types/domain';
import { exportStockCsv } from '../lib/csv';
import { formatINR, formatINRCompact } from '../lib/format';
import {
  ImportOpeningStockResult,
  OpeningStockImportRow,
  SyncPendingStockResult,
  UpsertItemInput,
} from '../lib/firestoreService';
import {
  buildItemHistoryMap,
  computeItemInsight,
  getAdjustmentReasonLabel,
  ItemHistorySummary,
  ItemInsight,
  loadStockAdjustments,
  recordStockAdjustment,
  SLOW_MOVING_DAYS,
  StockAdjustmentEntry,
  StockAdjustmentReason,
} from '../lib/stockSync';
import { useLanguage } from '../lib/i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { ItemHistoryModal } from './ItemHistoryModal';
import { OpeningBalanceModal } from './OpeningBalanceModal';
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
  onImportOpeningStock?: (
    rows: OpeningStockImportRow[],
    mode: 'replace' | 'add',
  ) => Promise<ImportOpeningStockResult>;
}

type StockFilter = 'all' | 'alarm' | 'healthy';
type StockSort = 'name' | 'urgent' | 'value' | 'slow' | 'margin' | 'rate_hike';

const ADJUST_REASONS: StockAdjustmentReason[] = [
  'count_check',
  'damaged',
  'expired',
  'sample_use',
  'found_extra',
];

const EMPTY_HISTORY: ItemHistorySummary = {
  movements: [],
  purchasedQty: 0,
  purchasedValue: 0,
  avgPurchaseRate: 0,
  soldQty: 0,
  soldValue: 0,
  avgSaleRate: 0,
  lastPurchaseDate: '',
  lastPurchaseRate: 0,
  lastPurchaseParty: '',
  lastSaleDate: '',
  lastSaleRate: 0,
};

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
  onImportOpeningStock,
}) => {
  const { t, lang } = useLanguage();
  const { showToast } = useToast();

  const [filter, setFilter] = useState<StockFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [sortBy, setSortBy] = useState<StockSort>('urgent');
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<InventoryItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [syncingBills, setSyncingBills] = useState(false);
  const [reorderModalOpen, setReorderModalOpen] = useState(false);
  const [openingModalOpen, setOpeningModalOpen] = useState(false);
  const [historyItem, setHistoryItem] = useState<InventoryItem | null>(null);

  // Inline tap-to-edit quantity state
  const [adjustTargetId, setAdjustTargetId] = useState<string | null>(null);
  const [adjustQty, setAdjustQty] = useState('');
  const [adjustReason, setAdjustReason] = useState<StockAdjustmentReason>('count_check');
  const [adjustNote, setAdjustNote] = useState('');
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [adjustments, setAdjustments] = useState<StockAdjustmentEntry[]>(() =>
    loadStockAdjustments(shop.id),
  );

  // Reload adjustment notes whenever active shop changes
  useEffect(() => {
    setAdjustments(loadStockAdjustments(shop.id));
    setAdjustTargetId(null);
  }, [shop.id]);

  // Add/Edit form state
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

  const historyMap = useMemo(
    () => buildItemHistoryMap(items, invoices),
    [items, invoices],
  );

  const insightMap = useMemo(() => {
    const map = new Map<string, ItemInsight>();
    for (const item of items) {
      map.set(item.id, computeItemInsight(item, historyMap.get(item.id)));
    }
    return map;
  }, [items, historyMap]);

  const moneySummary = useMemo(() => {
    let totalStockValue = 0;
    let totalSaleValue = 0;
    let reorderCost = 0;
    let slowCount = 0;
    let slowValue = 0;
    let alertCount = 0;
    for (const item of items) {
      const ins = insightMap.get(item.id);
      if (!ins) continue;
      totalStockValue += ins.stockValue;
      totalSaleValue += ins.potentialSaleValue;
      if (item.currentStock <= item.reorderLevel) {
        reorderCost += ins.reorderCostNeeded;
      }
      if (ins.isSlowMoving) {
        slowCount += 1;
        slowValue += ins.stockValue;
      }
      if (ins.hasRateHike || ins.isLoss || ins.isLowMargin) {
        alertCount += 1;
      }
    }
    return {
      totalStockValue: Math.round(totalStockValue * 100) / 100,
      totalSaleValue: Math.round(totalSaleValue * 100) / 100,
      reorderCost: Math.round(reorderCost * 100) / 100,
      slowCount,
      slowValue: Math.round(slowValue * 100) / 100,
      alertCount,
    };
  }, [items, insightMap]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      const c = (it.category || '').trim();
      if (c) set.add(c);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [items]);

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
    const list = items.filter((it) => {
      const isLow = it.currentStock <= it.reorderLevel;
      if (filter === 'alarm' && !isLow) return false;
      if (filter === 'healthy' && isLow) return false;
      if (categoryFilter !== 'all' && (it.category || '').trim() !== categoryFilter) return false;
      if (!q) return true;
      return (
        it.name.toLowerCase().includes(q) ||
        it.sku.toLowerCase().includes(q) ||
        it.hsnCode.toLowerCase().includes(q) ||
        it.category.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      const insA = insightMap.get(a.id);
      const insB = insightMap.get(b.id);
      if (sortBy === 'urgent') {
        const rank = (it: InventoryItem) =>
          it.currentStock === 0 ? 0 : it.currentStock <= it.reorderLevel ? 1 : 2;
        const d = rank(a) - rank(b);
        if (d !== 0) return d;
        return a.name.localeCompare(b.name);
      }
      if (sortBy === 'value') {
        return (insB?.stockValue || 0) - (insA?.stockValue || 0);
      }
      if (sortBy === 'slow') {
        const sA = insA?.isSlowMoving ? 1 : 0;
        const sB = insB?.isSlowMoving ? 1 : 0;
        if (sA !== sB) return sB - sA;
        const dA = insA?.daysSinceLastSale ?? insA?.daysSinceLastPurchase ?? -1;
        const dB = insB?.daysSinceLastSale ?? insB?.daysSinceLastPurchase ?? -1;
        if (dA !== dB) return dB - dA;
        return (insB?.stockValue || 0) - (insA?.stockValue || 0);
      }
      if (sortBy === 'margin') {
        const mA = insA?.hasPricePair ? insA.marginPct : 999;
        const mB = insB?.hasPricePair ? insB.marginPct : 999;
        if (mA !== mB) return mA - mB;
        return a.name.localeCompare(b.name);
      }
      if (sortBy === 'rate_hike') {
        const hA = insA?.hasRateHike ? 1 : 0;
        const hB = insB?.hasRateHike ? 1 : 0;
        if (hA !== hB) return hB - hA;
        return (insB?.rateHikeDelta || 0) - (insA?.rateHikeDelta || 0);
      }
      return a.name.localeCompare(b.name);
    });
  }, [items, filter, categoryFilter, search, sortBy, insightMap]);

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

  const handleQuickUpdateBuyPrice = async (item: InventoryItem, newBuyPrice: number) => {
    const payload: UpsertItemInput = {
      sku: item.sku,
      name: item.name,
      hsnCode: item.hsnCode,
      category: item.category,
      unit: item.unit,
      currentStock: item.currentStock,
      reorderLevel: item.reorderLevel,
      purchasePrice: newBuyPrice,
      salePrice: item.salePrice,
      gstRate: item.gstRate,
    };
    try {
      await onUpdateItem(item.id, payload);
      setHistoryItem((prev) => (prev && prev.id === item.id ? { ...prev, purchasePrice: newBuyPrice } : prev));
      showToast(
        lang === 'hi'
          ? `खरीद भाव ${formatINR(newBuyPrice)} पर अपडेट हो गया।`
          : `Buy price updated to ${formatINR(newBuyPrice)}.`,
        'success',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update buy price.', 'error');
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

  const openInlineAdjust = (it: InventoryItem) => {
    if (adjustTargetId === it.id) {
      setAdjustTargetId(null);
      return;
    }
    setAdjustTargetId(it.id);
    setAdjustQty(String(it.currentStock));
    setAdjustReason('count_check');
    setAdjustNote('');
  };

  const handleSaveInlineAdjust = async (it: InventoryItem, e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseFloat(adjustQty);
    if (!Number.isFinite(parsed) || parsed < 0) {
      showToast(
        lang === 'hi' ? 'सही मात्रा लिखें (0 या उससे ज़्यादा)।' : 'Enter a valid quantity (0 or more).',
        'error',
      );
      return;
    }
    const next = Math.round(parsed * 100) / 100;
    const delta = Math.round((next - it.currentStock) * 100) / 100;
    if (delta === 0 && !adjustNote.trim()) {
      setAdjustTargetId(null);
      return;
    }
    setAdjustSaving(true);
    try {
      await onAdjustStock(it.id, next);
      const updatedLog = recordStockAdjustment(shop.id, {
        itemId: it.id,
        itemName: it.name,
        prevQty: it.currentStock,
        nextQty: next,
        delta,
        unit: it.unit,
        reason: adjustReason,
        note: adjustNote.trim().slice(0, 80),
      });
      setAdjustments(updatedLog);
      setAdjustTargetId(null);
      showToast(
        lang === 'hi'
          ? `${it.name}: ${it.currentStock} → ${next} ${it.unit} (${getAdjustmentReasonLabel(adjustReason, 'hi')})`
          : `${it.name}: ${it.currentStock} → ${next} ${it.unit} (${getAdjustmentReasonLabel(adjustReason, 'en')})`,
        'success',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save stock count.', 'error');
    } finally {
      setAdjustSaving(false);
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

  const hasActiveFilters = filter !== 'all' || categoryFilter !== 'all' || search.trim() !== '';

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold text-ink tracking-tight">
            {t('stock_title')}
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">{t('stock_sub')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                exportStockCsv(items);
                showToast(lang === 'hi' ? 'स्टॉक CSV डाउनलोड हो गई।' : 'Stock report exported.', 'success');
              }}
              className="h-10 px-3.5 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Download className="w-4 h-4 text-brand" />
              {t('export_btn')}
            </button>
          )}
          {onImportOpeningStock && (
            <button
              type="button"
              onClick={() => setOpeningModalOpen(true)}
              className="h-10 px-3.5 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Upload className="w-4 h-4 text-brand" />
              {lang === 'hi' ? 'ओपनिंग बैलेंस' : 'Opening Balance'}
            </button>
          )}
          <button
            type="button"
            onClick={openCreateModal}
            className="h-10 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Plus className="w-4 h-4" />
            {t('add_item_btn')}
          </button>
        </div>
      </div>

      {/* Total Stock Money Strip (3 Owner-Level Metrics) */}
      {items.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-surface border border-border-hair rounded-2xl px-4 py-3.5">
            <p className="text-xs text-ink-muted">
              {lang === 'hi' ? 'कुल स्टॉक वैल्यू (खरीद पर)' : 'Total Stock Value (at Cost)'}
            </p>
            <p className="font-mono tabular-nums text-xl font-bold text-ink mt-1">
              {formatINRCompact(moneySummary.totalStockValue)}
            </p>
            <p className="text-[11px] text-ink-muted mt-0.5 font-mono tabular-nums">
              {items.length} {lang === 'hi' ? 'आइटम' : items.length === 1 ? 'item' : 'items'} ·{' '}
              {lang === 'hi' ? 'बिक्री मूल्य' : 'Sale val'}{' '}
              {formatINRCompact(moneySummary.totalSaleValue)}
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setFilter(alarmItems.length > 0 ? 'alarm' : 'all');
              setSortBy('urgent');
            }}
            className="text-left bg-surface border border-border-hair rounded-2xl px-4 py-3.5 hover:border-warn/40 transition-colors"
          >
            <p className="text-xs text-ink-muted">
              {lang === 'hi' ? 'दोबारा ऑर्डर का अनुमानित खर्च' : 'Reorder Budget Needed'}
            </p>
            <p
              className={`font-mono tabular-nums text-xl font-bold mt-1 ${
                alarmItems.length > 0 ? 'text-warn' : 'text-brand'
              }`}
            >
              {alarmItems.length > 0 ? formatINRCompact(moneySummary.reorderCost) : '₹0'}
            </p>
            <p className="text-[11px] text-ink-muted mt-0.5">
              {alarmItems.length > 0
                ? lang === 'hi'
                  ? `${alarmItems.length} आइटम कम/खत्म · देखने के लिए टैप करें`
                  : `${alarmItems.length} low or out · tap to review`
                : lang === 'hi'
                  ? 'सभी आइटम पर्याप्त हैं'
                  : 'All items above reorder level'}
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setFilter('all');
              setSortBy('slow');
            }}
            className="text-left bg-surface border border-border-hair rounded-2xl px-4 py-3.5 hover:border-brand/40 transition-colors"
          >
            <p className="text-xs text-ink-muted">
              {lang === 'hi'
                ? `धीमा स्टॉक (${SLOW_MOVING_DAYS}+ दिन बिक्री नहीं)`
                : `Slow-Moving (${SLOW_MOVING_DAYS}+ days)`}
            </p>
            <p
              className={`font-mono tabular-nums text-xl font-bold mt-1 ${
                moneySummary.slowCount > 0 ? 'text-warn' : 'text-ink'
              }`}
            >
              {formatINRCompact(moneySummary.slowValue)}
            </p>
            <p className="text-[11px] text-ink-muted mt-0.5">
              {moneySummary.slowCount > 0
                ? lang === 'hi'
                  ? `${moneySummary.slowCount} आइटम में पैसा फंसा · देखने के लिए टैप करें`
                  : `${moneySummary.slowCount} ${moneySummary.slowCount === 1 ? 'item' : 'items'} idle · tap to sort`
                : moneySummary.alertCount > 0
                  ? lang === 'hi'
                    ? `${moneySummary.alertCount} भाव/मार्जिन अलर्ट`
                    : `${moneySummary.alertCount} rate or margin ${moneySummary.alertCount === 1 ? 'alert' : 'alerts'}`
                  : lang === 'hi'
                    ? 'कोई फंसा हुआ स्टॉक नहीं'
                    : 'No idle cash on shelf'}
            </p>
          </button>
        </div>
      )}

      {/* Pending Stock Sync Banner */}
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

      {/* Reorder Alarm Banner */}
      {alarmItems.length > 0 && (
        <div className="p-4 rounded-2xl bg-danger-soft border border-danger/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm min-w-0">
              <span className="font-semibold text-danger">
                {alarmItems.length} {t('reorder_alarm_prefix')}:
              </span>{' '}
              <span className="text-ink-muted">
                {alarmItems.slice(0, 6).map((i) => `${i.name} (${i.currentStock})`).join(' · ')}
                {alarmItems.length > 6 ? ` · +${alarmItems.length - 6} more` : ''}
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

      {/* Segmented Status Tabs */}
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

      {/* Search + Category + Sort Row */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('search_stock')}
            className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
        </div>

        <div className="grid grid-cols-2 sm:flex gap-2.5 shrink-0">
          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="h-11 px-3 rounded-xl bg-surface border border-border-hair text-xs sm:text-sm text-ink sm:w-44 focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          >
            <option value="all">{lang === 'hi' ? 'सभी कैटेगरी' : 'All categories'}</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <div className="relative">
            <ArrowUpDown className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              aria-label="Sort stock items"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as StockSort)}
              className="w-full h-11 pl-8 pr-3 rounded-xl bg-surface border border-border-hair text-xs sm:text-sm text-ink sm:w-48 focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
            >
              <option value="urgent">{lang === 'hi' ? 'कम स्टॉक पहले' : 'Out & low first'}</option>
              <option value="name">{lang === 'hi' ? 'नाम (A–Z)' : 'Name (A–Z)'}</option>
              <option value="value">{lang === 'hi' ? 'ज़्यादा वैल्यू पहले' : 'Highest value'}</option>
              <option value="slow">{lang === 'hi' ? 'धीमा स्टॉक पहले' : 'Slow moving first'}</option>
              <option value="margin">{lang === 'hi' ? 'कम मार्जिन पहले' : 'Low margin first'}</option>
              <option value="rate_hike">{lang === 'hi' ? 'भाव बढ़ा पहले' : 'Rate hike first'}</option>
            </select>
          </div>
        </div>
      </div>

      {/* Inventory List */}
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
              {onImportOpeningStock && (
                <button
                  type="button"
                  onClick={() => setOpeningModalOpen(true)}
                  className="h-10 px-4 rounded-xl bg-surface border border-brand/30 text-xs font-semibold text-brand hover:bg-brand-soft inline-flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {lang === 'hi' ? 'ओपनिंग बैलेंस अपलोड करें' : 'Upload Opening Balance'}
                </button>
              )}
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
          <div className="p-8 text-center space-y-2.5">
            <p className="text-sm font-semibold text-ink">
              {lang === 'hi' ? 'कोई आइटम नहीं मिला।' : 'No matching items.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setFilter('all');
                  setCategoryFilter('all');
                  setSearch('');
                }}
                className="text-xs font-semibold text-brand hover:underline"
              >
                {lang === 'hi' ? 'फ़िल्टर हटाएँ' : 'Clear filters'}
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-border-hair">
            {filtered.map((item) => {
              const isOut = item.currentStock === 0;
              const isLow = item.currentStock <= item.reorderLevel;
              const barDenom = Math.max(item.reorderLevel * 2, item.currentStock, 1);
              const pct = Math.min(100, Math.round((item.currentStock / barDenom) * 100));
              const busy = busyId === item.id;
              const itemHist = historyMap.get(item.id);
              const billCount = itemHist ? itemHist.movements.length : 0;
              const ins = insightMap.get(item.id);
              const isAdjusting = adjustTargetId === item.id;
              const parsedNext = parseFloat(adjustQty);
              const adjDelta = Number.isFinite(parsedNext)
                ? Math.round((parsedNext - item.currentStock) * 100) / 100
                : 0;

              return (
                <div
                  key={item.id}
                  className="hover:bg-canvas/40 transition-colors"
                >
                  <div className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <button
                      type="button"
                      onClick={() => setHistoryItem(item)}
                      aria-label={`View purchase and sale history for ${item.name}`}
                      className="min-w-0 flex-1 space-y-2 text-left group focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 rounded-xl"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-ink truncate group-hover:text-brand transition-colors inline-flex items-center gap-1 max-w-full">
                            <span className="truncate">{item.name}</span>
                            <ChevronRight className="w-3.5 h-3.5 text-ink-muted group-hover:text-brand shrink-0 transition-transform group-hover:translate-x-0.5" />
                          </p>
                          <p className="text-xs text-ink-muted mt-0.5 truncate">
                            <span className="font-mono">{item.sku}</span> · {item.category} · HSN{' '}
                            <span className="font-mono">{item.hsnCode || '—'}</span> · GST{' '}
                            {item.gstRate}% · Sell{' '}
                            <span className="font-mono tabular-nums">{formatINR(item.salePrice)}</span>
                            {ins && ins.stockValue > 0 && (
                              <>
                                {' '}· Val{' '}
                                <span className="font-mono tabular-nums text-ink">
                                  {formatINRCompact(ins.stockValue)}
                                </span>
                              </>
                            )}
                            {billCount > 0 && (
                              <>
                                {' '}·{' '}
                                <span className="text-brand font-medium">
                                  {lang === 'hi'
                                    ? `${billCount} बिल`
                                    : `${billCount} ${billCount === 1 ? 'bill' : 'bills'}`}
                                </span>
                              </>
                            )}
                          </p>

                          {/* Quiet inline actionable insights (Zero-Pill discipline) */}
                          {ins && (ins.hasRateHike || ins.isLoss || ins.isLowMargin || ins.isSlowMoving) && (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1 text-[11px] font-medium">
                              {ins.hasRateHike && (
                                <span className="inline-flex items-center gap-1 text-warn">
                                  <TrendingUp className="w-3 h-3 shrink-0" />
                                  {lang === 'hi'
                                    ? `भाव ↑ +${formatINR(ins.rateHikeDelta)}`
                                    : `Rate ↑ +${formatINR(ins.rateHikeDelta)}`}
                                </span>
                              )}
                              {ins.isLoss && (
                                <span className="inline-flex items-center gap-1 text-danger font-semibold">
                                  <AlertTriangle className="w-3 h-3 shrink-0" />
                                  {lang === 'hi'
                                    ? `घाटा ${formatINR(ins.marginPerUnit)}`
                                    : `Loss ${formatINR(ins.marginPerUnit)}/${item.unit}`}
                                </span>
                              )}
                              {ins.isLowMargin && !ins.isLoss && (
                                <span className="inline-flex items-center gap-1 text-warn">
                                  <AlertTriangle className="w-3 h-3 shrink-0" />
                                  {lang === 'hi'
                                    ? `कम मार्जिन ${ins.marginPct.toFixed(0)}%`
                                    : `Thin margin ${ins.marginPct.toFixed(0)}%`}
                                </span>
                              )}
                              {ins.isSlowMoving && (
                                <span className="inline-flex items-center gap-1 text-ink-muted">
                                  <Clock className="w-3 h-3 text-warn shrink-0" />
                                  {ins.neverSoldOld
                                    ? lang === 'hi'
                                      ? `${ins.daysSinceLastPurchase} दिन से बिना बिक्री`
                                      : `No sale yet (${ins.daysSinceLastPurchase}d)`
                                    : lang === 'hi'
                                      ? `${ins.daysSinceLastSale} दिन से बिक्री नहीं`
                                      : `No sale in ${ins.daysSinceLastSale}d`}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <span
                          className={`text-xs font-semibold whitespace-nowrap shrink-0 ${
                            isOut ? 'text-danger' : isLow ? 'text-warn' : 'text-brand'
                          }`}
                        >
                          {isOut
                            ? t('out_of_stock')
                            : isLow
                              ? t('reorder_alarm_badge')
                              : t('healthy_badge')}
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
                    </button>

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
                        <button
                          type="button"
                          onClick={() => openInlineAdjust(item)}
                          title={
                            lang === 'hi'
                              ? 'सीधे संख्या बदलने के लिए टैप करें'
                              : 'Tap to enter exact count with reason'
                          }
                          aria-label={`Set exact stock count for ${item.name}`}
                          className={`min-w-[72px] h-11 text-center font-mono tabular-nums text-sm font-bold px-2 transition-colors border-x border-border-hair/60 ${
                            isAdjusting
                              ? 'bg-brand-soft text-brand'
                              : 'text-ink hover:bg-surface-subtle'
                          }`}
                        >
                          {item.currentStock}
                        </button>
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

                  {/* Inline Tap-to-Edit Quantity Panel */}
                  {isAdjusting && (
                    <form
                      onSubmit={(e) => handleSaveInlineAdjust(item, e)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setAdjustTargetId(null);
                      }}
                      className="px-4 sm:px-5 pb-4 pt-3 bg-canvas border-t border-border-hair/70 flex flex-col md:flex-row md:items-end gap-2.5"
                    >
                      <div className="w-full md:w-32 shrink-0">
                        <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                          {lang === 'hi' ? `सही गिनती (${item.unit})` : `New qty (${item.unit})`}
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          autoFocus
                          value={adjustQty}
                          onChange={(e) => setAdjustQty(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg bg-surface border border-border-hair font-mono tabular-nums text-sm font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                        />
                      </div>

                      <div className="w-full md:w-44 shrink-0">
                        <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                          {lang === 'hi' ? 'कारण' : 'Reason'}
                        </label>
                        <select
                          value={adjustReason}
                          onChange={(e) => setAdjustReason(e.target.value as StockAdjustmentReason)}
                          className="w-full h-10 px-2.5 rounded-lg bg-surface border border-border-hair text-xs sm:text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                        >
                          {ADJUST_REASONS.map((r) => (
                            <option key={r} value={r}>
                              {getAdjustmentReasonLabel(r, lang)}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex-1 min-w-0">
                        <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                          {lang === 'hi' ? 'छोटा नोट (वैकल्पिक)' : 'Note (optional)'}
                        </label>
                        <input
                          type="text"
                          maxLength={80}
                          value={adjustNote}
                          onChange={(e) => setAdjustNote(e.target.value)}
                          placeholder={
                            lang === 'hi' ? 'जैसे: शेल्फ गिनती, 2 पैकेट फटे' : 'e.g. shelf check, 2 torn'
                          }
                          className="w-full h-10 px-3 rounded-lg bg-surface border border-border-hair text-xs sm:text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                        />
                      </div>

                      <div className="flex items-center justify-between md:justify-end gap-2 shrink-0 pt-1 md:pt-0">
                        {Number.isFinite(parsedNext) && (
                          <span
                            className={`font-mono tabular-nums text-xs font-semibold mr-1 ${
                              adjDelta > 0
                                ? 'text-brand'
                                : adjDelta < 0
                                  ? 'text-danger'
                                  : 'text-ink-muted'
                            }`}
                          >
                            {adjDelta > 0 ? '+' : ''}
                            {adjDelta} {item.unit}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setAdjustTargetId(null)}
                          className="h-10 px-3 rounded-lg border border-border-hair bg-surface text-xs font-semibold text-ink-muted hover:text-ink"
                        >
                          {t('cancel')}
                        </button>
                        <button
                          type="submit"
                          disabled={adjustSaving}
                          className="h-10 px-3.5 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-50 inline-flex items-center gap-1"
                        >
                          <Check className="w-3.5 h-3.5" />
                          {adjustSaving ? '...' : lang === 'hi' ? 'सेव करें' : 'Save'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Tap hint when items exist */}
      {items.length > 0 && (
        <p className="text-[11px] text-ink-muted text-center">
          {lang === 'hi'
            ? 'खरीद/बिक्री इतिहास देखने के लिए आइटम नाम पर टैप करें · सीधी गिनती और कारण लिखने के लिए संख्या पर टैप करें।'
            : 'Tap any item name for full bill history · Tap the quantity number to enter an exact count with a reason.'}
        </p>
      )}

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
                  <label className="block text-xs font-semibold text-ink mb-1">
                    {editingItem
                      ? lang === 'hi'
                        ? 'मौजूदा स्टॉक'
                        : 'Current Stock'
                      : lang === 'hi'
                        ? 'ओपनिंग / शुरुआती स्टॉक'
                        : 'Opening / Current Stock'}
                  </label>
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
      {historyItem && (
        <ItemHistoryModal
          item={historyItem}
          history={historyMap.get(historyItem.id) || EMPTY_HISTORY}
          insight={insightMap.get(historyItem.id)}
          adjustments={adjustments.filter((a) => a.itemId === historyItem.id)}
          onClose={() => setHistoryItem(null)}
          onEdit={(it) => openEditModal(it)}
          onOpenReorder={alarmItems.length > 0 ? () => setReorderModalOpen(true) : undefined}
          onQuickUpdateBuyPrice={handleQuickUpdateBuyPrice}
        />
      )}
      {openingModalOpen && onImportOpeningStock && (
        <OpeningBalanceModal
          shop={shop}
          items={items}
          onClose={() => setOpeningModalOpen(false)}
          onImport={onImportOpeningStock}
        />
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
