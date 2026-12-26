import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  FileText,
  KeyRound,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  FilingFrequency,
  GSTIN_REGEX,
  GstScheme,
  INDIAN_STATES,
  Shop,
  UPI_ID_REGEX,
  VENDOR_ID_REGEX,
} from '../types/domain';
import { isValidMpinFormat } from '../lib/crypto';
import { CreateShopInput } from '../lib/firestoreService';
import { findDuplicateShopByGstin } from '../lib/duplicates';
import { ExtractedShopData, extractShopFromFile } from '../lib/shopExtractor';
import { useLanguage } from '../lib/i18n';
import { ConfirmDialog } from './ConfirmDialog';

interface ShopOnboardingFormProps {
  mode: 'create' | 'edit';
  initialShop?: Shop;
  defaultEmail?: string;
  existingVendorIds?: string[];
  existingShops?: Shop[];
  onDeleteShop?: (shop: Shop) => Promise<void>;
  onCancel?: () => void;
  onSubmit: (data: CreateShopInput) => Promise<void>;
}

function makeUniqueVendorId(candidate: string, existingVendorIds: string[]): string {
  const existing = new Set(existingVendorIds.map((v) => v.trim().toUpperCase()));
  const base = candidate
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 28);
  const root = base.length >= 3 ? base : 'SHOP01';
  if (!existing.has(root)) return root;
  for (let i = 2; i <= 999; i++) {
    const suffixed = `${root.slice(0, 28 - String(i).length)}${i}`;
    if (!existing.has(suffixed)) return suffixed;
  }
  return `SHOP${Date.now().toString().slice(-6)}`;
}

const SCHEME_LABELS: Record<GstScheme, string> = {
  regular: 'Regular (GSTR-1 & GSTR-2B)',
  composition: 'Composition Scheme',
  unregistered: 'Unregistered Vendor',
};

