import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);
const ALLOWED_GST_RATES = [0, 5, 12, 18, 28];
const MAX_BASE64_CHARS = 12_000_000; // ~8.5 MB binary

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

function normalizeDocumentMime(rawMime: unknown, rawFileName: unknown): string {
  const mime = typeof rawMime === 'string' ? rawMime.trim().toLowerCase() : '';
  if (mime && MIME_ALIASES[mime]) return MIME_ALIASES[mime];

  const fileName = typeof rawFileName === 'string' ? rawFileName.trim().toLowerCase() : '';
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = fileName.slice(dotIdx);
    if (EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  }

  return '';
}

function formatExtractionError(
  err: unknown,
  fallbackMessage: string,
  kind: 'invoice' | 'shop' | 'gstr2b',
): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();

  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message:
        kind === 'gstr2b'
          ? 'Daily or temporary extraction quota reached across available models. Please try uploading a CSV export instead or retry shortly.'
          : 'Daily or temporary extraction quota reached across available models. Please retry shortly or enter details manually.',
    };
  }
  if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('403')) {
    return {
      status: 502,
      message: 'Please verify your API key in Settings > Secrets to use document auto-read.',
    };
  }
  if (lower.includes('password') || lower.includes('encrypted') || lower.includes('locked')) {
    return {
      status: 400,
      message: 'This PDF appears to be password-protected. Please unlock it or upload a clear photo.',
    };
  }
  if (
    lower.includes('empty, corrupted, or malformed') ||
    lower.includes('corrupted') ||
    lower.includes('malformed') ||
    lower.includes('unable to process input') ||
    lower.includes('no pages')
  ) {
    return {
      status: 400,
      message:
        'This file could not be opened as a valid PDF or image. It may be corrupted, password-protected, or unsupported — try re-exporting it or uploading a clear photo.',
    };
  }
  if (lower.includes('too large') || lower.includes('size') || lower.includes('payload') || lower.includes('413')) {
    return {
      status: 400,
      message: 'This document is too large to process (max 8 MB). Please upload a smaller PDF or compressed photo.',
    };
  }

  return { status: 500, message: fallbackMessage };
}

// Read Firebase web API key from firebase-applet-config.json for ID token verification
let firebaseApiKey = '';
let firebaseProjectId = '';
try {
  const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    firebaseApiKey = String(parsed.apiKey || '');
    firebaseProjectId = String(parsed.projectId || '');
  }
} catch {
  console.warn('Could not read firebase-applet-config.json for token verification.');
}

// Shared Gemini client (server-only)
function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

// Primary + fallback extraction models (gemini-3.5-flash-lite avoids gemini-helium's 20/day free-tier cap)
const EXTRACTION_MODELS: Array<{ model: string; role: 'primary' | 'fallback' }> = [
  { model: 'gemini-3.5-flash-lite', role: 'primary' },
  { model: 'gemini-helium', role: 'fallback' },
];

type CreateInteractionParams = Parameters<GoogleGenAI['interactions']['create']>[0];
type ExtractionInteractionResult = { output_text?: string };

async function createExtractionInteraction(
  ai: GoogleGenAI,
  params: {
    input: CreateInteractionParams['input'];
    system_instruction: string;
    response_format: CreateInteractionParams['response_format'];
    primaryThinkingLevel?: 'minimal' | 'low' | 'medium';
    fallbackThinkingLevel?: 'minimal' | 'low';
  },
): Promise<ExtractionInteractionResult> {
  let lastErr: unknown;
  for (const candidate of EXTRACTION_MODELS) {
    try {
      const request: Record<string, unknown> = {
        model: candidate.model,
        input: params.input,
        system_instruction: params.system_instruction,
        response_format: params.response_format,
        store: false,
      };
      const thinkingLevel =
        candidate.role === 'primary' ? params.primaryThinkingLevel : params.fallbackThinkingLevel;
      if (thinkingLevel) {
        request.generation_config = { thinking_level: thinkingLevel };
      }
      return (await ai.interactions.create(
        request as CreateInteractionParams,
      )) as ExtractionInteractionResult;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable =
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('503') ||
        msg.includes('UNAVAILABLE');
      console.warn(`extraction model ${candidate.model} failed:`, msg.slice(0, 240));
      if (!retryable) throw err;
    }
  }
  throw lastErr;
}

// Simple per-user/IP rate limiter (max 60 extractions per 10 minutes)
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const maxRequests = 60;
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) return false;
  bucket.count += 1;
  return true;
}

async function verifyFirebaseIdToken(
  authHeader: string | undefined,
): Promise<{ uid: string; emailVerified: boolean; isAnonymous: boolean } | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096) return null;
  if (!firebaseApiKey) return null;

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        providerUserInfo?: Array<{ providerId?: string }>;
      }>;
    };
    const user = data.users?.[0];
    if (!user?.localId) return null;
    const isAnonymous =
      !user.email && (!user.providerUserInfo || user.providerUserInfo.length === 0);
    return {
      uid: user.localId,
      emailVerified: Boolean(user.emailVerified),
      isAnonymous,
    };
  } catch {
    return null;
  }
}

function normalizeGstRate(raw: number): number {
  if (!Number.isFinite(raw)) return 18;
  const rounded = Math.round(raw);
  if (ALLOWED_GST_RATES.includes(rounded)) return rounded;
  return ALLOWED_GST_RATES.reduce((prev, curr) =>
    Math.abs(curr - raw) < Math.abs(prev - raw) ? curr : prev,
  );
}

