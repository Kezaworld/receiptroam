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
}

const Ocr = registerPlugin<OcrPlugin>('ReceiptRoamOCR');

export async function recognizeReceipt(base64: string): Promise<string[]> {
  if (!Capacitor.isNativePlatform()) return [];
  const { lines } = await Ocr.recognize({ base64 });
  return lines ?? [];
}
