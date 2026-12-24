export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024; // 8 MB

const MIME_ALIASES: Record<string, string> = {
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/png': 'image/png',
  'image/webp': 'image/webp',
  'application/pdf': 'application/pdf',
  'application/x-pdf': 'application/pdf',
  'application/acrobat': 'application/pdf',
};

const EXT_TO_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/**
 * Resolves a canonical MIME type from either `file.type` (with alias and case
 * normalization) or the filename extension when browsers/OSes report an empty
 * or generic MIME type (e.g. `application/octet-stream` for WhatsApp/Android PDFs).
 */
export function resolveDocumentMimeType(file: Pick<File, 'type' | 'name'>): string | null {
  const rawMime = (file.type || '').trim().toLowerCase();
  if (rawMime && MIME_ALIASES[rawMime]) {
    return MIME_ALIASES[rawMime];
  }

  const name = (file.name || '').trim().toLowerCase();
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = name.slice(dotIdx);
    if (EXT_TO_MIME[ext]) {
      return EXT_TO_MIME[ext];
    }
  }

  return null;
}
