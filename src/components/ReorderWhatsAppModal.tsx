import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, MessageCircle, X } from 'lucide-react';
import { InventoryItem, Shop } from '../types/domain';
import { buildWhatsAppUrl } from '../lib/format';
import { useLanguage } from '../lib/i18n';

interface ReorderWhatsAppModalProps {
  shop: Shop;
  lowStockItems: InventoryItem[];
  onClose: () => void;
}

export const ReorderWhatsAppModal: React.FC<ReorderWhatsAppModalProps> = ({
  shop,
  lowStockItems,
  onClose,
}) => {
  const { t, lang } = useLanguage();
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [copied, setCopied] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(lowStockItems.map((i) => i.id)),
  );
  const [orderQtyById, setOrderQtyById] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    for (const item of lowStockItems) {
      initial[item.id] = Math.max(item.reorderLevel * 2 - item.currentStock, item.reorderLevel, 5);
    }
    return initial;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const message = useMemo(() => {
    const chosen = lowStockItems.filter((i) => selectedIds.has(i.id));
    if (lang === 'hi') {
      return [
        `नमस्ते${supplierName.trim() ? ` ${supplierName.trim()}` : ''},`,
        `*${shop.shopName}* से नया स्टॉक ऑर्डर:`,
        '',
        ...chosen.map(
          (i, idx) =>
            `${idx + 1}. ${i.name} — *${orderQtyById[i.id] || 1} ${i.unit}* (अभी स्टॉक: ${i.currentStock} ${i.unit})`,
        ),
        '',
        shop.gstin ? `GSTIN: ${shop.gstin}` : null,
        shop.phone ? `संपर्क: ${shop.phone}` : null,
        'कृपया उपलब्धता और GST बिल भेजें। धन्यवाद!',
      ]
        .filter((x): x is string => x !== null)
        .join('\n');
    }
    return [
      `Hello${supplierName.trim() ? ` ${supplierName.trim()}` : ''},`,
      `Purchase order from *${shop.shopName}*:`,
      '',
      ...chosen.map(
        (i, idx) =>
          `${idx + 1}. ${i.name} — *${orderQtyById[i.id] || 1} ${i.unit}* (current: ${i.currentStock} ${i.unit})`,
      ),
      '',
      shop.gstin ? `GSTIN: ${shop.gstin}` : null,
      shop.phone ? `Phone: ${shop.phone}` : null,
      'Please share availability & GST invoice. Thank you!',
    ]
      .filter((x): x is string => x !== null)
      .join('\n');
  }, [lowStockItems, selectedIds, orderQtyById, shop, supplierName, lang]);

  const waUrl = buildWhatsAppUrl(message, supplierPhone);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="WhatsApp Reorder List"
    >
      <div className="bg-surface w-full sm:max-w-xl max-h-[92vh] rounded-t-3xl sm:rounded-2xl border border-border-hair flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-border-hair flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-ink">{t('whatsapp_reorder')}</h2>
            <p className="text-xs text-ink-muted">
              {lowStockItems.length} {lowStockItems.length === 1 ? 'low-stock item' : 'low-stock items'} ready to order
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close reorder modal"
            className="w-10 h-10 rounded-xl hover:bg-surface-subtle flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-ink mb-1">
                {lang === 'hi' ? 'सप्लायर नाम (वैकल्पिक)' : 'Supplier Name (Optional)'}
              </label>
              <input
                type="text"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                placeholder="e.g. Ganesh Distributors"
                className="w-full h-10 px-3 rounded-xl bg-surface border border-border-hair text-sm text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink mb-1">
                {lang === 'hi' ? 'सप्लायर WhatsApp नंबर' : 'Supplier WhatsApp Number'}
              </label>
              <input
                type="tel"
                inputMode="numeric"
                value={supplierPhone}
                onChange={(e) => setSupplierPhone(e.target.value.replace(/[^\d+]/g, '').slice(0, 14))}
                placeholder="9876543210 (optional)"
                className="w-full h-10 px-3 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink"
              />
            </div>
          </div>

          <div className="space-y-2">
            {lowStockItems.map((item) => {
              const checked = selectedIds.has(item.id);
              return (
                <div
                  key={item.id}
                  className="p-3 rounded-xl border border-border-hair bg-canvas flex items-center justify-between gap-3"
                >
                  <label className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleItem(item.id)}
                      className="w-4 h-4 accent-[#0F5C45] shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-ink truncate">{item.name}</p>
                      <p className="text-xs text-ink-muted font-mono">
                        Stock: {item.currentStock} / Min: {item.reorderLevel} {item.unit}
                      </p>
                    </div>
                  </label>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      type="number"
                      min={1}
                      step="any"
                      disabled={!checked}
                      value={orderQtyById[item.id] ?? 1}
                      onChange={(e) =>
                        setOrderQtyById((prev) => ({
                          ...prev,
                          [item.id]: Math.max(1, parseFloat(e.target.value) || 1),
                        }))
                      }
                      className="w-20 h-9 px-2 rounded-lg bg-surface border border-border-hair font-mono tabular-nums text-xs text-center text-ink disabled:opacity-45"
                    />
                    <span className="text-xs text-ink-muted w-9 truncate">{item.unit}</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div>
            <p className="text-xs font-semibold text-ink mb-1.5">
              {lang === 'hi' ? 'मैसेज प्रीव्यू' : 'Message Preview'}
            </p>
            <pre className="p-3 rounded-xl bg-canvas border border-border-hair text-xs font-sans text-ink whitespace-pre-wrap leading-relaxed">
              {message}
            </pre>
          </div>
        </div>

        <div className="px-5 py-4 border-t border-border-hair bg-surface grid grid-cols-2 gap-2.5 pb-safe">
          <button
            type="button"
            onClick={handleCopy}
            className="h-11 rounded-xl border border-border-hair bg-canvas text-ink text-xs font-semibold hover:bg-surface-subtle inline-flex items-center justify-center gap-1.5"
          >
            {copied ? <Check className="w-4 h-4 text-brand" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Copied' : t('copy_message')}
          </button>
          <a
            href={selectedIds.size > 0 ? waUrl : undefined}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={selectedIds.size === 0}
            className={`h-11 rounded-xl bg-[#167A4B] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${
              selectedIds.size === 0 ? 'opacity-45 pointer-events-none' : 'hover:opacity-90'
            }`}
          >
            <MessageCircle className="w-4 h-4" />
            {t('share_whatsapp')}
          </a>
        </div>
      </div>
    </div>
  );
};
