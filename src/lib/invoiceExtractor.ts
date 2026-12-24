import { auth } from './firebase';
import { GstRate, InvoiceType } from '../types/domain';
import { MAX_DOCUMENT_BYTES, resolveDocumentMimeType } from './fileMime';

export interface ExtractedInvoiceData {
  invoiceNumber: string;
  invoiceDate: string;
  partyName: string;
  partyGstin: string;
  placeOfSupply: string;
  gstrRef: string;
  notes: string;
  printedTaxableTotal?: number;
  printedDiscountTotal?: number;
  printedGstTotal?: number;
  printedGrandTotal?: number;
  lineItems: {
    name: string;
    hsnCode: string;
    qty: number;
    unit: string;
    rate: number;
    discountPercent?: number;
    gstRate: GstRate;
  }[];
}

export async function extractInvoiceFromFile(
  file: File,
  invoiceType: InvoiceType,
): Promise<{ extracted: ExtractedInvoiceData; dataUrl: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in first to auto-read invoices.');
  }

  const mimeType = resolveDocumentMimeType(file);
  if (!mimeType) {
    throw new Error('Please upload a JPG, PNG, WebP photo or PDF invoice.');
  }
  if (file.size === 0) {
    throw new Error('This file appears to be empty. Please choose a valid PDF or photo.');
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    throw new Error('Please choose a file smaller than 8 MB.');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });

  const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const idToken = await user.getIdToken();

  const resp = await fetch('/api/extract-invoice', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      mimeType,
      fileName: file.name,
      dataBase64: base64Part,
      invoiceType,
    }),
  });

  const json = (await resp.json().catch(() => ({}))) as {
    extracted?: ExtractedInvoiceData;
    error?: string;
  };

  if (!resp.ok || !json.extracted) {
    throw new Error(json.error || 'Could not auto-read this invoice. Please fill manually.');
  }

  return { extracted: json.extracted, dataUrl };
}
