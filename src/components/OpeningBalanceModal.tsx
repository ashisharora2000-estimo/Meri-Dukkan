import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  Loader2,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { GST_RATES, GstRate, InventoryItem, ITEM_UNITS, Shop } from '../types/domain';
import {
  ImportOpeningStockResult,
  OpeningStockImportRow,
} from '../lib/firestoreService';
import { useLanguage } from '../lib/i18n';
import {
  downloadSampleOpeningStockCsv,
  extractOpeningStockFromFile,
  OpeningStockRow,
} from '../lib/openingStock';
import { findMatchingInventoryItem } from '../lib/stockSync';
import { useToast } from './ToastProvider';

interface OpeningBalanceModalProps {
  shop: Shop;
  items: InventoryItem[];
  onClose: () => void;
  onImport: (
    rows: OpeningStockImportRow[],
    mode: 'replace' | 'add',
  ) => Promise<ImportOpeningStockResult>;
}

interface EditableRow extends OpeningStockRow {
  selected: boolean;
}

export const OpeningBalanceModal: React.FC<OpeningBalanceModalProps> = ({
  shop,
  items,
  onClose,
  onImport,
}) => {
  const { lang } = useLanguage();
  const { showToast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  const defaultReorder = shop.defaultReorderLevel ?? 10;
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [mode, setMode] = useState<'replace' | 'add'>('replace');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !parsing && !importing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, parsing, importing]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setWarnings([]);
    setParsing(true);
    try {
      const res = await extractOpeningStockFromFile(file, defaultReorder);
      if (res.rows.length === 0) {
        setError(
          res.warnings[0] ||
            (lang === 'hi'
              ? 'इस रिपोर्ट में कोई आइटम नहीं मिला। कृपया सही CSV/PDF/फ़ोटो अपलोड करें।'
              : 'No product rows found in this file. Check the format or download our sample CSV.'),
        );
        return;
      }
      setSourceName(file.name);
      setWarnings(res.warnings);
      setRows(res.rows.map((r) => ({ ...r, selected: true })));
      showToast(
        lang === 'hi'
          ? `${res.rows.length} आइटम पढ़े गए। कृपया जांच कर इम्पोर्ट करें।`
          : `Loaded ${res.rows.length} ${res.rows.length === 1 ? 'item' : 'items'} from ${file.name}. Review before importing.`,
        'success',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read opening balance report.');
    } finally {
      setParsing(false);
    }
  };

  const handleAddManualRow = () => {
    setRows((prev) => [
      ...prev,
      {
        name: '',
        sku: '',
        hsnCode: '',
        category: 'General',
        unit: 'pcs',
        openingQty: 0,
        reorderLevel: defaultReorder,
        purchasePrice: 0,
        salePrice: 0,
        gstRate: 0,
        hasReorderColumn: true,
        hasPurchasePriceColumn: true,
        hasSalePriceColumn: true,
        hasGstColumn: true,
        selected: true,
      },
    ]);
  };

  const updateRow = (idx: number, patch: Partial<EditableRow>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const removeRow = (idx: number) => {
    setRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const rowMatches = useMemo(
    () =>
      rows.map((r) => {
        const cleanSku = r.sku.trim().toUpperCase();
        if (cleanSku) {
          const bySku = items.find((i) => i.sku.trim().toUpperCase() === cleanSku);
          if (bySku) return bySku;
        }
        return r.name.trim()
          ? findMatchingInventoryItem({ name: r.name, hsnCode: r.hsnCode }, items)
          : undefined;
      }),
    [rows, items],
  );

  const selectedCount = rows.filter((r) => r.selected && r.name.trim().length > 0).length;
  const matchedSelectedCount = rows.filter(
    (r, idx) => r.selected && r.name.trim().length > 0 && Boolean(rowMatches[idx]),
  ).length;
  const newSelectedCount = selectedCount - matchedSelectedCount;

  const handleConfirmImport = async () => {
    setError('');
    const chosen = rows.filter((r) => r.selected && r.name.trim().length > 0);
    if (chosen.length === 0) {
      setError(
        lang === 'hi'
          ? 'कम से कम एक आइटम चुनें और उसका नाम भरें।'
          : 'Select at least one row with an item name to import.',
      );
      return;
    }
    setImporting(true);
    try {
      const payload: OpeningStockImportRow[] = chosen.map(({ selected: _sel, ...rest }) => rest);
      const res = await onImport(payload, mode);
      showToast(
        lang === 'hi'
          ? `ओपनिंग स्टॉक सेव हो गया — ${res.createdCount} नए आइटम जुड़े, ${res.updatedCount} अपडेट हुए।`
          : `Opening balance saved — ${res.createdCount} new added, ${res.updatedCount} updated.`,
        'success',
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import opening balance.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Load inventory opening balance"
      onClick={() => {
        if (!parsing && !importing) onClose();
      }}
    >
      <div
        className="bg-surface w-full sm:max-w-3xl max-h-[92vh] rounded-t-3xl sm:rounded-2xl border border-border-hair flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-border-hair flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-ink">
              {lang === 'hi' ? 'ओपनिंग स्टॉक बैलेंस लोड करें' : 'Load Opening Balance Stock'}
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              {lang === 'hi'
                ? 'CSV (Excel/Tally), PDF, या रिपोर्ट की फ़ोटो अपलोड करें — या नीचे एक साथ कई आइटम भरें।'
                : 'Upload a CSV (Excel/Tally/Marg), PDF, or photo report — or add multiple opening stock rows manually.'}
            </p>
          </div>
          <button
            type="button"
            disabled={parsing || importing}
            aria-label="Close opening balance modal"
            onClick={onClose}
            className="w-10 h-10 rounded-xl hover:bg-surface-subtle flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* Upload + Template Strip */}
          <div className="p-4 rounded-2xl bg-brand-soft border border-brand/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <FileSpreadsheet className="w-5 h-5 text-brand shrink-0 mt-0.5" />
              <div className="text-xs min-w-0">
                <p className="font-semibold text-ink">
                  {sourceName
                    ? `${lang === 'hi' ? 'लोड हुई फ़ाइल' : 'Loaded file'}: ${sourceName}`
                    : lang === 'hi'
                      ? 'ओपनिंग स्टॉक रिपोर्ट अपलोड करें'
                      : 'Upload Opening Balance Report'}
                </p>
                <p className="text-ink-muted mt-0.5">
                  {lang === 'hi'
                    ? 'CSV / TSV, PDF, या JPG/PNG फ़ोटो (अधिकतम 8 MB)'
                    : 'Supports .CSV, .TSV, .PDF, or JPG/PNG/WebP photo (max 8 MB)'}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={downloadSampleOpeningStockCsv}
                className="h-9 px-3 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-brand" />
                {lang === 'hi' ? 'सैंपल CSV' : 'Sample CSV'}
              </button>
              <button
                type="button"
                disabled={parsing || importing}
                onClick={() => fileRef.current?.click()}
                className="h-9 px-3.5 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {parsing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                {parsing
                  ? lang === 'hi'
                    ? 'पढ़ा जा रहा है...'
                    : 'Reading...'
                  : lang === 'hi'
                    ? 'रिपोर्ट चुनें'
                    : 'Choose File'}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.tsv,.txt,.pdf,image/jpeg,image/png,image/webp"
                onChange={handleFileChange}
                className="hidden"
              />
            </div>
          </div>

          {error && (
            <div role="alert" className="p-3 rounded-xl bg-danger-soft text-danger text-xs font-medium">
              {error}
            </div>
          )}

          {warnings.length > 0 && (
            <div className="p-3 rounded-xl bg-warn-soft border border-warn/30 text-xs text-warn flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            </div>
          )}

          {/* Mode Toggle for Existing Items */}
          {items.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-ink">
                {lang === 'hi'
                  ? 'अगर कोई आइटम पहले से मौजूद हो:'
                  : 'If an item already exists in Stock:'}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setMode('replace')}
                  className={`p-3 rounded-xl border text-left text-xs transition-colors ${
                    mode === 'replace'
                      ? 'border-brand bg-brand-soft text-ink'
                      : 'border-border-hair bg-surface text-ink-muted hover:text-ink'
                  }`}
                >
                  <span className="font-semibold block">
                    {lang === 'hi' ? 'ओपनिंग बैलेंस से बदलें (Replace)' : 'Set Exact Opening Balance (Replace)'}
                  </span>
                  <span className="text-[11px] opacity-80">
                    {lang === 'hi'
                      ? 'रिपोर्ट में दी गई मात्रा को नया स्टॉक मानें।'
                      : 'Overwrites current stock with the report quantity.'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('add')}
                  className={`p-3 rounded-xl border text-left text-xs transition-colors ${
                    mode === 'add'
                      ? 'border-brand bg-brand-soft text-ink'
                      : 'border-border-hair bg-surface text-ink-muted hover:text-ink'
                  }`}
                >
                  <span className="font-semibold block">
                    {lang === 'hi' ? 'मौजूदा स्टॉक में जोड़ें (Add)' : 'Add to Current Stock'}
                  </span>
                  <span className="text-[11px] opacity-80">
                    {lang === 'hi'
                      ? 'पहले से मौजूद स्टॉक में रिपोर्ट की मात्रा जोड़ें।'
                      : 'Adds the report quantity on top of current stock.'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Rows Preview / Manual Bulk Editor */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-ink">
                {rows.length > 0
                  ? lang === 'hi'
                    ? `${selectedCount} आइटम तैयार (${newSelectedCount} नए, ${matchedSelectedCount} अपडेट)`
                    : `${selectedCount} selected (${newSelectedCount} new, ${matchedSelectedCount} updating)`
                  : lang === 'hi'
                    ? 'कोई आइटम लोड नहीं हुआ — फाइल चुनें या मैन्युअल पंक्ति जोड़ें'
                    : 'No items loaded yet — upload a report or add rows manually'}
              </p>
              <button
                type="button"
                onClick={handleAddManualRow}
                className="h-8 px-3 rounded-lg border border-border-hair bg-surface text-xs font-semibold text-brand hover:bg-brand-soft inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                {lang === 'hi' ? 'पंक्ति जोड़ें' : 'Add Row'}
              </button>
            </div>

            {rows.length > 0 && (
              <div className="space-y-2 max-h-[340px] overflow-y-auto pr-0.5">
                {rows.map((row, idx) => {
                  const matched = rowMatches[idx];
                  const nextStock = matched
                    ? mode === 'add'
                      ? Math.round((matched.currentStock + row.openingQty) * 100) / 100
                      : row.openingQty
                    : row.openingQty;
                  return (
                    <div
                      key={idx}
                      className={`p-3 rounded-xl border space-y-2 transition-colors ${
                        row.selected
                          ? 'bg-canvas border-border-hair'
                          : 'bg-surface-subtle/60 border-border-hair/60 opacity-65'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={row.selected}
                          onChange={(e) => updateRow(idx, { selected: e.target.checked })}
                          className="w-4 h-4 accent-[#0F5C45] shrink-0"
                          aria-label={`Include row ${idx + 1}`}
                        />
                        <input
                          type="text"
                          value={row.name}
                          onChange={(e) => updateRow(idx, { name: e.target.value })}
                          placeholder="Item name"
                          maxLength={120}
                          className="flex-1 min-w-0 h-9 px-2.5 rounded-lg bg-surface border border-border-hair text-xs font-medium text-ink"
                        />
                        <span
                          className={`text-[10px] font-semibold whitespace-nowrap shrink-0 px-2 py-0.5 rounded-full ${
                            matched
                              ? 'bg-brand-soft text-brand'
                              : 'bg-surface border border-border-hair text-ink-muted'
                          }`}
                        >
                          {matched
                            ? `${matched.currentStock} → ${nextStock}`
                            : lang === 'hi'
                              ? 'नया'
                              : 'New'}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeRow(idx)}
                          aria-label={`Remove row ${idx + 1}`}
                          className="w-8 h-8 rounded-lg hover:bg-danger-soft text-ink-muted hover:text-danger flex items-center justify-center shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 pl-6">
                        <div>
                          <label className="block text-[10px] text-ink-muted mb-0.5">
                            {lang === 'hi' ? 'ओपनिंग मात्रा' : 'Opening Qty'}
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={row.openingQty}
                            onChange={(e) =>
                              updateRow(idx, {
                                openingQty: Math.max(0, parseFloat(e.target.value) || 0),
                              })
                            }
                            className="w-full h-8 px-2 rounded-lg bg-surface border border-border-hair font-mono text-xs text-ink"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-ink-muted mb-0.5">Unit</label>
                          <select
                            value={ITEM_UNITS.includes(row.unit) ? row.unit : 'pcs'}
                            onChange={(e) => updateRow(idx, { unit: e.target.value })}
                            className="w-full h-8 px-1.5 rounded-lg bg-surface border border-border-hair text-xs text-ink"
                          >
                            {ITEM_UNITS.map((u) => (
                              <option key={u} value={u}>
                                {u}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] text-ink-muted mb-0.5">
                            {lang === 'hi' ? 'मिन. अलार्म' : 'Reorder Min'}
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={row.reorderLevel}
                            onChange={(e) =>
                              updateRow(idx, {
                                reorderLevel: Math.max(0, parseFloat(e.target.value) || 0),
                                hasReorderColumn: true,
                              })
                            }
                            className="w-full h-8 px-2 rounded-lg bg-surface border border-border-hair font-mono text-xs text-ink"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-ink-muted mb-0.5">
                            {lang === 'hi' ? 'खरीद ₹' : 'Buy ₹'}
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={row.purchasePrice}
                            onChange={(e) =>
                              updateRow(idx, {
                                purchasePrice: Math.max(0, parseFloat(e.target.value) || 0),
                                hasPurchasePriceColumn: true,
                              })
                            }
                            className="w-full h-8 px-2 rounded-lg bg-surface border border-border-hair font-mono text-xs text-ink"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-ink-muted mb-0.5">
                            {lang === 'hi' ? 'बिक्री ₹' : 'Sell ₹'}
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={row.salePrice}
                            onChange={(e) =>
                              updateRow(idx, {
                                salePrice: Math.max(0, parseFloat(e.target.value) || 0),
                                hasSalePriceColumn: true,
                              })
                            }
                            className="w-full h-8 px-2 rounded-lg bg-surface border border-border-hair font-mono text-xs text-ink"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-ink-muted mb-0.5">GST %</label>
                          <select
                            value={row.gstRate}
                            onChange={(e) =>
                              updateRow(idx, {
                                gstRate: Number(e.target.value) as GstRate,
                                hasGstColumn: true,
                              })
                            }
                            className="w-full h-8 px-1.5 rounded-lg bg-surface border border-border-hair font-mono text-xs text-ink"
                          >
                            {GST_RATES.map((g) => (
                              <option key={g} value={g}>
                                {g}%
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-border-hair bg-canvas flex items-center justify-end gap-2 pb-safe">
          <button
            type="button"
            disabled={importing}
            onClick={onClose}
            className="h-11 px-4 rounded-xl border border-border-hair bg-surface text-xs font-semibold text-ink hover:bg-surface-subtle"
          >
            {lang === 'hi' ? 'रद्द करें' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={importing || parsing || selectedCount === 0}
            onClick={handleConfirmImport}
            className="h-11 px-5 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            {importing && <Loader2 className="w-4 h-4 animate-spin" />}
            {importing
              ? lang === 'hi'
                ? 'सेव हो रहा है...'
                : 'Saving...'
              : lang === 'hi'
                ? `${selectedCount} ओपनिंग स्टॉक सेव करें`
                : `Import ${selectedCount} ${selectedCount === 1 ? 'Item' : 'Items'}`}
          </button>
        </div>
      </div>
    </div>
  );
};