export const ShopOnboardingForm: React.FC<ShopOnboardingFormProps> = ({
  mode,
  initialShop,
  existingVendorIds = [],
  existingShops = [],
  onDeleteShop,
  onCancel,
  onSubmit,
}) => {
  const { lang, t } = useLanguage();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Upload-or-manual toggle for mode === 'create'
  const [createEntryMode, setCreateEntryMode] = useState<'upload' | 'manual'>('upload');
  const [readingDoc, setReadingDoc] = useState(false);
  const [uploadedName, setUploadedName] = useState('');
  const [uploadedMime, setUploadedMime] = useState('');
  const [previewDataUrl, setPreviewDataUrl] = useState('');
  const [extracted, setExtracted] = useState<ExtractedShopData | null>(null);

  // Editable state used for mode === 'edit' (Profile Settings) and createEntryMode === 'manual'
  const [vendorId, setVendorId] = useState(initialShop?.vendorId || '');
  const [shopName, setShopName] = useState(initialShop?.shopName || '');
  const [ownerName, setOwnerName] = useState(initialShop?.ownerName || '');
  const [gstScheme, setGstScheme] = useState<GstScheme>(initialShop?.gstScheme || 'regular');
  const [gstin, setGstin] = useState(initialShop?.gstin || '');
  const [phone, setPhone] = useState(initialShop?.phone || '');
  const [email, setEmail] = useState(initialShop?.email || '');
  const [address, setAddress] = useState(initialShop?.address || '');
  const [stateCode, setStateCode] = useState(initialShop?.stateCode || '27');
  const [defaultReorderLevel, setDefaultReorderLevel] = useState(
    String(initialShop?.defaultReorderLevel ?? 10),
  );
  const [upiId, setUpiId] = useState(initialShop?.upiId || '');
  const [filingFrequency, setFilingFrequency] = useState<FilingFrequency>(
    initialShop?.filingFrequency === 'qrmp' ? 'qrmp' : 'monthly',
  );
  const [newMpin, setNewMpin] = useState('');
  const [confirmMpin, setConfirmMpin] = useState('');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [pendingDeleteDup, setPendingDeleteDup] = useState<Shop | null>(null);
  const [deletingDup, setDeletingDup] = useState(false);

  const missingRequiredFields = useMemo(() => {
    if (!extracted) return [];
    const missing: string[] = [];
    if (extracted.shopName.trim().length < 2) missing.push('Shop Name');
    return missing;
  }, [extracted]);

  const duplicateGstinShop = useMemo(() => {
    if (!extracted || !extracted.gstin.trim()) return null;
    return findDuplicateShopByGstin(existingShops, extracted.gstin);
  }, [extracted, existingShops]);

  const resolvedVendorId = useMemo(() => {
    if (!extracted) return '';
    return makeUniqueVendorId(extracted.vendorId, existingVendorIds);
  }, [extracted, existingVendorIds]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError('');
    setReadingDoc(true);
    setUploadedName(file.name);
    setUploadedMime(file.type);
    setPreviewDataUrl('');
    setExtracted(null);

    try {
      const result = await extractShopFromFile(file);
      const uniqueVendorId = makeUniqueVendorId(result.extracted.vendorId, existingVendorIds);
      setExtracted({
        ...result.extracted,
        vendorId: uniqueVendorId,
        email: result.extracted.email,
      });
      setUploadedMime(result.mimeType);
      setPreviewDataUrl(result.dataUrl);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not read shop details from this document. Please try a clearer PDF or photo.',
      );
      setUploadedName('');
      setUploadedMime('');
    } finally {
      setReadingDoc(false);
    }
  };

  const handleCreateFromDocument = async () => {
    if (!extracted || missingRequiredFields.length > 0) return;
    setError('');

    const cleanVendorId = resolvedVendorId;
    if (!VENDOR_ID_REGEX.test(cleanVendorId)) {
      setError('Could not generate a valid Vendor ID from this document. Please upload another file.');
      return;
    }

    const cleanGstin = extracted.gstin.trim().toUpperCase();
    if (cleanGstin && !GSTIN_REGEX.test(cleanGstin)) {
      setError('GSTIN read from this document looks incomplete. Please upload a clearer PDF or photo.');
      return;
    }
    if (duplicateGstinShop) {
      setError(
        `GSTIN ${cleanGstin} is already registered under "${duplicateGstinShop.shopName}" (${duplicateGstinShop.vendorId}). Delete the existing shop first or upload a different document.`,
      );
      return;
    }

    const chosenMpin = newMpin.trim();
    const chosenConfirm = confirmMpin.trim();
    if (chosenMpin || chosenConfirm) {
      if (!isValidMpinFormat(chosenMpin)) {
        setError(
          lang === 'hi'
            ? 'MPIN ठीक 4 अंकों का होना चाहिए (या खाली छोड़ें तो 0000 रहेगा)।'
            : 'MPIN must be exactly 4 digits (or leave blank to use default 0000).',
        );
        return;
      }
      if (chosenMpin !== chosenConfirm) {
        setError(
          lang === 'hi'
            ? 'दोनों MPIN एक जैसे नहीं हैं।'
            : 'MPIN and Confirm MPIN do not match.',
        );
        return;
      }
    }
    const finalMpin = chosenMpin || '0000';

    const resolvedStateCode =
      extracted.stateCode === '25' ? '26' : extracted.stateCode === '28' ? '37' : extracted.stateCode;
    const stateObj =
      INDIAN_STATES.find((s) => s.code === resolvedStateCode) ||
      INDIAN_STATES.find((s) => s.code === '27') ||
      INDIAN_STATES[0];

    setSaving(true);
    try {
      await onSubmit({
        vendorId: cleanVendorId,
        shopName: extracted.shopName.trim(),
        ownerName: extracted.ownerName.trim(),
        gstin: cleanGstin,
        gstScheme: extracted.gstScheme,
        phone: extracted.phone.trim(),
        email: extracted.email.trim(),
        address: extracted.address.trim(),
        stateCode: stateObj.code,
        stateName: stateObj.name,
        defaultReorderLevel: 10,
        filingFrequency: 'monthly',
        mpin: finalMpin,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not register shop.');
    } finally {
      setSaving(false);
    }
  };

  // Upload-first OR direct manual creation flow for new shop registration
  if (mode === 'create' && createEntryMode === 'upload') {
    const canRegister = Boolean(
      extracted && missingRequiredFields.length === 0 && !duplicateGstinShop && !saving && !readingDoc,
    );

    const handleConfirmDeleteDupShop = async () => {
      if (!pendingDeleteDup || !onDeleteShop) return;
      setDeletingDup(true);
      try {
        await onDeleteShop(pendingDeleteDup);
        setPendingDeleteDup(null);
        setError('');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not delete duplicate shop.');
      } finally {
        setDeletingDup(false);
      }
    };

    return (
      <div className="space-y-5">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-muted hover:text-ink min-h-[40px]"
          >
            <ArrowLeft className="w-4 h-4" />
            Back
          </button>
        )}

        <div>
          <h2 className="font-display text-2xl font-bold text-ink tracking-tight">
            {t('shop_upload_title')}
          </h2>
          <p className="text-sm text-ink-muted mt-1 leading-relaxed">
            {t('shop_upload_sub')}
          </p>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp,application/pdf"
          className="hidden"
          onChange={handleFileChange}
        />

        {error && (
          <div
            role="alert"
            className="p-3.5 rounded-xl bg-danger-soft text-danger text-sm font-medium border border-danger/20 flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* Upload Zone (idle or loading) */}
        {!extracted && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={readingDoc}
            className="w-full rounded-2xl border-2 border-dashed border-brand/35 bg-brand-soft/40 hover:bg-brand-soft/70 disabled:opacity-80 transition-colors p-8 text-center flex flex-col items-center justify-center gap-3 min-h-[210px]"
          >
            {readingDoc ? (
              <>
                <div className="w-12 h-12 rounded-2xl bg-brand/10 flex items-center justify-center">
                  <Loader2 className="w-6 h-6 text-brand animate-spin" />
                </div>
                <p className="text-sm font-semibold text-ink">{t('shop_reading')}</p>
                {uploadedName && (
                  <p className="text-xs text-ink-muted truncate max-w-full">{uploadedName}</p>
                )}
              </>
            ) : (
              <>
                <div className="w-12 h-12 rounded-2xl bg-brand text-white flex items-center justify-center">
                  <Upload className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-base font-semibold text-ink">{t('shop_upload_btn')}</p>
                  <p className="text-xs text-ink-muted mt-1.5 max-w-sm mx-auto leading-relaxed">
                    {t('shop_upload_hint')}
                  </p>
                </div>
              </>
            )}
          </button>
        )}

        {!extracted && !readingDoc && (
          <div className="pt-1 text-center">
            <button
              type="button"
              onClick={() => {
                setError('');
                setCreateEntryMode('manual');
              }}
              className="text-xs font-semibold text-brand hover:text-brand-hover hover:underline min-h-[36px] px-2"
            >
              Or enter shop details manually
            </button>
          </div>
        )}

        {/* Read-only Extracted Shop Register Data */}
        {extracted && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-brand shrink-0" />
                <p className="text-sm font-semibold text-ink truncate">
                  {t('shop_extracted_title')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={readingDoc || saving}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand hover:text-brand-hover whitespace-nowrap shrink-0 min-h-[36px] px-2.5 rounded-lg hover:bg-brand-soft"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {t('shop_reupload')}
              </button>
            </div>

            {/* Compact uploaded document preview */}
            {uploadedName && (
              <div className="flex items-center gap-3 p-3 rounded-xl bg-surface-subtle border border-border-hair">
                {previewDataUrl && uploadedMime.startsWith('image/') ? (
                  <img
                    src={previewDataUrl}
                    alt="Uploaded shop document preview"
                    className="w-12 h-12 rounded-lg object-cover border border-border-hair shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-lg bg-surface border border-border-hair flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5 text-brand" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-ink truncate">{uploadedName}</p>
                  <p className="text-[11px] text-ink-muted mt-0.5">
                    {uploadedMime === 'application/pdf' ? 'PDF Document' : 'Image Document'}
                  </p>
                </div>
              </div>
            )}

            {/* Duplicate GSTIN alert */}
            {duplicateGstinShop && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-danger-soft text-danger text-xs font-medium border border-danger/25 space-y-2.5"
              >
                <p className="font-semibold flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    Duplicate GSTIN detected: <span className="font-mono">{extracted.gstin}</span> is
                    already registered for{' '}
                    <span className="font-bold">{duplicateGstinShop.shopName}</span> (
                    <span className="font-mono">{duplicateGstinShop.vendorId}</span>).
                  </span>
                </p>
                {onDeleteShop && (
                  <button
                    type="button"
                    onClick={() => setPendingDeleteDup(duplicateGstinShop)}
                    className="h-9 px-3 rounded-lg bg-surface border border-danger/30 text-danger text-xs font-semibold hover:bg-danger/10 inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete existing shop ({duplicateGstinShop.vendorId})
                  </button>
                )}
              </div>
            )}

            {/* Missing required fields notice */}
            {missingRequiredFields.length > 0 && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-warn-soft text-warn text-xs font-medium border border-warn/25 space-y-1"
              >
                <p className="font-semibold">
                  {t('shop_missing_fields')} {missingRequiredFields.join(', ')}
                </p>
                <p>{t('shop_missing_hint')}</p>
              </div>
            )}

            {/* Read-only extracted data card */}
            <dl className="rounded-2xl border border-border-hair bg-surface divide-y divide-border-hair overflow-hidden">
              <div className="grid grid-cols-2 divide-x divide-border-hair">
                <div className="p-3.5">
                  <dt className="text-[11px] font-medium text-ink-muted">Vendor Login ID</dt>
                  <dd className="font-mono text-sm font-semibold text-brand mt-0.5 truncate">
                    {resolvedVendorId}
                  </dd>
                </div>
                <div className="p-3.5">
                  <dt className="text-[11px] font-medium text-ink-muted">Shop MPIN</dt>
                  <dd className="font-mono text-sm font-semibold text-ink mt-0.5">
                    {isValidMpinFormat(newMpin)
                      ? lang === 'hi' ? 'सेट किया गया' : 'Custom PIN'
                      : '0000 (default)'}
                  </dd>
                </div>
              </div>

              <div className="p-3.5">
                <dt className="text-[11px] font-medium text-ink-muted">Shop Name</dt>
                <dd className={`text-sm font-semibold mt-0.5 ${extracted.shopName ? 'text-ink' : 'text-danger'}`}>
                  {extracted.shopName || 'Not detected'}
                </dd>
              </div>

              <div className="p-3.5">
                <dt className="text-[11px] font-medium text-ink-muted">Owner / Proprietor Name</dt>
                <dd className={`text-sm font-semibold mt-0.5 ${extracted.ownerName ? 'text-ink' : 'text-ink-muted'}`}>
                  {extracted.ownerName || 'Not in document'}
                </dd>
                {!extracted.ownerName && (
                  <p className="text-[11px] text-ink-muted mt-0.5">Optional — add later in Shop Profile</p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-border-hair">
                <div className="p-3.5">
                  <dt className="text-[11px] font-medium text-ink-muted">GSTIN</dt>
                  <dd className="font-mono text-sm font-semibold text-ink mt-0.5 break-all">
                    {extracted.gstin || 'Unregistered / Not shown'}
                  </dd>
                </div>
                <div className="p-3.5">
                  <dt className="text-[11px] font-medium text-ink-muted">GST Scheme</dt>
                  <dd className="text-sm font-semibold text-ink mt-0.5">
                    {SCHEME_LABELS[extracted.gstScheme]}
                  </dd>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-border-hair">
                <div className="p-3.5">
                  <dt className="text-[11px] font-medium text-ink-muted">Mobile Number</dt>
                  <dd className={`font-mono text-sm font-semibold mt-0.5 ${extracted.phone ? 'text-ink' : 'text-ink-muted'}`}>
                    {extracted.phone || 'Not in document'}
                  </dd>
                  {!extracted.phone && (
                    <p className="text-[11px] text-ink-muted mt-0.5">Optional — add later in Shop Profile</p>
                  )}
                </div>
                <div className="p-3.5">
                  <dt className="text-[11px] font-medium text-ink-muted">Email</dt>
                  <dd className={`text-sm font-medium mt-0.5 truncate ${extracted.email ? 'text-ink' : 'text-ink-muted'}`}>
                    {extracted.email || 'Not in document'}
                  </dd>
                  {!extracted.email && (
                    <p className="text-[11px] text-ink-muted mt-0.5">Optional — add later in Shop Profile</p>
                  )}
                </div>
              </div>

              <div className="p-3.5">
                <dt className="text-[11px] font-medium text-ink-muted">Shop Address</dt>
                <dd className={`text-sm font-medium mt-0.5 leading-snug ${extracted.address ? 'text-ink' : 'text-ink-muted'}`}>
                  {extracted.address || 'Not in document'}
                </dd>
                {!extracted.address && (
                  <p className="text-[11px] text-ink-muted mt-0.5">Optional — add later in Shop Profile</p>
                )}
              </div>

              <div className="grid grid-cols-2 divide-x divide-border-hair">
                <div className="p-3.5">
                  <dt className="text-[11px] font-medium text-ink-muted">State (Place of Business)</dt>
                  <dd className="text-sm font-semibold text-ink mt-0.5">
                    {extracted.stateCode} — {extracted.stateName}
                  </dd>
                </div>
                <div className="p-3.5">
                  <dt className="text-[11px] font-medium text-ink-muted">Default Reorder Level</dt>
                  <dd className="font-mono tabular-nums text-sm font-semibold text-ink mt-0.5">10</dd>
                </div>
              </div>
            </dl>

            {/* Custom 4-Digit MPIN Setup */}
            <div className="p-4 rounded-2xl bg-canvas border border-border-hair space-y-3">
              <div className="flex items-start gap-2">
                <KeyRound className="w-4 h-4 text-brand mt-0.5 shrink-0" />
                <div>
                  <p className="text-xs font-bold text-ink">
                    {lang === 'hi' ? 'अपना 4 अंकों का MPIN सेट करें' : 'Set 4-Digit Shop MPIN'}
                  </p>
                  <p className="text-[11px] text-ink-muted mt-0.5">
                    {lang === 'hi'
                      ? 'यह दुकान खोलने के लिए यही MPIN लगेगा। खाली छोड़ने पर डिफ़ॉल्ट 0000 रहेगा।'
                      : 'Use this PIN to unlock this shop from the login list. Leave blank to keep default 0000.'}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-ink mb-1">
                    {lang === 'hi' ? '4 अंकों का MPIN' : '4-Digit MPIN'}
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={newMpin}
                    onChange={(e) => {
                      setNewMpin(e.target.value.replace(/\D/g, '').slice(0, 4));
                      setError('');
                    }}
                    placeholder="0000"
                    className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono text-base tracking-[0.4em] text-center text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-ink mb-1">
                    {lang === 'hi' ? 'MPIN दोबारा लिखें' : 'Confirm MPIN'}
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={confirmMpin}
                    onChange={(e) => {
                      setConfirmMpin(e.target.value.replace(/\D/g, '').slice(0, 4));
                      setError('');
                    }}
                    placeholder="0000"
                    className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono text-base tracking-[0.4em] text-center text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                  />
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCreateFromDocument}
              disabled={!canRegister}
              className="w-full h-12 rounded-xl bg-brand text-white text-sm font-semibold hover:bg-brand-hover disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4" />
              {saving ? 'Registering shop...' : t('shop_register_cta')}
            </button>
          </div>
        )}

        <ConfirmDialog
          open={Boolean(pendingDeleteDup)}
          title="Delete duplicate shop?"
          description={
            pendingDeleteDup
              ? `This will permanently delete "${pendingDeleteDup.shopName}" (${pendingDeleteDup.vendorId}) and its bills/items so you can register this document instead.`
              : ''
          }
          confirmLabel="Delete Shop"
          cancelLabel={t('cancel')}
          busy={deletingDup}
          onConfirm={handleConfirmDeleteDupShop}
          onCancel={() => setPendingDeleteDup(null)}
        />
      </div>
    );
  }

  const isManualCreate = mode === 'create' && createEntryMode === 'manual';

  // Editable form used for Profile Settings (mode === 'edit') and direct manual creation
  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (shopName.trim().length < 2) {
      setError('Please enter your shop name.');
      return;
    }
    if (ownerName.trim().length > 0 && ownerName.trim().length < 2) {
      setError('Please enter the owner name or leave blank.');
      return;
    }
    const cleanGstin = gstin.trim().toUpperCase();
    if (cleanGstin && !GSTIN_REGEX.test(cleanGstin)) {
      setError('Please enter a valid 15-character GSTIN (e.g. 27ABCDE1234F1Z5) or leave blank.');
      return;
    }
    if (cleanGstin) {
      const dupShop = findDuplicateShopByGstin(existingShops, cleanGstin, initialShop?.id);
      if (dupShop) {
        setError(
          `GSTIN ${cleanGstin} is already registered to "${dupShop.shopName}" (${dupShop.vendorId}).`,
        );
        return;
      }
    }
    if (phone.trim().length > 0 && phone.trim().length < 6) {
      setError('Please enter a valid phone number or leave blank.');
      return;
    }
    if (address.trim().length > 0 && address.trim().length < 4) {
      setError('Please enter your shop address or leave blank.');
      return;
    }

    const cleanUpi = upiId.trim();
    if (cleanUpi && !UPI_ID_REGEX.test(cleanUpi)) {
      setError('Enter a valid UPI ID (e.g. myshop@upi or 9876543210@ybl) or leave blank.');
      return;
    }

    const resolvedCreateVendorId = isManualCreate
      ? makeUniqueVendorId(
          vendorId.trim() || `${shopName.replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'SHOP'}01`,
          existingVendorIds,
        )
      : vendorId.trim().toUpperCase();

    if (isManualCreate && !VENDOR_ID_REGEX.test(resolvedCreateVendorId)) {
      setError('Vendor ID must be 3–32 uppercase letters, numbers, dashes, or underscores.');
      return;
    }

    if (isManualCreate) {
      const chosenMpin = newMpin.trim();
      const chosenConfirm = confirmMpin.trim();
      if (chosenMpin || chosenConfirm) {
        if (!isValidMpinFormat(chosenMpin)) {
          setError(
            lang === 'hi'
              ? 'MPIN ठीक 4 अंकों का होना चाहिए (या खाली छोड़ें तो 0000 रहेगा)।'
              : 'MPIN must be exactly 4 digits (or leave blank to use default 0000).',
          );
          return;
        }
        if (chosenMpin !== chosenConfirm) {
          setError(
            lang === 'hi'
              ? 'दोनों MPIN एक जैसे नहीं हैं।'
              : 'MPIN and Confirm MPIN do not match.',
          );
          return;
        }
      }
    }

    const stateObj = INDIAN_STATES.find((s) => s.code === stateCode) || INDIAN_STATES[0];
    setSaving(true);
    try {
      await onSubmit({
        vendorId: resolvedCreateVendorId,
        shopName: shopName.trim(),
        ownerName: ownerName.trim(),
        gstin: cleanGstin,
        gstScheme: isManualCreate && !cleanGstin && gstScheme === 'regular' ? 'unregistered' : gstScheme,
        phone: phone.trim(),
        email: email.trim(),
        address: address.trim(),
        stateCode: stateObj.code,
        stateName: stateObj.name,
        defaultReorderLevel: Math.max(0, Number(defaultReorderLevel) || 0),
        upiId: cleanUpi,
        filingFrequency,
        mpin: isManualCreate && newMpin.trim() ? newMpin.trim() : '0000',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save shop details.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleEditSubmit} className="space-y-5">
      {isManualCreate ? (
        <button
          type="button"
          onClick={() => {
            setError('');
            setCreateEntryMode('upload');
          }}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-muted hover:text-ink min-h-[40px]"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to document upload
        </button>
      ) : onCancel ? (
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-muted hover:text-ink min-h-[40px]"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
      ) : null}

      <div>
        <h2 className="font-display text-2xl font-bold text-ink tracking-tight">
          {isManualCreate ? 'Create Your Shop' : 'Shopkeeper Profile'}
        </h2>
        <p className="text-sm text-ink-muted mt-1">
          {isManualCreate
            ? lang === 'hi'
              ? 'दुकान का नाम लिखें और अपना 4 अंकों का MPIN चुनें (खाली छोड़ने पर 0000)।'
              : 'Enter your shop name and set your own 4-digit MPIN (defaults to 0000 if left blank).'
            : 'Update your GST details, contact info, and default stock reorder threshold.'}
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-danger-soft text-danger text-sm font-medium border border-danger/20"
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <label className="block text-xs font-semibold text-ink mb-1.5">
            {isManualCreate ? 'Vendor Login ID (Optional — auto-created if blank)' : 'Vendor Login ID'}
          </label>
          <input
            type="text"
            value={vendorId}
            onChange={(e) =>
              setVendorId(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32))
            }
            disabled={!isManualCreate}
            placeholder={isManualCreate ? 'e.g. SHARMA01' : undefined}
            className={`w-full h-11 px-3.5 rounded-xl border border-border-hair font-mono text-sm ${
              isManualCreate
                ? 'bg-surface text-ink placeholder:text-ink-muted/60 focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand'
                : 'bg-surface-subtle text-ink-muted'
            }`}
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-ink mb-1.5">
            Shop Name <span className="text-danger">*</span>
          </label>
          <input
            type="text"
            value={shopName}
            onChange={(e) => setShopName(e.target.value)}
            maxLength={120}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
            required
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-ink mb-1.5">
            Owner Name (Optional)
          </label>
          <input
            type="text"
            value={ownerName}
            onChange={(e) => setOwnerName(e.target.value)}
            maxLength={100}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-ink mb-1.5">GST Scheme</label>
          <select
            value={gstScheme}
            onChange={(e) => setGstScheme(e.target.value as GstScheme)}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          >
            <option value="regular">Regular (GSTR-1 & GSTR-2B)</option>
            <option value="composition">Composition Scheme</option>
            <option value="unregistered">Unregistered Vendor</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold text-ink mb-1.5">GSTIN (15 chars)</label>
          <input
            type="text"
            value={gstin}
            onChange={(e) => setGstin(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
            placeholder="27ABCDE1234F1Z5"
            maxLength={15}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink placeholder:text-ink-muted/60 focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-ink mb-1.5">
            Mobile Number (Optional)
          </label>
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            maxLength={20}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-ink mb-1.5">Email (Optional)</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            maxLength={120}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
        </div>

        <div className="sm:col-span-2">
          <label className="block text-xs font-semibold text-ink mb-1.5">
            Shop Address (Optional)
          </label>
          <input
            type="text"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            maxLength={240}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-ink mb-1.5">State (Place of Business)</label>
          <select
            value={stateCode}
            onChange={(e) => setStateCode(e.target.value)}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          >
            {INDIAN_STATES.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} — {s.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold text-ink mb-1.5">
            Default Reorder Alert Level
          </label>
          <input
            type="number"
            min={0}
            max={100000}
            value={defaultReorderLevel}
            onChange={(e) => setDefaultReorderLevel(e.target.value)}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono tabular-nums text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
        </div>

        <div className="sm:col-span-2">
          <label className="block text-xs font-semibold text-ink mb-1.5">
            GST Filing Frequency
          </label>
          <select
            value={filingFrequency}
            onChange={(e) => setFilingFrequency(e.target.value === 'qrmp' ? 'qrmp' : 'monthly')}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          >
            <option value="monthly">Monthly — Due 11th (GSTR-1) &amp; 20th (GSTR-3B)</option>
            <option value="qrmp">Quarterly / QRMP (Turnover under ₹5 Cr) — Due 13th &amp; 22nd after quarter</option>
          </select>
          <p className="text-[11px] text-ink-muted mt-1">
            Sets your dashboard GST reminder dates and enables full-quarter CA export packs for QRMP shops.
          </p>
        </div>

        <div className="sm:col-span-2">
          <label className="block text-xs font-semibold text-ink mb-1.5">
            Shop UPI ID (for QR on Sale Bills & Udhaar Reminders)
          </label>
          <input
            type="text"
            value={upiId}
            onChange={(e) => setUpiId(e.target.value.replace(/\s/g, ''))}
            placeholder="e.g. sharmakirana@upi or 9876543210@ybl"
            maxLength={80}
            className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink placeholder:text-ink-muted/60 focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
          />
          <p className="text-[11px] text-ink-muted mt-1">
            When saved, every printed GST sale invoice displays a scannable payment QR and WhatsApp reminders include your UPI ID.
          </p>
        </div>

        {isManualCreate && (
          <div className="sm:col-span-2 p-4 rounded-2xl bg-canvas border border-border-hair space-y-3">
            <div className="flex items-start gap-2">
              <KeyRound className="w-4 h-4 text-brand mt-0.5 shrink-0" />
              <div>
                <p className="text-xs font-bold text-ink">
                  {lang === 'hi' ? 'अपना 4 अंकों का MPIN सेट करें' : 'Set 4-Digit Shop MPIN'}
                </p>
                <p className="text-[11px] text-ink-muted mt-0.5">
                  {lang === 'hi'
                    ? 'लॉगिन स्क्रीन पर यह दुकान खोलने के लिए यही MPIN लगेगा। खाली छोड़ने पर 0000 रहेगा।'
                    : 'Required each time this shop is opened from the login list. Leave blank to use default 0000.'}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-ink mb-1">
                  {lang === 'hi' ? '4 अंकों का MPIN' : '4-Digit MPIN'}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={newMpin}
                  onChange={(e) => {
                    setNewMpin(e.target.value.replace(/\D/g, '').slice(0, 4));
                    setError('');
                  }}
                  placeholder="0000"
                  className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono text-base tracking-[0.4em] text-center text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-ink mb-1">
                  {lang === 'hi' ? 'MPIN दोबारा लिखें' : 'Confirm MPIN'}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={confirmMpin}
                  onChange={(e) => {
                    setConfirmMpin(e.target.value.replace(/\D/g, '').slice(0, 4));
                    setError('');
                  }}
                  placeholder="0000"
                  className="w-full h-11 px-3 rounded-xl bg-surface border border-border-hair font-mono text-base tracking-[0.4em] text-center text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      <button
        type="submit"
        disabled={saving}
        className="w-full h-12 rounded-xl bg-brand text-white text-sm font-semibold hover:bg-brand-hover disabled:opacity-60 transition-colors flex items-center justify-center gap-2"
      >
        <CheckCircle2 className="w-4 h-4" />
        {saving
          ? isManualCreate ? 'Creating shop...' : 'Saving to cloud...'
          : isManualCreate ? 'Create Shop & Start' : 'Update Shop Profile'}
      </button>
    </form>
  );
};
