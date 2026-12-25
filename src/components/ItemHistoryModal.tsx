import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Edit3,
  MessageCircle,
  Package,
  X,
} from 'lucide-react';
import { InventoryItem } from '../types/domain';
import { formatINR } from '../lib/format';
import { useLanguage } from '../lib/i18n';
import { ItemHistorySummary } from '../lib/stockSync';

interface ItemHistoryModalProps {
  item: InventoryItem;
  history: ItemHistorySummary;
  onClose: () => void;
  onEdit: (item: InventoryItem) => void;
  onOpenReorder?: () => void;
}

type HistoryTab = 'all' | 'purchase' | 'sale';

export const ItemHistoryModal: React.FC<ItemHistoryModalProps> = ({
  item,
  history,
  onClose,
  onEdit,
  onOpenReorder,
}) => {
  const { lang } = useLanguage();
  const [tab, setTab] = useState<HistoryTab>('all');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const purchaseMovements = useMemo(
    () => history.movements.filter((m) => m.type === 'purchase'),
    [history.movements],
  );
  const saleMovements = useMemo(
    () => history.movements.filter((m) => m.type === 'sale'),
    [history.movements],
  );
  const visible =
    tab === 'purchase'
      ? purchaseMovements
      : tab === 'sale'
        ? saleMovements
        : history.movements;

  const isOut = item.currentStock === 0;
  const isLow = item.currentStock <= item.reorderLevel;
  const refBuy = item.purchasePrice || history.avgPurchaseRate;
  const refSell = item.salePrice || history.avgSaleRate;
  const unitMargin = refBuy > 0 && refSell > 0 ? refSell - refBuy : 0;
  const stockValue = Math.max(0, item.currentStock * refBuy);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`${item.name} purchase and sale history`}
      onClick={onClose}
    >
      <div
        className="bg-surface w-full sm:max-w-2xl max-h-[92vh] rounded-t-3xl sm:rounded-2xl border border-border-hair flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-border-hair flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg font-bold text-ink truncate">
                {item.name}
              </h2>
              <span
                className={`text-xs font-semibold whitespace-nowrap ${
                  isOut ? 'text-danger' : isLow ? 'text-warn' : 'text-brand'
                }`}
              >
                {isOut
                  ? lang === 'hi'
                    ? 'स्टॉक खत्म'
                    : 'Out of stock'
                  : isLow
                    ? lang === 'hi'
                      ? 'ऑर्डर करें'
                      : 'Reorder soon'
                    : lang === 'hi'
                      ? 'पर्याप्त'
                      : 'In stock'}
              </span>
            </div>
            <p className="text-xs text-ink-muted mt-0.5 truncate">
              <span className="font-mono">{item.sku}</span> · {item.category} · HSN{' '}
              <span className="font-mono">{item.hsnCode || '—'}</span> · GST {item.gstRate}%
            </p>
          </div>
          <button
            type="button"
            aria-label="Close item history"
            onClick={onClose}
            className="w-10 h-10 rounded-xl hover:bg-surface-subtle flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-xl bg-canvas border border-border-hair">
              <p className="text-[11px] text-ink-muted">
                {lang === 'hi' ? 'मौजूदा / मिन. स्टॉक' : 'Current / Reorder'}
              </p>
              <p
                className={`font-mono tabular-nums text-base font-bold mt-0.5 ${
                  isOut ? 'text-danger' : isLow ? 'text-warn' : 'text-ink'
                }`}
              >
                {item.currentStock} / {item.reorderLevel}
              </p>
              <p className="text-[11px] text-ink-muted">{item.unit}</p>
            </div>

            <div className="p-3 rounded-xl bg-canvas border border-border-hair">
              <p className="text-[11px] text-ink-muted">
                {lang === 'hi' ? 'कुल खरीद (इन)' : 'Total Purchased'}
              </p>
              <p className="font-mono tabular-nums text-base font-bold text-brand mt-0.5">
                {history.purchasedQty} {item.unit}
              </p>
              <p className="font-mono tabular-nums text-[11px] text-ink-muted truncate">
                {formatINR(history.purchasedValue)}
                {history.avgPurchaseRate > 0 ? ` · avg ${formatINR(history.avgPurchaseRate)}` : ''}
              </p>
            </div>

            <div className="p-3 rounded-xl bg-canvas border border-border-hair">
              <p className="text-[11px] text-ink-muted">
                {lang === 'hi' ? 'कुल बिक्री (आउट)' : 'Total Sold'}
              </p>
              <p className="font-mono tabular-nums text-base font-bold text-ink mt-0.5">
                {history.soldQty} {item.unit}
              </p>
              <p className="font-mono tabular-nums text-[11px] text-ink-muted truncate">
                {formatINR(history.soldValue)}
                {history.avgSaleRate > 0 ? ` · avg ${formatINR(history.avgSaleRate)}` : ''}
              </p>
            </div>

            <div className="p-3 rounded-xl bg-canvas border border-border-hair">
              <p className="text-[11px] text-ink-muted">
                {lang === 'hi' ? 'स्टॉक वैल्यू / मार्जिन' : 'Stock Value'}
              </p>
              <p className="font-mono tabular-nums text-base font-bold text-ink mt-0.5">
                {formatINR(stockValue)}
              </p>
              <p className="font-mono tabular-nums text-[11px] text-ink-muted truncate">
                {unitMargin !== 0
                  ? `${unitMargin > 0 ? '+' : ''}${formatINR(unitMargin)} / ${item.unit}`
                  : `${lang === 'hi' ? 'खरीद' : 'Buy'} ${formatINR(item.purchasePrice)}`}
              </p>
            </div>
          </div>

          {/* Last Activity Dates */}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
            <span>
              {lang === 'hi' ? 'खरीद भाव' : 'Buy price'}:{' '}
              <span className="font-mono font-semibold text-ink">
                {formatINR(item.purchasePrice)}
              </span>
            </span>
            <span>
              {lang === 'hi' ? 'बिक्री भाव' : 'Sell price'}:{' '}
              <span className="font-mono font-semibold text-ink">
                {formatINR(item.salePrice)}
              </span>
            </span>
            {history.lastPurchaseDate && (
              <span>
                {lang === 'hi' ? 'आखिरी खरीद' : 'Last purchase'}:{' '}
                <span className="font-mono text-ink">{history.lastPurchaseDate}</span>
              </span>
            )}
            {history.lastSaleDate && (
              <span>
                {lang === 'hi' ? 'आखिरी बिक्री' : 'Last sale'}:{' '}
                <span className="font-mono text-ink">{history.lastSaleDate}</span>
              </span>
            )}
          </div>

          {/* Filter Tabs */}
          <div className="grid grid-cols-3 p-1 rounded-xl bg-surface-subtle gap-1">
            {(
              [
                [
                  'all',
                  `${lang === 'hi' ? 'सभी' : 'All'} (${history.movements.length})`,
                ],
                [
                  'purchase',
                  `${lang === 'hi' ? 'खरीद' : 'Purchases'} (${purchaseMovements.length})`,
                ],
                [
                  'sale',
                  `${lang === 'hi' ? 'बिक्री' : 'Sales'} (${saleMovements.length})`,
                ],
              ] as [HistoryTab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`h-9 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap truncate px-2 ${
                  tab === key
                    ? 'bg-surface text-ink shadow-sm'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Transaction List */}
          <div className="border border-border-hair rounded-2xl overflow-hidden bg-surface">
            {visible.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <Package className="w-8 h-8 text-ink-muted/50 mx-auto" />
                <p className="text-sm font-semibold text-ink">
                  {lang === 'hi'
                    ? 'अभी इस आइटम का कोई लेन-देन नहीं मिला।'
                    : 'No transactions found for this item yet.'}
                </p>
                <p className="text-xs text-ink-muted">
                  {lang === 'hi'
                    ? 'जब भी इस आइटम वाला खरीद या बिक्री बिल पोस्ट होगा, वह यहाँ अपने आप दिखेगा।'
                    : 'Posted purchase, sale, and return bills containing this item appear here automatically.'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border-hair">
                {visible.map((m, idx) => {
                  const isIn = m.qtyDelta > 0;
                  const kindLabel =
                    m.docKind === 'credit_note'
                      ? lang === 'hi'
                        ? 'क्रेडिट नोट (वापसी)'
                        : 'Credit Note (Return)'
                      : m.docKind === 'debit_note'
                        ? lang === 'hi'
                          ? 'डेबिट नोट (वापसी)'
                          : 'Debit Note (Return)'
                        : m.type === 'purchase'
                          ? lang === 'hi'
                            ? 'खरीद'
                            : 'Purchase'
                          : lang === 'hi'
                            ? 'बिक्री'
                            : 'Sale';
                  return (
                    <div
                      key={`${m.invoiceId}-${idx}`}
                      className="p-3.5 sm:px-4 flex items-start justify-between gap-3"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                            isIn ? 'bg-brand-soft text-brand' : 'bg-warn-soft text-warn'
                          }`}
                        >
                          {isIn ? (
                            <ArrowDownLeft className="w-4 h-4" />
                          ) : (
                            <ArrowUpRight className="w-4 h-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm font-semibold text-ink truncate">
                            {m.partyName}
                          </p>
                          <p className="text-[11px] text-ink-muted mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span className="font-mono">{m.invoiceNumber}</span>
                            <span>·</span>
                            <span>{kindLabel}</span>
                            <span>·</span>
                            <span className="font-mono">{m.invoiceDate}</span>
                            {!m.stockApplied && (
                              <>
                                <span>·</span>
                                <span className="text-warn font-medium">
                                  {lang === 'hi' ? 'स्टॉक बाकी' : 'Not synced'}
                                </span>
                              </>
                            )}
                          </p>
                          <p className="text-[11px] text-ink-muted font-mono tabular-nums mt-0.5">
                            @ {formatINR(m.rate)}
                            {m.discountPercent > 0 ? ` (-${m.discountPercent}% disc)` : ''} · GST{' '}
                            {m.gstRate}% · Taxable {formatINR(m.taxableAmount)}
                          </p>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <p
                          className={`font-mono tabular-nums text-xs sm:text-sm font-bold ${
                            isIn ? 'text-brand' : 'text-danger'
                          }`}
                        >
                          {m.qtyDelta > 0 ? '+' : ''}
                          {m.qtyDelta} {m.unit}
                        </p>
                        <p className="font-mono tabular-nums text-[11px] font-semibold text-ink mt-0.5">
                          {formatINR(m.lineTotal)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-border-hair bg-canvas flex flex-wrap items-center justify-end gap-2 pb-safe">
          {isLow && onOpenReorder && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenReorder();
              }}
              className="h-10 px-4 rounded-xl bg-[#167A4B] text-white text-xs font-semibold hover:opacity-90 inline-flex items-center gap-1.5"
            >
              <MessageCircle className="w-4 h-4" />
              {lang === 'hi' ? 'व्हाट्सऐप ऑर्डर' : 'Reorder on WhatsApp'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onClose();
              onEdit(item);
            }}
            className="h-10 px-4 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5"
          >
            <Edit3 className="w-4 h-4" />
            {lang === 'hi' ? 'आइटम / मिन. लेवल बदलें' : 'Edit Item / Reorder Level'}
          </button>
        </div>
      </div>
    </div>
  );
};
