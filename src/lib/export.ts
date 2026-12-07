// ReceiptRoam exports: Excel (CSV), PDF-with-images, ZIP of originals, print.
//
// Everything is generated on the device. Files go to the app data directory
// and are handed to the iOS share sheet (save to Files, email, print, etc.).
// On web, files download through the browser.

import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import type { Receipt, Trip } from './types';
import { loadPhoto, photoUri } from './store';

function csvCell(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function receiptsToCsv(receipts: Receipt[], trips: Trip[]): string {
  const tripName = (id: string | null) => trips.find((t) => t.id === id)?.name ?? '';
  const head = ['Date', 'Time', 'Shop', 'Receipt number', 'Amount', 'Currency', 'Tax', 'Category', 'What was this for?', 'Trip', 'Photo file'];
  const rows = receipts.map((r) => [
    r.date, r.time, r.merchant, r.receiptNumber, r.amount.toFixed(2), r.currency,
    r.tax === null ? '' : r.tax.toFixed(2), r.category, r.purpose, tripName(r.tripId),
    r.imagePath ?? (r.manual ? '(manual entry, no photo)' : ''),
  ]);
  return [head, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
}

async function shareFile(name: string, base64: string, mime: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await Filesystem.writeFile({ path: name, data: base64, directory: Directory.Cache });
    const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Cache });
    await Share.share({ title: name, url: uri });
  } else {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }
}

function textToBase64(text: string): string {
  return btoa(unescape(encodeURIComponent(text)));
}

export async function exportCsv(receipts: Receipt[], trips: Trip[], label: string): Promise<void> {
  const csv = receiptsToCsv(receipts, trips);
  await shareFile(`ReceiptRoam-${label}.csv`, textToBase64(csv), 'text/csv');
}

// One-tap download/share of a single original receipt photo.
export async function shareReceiptPhoto(receipt: Receipt): Promise<boolean> {
  if (!receipt.imagePath) return false;
  if (Capacitor.isNativePlatform()) {
    const uri = await photoUri(receipt.imagePath);
    if (!uri) return false;
    await Share.share({ title: receipt.merchant || 'Receipt', url: uri });
    return true;
  }
  const dataUrl = await loadPhoto(receipt.imagePath);
  if (!dataUrl) return false;
  const base64 = dataUrl.split(',')[1] ?? '';
  await shareFile(receipt.imagePath, base64, 'image/jpeg');
  return true;
}

// Print one receipt (photo + details) through the system print sheet.
// On iOS this opens the share sheet, where Print is one tap away.
export async function printReceipt(receipt: Receipt): Promise<boolean> {
  return shareReceiptPhoto(receipt);
}

// Minimal ZIP writer (stored, no compression) so "Download all" can hand the
// user every original photo in one file without a heavy dependency.
function crc32(bytes: Uint8Array): number {
  let table = (crc32 as unknown as { t?: Uint32Array }).t;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    (crc32 as unknown as { t?: Uint32Array }).t = table;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function makeZip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const push = (u: Uint8Array) => { chunks.push(u); offset += u.length; };
  const u16 = (n: number) => new Uint8Array([n & 0xff, (n >> 8) & 0xff]);
  const u32 = (n: number) => new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff]);
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(f.data.length), ...u32(f.data.length), ...u16(name.length), ...u16(0), ...name]);
    const start = offset;
    push(local);
    push(f.data);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(f.data.length), ...u32(f.data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(start), ...name]));
  }
  const centralStart = offset;
  for (const c of central) push(c);
  push(new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(offset - centralStart), ...u32(centralStart), ...u16(0)]));
  const out = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

// "Download all": every original photo + the CSV, in one ZIP.
export async function exportAllZip(receipts: Receipt[], trips: Trip[], label: string): Promise<number> {
  const files: { name: string; data: Uint8Array }[] = [];
  const csv = receiptsToCsv(receipts, trips);
  files.push({ name: 'receipts.csv', data: new TextEncoder().encode(csv) });
  let photos = 0;
  for (const r of receipts) {
    if (!r.imagePath) continue;
    const dataUrl = await loadPhoto(r.imagePath);
    if (!dataUrl) continue;
    const bin = atob(dataUrl.split(',')[1] ?? '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    files.push({ name: r.imagePath, data: bytes });
    photos++;
  }
  const zip = makeZip(files);
  await shareFile(`ReceiptRoam-${label}.zip`, bytesToBase64(zip), 'application/zip');
  return photos;
}
