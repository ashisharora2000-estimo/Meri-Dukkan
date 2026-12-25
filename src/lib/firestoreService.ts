import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AuditAction,
  AuditLogEntry,
  FilingFrequency,
  FilingStatus,
  GstRate,
  GstScheme,
  InventoryItem,
  Invoice,
  InvoiceDocKind,
  InvoiceLineItem,
  InvoiceStatus,
  InvoiceType,
  PaymentMethod,
  PaymentRecord,
  PaymentType,
  ReconcileStatus,
  ReconciliationPeriod,
  Shop,
} from '../types/domain';
import { generateSafeId, hashMpin } from './crypto';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { computeInvoiceTotals, computeLineAmounts, normalizeGstRate, round2 } from './format';
import { buildAutoSku, findMatchingInventoryItem } from './stockSync';

function requireUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Please sign in first to access your shop ledger.');
  return uid;
}

export async function fetchUserShops(): Promise<Shop[]> {
  const uid = requireUid();
  const path = 'shops';
  try {
    const q = query(collection(db, path), where('ownerUid', '==', uid), limit(30));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<Shop, 'id'>) }))
      .sort((a, b) => a.shopName.localeCompare(b.shopName));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export interface CreateShopInput {
  vendorId: string;
  shopName: string;
  ownerName: string;
  gstin: string;
  gstScheme: GstScheme;
  phone: string;
  email: string;
  address: string;
  stateCode: string;
  stateName: string;
  defaultReorderLevel: number;
  upiId?: string;
  filingFrequency?: FilingFrequency;
  mpin?: string; // defaults to "0000"
}

