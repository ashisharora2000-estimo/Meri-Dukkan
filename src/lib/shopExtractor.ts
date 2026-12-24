import { auth } from './firebase';
import { GstScheme } from '../types/domain';
import { MAX_DOCUMENT_BYTES, resolveDocumentMimeType } from './fileMime';
import { apiUrl } from './api';

export interface ExtractedShopData {
  vendorId: string;
  shopName: string;
  ownerName: string;
  gstScheme: GstScheme;
  gstin: string;
  phone: string;
  email: string;
  address: string;
  stateCode: string;
  stateName: string;
}

export async function extractShopFromFile(
  file: File,
): Promise<{ extracted: ExtractedShopData; dataUrl: string; mimeType: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in first to read your shop document.');
  }

  const mimeType = resolveDocumentMimeType(file);
  if (!mimeType) {
    throw new Error('Please upload a JPG, PNG, WebP image or PDF document.');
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

  const resp = await fetch(apiUrl('/api/extract-shop'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      mimeType,
      fileName: file.name,
      dataBase64: base64Part,
    }),
  });

  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (resp.status === 404 || resp.status === 405 || resp.ok) {
      throw new Error(
        'Document auto-read is unavailable on this host because the scanning server is not running here. Please use the full hosted app URL or enter shop details manually.',
      );
    }
    if (resp.status === 502 || resp.status === 504) {
      throw new Error(
        'Document auto-read timed out or the server is temporarily unavailable. Please retry or enter details manually.',
      );
    }
    throw new Error('Could not read shop details from this document. Please upload a clearer PDF or photo.');
  }

  const json = (await resp.json().catch(() => ({}))) as {
    extracted?: ExtractedShopData;
    error?: string;
  };

  if (!resp.ok || !json.extracted) {
    throw new Error(json.error || 'Could not read shop details from this document. Please upload a clearer PDF or photo.');
  }

  return { extracted: json.extracted, dataUrl, mimeType };
}