function normalizeUnit(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z]/g, '');
  if (!cleaned) return 'pcs';
  if (['pc', 'pcs', 'piece', 'pieces', 'no', 'nos', 'unit', 'units', 'ea', 'btl', 'bottle', 'jar', 'tab'].includes(cleaned)) return 'pcs';
  if (['kg', 'kgs', 'kilo', 'kilogram'].includes(cleaned)) return 'kg';
  if (['g', 'gm', 'gms', 'gram', 'grams'].includes(cleaned)) return 'g';
  if (['l', 'lt', 'ltr', 'ltrs', 'litre', 'liter'].includes(cleaned)) return 'ltr';
  if (['ml', 'millilitre', 'milliliter'].includes(cleaned)) return 'ml';
  if (['bx', 'box', 'boxes', 'ctn', 'carton'].includes(cleaned)) return 'box';
  if (['pk', 'pkt', 'pack', 'packs', 'strip', 'strips', 's'].includes(cleaned)) return 'pack';
  if (['dz', 'doz', 'dozen'].includes(cleaned)) return 'dozen';
  if (['bg', 'bag', 'bags', 'sack'].includes(cleaned)) return 'bag';
  if (['m', 'mtr', 'mtrs', 'meter', 'metre'].includes(cleaned)) return 'mtr';
  return 'pcs';
}

function sanitizeExtractedInvoice(raw: Record<string, unknown>, invoiceType: 'purchase' | 'sale' = 'purchase') {
  const cleanStr = (v: unknown, max: number) =>
    typeof v === 'string' ? v.trim().slice(0, max) : '';

  const rawDate = cleanStr(raw.invoiceDate, 10);
  const invoiceDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : '';

  const rawGstin = cleanStr(raw.partyGstin, 20)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 15);
  const partyGstin = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(rawGstin)
    ? rawGstin
    : '';

  const rawPos = cleanStr(raw.placeOfSupply, 2).replace(/\D/g, '').slice(0, 2);
  // Only fall back to partyGstin state code on sales; on purchases partyGstin is the supplier's origin state.
  const placeOfSupply =
    rawPos.length === 2
      ? rawPos
      : invoiceType === 'sale' && partyGstin
        ? partyGstin.slice(0, 2)
        : '';

  const rawLines = Array.isArray(raw.lineItems) ? raw.lineItems : [];
  const lineItems = rawLines
    .slice(0, 50)
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const item = entry as Record<string, unknown>;
      const name = cleanStr(item.name, 120);
      if (!name) return null;
      const qtyRaw = Number(item.qty);
      const rateRaw = Number(item.rate);
      const discRaw = Number(item.discountPercent);
      const lineValRaw = Number(item.lineValue);
      const gstRaw = Number(item.gstRate);

      let qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.min(1000000, Math.round(qtyRaw * 100) / 100) : 1;
      let rate = Number.isFinite(rateRaw) && rateRaw >= 0 ? Math.min(100000000, Math.round(rateRaw * 100) / 100) : 0;
      const discountPercent =
        Number.isFinite(discRaw) && discRaw > 0 ? Math.min(100, Math.round(discRaw * 100) / 100) : 0;

      // Self-correct dense table row shifts or a misread digit using printed VALUE.
      if (Number.isFinite(lineValRaw) && lineValRaw > 0 && qty > 0 && rate > 0) {
        const gross = qty * rate;
        const net = gross * (1 - discountPercent / 100);
        const grossDiff = Math.abs(gross - lineValRaw);
        const netDiff = Math.abs(net - lineValRaw);
        if (grossDiff > 0.5 && netDiff > 0.5) {
          const impliedQty = lineValRaw / rate;
          const discountedRate = rate * (1 - discountPercent / 100);
          const impliedNetQty = discountedRate > 0 ? lineValRaw / discountedRate : 0;
          if (impliedQty >= 1 && impliedQty <= 1000000 && Math.abs(impliedQty - Math.round(impliedQty)) <= 0.02) {
            // Common on rotated/dense bills: QTY column shifts by 1 row while RATE and VALUE stay exact.
            qty = Math.round(impliedQty);
          } else if (
            discountPercent > 0 &&
            impliedNetQty >= 1 &&
            impliedNetQty <= 1000000 &&
            Math.abs(impliedNetQty - Math.round(impliedNetQty)) <= 0.02
          ) {
            qty = Math.round(impliedNetQty);
          } else if (grossDiff / lineValRaw <= 0.35) {
            rate = Math.round((lineValRaw / qty) * 100) / 100;
          }
        }
      }

      return {
        name,
        hsnCode: cleanStr(item.hsnCode, 12).replace(/[^0-9A-Za-z]/g, ''),
        qty,
        unit: normalizeUnit(cleanStr(item.unit, 20)),
        rate,
        discountPercent,
        gstRate: normalizeGstRate(gstRaw),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const nonNegOpt = (v: unknown): number | undefined => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : undefined;
  };

  const nonNegIntOpt = (v: unknown): number | undefined => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n > 0 && n <= 200 ? n : undefined;
  };

  return {
    invoiceNumber: cleanStr(raw.invoiceNumber, 60),
    invoiceDate,
    partyName: cleanStr(raw.partyName, 120),
    partyGstin,
    placeOfSupply,
    gstrRef: cleanStr(raw.gstrRef, 60),
    notes: cleanStr(raw.notes, 300),
    printedItemCount: nonNegIntOpt(raw.printedItemCount),
    printedTaxableTotal: nonNegOpt(raw.printedTaxableTotal),
    printedDiscountTotal: nonNegOpt(raw.printedDiscountTotal),
    printedGstTotal: nonNegOpt(raw.printedGstTotal),
    printedGrandTotal: nonNegOpt(raw.printedGrandTotal),
    lineItems,
  };
}