export async function createShop(input: CreateShopInput): Promise<Shop> {
  const uid = requireUid();
  const shopId = generateSafeId('shop');
  const mpin = input.mpin && /^[0-9]{4}$/.test(input.mpin) ? input.mpin : '0000';
  const mpinHash = await hashMpin(shopId, mpin);
  const path = `shops/${shopId}`;
  const cleanPayload = {
    ownerUid: uid,
    vendorId: input.vendorId.trim().toUpperCase().slice(0, 32),
    shopName: input.shopName.trim().slice(0, 120),
    ownerName: input.ownerName.trim().slice(0, 100),
    gstin: input.gstin.trim().toUpperCase().slice(0, 15),
    gstScheme: input.gstScheme,
    phone: input.phone.trim().slice(0, 20),
    email: input.email.trim().slice(0, 120),
    address: input.address.trim().slice(0, 240),
    stateCode: input.stateCode.slice(0, 2),
    stateName: input.stateName.trim().slice(0, 60),
    mpinHash,
    isDefaultMpin: mpin === '0000',
    defaultReorderLevel: Math.max(0, Math.min(100000, Math.round(input.defaultReorderLevel || 0))),
    upiId: (input.upiId || '').trim().slice(0, 80),
    filingFrequency: input.filingFrequency === 'qrmp' ? ('qrmp' as FilingFrequency) : ('monthly' as FilingFrequency),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'shops', shopId), cleanPayload);
    return {
      id: shopId,
      ...cleanPayload,
      createdAt: null,
      updatedAt: null,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateShopProfile(
  shopId: string,
  input: Omit<CreateShopInput, 'vendorId' | 'mpin'>,
): Promise<void> {
  requireUid();
  const path = `shops/${shopId}`;
  try {
    await updateDoc(doc(db, 'shops', shopId), {
      shopName: input.shopName.trim().slice(0, 120),
      ownerName: input.ownerName.trim().slice(0, 100),
      gstin: input.gstin.trim().toUpperCase().slice(0, 15),
      gstScheme: input.gstScheme,
      phone: input.phone.trim().slice(0, 20),
      email: input.email.trim().slice(0, 120),
      address: input.address.trim().slice(0, 240),
      stateCode: input.stateCode.slice(0, 2),
      stateName: input.stateName.trim().slice(0, 60),
      defaultReorderLevel: Math.max(0, Math.min(100000, Math.round(input.defaultReorderLevel || 0))),
      upiId: (input.upiId || '').trim().slice(0, 80),
      filingFrequency: input.filingFrequency === 'qrmp' ? ('qrmp' as FilingFrequency) : ('monthly' as FilingFrequency),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateShopMpin(shopId: string, newMpin: string): Promise<string> {
  requireUid();
  const path = `shops/${shopId}`;
  const mpinHash = await hashMpin(shopId, newMpin);
  try {
    await updateDoc(doc(db, 'shops', shopId), {
      mpinHash,
      isDefaultMpin: newMpin === '0000',
      updatedAt: serverTimestamp(),
    });
    return mpinHash;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// Inventory Items
export async function fetchShopItems(shopId: string): Promise<InventoryItem[]> {
  const uid = requireUid();
  const path = `shops/${shopId}/items`;
  try {
    const q = query(
      collection(db, path),
      where('ownerUid', '==', uid),
      where('shopId', '==', shopId),
      limit(300),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<InventoryItem, 'id'>) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export interface UpsertItemInput {
  sku: string;
  name: string;
  hsnCode: string;
  category: string;
  unit: string;
  currentStock: number;
  reorderLevel: number;
  purchasePrice: number;
  salePrice: number;
  gstRate: GstRate;
}

export async function createItem(shopId: string, input: UpsertItemInput): Promise<InventoryItem> {
  const uid = requireUid();
  const itemId = generateSafeId('itm');
  const path = `shops/${shopId}/items/${itemId}`;
  const cleanPayload = {
    ownerUid: uid,
    shopId,
    sku: input.sku.trim().slice(0, 40),
    name: input.name.trim().slice(0, 120),
    hsnCode: input.hsnCode.trim().slice(0, 12),
    category: input.category.trim().slice(0, 60),
    unit: input.unit.trim().slice(0, 20) || 'pcs',
    currentStock: Math.max(0, Math.min(10000000, round2(input.currentStock || 0))),
    reorderLevel: Math.max(0, Math.min(1000000, round2(input.reorderLevel || 0))),
    purchasePrice: Math.max(0, Math.min(100000000, round2(input.purchasePrice || 0))),
    salePrice: Math.max(0, Math.min(100000000, round2(input.salePrice || 0))),
    gstRate: input.gstRate,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, path), cleanPayload);
    return { id: itemId, ...cleanPayload, createdAt: null, updatedAt: null };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateItem(
  shopId: string,
  itemId: string,
  input: UpsertItemInput,
): Promise<void> {
  requireUid();
  const path = `shops/${shopId}/items/${itemId}`;
  try {
    await updateDoc(doc(db, path), {
      sku: input.sku.trim().slice(0, 40),
      name: input.name.trim().slice(0, 120),
      hsnCode: input.hsnCode.trim().slice(0, 12),
      category: input.category.trim().slice(0, 60),
      unit: input.unit.trim().slice(0, 20) || 'pcs',
      currentStock: Math.max(0, Math.min(10000000, round2(input.currentStock || 0))),
      reorderLevel: Math.max(0, Math.min(1000000, round2(input.reorderLevel || 0))),
      purchasePrice: Math.max(0, Math.min(100000000, round2(input.purchasePrice || 0))),
      salePrice: Math.max(0, Math.min(100000000, round2(input.salePrice || 0))),
      gstRate: input.gstRate,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function adjustItemStock(
  shopId: string,
  itemId: string,
  newStock: number,
): Promise<void> {
  requireUid();
  const path = `shops/${shopId}/items/${itemId}`;
  try {
    await updateDoc(doc(db, path), {
      currentStock: Math.max(0, Math.min(10000000, round2(newStock))),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteItem(shopId: string, itemId: string): Promise<void> {
  requireUid();
  const path = `shops/${shopId}/items/${itemId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export interface ImportOpeningStockResult {
  createdCount: number;
  updatedCount: number;
}

export interface OpeningStockImportRow {
  name: string;
  sku: string;
  hsnCode: string;
  category: string;
  unit: string;
  openingQty: number;
  reorderLevel: number;
  purchasePrice: number;
  salePrice: number;
  gstRate: GstRate;
  hasReorderColumn?: boolean;
  hasPurchasePriceColumn?: boolean;
  hasSalePriceColumn?: boolean;
  hasGstColumn?: boolean;
}

/**
 * Bulk-imports inventory opening balances. Matches existing items by exact SKU or fuzzy name/HSN.
 * Supports "replace" (sets currentStock to openingQty) or "add" (increments currentStock).
 * Chunks Firestore writeBatch operations to stay safely under the 500-op limit.
 */
export async function importOpeningStockBatch(
  shopId: string,
  rows: OpeningStockImportRow[],
  currentItems: InventoryItem[],
  mode: 'replace' | 'add',
  defaultReorderLevel: number,
): Promise<ImportOpeningStockResult> {
  const uid = requireUid();
  const safeDefaultReorder = Math.max(0, Math.min(1000000, round2(defaultReorderLevel ?? 10)));

  const workingItems: InventoryItem[] = currentItems.map((i) => ({ ...i }));
  const existingSkus = new Set(currentItems.map((i) => i.sku.trim().toUpperCase()));

  type Op =
    | { kind: 'create'; id: string; data: Record<string, unknown> }
    | { kind: 'update'; id: string; data: Record<string, unknown> };

  const opsById = new Map<string, Op>();
  const createdIds = new Set<string>();
  const updatedIds = new Set<string>();

  for (const row of rows) {
    const cleanName = (row.name || '').trim().slice(0, 120);
    if (!cleanName) continue;

    const cleanSkuInput = (row.sku || '').trim().toUpperCase().slice(0, 40);
    let matched: InventoryItem | undefined;
    if (cleanSkuInput) {
      matched = workingItems.find((i) => i.sku.trim().toUpperCase() === cleanSkuInput);
    }
    if (!matched) {
      matched = findMatchingInventoryItem(
        { name: cleanName, hsnCode: row.hsnCode || '' },
        workingItems,
      );
    }

    const safeQty = Math.max(0, Math.min(10000000, round2(row.openingQty || 0)));

    if (matched) {
      const nextStock =
        mode === 'add'
          ? Math.max(0, Math.min(10000000, round2(matched.currentStock + safeQty)))
          : safeQty;
      const nextHsn = (row.hsnCode || '').trim().slice(0, 12) || matched.hsnCode;
      const nextCategory =
        row.category && row.category.trim() && row.category.trim() !== 'General'
          ? row.category.trim().slice(0, 60)
          : matched.category || 'General';
      const nextUnit = (row.unit || '').trim().slice(0, 20) || matched.unit || 'pcs';
      const nextReorder =
        row.hasReorderColumn !== false && row.reorderLevel >= 0
          ? Math.min(1000000, round2(row.reorderLevel))
          : matched.reorderLevel;
      const nextBuy =
        row.hasPurchasePriceColumn !== false && row.purchasePrice > 0
          ? Math.min(100000000, round2(row.purchasePrice))
          : matched.purchasePrice;
      const nextSell =
        row.hasSalePriceColumn !== false && row.salePrice > 0
          ? Math.min(100000000, round2(row.salePrice))
          : matched.salePrice;
      const nextGst =
        row.hasGstColumn !== false ? normalizeGstRate(row.gstRate) : matched.gstRate;

      const updatedFields = {
        sku: matched.sku,
        name: matched.name,
        hsnCode: nextHsn,
        category: nextCategory,
        unit: nextUnit,
        currentStock: nextStock,
        reorderLevel: nextReorder,
        purchasePrice: nextBuy,
        salePrice: nextSell,
        gstRate: nextGst,
      };
      Object.assign(matched, updatedFields);

      if (createdIds.has(matched.id)) {
        const existingOp = opsById.get(matched.id);
        if (existingOp && existingOp.kind === 'create') {
          existingOp.data = { ...existingOp.data, ...updatedFields };
        }
      } else {
        updatedIds.add(matched.id);
        opsById.set(matched.id, { kind: 'update', id: matched.id, data: updatedFields });
      }
      continue;
    }

    const newItemId = generateSafeId('itm');
    let finalSku = cleanSkuInput;
    if (!finalSku || existingSkus.has(finalSku)) {
      finalSku = buildAutoSku(cleanName, row.hsnCode || '', existingSkus);
    } else {
      existingSkus.add(finalSku);
    }

    const createData = {
      ownerUid: uid,
      shopId,
      sku: finalSku,
      name: cleanName,
      hsnCode: (row.hsnCode || '').trim().slice(0, 12),
      category: (row.category || '').trim().slice(0, 60) || 'General',
      unit: (row.unit || '').trim().slice(0, 20) || 'pcs',
      currentStock: safeQty,
      reorderLevel: Math.max(
        0,
        Math.min(1000000, round2(row.reorderLevel >= 0 ? row.reorderLevel : safeDefaultReorder)),
      ),
      purchasePrice: Math.max(0, Math.min(100000000, round2(row.purchasePrice || 0))),
      salePrice: Math.max(0, Math.min(100000000, round2(row.salePrice || 0))),
      gstRate: normalizeGstRate(row.gstRate || 0),
    };
    workingItems.push({
      id: newItemId,
      ...createData,
      createdAt: null,
      updatedAt: null,
    });
    createdIds.add(newItemId);
    opsById.set(newItemId, { kind: 'create', id: newItemId, data: createData });
  }

  const ops = Array.from(opsById.values());
  if (ops.length === 0) return { createdCount: 0, updatedCount: 0 };

  try {
    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      for (const op of ops.slice(i, i + 400)) {
        const ref = doc(db, `shops/${shopId}/items/${op.id}`);
        if (op.kind === 'create') {
          batch.set(ref, {
            ...op.data,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.update(ref, {
            ...op.data,
            updatedAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
    }
    return { createdCount: createdIds.size, updatedCount: updatedIds.size };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `shops/${shopId}/items`);
  }
}

// Invoices & Drafts
export async function fetchShopInvoices(shopId: string): Promise<Invoice[]> {
  const uid = requireUid();
  const path = `shops/${shopId}/invoices`;
  try {
    const q = query(
      collection(db, path),
      where('ownerUid', '==', uid),
      where('shopId', '==', shopId),
      limit(3000),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<Invoice, 'id'>) }))
      .sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export interface SaveInvoiceInput {
  id?: string;
  type: InvoiceType;
  docKind?: InvoiceDocKind;
  originalInvoiceId?: string;
  originalInvoiceNumber?: string;
  status: 'draft' | 'posted';
  invoiceNumber: string;
  invoiceDate: string;
  partyName: string;
  partyGstin: string;
  placeOfSupply: string;
  isInterState: boolean;
  roundOff?: number;
  lineItems: InvoiceLineItem[];
  reconcileStatus?: ReconcileStatus;
  gstrRef?: string;
  notes?: string;
  itcEligible?: boolean;
  isRcm?: boolean;
  attachmentName?: string;
  attachmentMime?: string;
  attachmentSize?: number;
  applyStockNow?: boolean;
  autoCreateMissingItems?: boolean;
  defaultReorderLevel?: number;
}

export interface SaveInvoiceResult {
  id: string;
  stockUpdatedCount: number;
  stockCreatedCount: number;
}

export interface SyncPendingStockResult {
  syncedInvoices: number;
  updatedItems: number;
  createdItems: number;
  skippedLocked: number;
}

function sanitizeLineItems(raw: InvoiceLineItem[]): InvoiceLineItem[] {
  return raw.slice(0, 50).map((li) => {
    const discountPercent = Math.min(
      100,
      Math.max(0, round2(Number(li.discountPercent) || 0)),
    );
    const { taxableAmount, taxAmount, lineTotal } = computeLineAmounts(
      li.qty,
      li.rate,
      li.gstRate,
      discountPercent,
    );
    const clean: InvoiceLineItem = {
      name: li.name.trim().slice(0, 120) || 'Item',
      hsnCode: (li.hsnCode || '').trim().slice(0, 12),
      qty: Math.max(0, round2(li.qty || 0)),
      unit: (li.unit || 'pcs').trim().slice(0, 20),
      rate: Math.max(0, round2(li.rate || 0)),
      gstRate: li.gstRate,
      taxableAmount,
      taxAmount,
      lineTotal,
    };
    if (discountPercent > 0) clean.discountPercent = discountPercent;
    if (li.itemId) clean.itemId = li.itemId;
    return clean;
  });
}

function buildAuditDoc(
  uid: string,
  shopId: string,
  entry: {
    action: AuditAction;
    entityId: string;
    invoiceNumber: string;
    partyName: string;
    taxPeriod: string;
    oldTotal?: number;
    newTotal?: number;
    summary: string;
  },
) {
  const docData: Record<string, unknown> = {
    ownerUid: uid,
    shopId,
    action: entry.action,
    entityId: entry.entityId,
    invoiceNumber: entry.invoiceNumber.trim().slice(0, 60),
    partyName: entry.partyName.trim().slice(0, 120),
    taxPeriod: entry.taxPeriod.slice(0, 7),
    summary: entry.summary.trim().slice(0, 240) || entry.action,
    createdAt: serverTimestamp(),
  };
  if (typeof entry.oldTotal === 'number' && Number.isFinite(entry.oldTotal) && entry.oldTotal >= 0) {
    docData.oldTotal = round2(entry.oldTotal);
  }
  if (typeof entry.newTotal === 'number' && Number.isFinite(entry.newTotal) && entry.newTotal >= 0) {
    docData.newTotal = round2(entry.newTotal);
  }
  return docData;
}

export async function fetchShopAuditLogs(shopId: string): Promise<AuditLogEntry[]> {
  const uid = requireUid();
  const path = `shops/${shopId}/auditLogs`;
  try {
    const q = query(
      collection(db, path),
      where('ownerUid', '==', uid),
      where('shopId', '==', shopId),
      limit(150),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLogEntry, 'id'>) }))
      .sort((a, b) => {
        const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
        const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
        return tb - ta;
      });
  } catch (error) {
    console.warn('Could not load audit logs:', error);
    return [];
  }
}

export async function saveInvoice(
  shopId: string,
  input: SaveInvoiceInput,
  currentItems: InventoryItem[],
  previousTotal?: number,
): Promise<SaveInvoiceResult> {
  const uid = requireUid();
  const invoiceId = input.id || generateSafeId('inv');
  const isNew = !input.id;
  const path = `shops/${shopId}/invoices/${invoiceId}`;
  const lineItems = sanitizeLineItems(input.lineItems);
  const totals = computeInvoiceTotals(lineItems, input.isInterState, input.roundOff || 0);
  const taxPeriod = input.invoiceDate.slice(0, 7);
  const shouldApplyStock = Boolean(input.status === 'posted' && input.applyStockNow);
  const autoCreate = Boolean(shouldApplyStock && input.autoCreateMissingItems !== false);
  const fallbackReorderLevel = Math.max(
    0,
    Math.min(1000000, round2(input.defaultReorderLevel ?? 10)),
  );

  const docKind: InvoiceDocKind = input.docKind || 'invoice';
  const isReturn = docKind === 'credit_note' || docKind === 'debit_note';

  const workingItems: InventoryItem[] = [...currentItems];
  const existingSkus = new Set(currentItems.map((i) => i.sku.trim().toUpperCase()));
  const createdItemPayloads = new Map<
    string,
    {
      ownerUid: string;
      shopId: string;
      sku: string;
      name: string;
      hsnCode: string;
      category: string;
      unit: string;
      currentStock: number;
      reorderLevel: number;
      purchasePrice: number;
      salePrice: number;
      gstRate: GstRate;
    }
  >();
  const stockDeltaByItem = new Map<string, number>();

  // Link line items to existing stock items (fuzzy match if itemId wasn't manually selected),
  // and optionally auto-create catalog entries for new non-return items so reorder alerts work.
  if (shouldApplyStock) {
    const baseSign = input.type === 'purchase' ? 1 : -1;
    const sign = isReturn ? -baseSign : baseSign;
    for (const li of lineItems) {
      const cleanName = li.name.trim();
      if (!cleanName || cleanName === 'Item') continue;

      let matched = findMatchingInventoryItem(li, workingItems);
      if (!matched && autoCreate && !isReturn) {
        const newItemId = generateSafeId('itm');
        const sku = buildAutoSku(cleanName, li.hsnCode, existingSkus);
        const gstRate = normalizeGstRate(li.gstRate);
        const unit = (li.unit || 'pcs').trim().slice(0, 20) || 'pcs';
        const price = Math.max(0, Math.min(100000000, round2(li.rate || 0)));
        const payload = {
          ownerUid: uid,
          shopId,
          sku,
          name: cleanName.slice(0, 120),
          hsnCode: (li.hsnCode || '').trim().slice(0, 12),
          category: 'General',
          unit,
          currentStock: 0,
          reorderLevel: fallbackReorderLevel,
          purchasePrice: input.type === 'purchase' ? price : 0,
          salePrice: input.type === 'sale' ? price : 0,
          gstRate,
        };
        createdItemPayloads.set(newItemId, payload);
        const synthetic: InventoryItem = {
          id: newItemId,
          ...payload,
          createdAt: null,
          updatedAt: null,
        };
        workingItems.push(synthetic);
        matched = synthetic;
      }

      if (matched) {
        li.itemId = matched.id;
        stockDeltaByItem.set(matched.id, (stockDeltaByItem.get(matched.id) || 0) + sign * li.qty);
      }
    }
  }

  const sharedFields = {
    status: input.status,
    docKind,
    originalInvoiceId: (input.originalInvoiceId || '').trim().slice(0, 128),
    originalInvoiceNumber: (input.originalInvoiceNumber || '').trim().slice(0, 60),
    invoiceNumber: input.invoiceNumber.trim().slice(0, 60),
    invoiceDate: input.invoiceDate,
    taxPeriod,
    partyName: input.partyName.trim().slice(0, 120),
    partyGstin: input.partyGstin.trim().toUpperCase().slice(0, 15),
    placeOfSupply: input.placeOfSupply.slice(0, 2),
    isInterState: input.isInterState,
    ...totals,
    lineItems,
    reconcileStatus:
      input.status === 'draft' ? 'not_applicable' : input.reconcileStatus || 'pending',
    gstrRef: (input.gstrRef || '').trim().slice(0, 60),
    notes: (input.notes || '').trim().slice(0, 500),
    itcEligible: input.type === 'purchase' ? input.itcEligible !== false : true,
    isRcm: input.type === 'purchase' ? Boolean(input.isRcm) : false,
    attachmentName: (input.attachmentName || '').trim().slice(0, 160),
    attachmentMime: (input.attachmentMime || '').trim().slice(0, 80),
    attachmentSize: Math.max(0, Math.min(10485760, Math.round(input.attachmentSize || 0))),
    stockApplied: shouldApplyStock && stockDeltaByItem.size > 0,
    updatedAt: serverTimestamp(),
  };

  let stockUpdatedCount = 0;
  let stockCreatedCount = 0;

  try {
    const batch = writeBatch(db);
    const invRef = doc(db, path);
    if (isNew) {
      batch.set(invRef, {
        ownerUid: uid,
        shopId,
        type: input.type,
        ...sharedFields,
        createdAt: serverTimestamp(),
      });
    } else {
      batch.update(invRef, sharedFields);
    }

    const logId = generateSafeId('log');
    const action: AuditAction = isNew ? 'invoice_created' : 'invoice_updated';
    const labelKind =
      docKind === 'credit_note'
        ? 'Credit Note'
        : docKind === 'debit_note'
          ? 'Debit Note'
          : input.type === 'sale'
            ? 'Sale bill'
            : 'Purchase bill';
    batch.set(
      doc(db, `shops/${shopId}/auditLogs/${logId}`),
      buildAuditDoc(uid, shopId, {
        action,
        entityId: invoiceId,
        invoiceNumber: sharedFields.invoiceNumber,
        partyName: sharedFields.partyName,
        taxPeriod,
        oldTotal: isNew ? undefined : previousTotal,
        newTotal: totals.grandTotal,
        summary: `${isNew ? (input.status === 'draft' ? 'Saved draft' : 'Posted') : input.status === 'posted' ? 'Posted / updated' : 'Updated draft'} ${labelKind} ${sharedFields.invoiceNumber}`,
      }),
    );

    if (shouldApplyStock) {
      for (const [itemId, delta] of stockDeltaByItem.entries()) {
        const createdPayload = createdItemPayloads.get(itemId);
        if (createdPayload) {
          const nextStock = Math.max(0, Math.min(10000000, round2(delta)));
          batch.set(doc(db, `shops/${shopId}/items/${itemId}`), {
            ...createdPayload,
            currentStock: nextStock,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          stockCreatedCount++;
          continue;
        }
        const existingItem = currentItems.find((i) => i.id === itemId);
        if (!existingItem) continue;
        const nextStock = Math.max(0, Math.min(10000000, round2(existingItem.currentStock + delta)));
        batch.update(doc(db, `shops/${shopId}/items/${itemId}`), {
          currentStock: nextStock,
          updatedAt: serverTimestamp(),
        });
        stockUpdatedCount++;
      }
    }

    await batch.commit();
    return { id: invoiceId, stockUpdatedCount, stockCreatedCount };
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

/**
 * Retroactively applies stock updates for posted invoices that were saved with stockApplied=false
 * (for example, older scanned or typed bills whose lines were not yet linked to inventory).
 * Strictly obeys existing Firestore rules: only touches open-period posted invoices (updating only
 * stockApplied + updatedAt), creates new items for unlinked purchase/sale rows, and updates only
 * currentStock + updatedAt on existing items.
 */
export async function syncPendingInvoicesStock(
  shopId: string,
  invoices: Invoice[],
  currentItems: InventoryItem[],
  defaultReorderLevel: number,
  lockedPeriods: Set<string>,
): Promise<SyncPendingStockResult> {
  const uid = requireUid();
  const fallbackReorderLevel = Math.max(0, Math.min(1000000, round2(defaultReorderLevel ?? 10)));

  const unappliedPosted = invoices
    .filter((inv) => inv.status === 'posted' && !inv.stockApplied)
    .sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate));

  let skippedLocked = 0;
  const eligible: Invoice[] = [];
  for (const inv of unappliedPosted) {
    if (lockedPeriods.has(inv.taxPeriod)) {
      skippedLocked++;
      continue;
    }
    eligible.push(inv);
  }

  if (eligible.length === 0) {
    return { syncedInvoices: 0, updatedItems: 0, createdItems: 0, skippedLocked };
  }

  const workingItems: InventoryItem[] = currentItems.map((i) => ({ ...i }));
  const existingSkus = new Set(currentItems.map((i) => i.sku.trim().toUpperCase()));
  const createdPayloads = new Map<
    string,
    {
      ownerUid: string;
      shopId: string;
      sku: string;
      name: string;
      hsnCode: string;
      category: string;
      unit: string;
      currentStock: number;
      reorderLevel: number;
      purchasePrice: number;
      salePrice: number;
      gstRate: GstRate;
    }
  >();
  const touchedExistingIds = new Set<string>();
  const syncedInvoiceIds: string[] = [];

  for (const inv of eligible) {
    const isReturn = inv.docKind === 'credit_note' || inv.docKind === 'debit_note';
    const baseSign = inv.type === 'purchase' ? 1 : -1;
    const sign = isReturn ? -baseSign : baseSign;
    let touchedThisInv = false;

    for (const li of inv.lineItems) {
      const cleanName = (li.name || '').trim();
      if (!cleanName || cleanName === 'Item') continue;

      let matched = findMatchingInventoryItem(li, workingItems);
      if (!matched && !isReturn) {
        const newItemId = generateSafeId('itm');
        const sku = buildAutoSku(cleanName, li.hsnCode, existingSkus);
        const gstRate = normalizeGstRate(li.gstRate);
        const unit = (li.unit || 'pcs').trim().slice(0, 20) || 'pcs';
        const price = Math.max(0, Math.min(100000000, round2(li.rate || 0)));
        const payload = {
          ownerUid: uid,
          shopId,
          sku,
          name: cleanName.slice(0, 120),
          hsnCode: (li.hsnCode || '').trim().slice(0, 12),
          category: 'General',
          unit,
          currentStock: 0,
          reorderLevel: fallbackReorderLevel,
          purchasePrice: inv.type === 'purchase' ? price : 0,
          salePrice: inv.type === 'sale' ? price : 0,
          gstRate,
        };
        createdPayloads.set(newItemId, payload);
        const synthetic: InventoryItem = {
          id: newItemId,
          ...payload,
          createdAt: null,
          updatedAt: null,
        };
        workingItems.push(synthetic);
        matched = synthetic;
      }

      if (matched) {
        const nextStock = Math.max(
          0,
          Math.min(10000000, round2(matched.currentStock + sign * (li.qty || 0))),
        );
        matched.currentStock = nextStock;
        if (createdPayloads.has(matched.id)) {
          createdPayloads.get(matched.id)!.currentStock = nextStock;
        } else {
          touchedExistingIds.add(matched.id);
        }
        touchedThisInv = true;
      }
    }

    if (touchedThisInv) {
      syncedInvoiceIds.push(inv.id);
    }
  }

  type WriteOp =
    | { kind: 'create_item'; id: string; data: Record<string, unknown> }
    | { kind: 'update_item'; id: string; currentStock: number }
    | { kind: 'mark_invoice'; id: string };

  const ops: WriteOp[] = [];
  for (const [id, payload] of createdPayloads.entries()) {
    ops.push({ kind: 'create_item', id, data: payload });
  }
  for (const id of touchedExistingIds) {
    const item = workingItems.find((i) => i.id === id);
    if (!item) continue;
    ops.push({ kind: 'update_item', id, currentStock: item.currentStock });
  }
  for (const id of syncedInvoiceIds) {
    ops.push({ kind: 'mark_invoice', id });
  }

  try {
    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      const chunk = ops.slice(i, i + 400);
      for (const op of chunk) {
        if (op.kind === 'create_item') {
          batch.set(doc(db, `shops/${shopId}/items/${op.id}`), {
            ...op.data,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (op.kind === 'update_item') {
          batch.update(doc(db, `shops/${shopId}/items/${op.id}`), {
            currentStock: op.currentStock,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.update(doc(db, `shops/${shopId}/invoices/${op.id}`), {
            stockApplied: true,
            updatedAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
    }
    return {
      syncedInvoices: syncedInvoiceIds.length,
      updatedItems: touchedExistingIds.size,
      createdItems: createdPayloads.size,
      skippedLocked,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `shops/${shopId}/items`);
  }
}

export async function updateInvoiceReconciliation(
  shopId: string,
  invoiceId: string,
  status: 'posted' | 'reconciled',
  reconcileStatus: ReconcileStatus,
  gstrRef: string,
  notes: string,
  meta?: { invoiceNumber: string; partyName: string; taxPeriod: string; grandTotal: number },
): Promise<void> {
  const uid = requireUid();
  const path = `shops/${shopId}/invoices/${invoiceId}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, path), {
      status,
      reconcileStatus,
      gstrRef: gstrRef.trim().slice(0, 60),
      notes: notes.trim().slice(0, 500),
      updatedAt: serverTimestamp(),
    });
    if (status === 'reconciled' && meta) {
      const logId = generateSafeId('log');
      batch.set(
        doc(db, `shops/${shopId}/auditLogs/${logId}`),
        buildAuditDoc(uid, shopId, {
          action: 'invoice_locked',
          entityId: invoiceId,
          invoiceNumber: meta.invoiceNumber,
          partyName: meta.partyName,
          taxPeriod: meta.taxPeriod,
          newTotal: meta.grandTotal,
          summary: `Locked reconciled bill ${meta.invoiceNumber}`,
        }),
      );
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteDraftInvoice(
  shopId: string,
  invoiceId: string,
  meta?: { invoiceNumber: string; partyName: string; taxPeriod: string; grandTotal: number },
): Promise<void> {
  const uid = requireUid();
  const path = `shops/${shopId}/invoices/${invoiceId}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, path));
    if (meta) {
      const logId = generateSafeId('log');
      batch.set(
        doc(db, `shops/${shopId}/auditLogs/${logId}`),
        buildAuditDoc(uid, shopId, {
          action: 'invoice_deleted',
          entityId: invoiceId,
          invoiceNumber: meta.invoiceNumber,
          partyName: meta.partyName,
          taxPeriod: meta.taxPeriod,
          oldTotal: meta.grandTotal,
          summary: `Deleted draft bill ${meta.invoiceNumber}`,
        }),
      );
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteInvoice(
  shopId: string,
  invoice: Invoice,
  currentItems: InventoryItem[],
  payments: PaymentRecord[],
): Promise<void> {
  const uid = requireUid();
  const path = `shops/${shopId}/invoices/${invoice.id}`;
  if (invoice.status === 'reconciled') {
    throw new Error('Locked reconciled invoices cannot be deleted.');
  }
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, path));

    const logId = generateSafeId('log');
    batch.set(
      doc(db, `shops/${shopId}/auditLogs/${logId}`),
      buildAuditDoc(uid, shopId, {
        action: 'invoice_deleted',
        entityId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        partyName: invoice.partyName,
        taxPeriod: invoice.taxPeriod,
        oldTotal: invoice.grandTotal,
        summary: `Deleted ${invoice.type === 'sale' ? 'sale' : 'purchase'} bill ${invoice.invoiceNumber}`,
      }),
    );

    // Delete any Udhaar payment rows referencing this invoice
    const linkedPayments = payments.filter((p) => p.invoiceId === invoice.id);
    for (const pay of linkedPayments) {
      batch.delete(doc(db, `shops/${shopId}/payments/${pay.id}`));
    }

    // Reverse stock adjustment if this posted invoice applied stock
    if (invoice.status === 'posted' && invoice.stockApplied) {
      const isReturn = invoice.docKind === 'credit_note' || invoice.docKind === 'debit_note';
      const baseSign = invoice.type === 'purchase' ? 1 : -1;
      const appliedSign = isReturn ? -baseSign : baseSign;
      const reverseSign = -appliedSign;

      const deltaByItem = new Map<string, number>();
      for (const li of invoice.lineItems) {
        if (!li.itemId) continue;
        deltaByItem.set(li.itemId, (deltaByItem.get(li.itemId) || 0) + reverseSign * li.qty);
      }
      for (const [itemId, delta] of deltaByItem.entries()) {
        const existingItem = currentItems.find((i) => i.id === itemId);
        if (!existingItem) continue;
        const nextStock = Math.max(0, Math.min(10000000, round2(existingItem.currentStock + delta)));
        batch.update(doc(db, `shops/${shopId}/items/${itemId}`), {
          currentStock: nextStock,
          updatedAt: serverTimestamp(),
        });
      }
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteShop(shopId: string): Promise<void> {
  const uid = requireUid();
  const path = `shops/${shopId}`;
  try {
    // Delete owned subcollection docs first (reconciliations are locked from client delete by rules)
    for (const sub of ['payments', 'invoices', 'items'] as const) {
      const q = query(
        collection(db, `shops/${shopId}/${sub}`),
        where('ownerUid', '==', uid),
        where('shopId', '==', shopId),
        limit(500),
      );
      const snap = await getDocs(q);
      if (snap.empty) continue;
      const deletableDocs =
        sub === 'invoices'
          ? snap.docs.filter((d) => d.data().status !== 'reconciled')
          : snap.docs;
      if (deletableDocs.length === 0) continue;
      const chunks: (typeof deletableDocs)[] = [];
      for (let i = 0; i < deletableDocs.length; i += 400) {
        chunks.push(deletableDocs.slice(i, i + 400));
      }
      for (const chunk of chunks) {
        const batch = writeBatch(db);
        for (const d of chunk) batch.delete(d.ref);
        await batch.commit();
      }
    }
    await deleteDoc(doc(db, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// Monthly GST Reconciliation Snapshots
export async function fetchReconciliationPeriod(
  shopId: string,
  period: string,
): Promise<ReconciliationPeriod | null> {
  requireUid();
  const path = `shops/${shopId}/reconciliations/${period}`;
  try {
    const snap = await getDoc(doc(db, path));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<ReconciliationPeriod, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchAllReconciliationPeriods(
  shopId: string,
): Promise<ReconciliationPeriod[]> {
  const uid = requireUid();
  const path = `shops/${shopId}/reconciliations`;
  try {
    const q = query(
      collection(db, path),
      where('ownerUid', '==', uid),
      where('shopId', '==', shopId),
      limit(36),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<ReconciliationPeriod, 'id'>) }))
      .sort((a, b) => b.period.localeCompare(a.period));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveReconciliationPeriod(
  shopId: string,
  period: string,
  data: {
    gstr2bItcClaimed: number;
    gstr1OutputReported: number;
    gstr3bNetPaid?: number;
    caName?: string;
    caFiledDate?: string;
    caArn?: string;
    filingStatus: FilingStatus;
    remarks: string;
    isExisting: boolean;
  },
): Promise<void> {
  const uid = requireUid();
  const path = `shops/${shopId}/reconciliations/${period}`;
  try {
    const ref = doc(db, path);
    const cleanDate =
      data.caFiledDate && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(data.caFiledDate)
        ? data.caFiledDate
        : '';
    const payload = {
      gstr2bItcClaimed: Math.max(0, round2(data.gstr2bItcClaimed || 0)),
      gstr1OutputReported: Math.max(0, round2(data.gstr1OutputReported || 0)),
      gstr3bNetPaid: Math.max(0, round2(data.gstr3bNetPaid || 0)),
      caName: (data.caName || '').trim().slice(0, 100),
      caFiledDate: cleanDate,
      caArn: (data.caArn || '').trim().toUpperCase().slice(0, 60),
      filingStatus: data.filingStatus,
      remarks: data.remarks.trim().slice(0, 500),
      updatedAt: serverTimestamp(),
    };
    const batch = writeBatch(db);
    if (data.isExisting) {
      batch.update(ref, payload);
    } else {
      batch.set(ref, {
        ownerUid: uid,
        shopId,
        period,
        ...payload,
        createdAt: serverTimestamp(),
      });
    }
    if (data.filingStatus === 'filed') {
      const logId = generateSafeId('log');
      batch.set(
        doc(db, `shops/${shopId}/auditLogs/${logId}`),
        buildAuditDoc(uid, shopId, {
          action: 'period_filed',
          entityId: period,
          invoiceNumber: period,
          partyName: payload.caName || 'CA Filing',
          taxPeriod: period,
          newTotal: payload.gstr3bNetPaid,
          summary: `Marked ${period} filed & locked${payload.caArn ? ` (ARN: ${payload.caArn})` : ''}`,
        }),
      );
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// Optional user-triggered sample inventory starter (capped at <= 6 docs)
export async function seedStarterItems(
  shopId: string,
  defaultReorderLevel: number,
): Promise<InventoryItem[]> {
  const uid = requireUid();
  const starter: UpsertItemInput[] = [
    {
      sku: 'HD-RICE-5KG',
      name: 'Basmati Rice 5kg Pack',
      hsnCode: '1006',
      category: 'Grains & Staples',
      unit: 'bag',
      currentStock: 8,
      reorderLevel: Math.max(defaultReorderLevel, 10),
      purchasePrice: 420,
      salePrice: 510,
      gstRate: 5,
    },
    {
      sku: 'HD-OIL-1L',
      name: 'Refined Sunflower Oil 1L',
      hsnCode: '1512',
      category: 'Edible Oils',
      unit: 'ltr',
      currentStock: 26,
      reorderLevel: 12,
      purchasePrice: 132,
      salePrice: 158,
      gstRate: 5,
    },
    {
      sku: 'HD-DET-1KG',
      name: 'Detergent Powder 1kg',
      hsnCode: '3402',
      category: 'Home Care',
      unit: 'pack',
      currentStock: 5,
      reorderLevel: 10,
      purchasePrice: 105,
      salePrice: 138,
      gstRate: 18,
    },
    {
      sku: 'HD-SOAP-4P',
      name: 'Bathing Soap 4-Pack',
      hsnCode: '3401',
      category: 'Personal Care',
      unit: 'pack',
      currentStock: 18,
      reorderLevel: 8,
      purchasePrice: 118,
      salePrice: 149,
      gstRate: 18,
    },
  ];
  const created: InventoryItem[] = [];
  const batch = writeBatch(db);
  for (const input of starter) {
    const itemId = generateSafeId('itm');
    const path = `shops/${shopId}/items/${itemId}`;
    const docData = {
      ownerUid: uid,
      shopId,
      ...input,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    batch.set(doc(db, path), docData);
    created.push({ id: itemId, ...docData, createdAt: null, updatedAt: null });
  }
  try {
    await batch.commit();
    return created;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `shops/${shopId}/items`);
  }
}

// Udhaar Payment Ledger
export async function fetchShopPayments(shopId: string): Promise<PaymentRecord[]> {
  const uid = requireUid();
  const path = `shops/${shopId}/payments`;
  try {
    const q = query(
      collection(db, path),
      where('ownerUid', '==', uid),
      where('shopId', '==', shopId),
      limit(400),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<PaymentRecord, 'id'>) }))
      .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export interface CreatePaymentInput {
  invoiceId: string;
  invoiceNumber: string;
  partyName: string;
  type: PaymentType;
  amount: number;
  method: PaymentMethod;
  paymentDate: string;
  reference: string;
  notes: string;
}

export async function recordPayment(
  shopId: string,
  input: CreatePaymentInput,
): Promise<PaymentRecord> {
  const uid = requireUid();
  const paymentId = generateSafeId('pay');
  const path = `shops/${shopId}/payments/${paymentId}`;
  const cleanPayload = {
    ownerUid: uid,
    shopId,
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber.trim().slice(0, 60),
    partyName: input.partyName.trim().slice(0, 120),
    type: input.type,
    amount: Math.max(0.01, Math.min(1500000000, round2(input.amount))),
    method: input.method,
    paymentDate: input.paymentDate,
    reference: input.reference.trim().slice(0, 60),
    notes: input.notes.trim().slice(0, 240),
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, path), cleanPayload);
    return { id: paymentId, ...cleanPayload, createdAt: null };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deletePayment(shopId: string, paymentId: string): Promise<void> {
  requireUid();
  const path = `shops/${shopId}/payments/${paymentId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export type { InvoiceStatus };
