// OCR bridge. The receipt text parser lives in receiptParser.ts (pure,
// unit-tested in tests/ocr-parser.test.mjs).
//
// Native side: ReceiptRoamOCR.swift runs Apple Vision text recognition
// on-device (no server, no data leaves the phone) and returns the lines of
// text it found. On web there is no OCR — the user types the fields by hand
// (the save-the-photo fallback covers every failure: a receipt is never lost
// to a bad scan).
//
// v9 freeze fix (Clare, Dec 30, 2026): the document scanner clipped her
// Amazon receipt perfectly, then the app sat on "Opening camera…" forever.
// Every native call now has a hard JS timeout, so a hung scanner/OCR
// promise can never trap the UI: the caller always gets control back,
// shows a plain message, and re-enables the button in `finally`.

import { Capacitor, registerPlugin } from '@capacitor/core';

export { parseReceipt } from './receiptParser';
export type { ParsedReceipt } from './receiptParser';

interface OcrPlugin {
  recognize(options: { base64: string; singlePass?: boolean }): Promise<{ lines: string[] }>;
  scanDocument(): Promise<{ base64: string }>;
  addListener(event: 'scanStage', cb: (e: { stage: string }) => void): Promise<{ remove: () => void }>;
}

const Ocr = registerPlugin<OcrPlugin>('ReceiptRoamOCR');

// Scanner: Clare is interacting with it (framing/cropping), so allow
// plenty of time — but not forever.
export const SCAN_TIMEOUT_MS = 180_000;
// After she taps Next in the scanner, the result must arrive fast:
// 15s post-return watchdog, then reset + plain message (v10).
export const SCAN_RETURN_WATCHDOG_MS = 15_000;
// OCR after the scanner: ONE pass (image already straightened) — 20s cap.
// Upload/plain-camera photos may need the rotation loop — 40s cap
// (native side also times out each pass individually).
export const OCR_SINGLE_PASS_TIMEOUT_MS = 20_000;
export const OCR_ROTATION_TIMEOUT_MS = 40_000;

export class TimeoutError extends Error {
  constructor(label: string) {
    super(`${label} timed out`);
    this.name = 'TimeoutError';
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new TimeoutError(label)), ms);
    promise.then(
      (v) => { window.clearTimeout(timer); resolve(v); },
      (e) => { window.clearTimeout(timer); reject(e); },
    );
  });
}

/**
 * Recognize receipt text. `singlePass` = image came from the document
 * scanner (already cropped/straightened): OCR runs once, no 4-rotation
 * loop. Upload/plain-camera images keep the rotation loop for sideways
 * receipts. Throws TimeoutError if native OCR hangs.
 */
export async function recognizeReceipt(
  base64: string,
  options: { singlePass?: boolean } = {},
): Promise<string[]> {
  if (!Capacitor.isNativePlatform()) return [];
  const singlePass = options.singlePass === true;
  const { lines } = await withTimeout(
    Ocr.recognize({ base64, singlePass }),
    singlePass ? OCR_SINGLE_PASS_TIMEOUT_MS : OCR_ROTATION_TIMEOUT_MS,
    'Reading the receipt',
  );
  return lines ?? [];
}

// Proper document scanner (Clare, Dec 30, 2026): frames/crops just the
// receipt and straightens it, like a scanner — not a plain photo.
// Android uses ML Kit Document Scanner; returns cropped JPEG base64,
// 'cancelled' if she backs out, 'timeout' if the scanner never returns,
// null when unavailable (caller falls back to the plain camera).
// iOS keeps the camera for now.
export async function scanDocumentPhoto(
  onReturned?: () => void,
): Promise<string | 'cancelled' | 'timeout' | 'error' | null> {
  if (Capacitor.getPlatform() !== 'android') return null;
  let watchdog: number | undefined;
  let listener: { remove: () => void } | undefined;
  try {
    const scan = Ocr.scanDocument();
    // Native fires scanStage=returned the moment the scanner activity
    // returns: label switches to "Reading receipt…" and a 15s watchdog
    // guarantees we never sit stuck after Next (v10 freeze fix).
    const guarded = new Promise<{ base64: string }>((resolve, reject) => {
      scan.then(resolve, reject);
      Ocr.addListener('scanStage', (e) => {
        console.log('ReceiptRoam scan stage:', e.stage);
        if (e.stage === 'returned') {
          onReturned?.();
          watchdog = window.setTimeout(
            () => reject(new TimeoutError('Scanner result')),
            SCAN_RETURN_WATCHDOG_MS,
          );
        }
      }).then((l) => { listener = l; }).catch(() => undefined);
    });
    const { base64 } = await withTimeout(guarded, SCAN_TIMEOUT_MS, 'Scanner');
    console.log('ReceiptRoam scan image received, chars:', base64?.length ?? 0);
    return base64 || 'error';
  } catch (e) {
    console.error('ReceiptRoam scanner failed:', e);
    if (e instanceof TimeoutError) return 'timeout';
    const msg = e instanceof Error ? e.message
      : typeof (e as { message?: unknown })?.message === 'string'
        ? (e as { message: string }).message : '';
    if (/cancel/i.test(msg)) return 'cancelled';
    return /unavailable/i.test(msg) ? null : 'error';
  } finally {
    if (watchdog) window.clearTimeout(watchdog);
    listener?.remove();
  }
}