const STATE_CODE_TO_NAME: Record<string, string> = {
  '01': 'Jammu & Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '25': 'Daman & Diu',
  '26': 'Dadra & Nagar Haveli and Daman & Diu',
  '27': 'Maharashtra',
  '28': 'Andhra Pradesh',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
};

function deriveVendorIdCandidate(rawVendorId: string, shopName: string, gstin: string): string {
  const fromRaw = rawVendorId.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
  if (fromRaw.length >= 3 && fromRaw.length <= 32) return fromRaw;

  const letters = shopName
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
  const tail = gstin ? gstin.slice(-4) : '01';
  const candidate = `${letters || 'SHOP'}${tail}`.slice(0, 32);
  if (candidate.length >= 3) return candidate;
  return `SHOP${Math.floor(100 + Math.random() * 900)}`;
}

function sanitizeExtractedShop(raw: Record<string, unknown>) {
  const cleanStr = (v: unknown, max: number) =>
    typeof v === 'string' ? v.trim().slice(0, max) : '';

  const shopName = cleanStr(raw.shopName, 120);
  const ownerName = cleanStr(raw.ownerName, 100);

  const rawGstin = cleanStr(raw.gstin, 20)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 15);
  const gstin = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(rawGstin)
    ? rawGstin
    : '';

  const rawScheme = cleanStr(raw.gstScheme, 20).toLowerCase();
  let gstScheme: 'regular' | 'composition' | 'unregistered' = 'regular';
  if (rawScheme === 'composition') gstScheme = 'composition';
  else if (rawScheme === 'unregistered' || (!gstin && rawScheme !== 'regular')) {
    gstScheme = 'unregistered';
  } else {
    gstScheme = 'regular';
  }

  const phone = cleanStr(raw.phone, 20).replace(/[^0-9+\-\s()]/g, '').trim().slice(0, 20);
  const rawEmail = cleanStr(raw.email, 120);
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : '';
  const address = cleanStr(raw.address, 240);

  const rawStateCode = cleanStr(raw.stateCode, 4).replace(/\D/g, '').slice(0, 2);
  const gstinState = gstin ? gstin.slice(0, 2) : '';
  const candidateCode =
    STATE_CODE_TO_NAME[rawStateCode]
      ? rawStateCode
      : STATE_CODE_TO_NAME[gstinState]
        ? gstinState
        : '27';
  const stateCode = candidateCode;
  const stateName = STATE_CODE_TO_NAME[stateCode] || cleanStr(raw.stateName, 60) || 'Maharashtra';

  const vendorId = deriveVendorIdCandidate(cleanStr(raw.vendorId, 32), shopName, gstin);

  return {
    vendorId,
    shopName,
    ownerName,
    gstScheme,
    gstin,
    phone,
    email,
    address,
    stateCode,
    stateName,
  };
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

const DEFAULT_ALLOWED_ORIGINS = [
  'https://meri-dukkan.netlify.app',
  'https://meridukaan-easy.netlify.app',
];
const ALLOWED_ORIGINS = new Set<string>(
  [
    ...DEFAULT_ALLOWED_ORIGINS,
    ...((process.env.ALLOWED_ORIGINS || '').split(',')),
    ...(!IS_PROD ? ['http://localhost:3000', 'http://localhost:5173'] : []),
  ]
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean),
);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().replace(/\/+$/, '') : '';
  if (rawOrigin && ALLOWED_ORIGINS.has(rawOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', rawOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (req.method === 'OPTIONS') {
    if (rawOrigin && !ALLOWED_ORIGINS.has(rawOrigin)) {
      res.status(403).end();
      return;
    }
    res.status(204).end();
    return;
  }

  next();
});

