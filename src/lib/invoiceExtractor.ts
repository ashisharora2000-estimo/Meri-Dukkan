import { auth } from './firebase';
import { GstRate, InvoiceType } from '../types/domain';
import { MAX_DOCUMENT_BYTES, resolveDocumentMimeType } from './fileMime';
import { apiUrl } from './api';

export interface ExtractedInvoiceData {
  invoiceNumber: string;
  invoiceDate: string;
  partyName: string;
  partyGstin: string;
  placeOfSupply: string;
  gstrRef: string;
  notes: string;
  printedItemCount?: number;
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

async function rotateDataUrl(dataUrl: string, degrees: 90 | 180 | 270): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const swap = degrees === 90 || degrees === 270;
        const origW = swap ? img.naturalHeight : img.naturalWidth;
        const origH = swap ? img.naturalWidth : img.naturalHeight;
        const maxSide = 2200;
        const scale = Math.min(1, maxSide / Math.max(origW, origH, 1));
        const canvasW = Math.max(1, Math.round(origW * scale));
        const canvasH = Math.max(1, Math.round(origH * scale));
        const drawW = Math.round(img.naturalWidth * scale);
        const drawH = Math.round(img.naturalHeight * scale);

        const canvas = document.createElement('canvas');
        canvas.width = canvasW;
        canvas.height = canvasH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.translate(canvasW / 2, canvasH / 2);
        ctx.rotate((degrees * Math.PI) / 180);
        ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
        resolve(canvas.toDataURL('image/jpeg', 0.92));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function callExtractInvoiceApi(params: {
  idToken: string;
  mimeType: string;
  fileName: string;
  dataBase64: string;
  invoiceType: InvoiceType;
  skipOrientationCheck?: boolean;
}): Promise<{ extracted?: ExtractedInvoiceData; rotateClockwise?: 0 | 90 | 180 | 270 }> {
  const resp = await fetch(apiUrl('/api/extract-invoice'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({
      mimeType: params.mimeType,
      fileName: params.fileName,
      dataBase64: params.dataBase64,
      invoiceType: params.invoiceType,
      supportsClientRotate: true,
      skipOrientationCheck: Boolean(params.skipOrientationCheck),
    }),
  });

  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (resp.status === 404 || resp.status === 405 || resp.ok) {
      throw new Error(
        'Bill auto-read is unavailable on this host because the scanning server is not running here. Please use the full hosted app URL or fill details manually.',
      );
    }
    if (resp.status === 502 || resp.status === 504) {
      throw new Error(
        'Bill auto-read timed out or the server is temporarily unavailable. Please retry or fill manually.',
      );
    }
    throw new Error('Could not auto-read this invoice. Please fill manually.');
  }

  const json = (await resp.json().catch(() => ({}))) as {
    extracted?: ExtractedInvoiceData;
    rotateClockwise?: 0 | 90 | 180 | 270;
    error?: string;
  };

  if (!resp.ok) {
    throw new Error(json.error || 'Could not auto-read this invoice. Please fill manually.');
  }
  return json;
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

  let dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });

  const base64Part = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const idToken = await user.getIdToken();

  let json = await callExtractInvoiceApi({
    idToken,
    mimeType,
    fileName: file.name,
    dataBase64: base64Part,
    invoiceType,
  });

  // If the server detected a sideways/upside-down photo, rotate it upright and re-scan once.
  if (
    !json.extracted &&
    (json.rotateClockwise === 90 || json.rotateClockwise === 180 || json.rotateClockwise === 270) &&
    mimeType.startsWith('image/')
  ) {
    const rotated = await rotateDataUrl(dataUrl, json.rotateClockwise);
    const rotatedBase64 = rotated.includes(',') ? rotated.split(',')[1] : rotated;
    dataUrl = rotated;
    json = await callExtractInvoiceApi({
      idToken,
      mimeType: 'image/jpeg',
      fileName: file.name,
      dataBase64: rotatedBase64,
      invoiceType,
      skipOrientationCheck: true,
    });
  }

  if (!json.extracted) {
    throw new Error('Could not auto-read this invoice. Please fill manually.');
  }

  return { extracted: json.extracted, dataUrl };
}
