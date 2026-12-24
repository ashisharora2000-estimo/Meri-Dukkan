/**
 * Hashes a 4-digit shopkeeper MPIN with the shop ID using Web Crypto SHA-256.
 * Plaintext MPIN values (including default "0000") are never stored in Firestore.
 */
export async function hashMpin(shopId: string, mpin: string): Promise<string> {
  const payload = `${shopId.trim()}::hamari-dukkan::${mpin.trim()}`;
  const data = new TextEncoder().encode(payload);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isValidMpinFormat(mpin: string): boolean {
  return /^[0-9]{4}$/.test(mpin);
}

export function generateSafeId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${ts}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}