app.use(express.json({ limit: '15mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, project: firebaseProjectId || 'hamari-dukkan' });
});

app.post('/api/extract-invoice', async (req, res) => {
  try {
    const verified = await verifyFirebaseIdToken(req.headers.authorization);
    if (!verified || (!verified.emailVerified && !verified.isAnonymous)) {
      res.status(401).json({ error: 'Please wait for your shop session to start and try again.' });
      return;
    }

    if (!checkRateLimit(verified.uid)) {
      res.status(429).json({ error: 'Too many invoice scans right now. Please wait a few minutes and try again.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const mimeType = normalizeDocumentMime(body.mimeType, body.fileName);
    const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';
    const invoiceType = body.invoiceType === 'sale' ? 'sale' : 'purchase';

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported file format. Please upload a JPG, PNG, WebP image, or PDF invoice.' });
      return;
    }

    if (!dataBase64 || dataBase64.length > MAX_BASE64_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(dataBase64)) {
      res.status(400).json({ error: 'Invoice file is missing or too large (max 8 MB).' });
      return;
    }

    const cleanBase64 = dataBase64.replace(/\s+/g, '');

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'Invoice auto-read is unavailable right now because the API key is not configured in Settings > Secrets.',
      });
      return;
    }

    const ai = getGeminiClient();
    const blockType = mimeType === 'application/pdf' ? 'document' : 'image';
    const supportsClientRotate = body.supportsClientRotate === true;
    const skipOrientationCheck = body.skipOrientationCheck === true;

    // Fast orientation check (~1s) for images so sideways/rotated bills are rotated upright before OCR.
    if (blockType === 'image' && supportsClientRotate && !skipOrientationCheck) {
      try {
        const orientResp = (await ai.interactions.create({
          model: 'gemini-3.5-flash-lite',
          input: [
            { type: 'image', mime_type: mimeType, data: cleanBase64 },
            {
              type: 'text',
              text: 'Look at the printed text orientation on this document/invoice. How many degrees CLOCKWISE must this image be rotated so the text reads upright normally from left to right? Return ONLY 0, 90, 180, or 270. (0 = already upright, 90 = text reads bottom-to-top / tilted left, 180 = upside down, 270 = text reads top-to-bottom / tilted right).',
            },
          ],
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: { rotateClockwise: { type: 'integer', enum: [0, 90, 180, 270] } },
              required: ['rotateClockwise'],
            },
          },
          store: false,
        } as CreateInteractionParams)) as ExtractionInteractionResult;

        const orientText = orientResp.output_text?.trim();
        if (orientText) {
          const parsedOrient = JSON.parse(orientText) as { rotateClockwise?: unknown };
          const deg = Number(parsedOrient.rotateClockwise);
          if (deg === 90 || deg === 180 || deg === 270) {
            res.json({ rotateClockwise: deg });
            return;
          }
        }
      } catch (orientErr) {
        console.warn('orientation check skipped:', orientErr instanceof Error ? orientErr.message : String(orientErr));
      }
    }

    const basePrompt = `Extract structured Indian GST invoice fields from this ${invoiceType} invoice.
The photo may be rotated (90°, 180°, or 270°) — read it upright carefully before mapping columns.
For a purchase invoice, partyName and partyGstin belong to the supplier/seller issuing the bill.
For a sale invoice, partyName and partyGstin belong to the buyer/customer receiving the bill.
Double-check every single character of partyGstin (15 characters: 2 digits, 5 letters, 4 digits, 1 letter, 1 alphanumeric, Z, 1 alphanumeric).
Return invoiceDate as YYYY-MM-DD if visible (else empty string).
Return placeOfSupply as the 2-digit Indian GST state code if visible (else empty string).
For each line item extract:
- name: product/item description (do not skip any row; verify count matches printed Total Items if shown)
- hsnCode: HSN/SAC code if visible
- qty: BILLED quantity from the QTY column (exclude FREE/bonus quantity column)
- unit: pcs/kg/g/ltr/ml/box/pack/dozen/bag/mtr
- rate: pre-discount, pre-tax unit rate from the RATE/PRICE column (never MRP)
- lineValue: printed VALUE/AMOUNT column on that row before discount (0 if not shown)
- discountPercent: percentage from DIS%/Disc% column on that row (0 if none)
- gstRate: total GST percent (0, 5, 12, 18, or 28; sum CGST% + SGST% if split into two columns, e.g. 2.5 + 2.5 = 5)
Also read the summary/totals box at the bottom of the bill:
- printedItemCount: total number of distinct line items printed (e.g. "Total Item" or highest S.No., 0 if not shown)
- printedTaxableTotal: net taxable subtotal after discount, before GST (e.g. SUB TOTAL)
- printedDiscountTotal: total discount amount printed (0 if none). IMPORTANT: if printedDiscountTotal > 0, carefully check EVERY row's DIS%/Disc% column so the exact discounted row(s) have their discountPercent filled and total row discounts match printedDiscountTotal.
- printedGstTotal: total GST amount (SGST + CGST + IGST)
- printedGrandTotal: final rounded grand total / bill amount payable
If a value is unclear or missing, leave strings empty and use 0 for missing numeric summary fields without inventing fake line items.`;

    const invoiceSchema: CreateInteractionParams['response_format'] = {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          invoiceNumber: { type: 'string' },
          invoiceDate: { type: 'string' },
          partyName: { type: 'string' },
          partyGstin: { type: 'string' },
          placeOfSupply: { type: 'string' },
          gstrRef: { type: 'string' },
          notes: { type: 'string' },
          printedItemCount: { type: 'number' },
          printedTaxableTotal: { type: 'number' },
          printedDiscountTotal: { type: 'number' },
          printedGstTotal: { type: 'number' },
          printedGrandTotal: { type: 'number' },
          lineItems: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                hsnCode: { type: 'string' },
                qty: { type: 'number' },
                unit: { type: 'string' },
                rate: { type: 'number' },
                lineValue: { type: 'number' },
                discountPercent: { type: 'number' },
                gstRate: { type: 'number' },
              },
              required: ['name', 'qty', 'rate', 'lineValue', 'discountPercent', 'gstRate'],
            },
          },
        },
        required: ['invoiceNumber', 'partyName', 'lineItems'],
      },
    };

    const computeSanitizedTotals = (s: ReturnType<typeof sanitizeExtractedInvoice>) => {
      const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
      const slabMap = new Map<number, number>();
      let taxableSum = 0;
      let discountSum = 0;
      for (const li of s.lineItems) {
        const gross = li.qty * li.rate;
        const disc = round2((gross * (li.discountPercent || 0)) / 100);
        const lineTaxable = round2(gross - disc);
        discountSum += disc;
        taxableSum += lineTaxable;
        slabMap.set(li.gstRate, (slabMap.get(li.gstRate) || 0) + lineTaxable);
      }
      const taxable = round2(taxableSum);
      const discount = round2(discountSum);
      let gstFullSum = 0;
      let gstSplitSum = 0;
      for (const [rate, slabTaxable] of slabMap.entries()) {
        gstFullSum += round2((slabTaxable * rate) / 100);
        const half = round2((slabTaxable * (rate / 2)) / 100);
        gstSplitSum += round2(half * 2);
      }
      const gstFull = round2(gstFullSum);
      const gstSplit = round2(gstSplitSum);
      const targetGst = s.printedGstTotal && s.printedGstTotal > 0 ? s.printedGstTotal : 0;
      const targetGrand = s.printedGrandTotal && s.printedGrandTotal > 0 ? s.printedGrandTotal : 0;
      const targetTaxable = s.printedTaxableTotal && s.printedTaxableTotal > 0 ? s.printedTaxableTotal : 0;
      const grandFull = round2(taxable + gstFull);
      const grandSplit = round2(taxable + gstSplit);
      const useSplit =
        targetGst > 0
          ? Math.abs(gstSplit - targetGst) < Math.abs(gstFull - targetGst)
          : targetGrand > 0
            ? Math.abs(grandSplit - targetGrand) < Math.abs(grandFull - targetGrand)
            : true;
      const gst = useSplit ? gstSplit : gstFull;
      const grand = useSplit ? grandSplit : grandFull;
      const diff =
        targetGrand > 0
          ? Math.abs(grand - targetGrand)
          : targetTaxable > 0
            ? Math.abs(taxable - targetTaxable)
            : 0;
      const signedDiff =
        targetGrand > 0
          ? round2(grand - targetGrand)
          : targetTaxable > 0
            ? round2(taxable - targetTaxable)
            : 0;
      const discDiff =
        s.printedDiscountTotal !== undefined
          ? round2(Math.abs(discount - s.printedDiscountTotal))
          : 0;
      const itemCountDiff =
        s.printedItemCount && s.printedItemCount > 0
          ? Math.abs(s.lineItems.length - s.printedItemCount)
          : 0;
      return {
        taxable,
        discount,
        gst,
        grand,
        diff: round2(diff),
        signedDiff,
        discDiff,
        itemCountDiff,
      };
    };

    const isBetterScore = (
      cand: ReturnType<typeof computeSanitizedTotals>,
      curr: ReturnType<typeof computeSanitizedTotals>,
    ) => {
      if (Math.abs(cand.diff - curr.diff) > 0.5) return cand.diff < curr.diff;
      if (cand.itemCountDiff !== curr.itemCountDiff) return cand.itemCountDiff < curr.itemCountDiff;
      if (Math.abs(cand.discDiff - curr.discDiff) > 0.25) return cand.discDiff < curr.discDiff;
      return cand.diff < curr.diff;
    };

    const parseExtractionText = (rawText: string | undefined) => {
      const trimmed = rawText?.trim();
      if (!trimmed) return null;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        throw new Error('INVALID_EXTRACTION_JSON');
      }
      return sanitizeExtractedInvoice(parsed, invoiceType);
    };

    const systemInstruction =
      'You are an accurate Indian GST invoice OCR parser. Mentally rotate sideways photos upright, extract every single line item (never skip a row) including printed VALUE and DIS%, verify qty * rate matches VALUE, verify total row discounts match printedDiscountTotal, exclude FREE qty, and read GSTIN characters carefully.';

    const runExtractionPass = async (extraNote = '', forceModel?: 'gemini-helium') => {
      const inputBlocks: CreateInteractionParams['input'] = [
        {
          type: blockType,
          mime_type: mimeType,
          data: cleanBase64,
        },
        {
          type: 'text',
          text: extraNote ? `${basePrompt}\n\n${extraNote}` : basePrompt,
        },
      ];

      if (forceModel) {
        const direct = (await ai.interactions.create({
          model: forceModel,
          input: inputBlocks,
          system_instruction: systemInstruction,
          generation_config: { thinking_level: 'low' },
          response_format: invoiceSchema,
          store: false,
        } as CreateInteractionParams)) as ExtractionInteractionResult;
        return parseExtractionText(direct.output_text);
      }

      const interaction = await createExtractionInteraction(ai, {
        input: inputBlocks,
        system_instruction: systemInstruction,
        primaryThinkingLevel: 'medium',
        fallbackThinkingLevel: 'low',
        response_format: invoiceSchema,
      });
      return parseExtractionText(interaction.output_text);
    };

    let best: ReturnType<typeof sanitizeExtractedInvoice> | null = null;
    try {
      best = await runExtractionPass();
    } catch (passErr) {
      if (passErr instanceof Error && passErr.message === 'INVALID_EXTRACTION_JSON') {
        res.status(502).json({ error: 'Invoice scan returned unexpected formatting. Please retry or fill manually.' });
        return;
      }
      throw passErr;
    }

    if (!best) {
      res.status(502).json({ error: 'Could not read text from this invoice. Please try a clearer photo or enter details manually.' });
      return;
    }

    const buildRetryNote = (
      s: ReturnType<typeof sanitizeExtractedInvoice>,
      sc: ReturnType<typeof computeSanitizedTotals>,
    ) => {
      const direction = sc.signedDiff < 0 ? 'TOO LOW' : 'TOO HIGH';
      const parts = [
        `Items extracted: ${s.lineItems.length}${s.printedItemCount ? ` (printed Total Items: ${s.printedItemCount})` : ''}`,
        `Taxable: ₹${sc.taxable.toFixed(2)}${s.printedTaxableTotal ? ` vs printed ₹${s.printedTaxableTotal.toFixed(2)}` : ''}`,
        `Discount: ₹${sc.discount.toFixed(2)}${s.printedDiscountTotal !== undefined ? ` vs printed ₹${s.printedDiscountTotal.toFixed(2)}` : ''}`,
        `GST: ₹${sc.gst.toFixed(2)}${s.printedGstTotal ? ` vs printed ₹${s.printedGstTotal.toFixed(2)}` : ''}`,
        `Grand: ₹${sc.grand.toFixed(2)}${s.printedGrandTotal ? ` vs printed ₹${s.printedGrandTotal.toFixed(2)}` : ''}`,
      ];
      return `IMPORTANT VERIFICATION: The previous pass was ₹${sc.diff.toFixed(2)} ${direction} (${parts.join(' | ')}). Carefully re-read the entire invoice table row by row from top to bottom. Make sure no row is skipped, QTY and RATE align with that exact row's VALUE (exclude FREE qty), any non-zero DIS% row matches the printed discount total, and GST% is correct.`;
    };

    // Pass 2: retry primary model with exact diagnostic discrepancy feedback if totals or item count disagree.
    let bestScore = computeSanitizedTotals(best);
    const needsRetry = (sc: ReturnType<typeof computeSanitizedTotals>) =>
      sc.diff > 2 || sc.itemCountDiff > 0 || sc.discDiff > 2;

    if (needsRetry(bestScore) && best.lineItems.length > 0) {
      try {
        const retryResult = await runExtractionPass(buildRetryNote(best, bestScore));
        if (retryResult) {
          const retryScore = computeSanitizedTotals(retryResult);
          if (isBetterScore(retryScore, bestScore)) {
            best = retryResult;
            bestScore = retryScore;
          }
        }
      } catch (retryErr) {
        console.warn('invoice retry pass skipped:', retryErr instanceof Error ? retryErr.message : String(retryErr));
      }
    }

    // Pass 3: escalate ONLY still-mismatching bills to gemini-helium (uses zero quota on clean bills).
    if (needsRetry(bestScore) && best.lineItems.length > 0) {
      try {
        const escalated = await runExtractionPass(buildRetryNote(best, bestScore), 'gemini-helium');
        if (escalated) {
          const escScore = computeSanitizedTotals(escalated);
          if (isBetterScore(escScore, bestScore)) {
            best = escalated;
            bestScore = escScore;
          }
        }
      } catch (escErr) {
        console.warn('invoice escalation pass skipped:', escErr instanceof Error ? escErr.message : String(escErr));
      }
    }

    res.json({ extracted: best });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('extract-invoice error:', msg);
    const mapped = formatExtractionError(
      err,
      'Failed to auto-read invoice. Please try again or enter details manually.',
      'invoice',
    );
    res.status(mapped.status).json({ error: mapped.message });
  }
});

