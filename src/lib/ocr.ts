// OCR bridge + receipt text parser.
//
// Native side: ReceiptRoamOCR.swift runs Apple Vision text recognition
// on-device (no server, no data leaves the phone) and returns the lines of
// text it found. On web there is no OCR — the user types the fields by hand
// (the save-the-photo fallback covers every failure: a receipt is never lost
// to a bad scan).

import { Capacitor, registerPlugin } from '@capacitor/core';

interface OcrPlugin {
  recognize(options: { base64: string }): Promise<{ lines: string[] }>;
}

const Ocr = registerPlugin<OcrPlugin>('ReceiptRoamOCR');

export async function recognizeReceipt(base64: string): Promise<string[]> {
  if (!Capacitor.isNativePlatform()) return [];
  const { lines } = await Ocr.recognize({ base64 });
  return lines ?? [];
}

export interface ParsedReceipt {
  merchant: string;
  receiptNumber: string;
  date: string;      // YYYY-MM-DD or ''
  time: string;      // HH:MM or ''
  amount: number | null;
  currency: string;  // USD default
  tax: number | null;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  $: 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₹': 'INR',
};

function parseMoney(s: string): number | null {
  const m = s.replace(/,/g, '').match(/-?\d+(?:\.\d{1,2})?/);
  if (!m) return null;
  const n = parseFloat(m[0]);
  return Number.isFinite(n) ? n : null;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function findDate(text: string): string {
  // YYYY-MM-DD / YYYY/MM/DD
  let m = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  // MM/DD/YYYY or MM-DD-YYYY (US first; if first part > 12, treat as DD/MM)
  m = text.match(/\b(\d{1,2})[-/](\d{1,2})[-/](20\d{2})\b/);
  if (m) {
    let a = +m[1], b = +m[2];
    if (a > 12 && b <= 12) [a, b] = [b, a];
    return `${m[3]}-${pad(a)}-${pad(b)}`;
  }
  // DD Mon YYYY / Mon DD, YYYY
  const months: Record<string, number> = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  };
  m = text.match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(20\d{2})\b/i);
  if (m) return `${m[3]}-${pad(months[m[2].slice(0, 3).toLowerCase()])}-${pad(+m[1])}`;
  m = text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),?\s+(20\d{2})\b/i);
  if (m) return `${m[3]}-${pad(months[m[1].slice(0, 3).toLowerCase()])}-${pad(+m[2])}`;
  return '';
}

function findTime(text: string): string {
  const m = text.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?\b/);
  if (!m) return '';
  let h = +m[1];
  const ap = (m[3] || '').toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return `${pad(h)}:${m[2]}`;
}

function findReceiptNumber(lines: string[]): string {
  const patterns = [
    /(?:receipt|invoice|order|transaction|ref(?:erence)?|check|bill)\s*(?:no\.?|number|#|id)?\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9\-]{3,})/i,
    /(?:no\.?|#)\s*([A-Za-z0-9][A-Za-z0-9\-]{4,})/i,
  ];
  for (const line of lines) {
    for (const p of patterns) {
      const m = line.match(p);
      if (m && /\d/.test(m[1])) return m[1].trim();
    }
  }
  return '';
}

function findAmount(lines: string[]): number | null {
  // Prefer a line that says TOTAL (but not subtotal).
  for (const line of lines) {
    if (/\btotal\b/i.test(line) && !/sub/i.test(line)) {
      const n = parseMoney(line.replace(/.*total/i, ''));
      if (n !== null && n > 0) return n;
    }
  }
  for (const line of lines) {
    if (/\b(amount due|balance due|grand total|to pay)\b/i.test(line)) {
      const n = parseMoney(line);
      if (n !== null && n > 0) return n;
    }
  }
  // Fallback: largest money-looking number on the receipt.
  let best: number | null = null;
  for (const line of lines) {
    const matches = line.replace(/,/g, '').match(/\d+\.\d{2}/g) || [];
    for (const s of matches) {
      const n = parseFloat(s);
      if (Number.isFinite(n) && (best === null || n > best)) best = n;
    }
  }
  return best;
}

function findTax(lines: string[]): number | null {
  for (const line of lines) {
    if (/\b(tax|vat|gst|hst)\b/i.test(line)) {
      const n = parseMoney(line.replace(/.*?(tax|vat|gst|hst)/i, ''));
      if (n !== null && n >= 0) return n;
    }
  }
  return null;
}

function findCurrency(text: string): string {
  const code = text.match(/\b(USD|EUR|GBP|JPY|INR|CAD|AUD|KES|UGX|TZS|MXN|CHF|CNY)\b/);
  if (code) return code[1];
  for (const [sym, cur] of Object.entries(CURRENCY_SYMBOLS)) {
    if (text.includes(sym)) return cur;
  }
  return 'USD';
}

function findMerchant(lines: string[]): string {
  // The shop name is almost always one of the first lines: skip lines that are
  // mostly numbers, addresses, or phone numbers.
  for (const raw of lines.slice(0, 6)) {
    const line = raw.trim();
    if (line.length < 2) continue;
    if (/^[\d\s\-+().]+$/.test(line)) continue;              // phone / numbers only
    if (/\b(st|street|ave|avenue|rd|road|blvd|suite|ste|floor)\b/i.test(line)) continue;
    if (/\b(tel|phone|www\.|http|@)/i.test(line)) continue;
    return line;
  }
  return '';
}

export function parseReceipt(lines: string[]): ParsedReceipt {
  const text = lines.join('\n');
  return {
    merchant: findMerchant(lines),
    receiptNumber: findReceiptNumber(lines),
    date: findDate(text),
    time: findTime(text),
    amount: findAmount(lines),
    currency: findCurrency(text),
    tax: findTax(lines),
  };
}
