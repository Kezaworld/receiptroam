// OCR bridge. The receipt text parser lives in receiptParser.ts (pure,
// unit-tested in tests/ocr-parser.test.mjs).
//
// Native side: ReceiptRoamOCR.swift runs Apple Vision text recognition
// on-device (no server, no data leaves the phone) and returns the lines of
// text it found. On web there is no OCR — the user types the fields by hand
// (the save-the-photo fallback covers every failure: a receipt is never lost
// to a bad scan).

import { Capacitor, registerPlugin } from '@capacitor/core';

export { parseReceipt } from './receiptParser';
export type { ParsedReceipt } from './receiptParser';

interface OcrPlugin {
  recognize(options: { base64: string }): Promise<{ lines: string[] }>;
  scanDocument(): Promise<{ base64: string }>;
}

const Ocr = registerPlugin<OcrPlugin>('ReceiptRoamOCR');

export async function recognizeReceipt(base64: string): Promise<string[]> {
  if (!Capacitor.isNativePlatform()) return [];
  const { lines } = await Ocr.recognize({ base64 });
  return lines ?? [];
}

// Proper document scanner (Clare, Dec 30, 2026): frames/crops just the
// receipt and straightens it, like a scanner — not a plain photo.
// Android uses ML Kit Document Scanner; returns cropped JPEG base64,
// 'cancelled' if she backs out, null when unavailable (caller falls
// back to the plain camera). iOS keeps the camera for now.
export async function scanDocumentPhoto(): Promise<string | 'cancelled' | null> {
  if (Capacitor.getPlatform() !== 'android') return null;
  try {
    const { base64 } = await Ocr.scanDocument();
    return base64 || null;
  } catch (e) {
    const msg = e instanceof Error ? e.message
      : typeof (e as { message?: unknown })?.message === 'string'
        ? (e as { message: string }).message : '';
    return /cancel/i.test(msg) ? 'cancelled' : null;
  }
}