app.post('/api/extract-shop', async (req, res) => {
  try {
    const verified = await verifyFirebaseIdToken(req.headers.authorization);
    if (!verified || (!verified.emailVerified && !verified.isAnonymous)) {
      res.status(401).json({ error: 'Please wait for your shop session to start and try again.' });
      return;
    }

    if (!checkRateLimit(verified.uid)) {
      res.status(429).json({ error: 'Too many document scans right now. Please wait a few minutes and try again.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const mimeType = normalizeDocumentMime(body.mimeType, body.fileName);
    const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported file format. Please upload a JPG, PNG, WebP image, or PDF document.' });
      return;
    }

    if (!dataBase64 || dataBase64.length > MAX_BASE64_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(dataBase64)) {
      res.status(400).json({ error: 'Document file is missing or too large (max 8 MB).' });
      return;
    }

    const cleanBase64 = dataBase64.replace(/\s+/g, '');

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'Document auto-read is unavailable right now because the API key is not configured in Settings > Secrets.',
      });
      return;
    }

    const ai = getGeminiClient();
    const blockType = mimeType === 'application/pdf' ? 'document' : 'image';
    const prompt = `Extract Indian shopkeeper / business registration details from this document (such as GST registration certificate REG-06, shop letterhead, visiting card, or business bill).
Read carefully:
- shopName: Trade Name or Shop / Business Name. If only Legal Name exists, use Legal Name.
- ownerName: Proprietor / Owner / Partner / Legal Name of the person.
- gstin: 15-character Indian GSTIN if visible, else empty string.
- gstScheme: "regular", "composition", or "unregistered" (use "composition" if composition scheme is mentioned; "unregistered" if no GSTIN is visible; else "regular").
- phone: Mobile or contact telephone number if visible, else empty string.
- email: Email address if visible, else empty string.
- address: Principal place of business / full shop address if visible, else empty string.
- stateCode: 2-digit Indian GST state code (e.g. "27" for Maharashtra, "07" for Delhi). Infer from GSTIN prefix or address state if possible.
- stateName: Indian state name matching stateCode.
- vendorId: Short uppercase alphanumeric login ID (4–12 chars, A-Z/0-9 only) suggested from shopName (e.g. SHARMA01).
Only extract values clearly supported by the document. Leave missing strings empty — do not invent phone numbers, emails, GSTINs, or addresses.`;

    const interaction = await createExtractionInteraction(ai, {
      input: [
        {
          type: blockType,
          mime_type: mimeType,
          data: cleanBase64,
        },
        {
          type: 'text',
          text: prompt,
        },
      ],
      system_instruction:
        'You are an accurate Indian GST business registration OCR parser. Extract only values visible in the document and never fabricate missing personal data.',
      fallbackThinkingLevel: 'minimal',
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            vendorId: { type: 'string' },
            shopName: { type: 'string' },
            ownerName: { type: 'string' },
            gstScheme: { type: 'string', enum: ['regular', 'composition', 'unregistered'] },
            gstin: { type: 'string' },
            phone: { type: 'string' },
            email: { type: 'string' },
            address: { type: 'string' },
            stateCode: { type: 'string' },
            stateName: { type: 'string' },
          },
          required: ['shopName', 'ownerName', 'gstScheme', 'gstin', 'phone', 'email', 'address', 'stateCode', 'stateName'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({ error: 'Could not read text from this document. Please upload a clearer PDF or photo.' });
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      res.status(502).json({ error: 'Document scan returned unexpected formatting. Please retry with a clearer file.' });
      return;
    }

    const sanitized = sanitizeExtractedShop(parsed);
    res.json({ extracted: sanitized });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('extract-shop error:', msg);
    const mapped = formatExtractionError(
      err,
      'Failed to read shop document. Please upload a clearer PDF or photo.',
      'shop',
    );
    res.status(mapped.status).json({ error: mapped.message });
  }
});

