import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  Plus,
  Save,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  GST_RATES,
  GSTIN_REGEX,
  GstRate,
  INDIAN_STATES,
  InventoryItem,
  Invoice,
  InvoiceDocKind,
  InvoiceLineItem,
  InvoiceType,
  ITEM_UNITS,
  Shop,
} from '../types/domain';
import { downloadSampleInvoiceCsv, parseInvoiceCsv } from '../lib/csv';
import {
  BILL_ROUND_OFF_TOLERANCE,
  computeInvoiceTotals,
  computeLineAmounts,
  formatFileSize,
  formatINR,
  formatPeriodLabel,
  round2,
  suggestNextInvoiceNumber,
  todayISO,
} from '../lib/format';
import { isReturnNote } from '../lib/invoiceMath';
import { findDuplicateInvoice } from '../lib/duplicates';
import { extractInvoiceFromFile } from '../lib/invoiceExtractor';
import { saveLocalAttachment } from '../lib/localAttachmentStore';
import { SaveInvoiceInput, SaveInvoiceResult } from '../lib/firestoreService';
import { findMatchingInventoryItem } from '../lib/stockSync';
import { useLanguage } from '../lib/i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { useToast } from './ToastProvider';

interface InvoiceUploadModalProps {
  shop: Shop;
  items: InventoryItem[];
  existingInvoices?: Invoice[];
  lockedPeriods?: Set<string>;
  initialType: InvoiceType;
  draftInvoice?: Invoice | null;
  returnFromInvoice?: Invoice | null;
  onClose: () => void;
  onSave: (input: SaveInvoiceInput) => Promise<SaveInvoiceResult>;
  onDeleteExisting?: (invoice: Invoice) => Promise<void>;
}

const EMPTY_LINE: InvoiceLineItem = {
  name: '',
  hsnCode: '',
  qty: 1,
  unit: 'pcs',
  rate: 0,
  discountPercent: 0,
  gstRate: 18,
  taxableAmount: 0,
  taxAmount: 0,
  lineTotal: 0,
};

