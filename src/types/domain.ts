import { Timestamp } from 'firebase/firestore';

export type GstScheme = 'regular' | 'composition' | 'unregistered';
export type FilingFrequency = 'monthly' | 'qrmp';
export type InvoiceType = 'purchase' | 'sale';
export type InvoiceDocKind = 'invoice' | 'credit_note' | 'debit_note';
export type InvoiceStatus = 'draft' | 'posted' | 'reconciled';
export type ReconcileStatus = 'pending' | 'matched' | 'mismatch' | 'not_applicable';
export type FilingStatus = 'draft' | 'reviewed' | 'filed';
export type GstRate = 0 | 5 | 12 | 18 | 28;
export type AuditAction =
  | 'invoice_created'
  | 'invoice_updated'
  | 'invoice_deleted'
  | 'invoice_locked'
  | 'period_filed';

export interface Shop {
  id: string;
  ownerUid: string;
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
  mpinHash: string;
  isDefaultMpin: boolean;
  defaultReorderLevel: number;
  upiId?: string;
  filingFrequency?: FilingFrequency;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface InventoryItem {
  id: string;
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
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface InvoiceLineItem {
  itemId?: string;
  name: string;
  hsnCode: string;
  qty: number;
  unit: string;
  rate: number;
  discountPercent?: number;
  gstRate: GstRate;
  taxableAmount: number;
  taxAmount: number;
  lineTotal: number;
}

export interface Invoice {
  id: string;
  ownerUid: string;
  shopId: string;
  type: InvoiceType;
  docKind?: InvoiceDocKind;
  originalInvoiceId?: string;
  originalInvoiceNumber?: string;
  status: InvoiceStatus;
  invoiceNumber: string;
  invoiceDate: string; // YYYY-MM-DD
  taxPeriod: string; // YYYY-MM
  partyName: string;
  partyGstin: string;
  placeOfSupply: string; // 2-digit state code
  isInterState: boolean;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  gstTotal: number;
  roundOff?: number;
  grandTotal: number;
  lineItems: InvoiceLineItem[];
  reconcileStatus: ReconcileStatus;
  gstrRef: string;
  notes: string;
  itcEligible?: boolean; // defaults true for purchases; false = blocked/ineligible u/s 17(5)
  isRcm?: boolean; // Reverse Charge Mechanism (GST paid by recipient)
  attachmentName: string;
  attachmentMime: string;
  attachmentSize: number;
  stockApplied: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ReconciliationPeriod {
  id: string;
  ownerUid: string;
  shopId: string;
  period: string; // YYYY-MM
  gstr2bItcClaimed: number;
  gstr1OutputReported: number;
  gstr3bNetPaid?: number;
  caName?: string;
  caFiledDate?: string; // YYYY-MM-DD or ''
  caArn?: string;
  filingStatus: FilingStatus;
  remarks: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export type PaymentType = 'paid' | 'received';
export type PaymentMethod = 'cash' | 'upi' | 'bank' | 'cheque' | 'card';

export interface PaymentRecord {
  id: string;
  ownerUid: string;
  shopId: string;
  invoiceId: string;
  invoiceNumber: string;
  partyName: string;
  type: PaymentType;
  amount: number;
  method: PaymentMethod;
  paymentDate: string; // YYYY-MM-DD
  reference: string;
  notes: string;
  createdAt?: Timestamp | null;
}

export interface AuditLogEntry {
  id: string;
  ownerUid: string;
  shopId: string;
  action: AuditAction;
  entityId: string;
  invoiceNumber: string;
  partyName: string;
  taxPeriod: string; // YYYY-MM
  oldTotal?: number;
  newTotal?: number;
  summary: string;
  createdAt?: Timestamp | null;
}

export type AppTab = 'dashboard' | 'invoices' | 'ledger' | 'reconcile' | 'stock' | 'profile';

export const INDIAN_STATES: { code: string; name: string }[] = [
  { code: '01', name: 'Jammu & Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra & Nagar Haveli and Daman & Diu' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman & Nicobar Islands' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '38', name: 'Ladakh' },
];

export const ITEM_UNITS = ['pcs', 'kg', 'g', 'ltr', 'ml', 'box', 'pack', 'dozen', 'bag', 'mtr'];
export const GST_RATES: GstRate[] = [0, 5, 12, 18, 28];
export const GSTIN_REGEX = /^(|[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1})$/;
export const VENDOR_ID_REGEX = /^[A-Z0-9_-]{3,32}$/;
export const UPI_ID_REGEX = /^(|[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32})$/;