app.post('/api/extract-gstr2b', async (req, res) => {
  try {
    const verified = await verifyFirebaseIdToken(req.headers.authorization);
    if (!verified || (!verified.emailVerified && !verified.isAnonymous)) {
      res.status(401).json({ error: 'Please wait for your shop session to start and try again.' });
      return;
    }

    if (!checkRateLimit(verified.uid)) {
      res.status(429).json({ error: 'Too many document scans right now. Please wait a few minutes and try again.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const mimeType = normalizeDocumentMime(body.mimeType, body.fileName);
    const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported file format. Please upload a GSTR-2B PDF, JPG, PNG, or WebP.' });
      return;
    }

    if (!dataBase64 || dataBase64.length > MAX_BASE64_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(dataBase64)) {
      res.status(400).json({ error: 'GSTR-2B file is missing or too large (max 8 MB).' });
      return;
    }

    const cleanBase64 = dataBase64.replace(/\s+/g, '');

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GSTR-2B PDF auto-read is unavailable because the API key is not configured in Settings > Secrets. You can upload a GSTR-2B CSV instead.',
      });
      return;
    }

    const ai = getGeminiClient();
    const blockType = mimeType === 'application/pdf' ? 'document' : 'image';
    const prompt = `Extract all supplier B2B purchase invoice rows from this Indian GST GSTR-2B statement (PDF or photo).
For each row return:
- supplierGstin: 15-character supplier GSTIN if shown (else empty string)
- supplierName: Trade/Legal name of supplier if shown (else empty string)
- invoiceNumber: Exact invoice/bill number
- invoiceDate: Date string if shown (YYYY-MM-DD preferred, else as shown)
- taxableValue: Taxable amount number (0 if unclear)
- totalGst: Total GST amount (IGST + CGST + SGST + Cess combined) as a number
Only include real invoice rows present in the document. Do not invent or fabricate rows.`;

    const interaction = await createExtractionInteraction(ai, {
      input: [
        { type: blockType, mime_type: mimeType, data: cleanBase64 },
        { type: 'text', text: prompt },
      ],
      system_instruction:
        'You are an accurate Indian GSTR-2B document parser. Extract only visible invoice rows.',
      fallbackThinkingLevel: 'low',
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            entries: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  supplierGstin: { type: 'string' },
                  supplierName: { type: 'string' },
                  invoiceNumber: { type: 'string' },
                  invoiceDate: { type: 'string' },
                  taxableValue: { type: 'number' },
                  totalGst: { type: 'number' },
                },
                required: ['invoiceNumber', 'totalGst'],
              },
            },
          },
          required: ['entries'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({ error: 'Could not read rows from this GSTR-2B file. Try uploading CSV or a clearer PDF.' });
      return;
    }

    let parsed: { entries?: unknown };
    try {
      parsed = JSON.parse(rawText) as { entries?: unknown };
    } catch {
      res.status(502).json({ error: 'GSTR-2B scan returned unexpected formatting. Please retry or upload CSV.' });
      return;
    }

    const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
    const entries = rawEntries
      .slice(0, 300)
      .map((row) => {
        if (!row || typeof row !== 'object') return null;
        const r = row as Record<string, unknown>;
        const invoiceNumber = typeof r.invoiceNumber === 'string' ? r.invoiceNumber.trim().slice(0, 60) : '';
        if (!invoiceNumber) return null;
        const rawGstin =
          typeof r.supplierGstin === 'string'
            ? r.supplierGstin.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15)
            : '';
        const taxableRaw = Number(r.taxableValue);
        const gstRaw = Number(r.totalGst);
        return {
          supplierGstin: rawGstin,
          supplierName: typeof r.supplierName === 'string' ? r.supplierName.trim().slice(0, 120) : '',
          invoiceNumber,
          invoiceDate: typeof r.invoiceDate === 'string' ? r.invoiceDate.trim().slice(0, 20) : '',
          taxableValue: Number.isFinite(taxableRaw) && taxableRaw >= 0 ? Math.round(taxableRaw * 100) / 100 : 0,
          totalGst: Number.isFinite(gstRaw) && gstRaw >= 0 ? Math.round(gstRaw * 100) / 100 : 0,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    res.json({ entries });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('extract-gstr2b error:', msg);
    const mapped = formatExtractionError(
      err,
      'Failed to read GSTR-2B document. Try a clearer PDF or CSV export.',
      'gstr2b',
    );
    res.status(mapped.status).json({ error: mapped.message });
  }
});