export const InvoiceUploadModal: React.FC<InvoiceUploadModalProps> = ({
  shop,
  items,
  existingInvoices = [],
  lockedPeriods,
  initialType,
  draftInvoice,
  returnFromInvoice,
  onClose,
  onSave,
  onDeleteExisting,
}) => {
  const { t, lang } = useLanguage();
  const { showToast } = useToast();

  const initialDocType: InvoiceType = returnFromInvoice?.type || draftInvoice?.type || initialType;
  const initialDocKind: InvoiceDocKind = returnFromInvoice
    ? returnFromInvoice.type === 'sale'
      ? 'credit_note'
      : 'debit_note'
    : draftInvoice?.docKind || 'invoice';

  const buildReturnNoteNumber = (origNo: string, docType: InvoiceType): string => {
    const prefix = docType === 'sale' ? 'CN' : 'DN';
    const clean = origNo.trim();
    if (!clean) {
      return `${prefix}-${todayISO().replace(/-/g, '')}-${Math.floor(100 + Math.random() * 899)}`;
    }
    if (clean.toUpperCase().startsWith(`${prefix}-`)) return clean.slice(0, 60);
    return `${prefix}-${clean}`.slice(0, 60);
  };

  const [type, setType] = useState<InvoiceType>(initialDocType);
  const [docKind, setDocKind] = useState<InvoiceDocKind>(initialDocKind);
  const isReturn = docKind === 'credit_note' || docKind === 'debit_note';
  const [originalInvoiceId, setOriginalInvoiceId] = useState(
    returnFromInvoice?.id || draftInvoice?.originalInvoiceId || '',
  );
  const [originalInvoiceNumber, setOriginalInvoiceNumber] = useState(
    returnFromInvoice?.invoiceNumber || draftInvoice?.originalInvoiceNumber || '',
  );

  const isNonRegularSale =
    initialDocType === 'sale' &&
    (shop.gstScheme === 'composition' || shop.gstScheme === 'unregistered');
  const defaultLineTemplate = (): InvoiceLineItem => ({
    ...EMPTY_LINE,
    gstRate: isNonRegularSale ? 0 : 18,
  });

  const [invoiceNumber, setInvoiceNumber] = useState(
    draftInvoice?.invoiceNumber ||
      (returnFromInvoice
        ? suggestNextInvoiceNumber(
            existingInvoices,
            returnFromInvoice.type,
            returnFromInvoice.type === 'sale' ? 'credit_note' : 'debit_note',
            todayISO(),
          )
        : suggestNextInvoiceNumber(existingInvoices, initialDocType, initialDocKind, todayISO())),
  );
  const [invoiceDate, setInvoiceDate] = useState(draftInvoice?.invoiceDate || todayISO());
  const [partyName, setPartyName] = useState(
    returnFromInvoice?.partyName || draftInvoice?.partyName || '',
  );
  const [partyGstin, setPartyGstin] = useState(
    returnFromInvoice?.partyGstin || draftInvoice?.partyGstin || '',
  );
  const [placeOfSupply, setPlaceOfSupply] = useState(
    returnFromInvoice?.placeOfSupply || draftInvoice?.placeOfSupply || shop.stateCode || '27',
  );
  const [gstrRef, setGstrRef] = useState(draftInvoice?.gstrRef || '');
  const [notes, setNotes] = useState(
    returnFromInvoice
      ? `Return against ${returnFromInvoice.invoiceNumber}`
      : draftInvoice?.notes || '',
  );
  const [itcEligible, setItcEligible] = useState(draftInvoice?.itcEligible !== false);
  const [isRcm, setIsRcm] = useState(Boolean(draftInvoice?.isRcm));
  const [lineItems, setLineItems] = useState<InvoiceLineItem[]>(
    returnFromInvoice?.lineItems && returnFromInvoice.lineItems.length > 0
      ? returnFromInvoice.lineItems.map((li) => ({ ...li }))
      : draftInvoice?.lineItems && draftInvoice.lineItems.length > 0
        ? draftInvoice.lineItems
        : [defaultLineTemplate()],
  );
  const [applyStockNow, setApplyStockNow] = useState(true);

  const [attachmentName, setAttachmentName] = useState(draftInvoice?.attachmentName || '');
  const [attachmentMime, setAttachmentMime] = useState(draftInvoice?.attachmentMime || '');
  const [attachmentSize, setAttachmentSize] = useState(draftInvoice?.attachmentSize || 0);
  const [attachmentDataUrl, setAttachmentDataUrl] = useState('');
  const [scanNotice, setScanNotice] = useState('');
  const [printedTotals, setPrintedTotals] = useState<{
    itemCount?: number;
    taxable?: number;
    discount?: number;
    gst?: number;
    grand?: number;
  } | null>(null);
  const [roundOffInput, setRoundOffInput] = useState(
    returnFromInvoice?.roundOff
      ? String(returnFromInvoice.roundOff)
      : draftInvoice?.roundOff
        ? String(draftInvoice.roundOff)
        : '0',
  );
  const [scanning, setScanning] = useState(false);
  const [csvNotice, setCsvNotice] = useState('');
  const [error, setError] = useState('');
  const [savingMode, setSavingMode] = useState<'draft' | 'posted' | null>(null);
  const [confirmDeleteDup, setConfirmDeleteDup] = useState(false);
  const [deletingDup, setDeletingDup] = useState(false);

  const scanInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingMode && !scanning) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, savingMode, scanning]);

  const supplierStateCode =
    type === 'purchase' &&
    partyGstin.trim().length >= 2 &&
    INDIAN_STATES.some((s) => s.code === partyGstin.trim().toUpperCase().slice(0, 2))
      ? partyGstin.trim().toUpperCase().slice(0, 2)
      : shop.stateCode;
  const isInterState =
    type === 'purchase'
      ? supplierStateCode !== placeOfSupply
      : placeOfSupply !== shop.stateCode;
  const parsedRoundOff = Number.isFinite(parseFloat(roundOffInput))
    ? Math.max(-10, Math.min(10, round2(parseFloat(roundOffInput))))
    : 0;
  const selectedTaxPeriod = invoiceDate.slice(0, 7);
  const isPeriodLocked = Boolean(
    lockedPeriods &&
      ((selectedTaxPeriod.length === 7 && lockedPeriods.has(selectedTaxPeriod)) ||
        (draftInvoice?.taxPeriod && lockedPeriods.has(draftInvoice.taxPeriod))),
  );
  const totals = useMemo(
    () => computeInvoiceTotals(lineItems, isInterState, parsedRoundOff),
    [lineItems, isInterState, parsedRoundOff],
  );

  // Known parties from previous bills for instant autofill (saves typing & GSTIN typos)
  const knownParties = useMemo(() => {
    const map = new Map<string, { name: string; gstin: string; placeOfSupply: string }>();
    for (const inv of existingInvoices) {
      if (inv.type !== type) continue;
      const name = (inv.partyName || '').trim();
      if (!name || name === 'Draft Party') continue;
      const key = name.toLowerCase();
      if (!map.has(key) || (inv.partyGstin && !map.get(key)!.gstin)) {
        map.set(key, {
          name,
          gstin: inv.partyGstin || '',
          placeOfSupply: inv.placeOfSupply || shop.stateCode || '27',
        });
      }
    }
    return Array.from(map.values()).slice(0, 50);
  }, [existingInvoices, type, shop.stateCode]);

  const duplicateInvoice = useMemo(
    () =>
      findDuplicateInvoice(
        existingInvoices,
        invoiceNumber,
        type,
        docKind,
        draftInvoice?.id,
      ),
    [existingInvoices, draftInvoice?.id, type, docKind, invoiceNumber],
  );

  const eligibleOriginalInvoices = useMemo(
    () =>
      existingInvoices.filter(
        (inv) =>
          inv.status !== 'draft' &&
          inv.type === type &&
          !isReturnNote(inv) &&
          inv.id !== draftInvoice?.id,
      ),
    [existingInvoices, type, draftInvoice?.id],
  );

  const linkedOriginalInvoice = useMemo(() => {
    if (!isReturn) return null;
    if (returnFromInvoice && returnFromInvoice.type === type) return returnFromInvoice;
    if (originalInvoiceId) {
      const byId = eligibleOriginalInvoices.find((inv) => inv.id === originalInvoiceId);
      if (byId) return byId;
    }
    const cleanOrigNo = originalInvoiceNumber.trim().toLowerCase();
    if (!cleanOrigNo) return null;
    return (
      eligibleOriginalInvoices.find(
        (inv) => inv.invoiceNumber.trim().toLowerCase() === cleanOrigNo,
      ) || null
    );
  }, [isReturn, returnFromInvoice, type, originalInvoiceId, originalInvoiceNumber, eligibleOriginalInvoices]);

  const returnVendorMismatch = useMemo(() => {
    if (!isReturn || !linkedOriginalInvoice) return false;
    const origName = (linkedOriginalInvoice.partyName || '').trim().toLowerCase();
    const curName = partyName.trim().toLowerCase();
    const origGstin = (linkedOriginalInvoice.partyGstin || '').trim().toUpperCase();
    const curGstin = partyGstin.trim().toUpperCase();
    if (curName !== origName) return true;
    if (origGstin !== curGstin) return true;
    return false;
  }, [isReturn, linkedOriginalInvoice, partyName, partyGstin]);

  const returnAmountDiff = useMemo(() => {
    if (!isReturn || !linkedOriginalInvoice) return 0;
    return round2(totals.grandTotal - linkedOriginalInvoice.grandTotal);
  }, [isReturn, linkedOriginalInvoice, totals.grandTotal]);

  const returnAmountMismatch = isReturn && Boolean(linkedOriginalInvoice) && Math.abs(returnAmountDiff) > 0.05;

  const applyOriginalInvoice = (orig: Invoice) => {
    setOriginalInvoiceId(orig.id);
    setOriginalInvoiceNumber(orig.invoiceNumber);
    setInvoiceNumber(buildReturnNoteNumber(orig.invoiceNumber, orig.type));
    setPartyName(orig.partyName || '');
    setPartyGstin(orig.partyGstin || '');
    setPlaceOfSupply(
      orig.placeOfSupply && INDIAN_STATES.some((s) => s.code === orig.placeOfSupply)
        ? orig.placeOfSupply
        : shop.stateCode || '27',
    );
    setLineItems(
      orig.lineItems && orig.lineItems.length > 0
        ? orig.lineItems.map((li) => ({ ...li }))
        : [{ ...EMPTY_LINE }],
    );
    setRoundOffInput(orig.roundOff ? String(orig.roundOff) : '0');
    setNotes(`Return against ${orig.invoiceNumber}`);
    setError('');
  };

  const handleSelectOriginalInvoice = (selectedId: string) => {
    setError('');
    if (!selectedId) {
      setOriginalInvoiceId('');
      setOriginalInvoiceNumber('');
      return;
    }
    const found = eligibleOriginalInvoices.find((inv) => inv.id === selectedId);
    if (found) applyOriginalInvoice(found);
  };

  const missingPurchaseGstin =
    type === 'purchase' && totals.gstTotal > 0 && partyGstin.trim().length === 0;

  const gstinLooksInvalid =
    partyGstin.trim().length > 0 && !GSTIN_REGEX.test(partyGstin.trim().toUpperCase());

  const handlePartyNameChange = (value: string) => {
    setPartyName(value);
    const match = knownParties.find((p) => p.name.toLowerCase() === value.trim().toLowerCase());
    if (match) {
      if (match.gstin && !partyGstin) setPartyGstin(match.gstin);
      if (match.placeOfSupply && INDIAN_STATES.some((s) => s.code === match.placeOfSupply)) {
        setPlaceOfSupply(match.placeOfSupply);
      }
    }
  };

  const handlePartyGstinChange = (raw: string) => {
    const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15);
    setPartyGstin(cleaned);
    // Only auto-match Place of Supply from customer GSTIN on sales; on purchases it's the supplier's origin state.
    if (type === 'sale' && cleaned.length >= 2) {
      const code = cleaned.slice(0, 2);
      if (INDIAN_STATES.some((s) => s.code === code) && code !== placeOfSupply) {
        setPlaceOfSupply(code);
      }
    }
  };

  const updateLine = (idx: number, patch: Partial<InvoiceLineItem>) => {
    setLineItems((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const merged = { ...row, ...patch };
        const calc = computeLineAmounts(
          merged.qty,
          merged.rate,
          merged.gstRate,
          merged.discountPercent || 0,
        );
        return { ...merged, ...calc };
      }),
    );
  };

  const handleSelectInventoryItem = (idx: number, itemId: string) => {
    if (!itemId) {
      updateLine(idx, { itemId: undefined });
      return;
    }
    const found = items.find((i) => i.id === itemId);
    if (!found) return;
    const rate = type === 'purchase' ? found.purchasePrice : found.salePrice;
    updateLine(idx, {
      itemId: found.id,
      name: found.name,
      hsnCode: found.hsnCode,
      unit: found.unit,
      rate,
      gstRate: found.gstRate,
    });
  };

  const handleAutoReadUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setError('');
    setScanNotice('');
    setCsvNotice('');
    setScanning(true);
    try {
      const { extracted, dataUrl } = await extractInvoiceFromFile(file, type);

      // Attach file preview automatically
      setAttachmentName(file.name.slice(0, 160));
      setAttachmentMime(file.type.slice(0, 80) || 'application/octet-stream');
      setAttachmentSize(file.size);
      setAttachmentDataUrl(dataUrl);

      if (extracted.invoiceNumber) setInvoiceNumber(extracted.invoiceNumber);
      if (extracted.invoiceDate) setInvoiceDate(extracted.invoiceDate);
      if (extracted.partyName) setPartyName(extracted.partyName);
      if (extracted.partyGstin) setPartyGstin(extracted.partyGstin);
      if (extracted.placeOfSupply && INDIAN_STATES.some((s) => s.code === extracted.placeOfSupply)) {
        setPlaceOfSupply(extracted.placeOfSupply);
      }
      if (extracted.gstrRef) setGstrRef(extracted.gstrRef);
      if (extracted.notes) setNotes(extracted.notes);

      if (extracted.lineItems.length > 0) {
        const mapped: InvoiceLineItem[] = extracted.lineItems.map((li) => {
          const match = findMatchingInventoryItem(
            { name: li.name, hsnCode: li.hsnCode },
            items,
          );
          const discountPercent = li.discountPercent && li.discountPercent > 0 ? li.discountPercent : 0;
          const calc = computeLineAmounts(li.qty, li.rate, li.gstRate, discountPercent);
          return {
            itemId: match?.id,
            name: li.name,
            hsnCode: li.hsnCode,
            qty: li.qty,
            unit: ITEM_UNITS.includes(li.unit) ? li.unit : 'pcs',
            rate: li.rate,
            discountPercent,
            gstRate: li.gstRate,
            ...calc,
          };
        });
        setLineItems(mapped);
      }

      if (
        (extracted.printedGrandTotal && extracted.printedGrandTotal > 0) ||
        (extracted.printedTaxableTotal && extracted.printedTaxableTotal > 0) ||
        (extracted.printedDiscountTotal && extracted.printedDiscountTotal > 0)
      ) {
        setPrintedTotals({
          itemCount: extracted.printedItemCount,
          taxable: extracted.printedTaxableTotal,
          discount: extracted.printedDiscountTotal,
          gst: extracted.printedGstTotal,
          grand: extracted.printedGrandTotal,
        });
        // Auto-apply true round-off when calculated bill matches printed grand total within ₹1.
        if (extracted.printedGrandTotal && extracted.printedGrandTotal > 0 && extracted.lineItems.length > 0) {
          const nextGstin = (extracted.partyGstin || partyGstin).trim().toUpperCase();
          const nextPos =
            extracted.placeOfSupply && INDIAN_STATES.some((s) => s.code === extracted.placeOfSupply)
              ? extracted.placeOfSupply
              : placeOfSupply;
          const nextSupplierState =
            type === 'purchase' &&
            nextGstin.length >= 2 &&
            INDIAN_STATES.some((s) => s.code === nextGstin.slice(0, 2))
              ? nextGstin.slice(0, 2)
              : shop.stateCode;
          const nextInter =
            type === 'purchase' ? nextSupplierState !== nextPos : nextPos !== shop.stateCode;
          const previewLines: InvoiceLineItem[] = extracted.lineItems.map((li) => {
            const disc = li.discountPercent && li.discountPercent > 0 ? li.discountPercent : 0;
            return {
              name: li.name,
              hsnCode: li.hsnCode,
              qty: li.qty,
              unit: ITEM_UNITS.includes(li.unit) ? li.unit : 'pcs',
              rate: li.rate,
              discountPercent: disc,
              gstRate: li.gstRate,
              ...computeLineAmounts(li.qty, li.rate, li.gstRate, disc),
            };
          });
          const baseTotals = computeInvoiceTotals(previewLines, nextInter, 0);
          const autoDiff = round2(extracted.printedGrandTotal - baseTotals.grandTotal);
          const taxableClose =
            !extracted.printedTaxableTotal ||
            Math.abs(extracted.printedTaxableTotal - baseTotals.taxableTotal) <= 0.5;
          const gstClose =
            !extracted.printedGstTotal ||
            Math.abs(extracted.printedGstTotal - baseTotals.gstTotal) <= 0.5;
          if (
            Math.abs(autoDiff) > 0 &&
            (Math.abs(autoDiff) <= BILL_ROUND_OFF_TOLERANCE ||
              (taxableClose && gstClose && Math.abs(autoDiff) <= 5))
          ) {
            setRoundOffInput(autoDiff.toFixed(2));
          } else {
            setRoundOffInput('0');
          }
        }
      } else {
        setPrintedTotals(null);
        setRoundOffInput('0');
      }

      const msg =
        lang === 'hi'
          ? `बिल पढ़ लिया गया — ${extracted.lineItems.length} आइटम भरे गए। कृपया जांच कर सेव करें।`
          : `Bill read automatically — ${extracted.lineItems.length} ${extracted.lineItems.length === 1 ? 'item' : 'items'} filled. Please review before saving.`;
      setScanNotice(msg);
      showToast(msg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not auto-read invoice.';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setCsvNotice('');
    setScanNotice('');
    try {
      const text = await file.text();
      const parsed = parseInvoiceCsv(text);
      if (parsed.lineItems.length === 0) {
        setError(parsed.warnings[0] || 'Could not find valid invoice rows in CSV.');
        return;
      }
      if (parsed.invoiceNumber) setInvoiceNumber(parsed.invoiceNumber);
      if (parsed.invoiceDate) setInvoiceDate(parsed.invoiceDate);
      if (parsed.partyName) setPartyName(parsed.partyName);
      if (parsed.partyGstin) setPartyGstin(parsed.partyGstin);
      const linked = parsed.lineItems.map((li) => {
        const match = findMatchingInventoryItem(li, items);
        return match ? { ...li, itemId: match.id } : li;
      });
      setLineItems(linked);
      const msg = `Imported ${linked.length} ${linked.length === 1 ? 'item' : 'items'} from ${file.name}.${
        parsed.warnings.length ? ` ${parsed.warnings[0]}` : ''
      }`;
      setCsvNotice(msg);
      showToast(msg, 'success');
    } catch {
      setError('Failed to read the CSV file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleBillFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    if (file.size > 8 * 1024 * 1024) {
      setError('Please choose an invoice file smaller than 8 MB.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setAttachmentName(file.name.slice(0, 160));
      setAttachmentMime(file.type.slice(0, 80) || 'application/octet-stream');
      setAttachmentSize(file.size);
      setAttachmentDataUrl(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSubmit = async (targetStatus: 'draft' | 'posted') => {
    setError('');
    if (isPeriodLocked) {
      setError(
        lang === 'hi'
          ? `${formatPeriodLabel(selectedTaxPeriod)} फाइल होकर लॉक है। किसी बदलाव के लिए खुले महीने में क्रेडिट/डेबिट नोट जोड़ें।`
          : `${formatPeriodLabel(selectedTaxPeriod)} is already filed & locked. To adjust a bill, create a Credit/Debit Note in an open month.`,
      );
      return;
    }
    const cleanInvNo = invoiceNumber.trim();
    if (!cleanInvNo) {
      setError('Please enter an invoice number.');
      return;
    }
    if (duplicateInvoice) {
      setError(
        lang === 'hi'
          ? `डुप्लिकेट बिल: ${duplicateInvoice.invoiceNumber} पहले से दर्ज है (${duplicateInvoice.partyName}, ${formatINR(duplicateInvoice.grandTotal)})। सेव करने से पहले बिल नंबर बदलें या पुराना बिल हटाएँ।`
          : `Duplicate invoice: ${duplicateInvoice.invoiceNumber} already exists (${duplicateInvoice.partyName}, ${duplicateInvoice.invoiceDate}, ${formatINR(duplicateInvoice.grandTotal)}). Change the bill # or delete the existing entry first.`,
      );
      return;
    }
    const cleanGstin = partyGstin.trim().toUpperCase();
    if (cleanGstin && !GSTIN_REGEX.test(cleanGstin)) {
      setError('Party GSTIN format looks invalid (15 characters expected) or leave blank.');
      return;
    }

    const filledLines = lineItems.filter((li) => li.name.trim().length > 0);
    if (targetStatus === 'posted') {
      if (partyName.trim().length < 1) {
        setError(`Enter ${type === 'purchase' ? 'supplier' : 'customer'} name to post.`);
        return;
      }
      if (filledLines.length === 0) {
        setError('Add at least one item line before posting this invoice.');
        return;
      }
      if (isReturn) {
        if (!linkedOriginalInvoice) {
          setError(
            lang === 'hi'
              ? `कृपया इस वापसी के लिए मूल ${type === 'purchase' ? 'खरीद' : 'बिक्री'} बिल चुनें।`
              : `Select a valid original ${type === 'purchase' ? 'purchase' : 'sale'} bill to link this return.`,
          );
          return;
        }
        if (returnVendorMismatch) {
          setError(
            lang === 'hi'
              ? `पार्टी का नाम और GSTIN मूल बिल (${linkedOriginalInvoice.partyName}${linkedOriginalInvoice.partyGstin ? ` · ${linkedOriginalInvoice.partyGstin}` : ''}) से मेल खाना चाहिए।`
              : `Vendor/party and GSTIN must match the original bill (${linkedOriginalInvoice.partyName}${linkedOriginalInvoice.partyGstin ? ` · ${linkedOriginalInvoice.partyGstin}` : ''}).`,
          );
          return;
        }
        if (returnAmountMismatch) {
          setError(
            lang === 'hi'
              ? `वापसी की कुल रकम मूल बिल (${formatINR(linkedOriginalInvoice.grandTotal)}) के बराबर होनी चाहिए। अभी अंतर: ${formatINR(Math.abs(returnAmountDiff))}।`
              : `Return amount must match the original bill total (${formatINR(linkedOriginalInvoice.grandTotal)}). Current difference: ${formatINR(Math.abs(returnAmountDiff))}.`,
          );
          return;
        }
      }
    }

    const safePartyName = partyName.trim() || (targetStatus === 'draft' ? 'Draft Party' : '');

    setSavingMode(targetStatus);
    try {
      const saved = await onSave({
        id: draftInvoice?.id,
        type,
        docKind,
        originalInvoiceId: linkedOriginalInvoice?.id || originalInvoiceId,
        originalInvoiceNumber: linkedOriginalInvoice?.invoiceNumber || originalInvoiceNumber,
        status: targetStatus,
        invoiceNumber: cleanInvNo,
        invoiceDate,
        partyName: safePartyName,
        partyGstin: cleanGstin,
        placeOfSupply,
        isInterState,
        roundOff: parsedRoundOff,
        lineItems: filledLines,
        reconcileStatus: targetStatus === 'draft' ? 'not_applicable' : 'pending',
        gstrRef,
        notes,
        itcEligible: type === 'purchase' ? itcEligible : true,
        isRcm: type === 'purchase' ? isRcm : false,
        attachmentName,
        attachmentMime,
        attachmentSize,
        applyStockNow: targetStatus === 'posted' && applyStockNow,
        autoCreateMissingItems: !isReturn,
        defaultReorderLevel: shop.defaultReorderLevel ?? 10,
      });

      if (attachmentDataUrl && saved.id) {
        await saveLocalAttachment({
          invoiceId: saved.id,
          name: attachmentName,
          mime: attachmentMime,
          size: attachmentSize,
          dataUrl: attachmentDataUrl,
          savedAt: Date.now(),
        });
      }
      const stockTotal = saved.stockUpdatedCount + saved.stockCreatedCount;
      showToast(
        targetStatus === 'draft'
          ? lang === 'hi'
            ? 'बिल ड्राफ्ट में सेव हो गया।'
            : 'Invoice saved as draft.'
          : applyStockNow && stockTotal > 0
            ? lang === 'hi'
              ? `बिल पोस्ट हो गया — ${stockTotal} आइटम का स्टॉक अपडेट हुआ${saved.stockCreatedCount > 0 ? ` (${saved.stockCreatedCount} नए जोड़े गए)` : ''}।`
              : `Invoice posted — stock updated for ${stockTotal} ${stockTotal === 1 ? 'item' : 'items'}${saved.stockCreatedCount > 0 ? ` (${saved.stockCreatedCount} new added)` : ''}.`
            : lang === 'hi'
              ? 'बिल पोस्ट हो गया और खाते में जुड़ गया।'
              : 'Invoice posted to your GST ledger.',
        'success',
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save invoice.');
    } finally {
      setSavingMode(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Upload Invoice"
    >
      <div className="bg-surface w-full sm:max-w-3xl max-h-[94vh] rounded-t-3xl sm:rounded-2xl border border-border-hair flex flex-col overflow-hidden">
        {/* Grab handle on mobile */}
        <div className="sm:hidden pt-2.5 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-border-hair" />
        </div>

        {/* Header */}
        <div className="px-5 py-4 border-b border-border-hair flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-bold text-ink">
              {docKind === 'credit_note'
                ? lang === 'hi'
                  ? 'क्रेडिट नोट (बिक्री वापसी)'
                  : 'Credit Note (Sales Return)'
                : docKind === 'debit_note'
                  ? lang === 'hi'
                    ? 'डेबिट नोट (खरीद वापसी)'
                    : 'Debit Note (Purchase Return)'
                  : draftInvoice
                    ? t('modal_resume_draft')
                    : type === 'purchase'
                      ? t('modal_upload_purchase')
                      : t('modal_upload_sale')}
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">{t('modal_sub')}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-11 h-11 rounded-xl hover:bg-surface-subtle flex items-center justify-center text-ink-muted hover:text-ink shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Type Switch */}
          {!draftInvoice && !returnFromInvoice && (
            <div className="grid grid-cols-2 p-1 rounded-xl bg-surface-subtle gap-1">
              <button
                type="button"
                onClick={() => {
                  setType('purchase');
                  setDocKind(isReturn ? 'debit_note' : 'invoice');
                  setOriginalInvoiceId('');
                  setOriginalInvoiceNumber('');
                  setError('');
                }}
                className={`h-10 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                  type === 'purchase' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {t('purchase_bill')} (ITC)
              </button>
              <button
                type="button"
                onClick={() => {
                  setType('sale');
                  setDocKind(isReturn ? 'credit_note' : 'invoice');
                  setOriginalInvoiceId('');
                  setOriginalInvoiceNumber('');
                  setError('');
                }}
                className={`h-10 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                  type === 'sale' ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {t('sale_invoice')} (GST)
              </button>
            </div>
          )}

          {returnFromInvoice && (
            <div className="p-3.5 rounded-xl bg-warn-soft border border-warn/25 text-xs text-ink space-y-1">
              <p className="font-semibold text-warn">
                {docKind === 'credit_note'
                  ? 'Sales Return (Credit Note) linked to original sale bill'
                  : 'Purchase Return (Debit Note) linked to original purchase bill'}
              </p>
              <p className="text-ink-muted font-mono">
                Original Invoice: {returnFromInvoice.invoiceNumber} · {returnFromInvoice.partyName} ·{' '}
                {formatINR(returnFromInvoice.grandTotal)}
              </p>
              <p className="text-[11px] text-ink-muted">
                Same vendor and exact same amount ({formatINR(returnFromInvoice.grandTotal)}) are required to post this return.
              </p>
            </div>
          )}

          {!returnFromInvoice && !draftInvoice && (
            <label className="inline-flex items-center gap-2 text-xs font-medium text-ink-muted cursor-pointer">
              <input
                type="checkbox"
                checked={isReturn}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setDocKind(checked ? (type === 'sale' ? 'credit_note' : 'debit_note') : 'invoice');
                  if (!checked) {
                    setOriginalInvoiceId('');
                    setOriginalInvoiceNumber('');
                  } else {
                    setInvoiceNumber(buildReturnNoteNumber(originalInvoiceNumber, type));
                  }
                  setError('');
                }}
                className="w-4 h-4 accent-[#0F5C45]"
              />
              {type === 'sale'
                ? 'Mark as Sales Return (Credit Note)'
                : 'Mark as Purchase Return (Debit Note)'}
            </label>
          )}

          {isReturn && !returnFromInvoice && (
            <div className="p-3.5 rounded-xl bg-canvas border border-border-hair space-y-3">
              <div>
                <label className="block text-xs font-semibold text-ink mb-1.5">
                  {lang === 'hi'
                    ? `मूल ${type === 'purchase' ? 'खरीद' : 'बिक्री'} बिल चुनें (अनिवार्य)`
                    : `Select Original ${type === 'purchase' ? 'Purchase' : 'Sale'} Bill (Required)`}
                </label>
                <select
                  value={linkedOriginalInvoice?.id || ''}
                  onChange={(e) => handleSelectOriginalInvoice(e.target.value)}
                  className={`w-full h-11 px-3 rounded-xl bg-surface border text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 ${
                    !linkedOriginalInvoice ? 'border-warn' : 'border-border-hair'
                  }`}
                >
                  <option value="">
                    {eligibleOriginalInvoices.length === 0
                      ? lang === 'hi'
                        ? `कोई पोस्ट किया हुआ ${type === 'purchase' ? 'खरीद' : 'बिक्री'} बिल उपलब्ध नहीं`
                        : `No posted ${type === 'purchase' ? 'purchase' : 'sale'} bills available`
                      : lang === 'hi'
                        ? '— मूल बिल चुनें —'
                        : '— Choose original invoice —'}
                  </option>
                  {eligibleOriginalInvoices.map((inv) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.invoiceNumber} · {inv.partyName} · {formatINR(inv.grandTotal)} ({inv.invoiceDate})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-ink mb-1.5">
                  {lang === 'hi' ? 'मूल बिल नंबर (अपने आप भरा गया)' : 'Against Original Bill #'}
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={originalInvoiceNumber}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOriginalInvoiceNumber(val);
                    const match = eligibleOriginalInvoices.find(
                      (inv) => inv.invoiceNumber.trim().toLowerCase() === val.trim().toLowerCase(),
                    );
                    if (match) {
                      applyOriginalInvoice(match);
                    } else {
                      setOriginalInvoiceId('');
                    }
                  }}
                  placeholder="e.g. INV-20261218-101"
                  className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30"
                />
              </div>

              {linkedOriginalInvoice && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-1 border-t border-border-hair">
                  <span className="font-mono text-ink-muted">
                    Matched: <span className="font-semibold text-ink">{linkedOriginalInvoice.invoiceNumber}</span> ·{' '}
                    {linkedOriginalInvoice.partyName} · {formatINR(linkedOriginalInvoice.grandTotal)}
                  </span>
                  {(returnVendorMismatch || returnAmountMismatch) && (
                    <button
                      type="button"
                      onClick={() => applyOriginalInvoice(linkedOriginalInvoice)}
                      className="font-semibold text-brand hover:underline whitespace-nowrap"
                    >
                      {lang === 'hi' ? 'मूल बिल के अनुसार रीसेट करें' : 'Reset to original bill'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {isReturn && linkedOriginalInvoice && (returnVendorMismatch || returnAmountMismatch) && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-danger-soft border border-danger/20 text-xs text-danger space-y-1.5"
            >
              {returnVendorMismatch && (
                <p className="font-semibold">
                  {lang === 'hi'
                    ? `पार्टी मेल नहीं खाती: मूल बिल "${linkedOriginalInvoice.partyName}"${linkedOriginalInvoice.partyGstin ? ` (${linkedOriginalInvoice.partyGstin})` : ''} के नाम से है।`
                    : `Vendor mismatch: Original bill belongs to "${linkedOriginalInvoice.partyName}"${linkedOriginalInvoice.partyGstin ? ` (${linkedOriginalInvoice.partyGstin})` : ''}.`}
                </p>
              )}
              {returnAmountMismatch && (
                <p className="font-semibold">
                  {lang === 'hi'
                    ? `रकम मेल नहीं खाती: मूल बिल ${formatINR(linkedOriginalInvoice.grandTotal)} है, अभी ${formatINR(totals.grandTotal)} है (अंतर ${formatINR(Math.abs(returnAmountDiff))})।`
                    : `Amount mismatch: Original bill is ${formatINR(linkedOriginalInvoice.grandTotal)}, current return is ${formatINR(totals.grandTotal)} (diff ${formatINR(Math.abs(returnAmountDiff))}).`}
                </p>
              )}
              <button
                type="button"
                onClick={() => applyOriginalInvoice(linkedOriginalInvoice)}
                className="text-xs font-bold underline hover:opacity-80"
              >
                {lang === 'hi' ? 'मूल बिल की पार्टी और रकम वापस भरें' : 'Restore exact party & amount from original bill'}
              </button>
            </div>
          )}

          {/* Auto-Read Photo / PDF Invoice Hero Strip */}
          <div className="p-4 rounded-2xl bg-brand-soft border border-brand/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-brand text-white flex items-center justify-center shrink-0">
                <Camera className="w-5 h-5" />
              </div>
              <div>
                <p className="text-sm font-bold text-ink">{t('auto_read_btn')}</p>
                <p className="text-xs text-ink-muted mt-0.5">
                  {lang === 'hi'
                    ? 'फोटो खींचें या PDF चुनें — बिल नंबर, तारीख, GSTIN और आइटम अपने आप भर जाएंगे।'
                    : 'Snap a photo or choose a PDF — invoice #, date, GSTIN, and items fill automatically.'}
                </p>
              </div>
            </div>
            <input
              ref={scanInputRef}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp,application/pdf"
              capture="environment"
              onChange={handleAutoReadUpload}
              className="hidden"
            />
            <button
              type="button"
              disabled={scanning}
              onClick={() => scanInputRef.current?.click()}
              className="h-11 px-4 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-60 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              {scanning ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t('auto_reading')}
                </>
              ) : (
                <>
                  <Camera className="w-4 h-4" />
                  {t('auto_read_btn')}
                </>
              )}
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-danger-soft text-danger text-sm font-medium border border-danger/20"
            >
              {error}
            </div>
          )}

          {scanNotice && (
            <div className="p-3 rounded-xl bg-brand-soft text-brand text-sm font-medium border border-brand/20">
              {scanNotice}
            </div>
          )}

          {csvNotice && (
            <div className="p-3 rounded-xl bg-brand-soft text-brand text-sm font-medium border border-brand/20">
              {csvNotice}
            </div>
          )}

          {/* Upload Row: CSV Import & Manual Attachment */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-4 rounded-2xl border border-dashed border-border-hair bg-canvas space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-ink">{t('import_csv_title')}</p>
                <button
                  type="button"
                  onClick={() => downloadSampleInvoiceCsv(type)}
                  className="text-[11px] font-semibold text-brand hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Download className="w-3 h-3" />
                  {t('sample_csv')}
                </button>
              </div>
              <input
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => csvInputRef.current?.click()}
                className="w-full h-11 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle transition-colors inline-flex items-center justify-center gap-2"
              >
                <Upload className="w-4 h-4 text-brand" />
                {t('choose_csv')}
              </button>
            </div>

            <div className="p-4 rounded-2xl border border-dashed border-border-hair bg-canvas space-y-2.5">
              <p className="text-xs font-semibold text-ink">{t('attach_bill_title')}</p>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,application/pdf"
                onChange={handleBillFileUpload}
                className="hidden"
              />
              {attachmentName ? (
                <div className="h-11 px-3 rounded-xl bg-surface border border-border-hair flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {attachmentMime.startsWith('image/') ? (
                      <ImageIcon className="w-4 h-4 text-brand shrink-0" />
                    ) : (
                      <FileText className="w-4 h-4 text-brand shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink truncate">{attachmentName}</p>
                      {attachmentSize > 0 && (
                        <p className="text-[10px] text-ink-muted font-mono">
                          {formatFileSize(attachmentSize)}
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Remove attachment"
                    onClick={() => {
                      setAttachmentName('');
                      setAttachmentMime('');
                      setAttachmentSize(0);
                      setAttachmentDataUrl('');
                    }}
                    className="p-1 text-ink-muted hover:text-danger shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full h-11 rounded-xl bg-surface border border-border-hair text-xs font-semibold text-ink hover:bg-surface-subtle transition-colors inline-flex items-center justify-center gap-2"
                >
                  <ImageIcon className="w-4 h-4 text-brand" />
                  {t('upload_bill_btn')}
                </button>
              )}
            </div>
          </div>

          {attachmentDataUrl && attachmentMime.startsWith('image/') && (
            <div className="rounded-xl border border-border-hair overflow-hidden bg-canvas max-h-48 flex items-center justify-center">
              <img
                src={attachmentDataUrl}
                alt="Attached invoice preview"
                className="max-h-48 object-contain"
              />
            </div>
          )}

          {/* Invoice Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-ink mb-1.5">{t('invoice_number')}</label>
              <input
                type="text"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                maxLength={60}
                className={`w-full h-11 px-3.5 rounded-xl bg-surface border font-mono text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand ${
                  duplicateInvoice ? 'border-danger' : 'border-border-hair'
                }`}
              />
              {duplicateInvoice && (
                <div className="mt-1.5 p-2.5 rounded-xl bg-danger-soft border border-danger/25 text-[11px] text-danger font-medium space-y-2">
                  <p className="flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      {lang === 'hi'
                        ? `डुप्लिकेट बिल: ${duplicateInvoice.partyName} · ${duplicateInvoice.invoiceDate} · ${formatINR(duplicateInvoice.grandTotal)} (${duplicateInvoice.status})`
                        : `Duplicate found: ${duplicateInvoice.partyName} · ${duplicateInvoice.invoiceDate} · ${formatINR(duplicateInvoice.grandTotal)} (${duplicateInvoice.status})`}
                    </span>
                  </p>
                  {onDeleteExisting && duplicateInvoice.status !== 'reconciled' && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteDup(true)}
                      className="h-8 px-2.5 rounded-lg bg-surface border border-danger/30 text-danger text-[11px] font-semibold hover:bg-danger/10 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" />
                      {lang === 'hi' ? 'पुराना बिल हटाएँ' : 'Delete existing bill'}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink mb-1.5">{t('invoice_date')}</label>
              <input
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink mb-1.5">
                {type === 'purchase' ? t('supplier_name') : t('customer_name')}
              </label>
              <input
                type="text"
                list="hamari-dukkan-parties"
                value={partyName}
                onChange={(e) => handlePartyNameChange(e.target.value)}
                placeholder={type === 'purchase' ? 'e.g. Shree Ganesh Distributors' : 'e.g. Verma Retail Mart'}
                maxLength={120}
                className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
              />
              <datalist id="hamari-dukkan-parties">
                {knownParties.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.gstin ? p.gstin : undefined}
                  </option>
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink mb-1.5">
                {type === 'purchase' ? t('supplier_gstin') : t('customer_gstin')}
              </label>
              <input
                type="text"
                value={partyGstin}
                onChange={(e) => handlePartyGstinChange(e.target.value)}
                placeholder="27ABCDE1234F1Z5"
                maxLength={15}
                className={`w-full h-11 px-3.5 rounded-xl bg-surface border font-mono text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand ${
                  gstinLooksInvalid ? 'border-danger' : 'border-border-hair'
                }`}
              />
              {gstinLooksInvalid ? (
                <p className="text-[11px] text-danger font-medium mt-1">
                  {lang === 'hi'
                    ? 'GSTIN 15 अक्षरों का होना चाहिए (उदा. 27ABCDE1234F1Z5)।'
                    : 'GSTIN must be 15 characters (e.g. 27ABCDE1234F1Z5).'}
                </p>
              ) : missingPurchaseGstin ? (
                <p className="text-[11px] text-warn font-medium mt-1 flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  {lang === 'hi'
                    ? `GSTIN के बिना ${formatINR(totals.gstTotal)} ITC नहीं मिलेगा।`
                    : `Without GSTIN, you may lose ${formatINR(totals.gstTotal)} ITC in GSTR-2B.`}
                </p>
              ) : partyGstin.trim().length === 15 ? (
                <p className="text-[11px] text-brand font-medium mt-1">
                  {lang === 'hi'
                    ? 'सही GSTIN — राज्य अपने आप चुना गया।'
                    : 'Valid GSTIN — place of supply matched.'}
                </p>
              ) : null}
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink mb-1.5">{t('place_of_supply')}</label>
              <select
                value={placeOfSupply}
                onChange={(e) => setPlaceOfSupply(e.target.value)}
                className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
              >
                {INDIAN_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-ink-muted mt-1">
                {isInterState ? 'Inter-state · IGST' : 'Intra-state · CGST + SGST'}
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink mb-1.5">{t('gstr_ref')}</label>
              <input
                type="text"
                value={gstrRef}
                onChange={(e) => setGstrRef(e.target.value)}
                placeholder={type === 'purchase' ? 'GSTR-2B ref ID' : 'GSTR-1 ref ID'}
                maxLength={60}
                className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-hair font-mono text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
              />
            </div>
          </div>

          {/* Line Items */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-ink">
                {t('line_items')} ({lineItems.length}/50)
              </h3>
              <button
                type="button"
                disabled={lineItems.length >= 50}
                onClick={() => setLineItems((prev) => [...prev, { ...EMPTY_LINE }])}
                className="h-9 px-3 rounded-lg bg-brand-soft text-brand text-xs font-semibold hover:bg-brand/15 disabled:opacity-50 inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                {t('add_item')}
              </button>
            </div>

            <div className="space-y-3">
              {lineItems.map((line, idx) => (
                <div
                  key={idx}
                  className="p-3.5 rounded-xl border border-border-hair bg-canvas space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    {items.length > 0 && (
                      <div className="sm:col-span-5">
                        <label className="block text-[11px] text-ink-muted mb-1">
                          Link Stock Item
                        </label>
                        <select
                          value={line.itemId || ''}
                          onChange={(e) => handleSelectInventoryItem(idx, e.target.value)}
                          className="w-full h-10 px-2.5 rounded-lg bg-surface border border-border-hair text-xs text-ink"
                        >
                          <option value="">Custom item...</option>
                          {items.map((it) => (
                            <option key={it.id} value={it.id}>
                              {it.name} ({it.currentStock} {it.unit})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className={items.length > 0 ? 'sm:col-span-5' : 'sm:col-span-8'}>
                      <label className="block text-[11px] text-ink-muted mb-1">Item Name</label>
                      <input
                        type="text"
                        value={line.name}
                        onChange={(e) => updateLine(idx, { name: e.target.value })}
                        placeholder="Product or service name"
                        maxLength={120}
                        className="w-full h-10 px-3 rounded-lg bg-surface border border-border-hair text-xs text-ink"
                      />
                    </div>
                    <div className={items.length > 0 ? 'sm:col-span-2' : 'sm:col-span-4'}>
                      <label className="block text-[11px] text-ink-muted mb-1">HSN</label>
                      <input
                        type="text"
                        value={line.hsnCode}
                        onChange={(e) => updateLine(idx, { hsnCode: e.target.value })}
                        placeholder="1006"
                        maxLength={12}
                        className="w-full h-10 px-2.5 rounded-lg bg-surface border border-border-hair font-mono text-xs text-ink"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-12 gap-2.5 items-end">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-ink-muted mb-1">Qty</label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={line.qty}
                        onChange={(e) => updateLine(idx, { qty: parseFloat(e.target.value) || 0 })}
                        className="w-full h-10 px-2.5 rounded-lg bg-surface border border-border-hair font-mono tabular-nums text-xs text-ink"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-ink-muted mb-1">Unit</label>
                      <select
                        value={line.unit}
                        onChange={(e) => updateLine(idx, { unit: e.target.value })}
                        className="w-full h-10 px-2 rounded-lg bg-surface border border-border-hair text-xs text-ink"
                      >
                        {ITEM_UNITS.map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-ink-muted mb-1">Rate (₹)</label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={line.rate}
                        onChange={(e) => updateLine(idx, { rate: parseFloat(e.target.value) || 0 })}
                        className="w-full h-10 px-2.5 rounded-lg bg-surface border border-border-hair font-mono tabular-nums text-xs text-ink"
                      />
                    </div>
                    <div className="sm:col-span-1">
                      <label className="block text-[11px] text-ink-muted mb-1">Dis %</label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step="any"
                        value={line.discountPercent ?? 0}
                        onChange={(e) =>
                          updateLine(idx, {
                            discountPercent: Math.min(100, Math.max(0, parseFloat(e.target.value) || 0)),
                          })
                        }
                        className="w-full h-10 px-2 rounded-lg bg-surface border border-border-hair font-mono tabular-nums text-xs text-ink"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-ink-muted mb-1">GST %</label>
                      <select
                        value={line.gstRate}
                        onChange={(e) =>
                          updateLine(idx, { gstRate: Number(e.target.value) as GstRate })
                        }
                        className="w-full h-10 px-2 rounded-lg bg-surface border border-border-hair font-mono text-xs text-ink"
                      >
                        {GST_RATES.map((r) => (
                          <option key={r} value={r}>
                            {r}%
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="col-span-2 sm:col-span-3 flex items-center justify-between gap-2 pt-1">
                      <div className="text-right flex-1">
                        <p className="text-[11px] text-ink-muted">Total</p>
                        <p className="font-mono tabular-nums text-xs font-semibold text-ink">
                          {formatINR(line.lineTotal)}
                        </p>
                      </div>
                      {lineItems.length > 1 && (
                        <button
                          type="button"
                          aria-label="Remove line item"
                          onClick={() => setLineItems((prev) => prev.filter((_, i) => i !== idx))}
                          className="w-9 h-9 rounded-lg hover:bg-danger-soft text-ink-muted hover:text-danger flex items-center justify-center shrink-0"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {lineItems.some((li) => li.name.trim().length > 0) && (() => {
            const namedLines = lineItems.filter((li) => li.name.trim().length > 0);
            const matchedCount = namedLines.filter((li) =>
              Boolean(findMatchingInventoryItem(li, items)),
            ).length;
            const newCount = isReturn ? 0 : namedLines.length - matchedCount;
            const actionVerb =
              (type === 'purchase' && !isReturn) || (type === 'sale' && isReturn)
                ? lang === 'hi'
                  ? 'स्टॉक में जोड़ें'
                  : 'add quantities to'
                : lang === 'hi'
                  ? 'स्टॉक से घटाएँ'
                  : 'deduct quantities from';
            return (
              <label className="flex items-start gap-3 p-3.5 rounded-xl bg-brand-soft border border-brand/20 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyStockNow}
                  onChange={(e) => setApplyStockNow(e.target.checked)}
                  className="w-4 h-4 mt-0.5 accent-[#0F5C45] shrink-0"
                />
                <span className="text-xs font-medium text-ink space-y-0.5">
                  <span className="block">
                    {lang === 'hi'
                      ? `बिल पोस्ट होने पर स्टॉक अपने आप अपडेट करें (${actionVerb})`
                      : `Automatically ${actionVerb} inventory stock when posted`}
                  </span>
                  <span className="block text-[11px] text-ink-muted font-normal">
                    {lang === 'hi'
                      ? `${matchedCount} पहले से मौजूद आइटम अपडेट होंगे${newCount > 0 ? ` · ${newCount} नए आइटम स्टॉक में जुड़ेंगे (मिन. ${shop.defaultReorderLevel ?? 10})` : ''}`
                      : `${matchedCount} matched ${matchedCount === 1 ? 'item' : 'items'} will update${newCount > 0 ? ` · ${newCount} new ${newCount === 1 ? 'item' : 'items'} will be added to Stock (reorder min ${shop.defaultReorderLevel ?? 10})` : ''}`}
                  </span>
                </span>
              </label>
            );
          })()}

          {type === 'sale' &&
            (shop.gstScheme === 'composition' || shop.gstScheme === 'unregistered') && (
              <div className="p-3 rounded-xl bg-warn-soft/70 border border-warn/25 text-xs text-ink">
                {shop.gstScheme === 'composition'
                  ? lang === 'hi'
                    ? 'कंपोजिशन दुकान: इस बिल को "Bill of Supply" की तरह प्रिंट किया जाएगा और ग्राहकों से GST नहीं लिया जाएगा (0%)।'
                    : 'Composition scheme: this prints as a Bill of Supply without charging GST (0% default).'
                  : lang === 'hi'
                    ? 'अन-रजिस्टर्ड दुकान: इस बिक्री बिल पर GST 0% रखा गया है।'
                    : 'Unregistered shop: sales default to 0% GST.'}
              </div>
            )}

          {type === 'purchase' && shop.gstScheme === 'regular' && (
            <div className="p-3.5 rounded-xl bg-canvas border border-border-hair space-y-2">
              <p className="text-xs font-bold text-ink">
                {lang === 'hi' ? 'GST क्रेडिट विकल्प (वैकल्पिक)' : 'GST Credit Options (Optional)'}
              </p>
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6 text-xs">
                <label className="inline-flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={itcEligible}
                    onChange={(e) => setItcEligible(e.target.checked)}
                    className="w-4 h-4 mt-0.5 accent-[#0F5C45] shrink-0"
                  />
                  <span>
                    <span className="font-semibold text-ink">
                      {lang === 'hi' ? 'GST क्रेडिट (ITC) लें' : 'Claim GST Credit (ITC)'}
                    </span>
                    <span className="block text-[11px] text-ink-muted">
                      {lang === 'hi'
                        ? 'व्यक्तिगत / खाना / गाड़ी खर्च पर अनचेक करें (Sec 17(5))'
                        : 'Uncheck for personal, food, or vehicle expenses (Sec 17(5))'}
                    </span>
                  </span>
                </label>

                <label className="inline-flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isRcm}
                    onChange={(e) => setIsRcm(e.target.checked)}
                    className="w-4 h-4 mt-0.5 accent-[#0F5C45] shrink-0"
                  />
                  <span>
                    <span className="font-semibold text-ink">
                      {lang === 'hi' ? 'रिवर्स चार्ज (RCM) बिल' : 'Reverse Charge (RCM)'}
                    </span>
                    <span className="block text-[11px] text-ink-muted">
                      {lang === 'hi'
                        ? 'ट्रांसपोर्ट / भाड़ा (GTA) जैसे बिलों पर टिक करें'
                        : 'Check for GTA freight / legal bills where you pay GST'}
                    </span>
                  </span>
                </label>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-ink mb-1.5">{t('notes_label')}</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              maxLength={500}
              className="w-full p-3 rounded-xl bg-surface border border-border-hair text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand resize-none"
            />
          </div>

          {/* Live Tax Breakdown + True Round-Off */}
          <div className="p-4 rounded-2xl bg-canvas border border-border-hair space-y-3 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 items-end">
              <div>
                <p className="text-ink-muted">{t('taxable_value')}</p>
                <p className="font-mono tabular-nums text-sm font-semibold text-ink mt-0.5">
                  {formatINR(totals.taxableTotal)}
                </p>
              </div>
              {isInterState ? (
                <div>
                  <p className="text-ink-muted">IGST</p>
                  <p className="font-mono tabular-nums text-sm font-semibold text-ink mt-0.5">
                    {formatINR(totals.igstTotal)}
                  </p>
                </div>
              ) : (
                <div>
                  <p className="text-ink-muted">CGST + SGST</p>
                  <p className="font-mono tabular-nums text-sm font-semibold text-ink mt-0.5">
                    {formatINR(totals.cgstTotal)} + {formatINR(totals.sgstTotal)}
                  </p>
                </div>
              )}
              <div>
                <p className="text-ink-muted">{t('total_gst')}</p>
                <p className="font-mono tabular-nums text-sm font-semibold text-brand mt-0.5">
                  {formatINR(totals.gstTotal)}
                </p>
              </div>
              <div>
                <div className="flex items-center justify-between gap-1 mb-0.5">
                  <label htmlFor="invoice-roundoff" className="text-ink-muted">
                    {lang === 'hi' ? 'राउंड ऑफ' : 'Round-Off'}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const rawTotal = round2(totals.taxableTotal + totals.gstTotal);
                      const target =
                        printedTotals?.grand && Math.abs(printedTotals.grand - rawTotal) <= 10
                          ? printedTotals.grand
                          : Math.round(rawTotal);
                      setRoundOffInput(round2(target - rawTotal).toFixed(2));
                    }}
                    className="text-[10px] font-semibold text-brand hover:underline whitespace-nowrap"
                  >
                    {lang === 'hi' ? 'ऑटो' : 'Auto'}
                  </button>
                </div>
                <input
                  id="invoice-roundoff"
                  type="number"
                  step="0.01"
                  min={-10}
                  max={10}
                  value={roundOffInput}
                  onChange={(e) => setRoundOffInput(e.target.value)}
                  className="w-full h-9 px-2 rounded-lg bg-surface border border-border-hair font-mono tabular-nums text-xs text-right text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                />
              </div>
              <div>
                <p className="text-ink-muted">{t('grand_total')}</p>
                <p className="font-mono tabular-nums text-base font-bold text-ink mt-0.5">
                  {formatINR(totals.grandTotal)}
                </p>
              </div>
            </div>
          </div>

          {isPeriodLocked && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-warn-soft border border-warn/30 text-xs font-medium text-warn"
            >
              {lang === 'hi'
                ? `${formatPeriodLabel(selectedTaxPeriod)} पहले ही फाइल और लॉक हो चुका है। इस महीने में बिल जोड़ने/बदलने की अनुमति नहीं है — कृपया आज के खुले महीने की तारीख चुनें या क्रेडिट/डेबिट नोट बनाएँ।`
                : `${formatPeriodLabel(selectedTaxPeriod)} is filed & locked. You cannot save or change bills in a filed month — pick an open month date or issue a Credit/Debit Note instead.`}
            </div>
          )}

          {printedTotals?.grand && printedTotals.grand > 0 && (() => {
            const rawTotal = round2(totals.taxableTotal + totals.gstTotal);
            const neededRoundOff = round2(printedTotals.grand - rawTotal);
            const diff = round2(totals.grandTotal - printedTotals.grand);
            const isMismatch = Math.abs(diff) > BILL_ROUND_OFF_TOLERANCE;
            const canApplyRoundOff =
              Math.abs(diff) >= 0.01 && Math.abs(neededRoundOff) <= 10;
            const calcDiscount = round2(
              lineItems.reduce((sum, li) => {
                const disc = li.discountPercent && li.discountPercent > 0 ? li.discountPercent : 0;
                return sum + round2((li.qty * li.rate * disc) / 100);
              }, 0),
            );
            const filledItems = lineItems.filter((li) => li.name.trim().length > 0).length;
            return (
              <div
                role="status"
                className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                  isMismatch
                    ? 'bg-warn-soft border-warn/30 text-warn'
                    : 'bg-brand-soft border-brand/20 text-brand'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                  <div>
                    {isMismatch ? (
                      <>
                        Bill total mismatch: printed{' '}
                        <span className="font-mono font-semibold">{formatINR(printedTotals.grand)}</span>
                        {printedTotals.discount ? ` (after ₹${printedTotals.discount.toFixed(2)} disc)` : ''}
                        , calculated{' '}
                        <span className="font-mono font-semibold">{formatINR(totals.grandTotal)}</span>
                        {' '}(diff <span className="font-mono font-semibold">{diff > 0 ? '+' : ''}{formatINR(diff)}</span>).
                        Please review Qty, Rate, Dis %, and GST %.
                      </>
                    ) : (
                      <>
                        Matches printed bill total{' '}
                        <span className="font-mono font-semibold">{formatINR(printedTotals.grand)}</span>
                        {Math.abs(parsedRoundOff) >= 0.01
                          ? ` (incl. ${parsedRoundOff > 0 ? '+' : ''}${formatINR(parsedRoundOff)} round-off)`
                          : ''}
                        {Math.abs(diff) >= 0.01
                          ? ` (round-off needed: ${neededRoundOff > 0 ? '+' : ''}${formatINR(neededRoundOff)})`
                          : ''}
                        .
                      </>
                    )}
                  </div>
                  {canApplyRoundOff && (
                    <button
                      type="button"
                      onClick={() => setRoundOffInput(neededRoundOff.toFixed(2))}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap ${
                        isMismatch
                          ? 'bg-surface border-warn/40 text-warn hover:bg-warn/10'
                          : 'bg-surface border-brand/30 text-brand hover:bg-brand/10'
                      }`}
                    >
                      {lang === 'hi'
                        ? `राउंड-ऑफ लगाएँ (${neededRoundOff > 0 ? '+' : ''}${formatINR(neededRoundOff)})`
                        : `Apply Round-Off (${neededRoundOff > 0 ? '+' : ''}${formatINR(neededRoundOff)})`}
                    </button>
                  )}
                </div>
                {isMismatch && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 border-t border-warn/20 font-mono text-[11px] tabular-nums">
                    {printedTotals.taxable && printedTotals.taxable > 0 ? (
                      <span>
                        Taxable: {formatINR(totals.taxableTotal)} vs {formatINR(printedTotals.taxable)}
                      </span>
                    ) : null}
                    {printedTotals.discount !== undefined && (printedTotals.discount > 0 || calcDiscount > 0) ? (
                      <span>
                        Disc: {formatINR(calcDiscount)} vs {formatINR(printedTotals.discount)}
                      </span>
                    ) : null}
                    {printedTotals.gst && printedTotals.gst > 0 ? (
                      <span>
                        GST: {formatINR(totals.gstTotal)} vs {formatINR(printedTotals.gst)}
                      </span>
                    ) : null}
                    {printedTotals.itemCount && printedTotals.itemCount > 0 ? (
                      <span>
                        Items: {filledItems} vs {printedTotals.itemCount}
                      </span>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Sticky Bottom Action Bar */}
        <div className="px-5 py-4 border-t border-border-hair bg-surface grid grid-cols-2 gap-3 pb-safe">
          <button
            type="button"
            disabled={savingMode !== null || scanning || Boolean(duplicateInvoice) || isPeriodLocked}
            onClick={() => handleSubmit('draft')}
            className="h-12 rounded-xl border border-border-hair bg-canvas text-ink text-sm font-semibold hover:bg-surface-subtle disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
          >
            <Save className="w-4 h-4" />
            {savingMode === 'draft' ? t('saving') : t('save_as_draft')}
          </button>
          <button
            type="button"
            disabled={savingMode !== null || scanning || Boolean(duplicateInvoice) || isPeriodLocked}
            onClick={() => handleSubmit('posted')}
            className="h-12 rounded-xl bg-brand text-white text-sm font-semibold hover:bg-brand-hover disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
          >
            <Send className="w-4 h-4" />
            {savingMode === 'posted' ? t('posting') : t('post_invoice')}
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDeleteDup && Boolean(duplicateInvoice)}
        title={lang === 'hi' ? 'पुराना डुप्लिकेट बिल हटाएँ?' : 'Delete existing duplicate bill?'}
        description={
          duplicateInvoice
            ? lang === 'hi'
              ? `${duplicateInvoice.invoiceNumber} (${duplicateInvoice.partyName}, ${formatINR(duplicateInvoice.grandTotal)}) स्थायी रूप से हट जाएगा। यदि स्टॉक जोड़ा गया था तो वह उलट जाएगा।`
              : `${duplicateInvoice.invoiceNumber} (${duplicateInvoice.partyName}, ${formatINR(duplicateInvoice.grandTotal)}) will be permanently deleted${duplicateInvoice.stockApplied ? ' and its stock impact will be reversed' : ''}.`
            : ''
        }
        confirmLabel={t('delete_btn')}
        cancelLabel={t('cancel')}
        busy={deletingDup}
        onConfirm={async () => {
          if (!duplicateInvoice || !onDeleteExisting) return;
          setDeletingDup(true);
          try {
            await onDeleteExisting(duplicateInvoice);
            setConfirmDeleteDup(false);
            setError('');
            showToast(
              lang === 'hi' ? 'पुराना डुप्लिकेट बिल हटाया गया।' : 'Existing duplicate bill deleted.',
              'info',
            );
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not delete existing bill.');
          } finally {
            setDeletingDup(false);
          }
        }}
        onCancel={() => setConfirmDeleteDup(false)}
      />
    </div>
  );
};