app.post('/api/extract-opening-stock', async (req, res) => {
  try {
    const verified = await verifyFirebaseIdToken(req.headers.authorization);
    if (!verified || (!verified.emailVerified && !verified.isAnonymous)) {
      res.status(401).json({ error: 'Please wait for your shop session to start and try again.' });
      return;
    }

    if (!checkRateLimit(verified.uid)) {
      res.status(429).json({ error: 'Too many document scans right now. Please wait a few minutes and try again.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const mimeType = normalizeDocumentMime(body.mimeType, body.fileName);
    const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported file format. Upload a CSV, PDF, JPG, PNG, or WebP stock report.' });
      return;
    }

    if (!dataBase64 || dataBase64.length > MAX_BASE64_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(dataBase64)) {
      res.status(400).json({ error: 'Stock report file is missing or too large (max 8 MB).' });
      return;
    }

    const cleanBase64 = dataBase64.replace(/\s+/g, '');

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'PDF/photo auto-read is unavailable right now. Please upload a CSV file instead.',
      });
      return;
    }

    const ai = getGeminiClient();
    const blockType = mimeType === 'application/pdf' ? 'document' : 'image';
    const prompt = `Extract all inventory / opening balance stock items from this Indian shop stock summary report (Tally, Marg, Busy, Vyapar, Excel print, PDF, or photo).
Skip summary/total rows (Total, Grand Total, Sub Total, Group totals).
For each real product row return:
- name: exact product/item name
- sku: SKU / item code if shown (else empty string)
- hsnCode: HSN/SAC code if shown (else empty string)
- category: item group/category if shown (else "General")
- unit: unit (pcs, kg, g, ltr, ml, box, pack, dozen, bag, mtr — default "pcs")
- openingQty: opening balance / closing balance / quantity number (0 or positive)
- reorderLevel: minimum/reorder level if shown (0 if not shown)
- purchasePrice: unit cost / purchase rate if shown (0 if not shown)
- salePrice: unit selling price / MRP if shown (0 if not shown)
- gstRate: GST percent (0, 5, 12, 18, or 28; default 0 if not shown)
Only return real visible product rows.`;

    const interaction = await createExtractionInteraction(ai, {
      input: [
        { type: blockType, mime_type: mimeType, data: cleanBase64 },
        { type: 'text', text: prompt },
      ],
      system_instruction:
        'You are an accurate Indian inventory & opening balance stock report parser. Extract only real product rows without inventing data.',
      fallbackThinkingLevel: 'low',
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  sku: { type: 'string' },
                  hsnCode: { type: 'string' },
                  category: { type: 'string' },
                  unit: { type: 'string' },
                  openingQty: { type: 'number' },
                  reorderLevel: { type: 'number' },
                  purchasePrice: { type: 'number' },
                  salePrice: { type: 'number' },
                  gstRate: { type: 'number' },
                },
                required: ['name', 'openingQty'],
              },
            },
          },
          required: ['items'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({ error: 'Could not read rows from this stock report. Try uploading CSV or a clearer photo.' });
      return;
    }

    let parsed: { items?: unknown };
    try {
      parsed = JSON.parse(rawText) as { items?: unknown };
    } catch {
      res.status(502).json({ error: 'Stock report scan returned unexpected formatting. Please retry or upload CSV.' });
      return;
    }

    const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
    const allowedGst = [0, 5, 12, 18, 28];
    const normGst = (v: unknown) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return allowedGst.reduce((prev, curr) => (Math.abs(curr - n) < Math.abs(prev - n) ? curr : prev));
    };
    const posNum = (v: unknown, max: number) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.min(max, round2(n)) : 0;
    };

    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    const items = rawItems
      .slice(0, 250)
      .map((row) => {
        if (!row || typeof row !== 'object') return null;
        const r = row as Record<string, unknown>;
        const name = typeof r.name === 'string' ? r.name.trim().slice(0, 120) : '';
        if (!name || /^(grand\s+)?total$/i.test(name)) return null;
        return {
          name,
          sku: typeof r.sku === 'string' ? r.sku.trim().toUpperCase().slice(0, 40) : '',
          hsnCode: typeof r.hsnCode === 'string' ? r.hsnCode.trim().slice(0, 12) : '',
          category: typeof r.category === 'string' && r.category.trim() ? r.category.trim().slice(0, 60) : 'General',
          unit: typeof r.unit === 'string' && r.unit.trim() ? r.unit.trim().toLowerCase().slice(0, 20) : 'pcs',
          openingQty: posNum(r.openingQty, 10000000),
          reorderLevel: posNum(r.reorderLevel, 1000000),
          purchasePrice: posNum(r.purchasePrice, 100000000),
          salePrice: posNum(r.salePrice, 100000000),
          gstRate: normGst(r.gstRate),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    res.json({ items });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('extract-opening-stock error:', msg);
    const mapped = formatExtractionError(
      err,
      'Failed to read opening stock report. Try a clearer PDF/photo or CSV export.',
      'invoice',
    );
    res.status(mapped.status).json({ error: mapped.message });
  }
});

async function startServer() {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Hamari Dukkan server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
