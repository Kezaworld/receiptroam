// On-device storage for ReceiptRoam.
// Records: Capacitor Preferences on iOS, localStorage fallback on web.
// Photos: Capacitor Filesystem (app data directory) on iOS; on web we keep
// the data URL in Preferences so the preview still works.

import { Preferences } from '@capacitor/preferences';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Capacitor } from '@capacitor/core';
import type { ReceiptRoamData } from './types';
import { emptyData } from './types';

const KEY = 'receiptroam-data-v1';

export async function loadData(): Promise<ReceiptRoamData> {
  try {
    const { value } = await Preferences.get({ key: KEY });
    if (value) {
      const parsed = JSON.parse(value) as ReceiptRoamData;
      if (Array.isArray(parsed.receipts) && Array.isArray(parsed.trips)) return parsed;
    }
  } catch {
    // fall through to empty
  }
  return emptyData();
}

export async function saveData(data: ReceiptRoamData): Promise<void> {
  await Preferences.set({ key: KEY, value: JSON.stringify(data) });
}

// Save a receipt photo (base64 without the data: prefix). Returns the stored
// file name to keep on the receipt record.
export async function savePhoto(id: string, base64: string): Promise<string> {
  const name = `receipt-${id}.jpg`;
  if (Capacitor.isNativePlatform()) {
    await Filesystem.writeFile({ path: name, data: base64, directory: Directory.Data });
  } else {
    await Preferences.set({ key: `photo-${name}`, value: base64 });
  }
  return name;
}

// Load a receipt photo as a data URL for display, or null if missing.
export async function loadPhoto(name: string): Promise<string | null> {
  try {
    if (Capacitor.isNativePlatform()) {
      const { data } = await Filesystem.readFile({ path: name, directory: Directory.Data });
      return `data:image/jpeg;base64,${data}`;
    }
    const { value } = await Preferences.get({ key: `photo-${name}` });
    return value ? `data:image/jpeg;base64,${value}` : null;
  } catch {
    return null;
  }
}

export async function deletePhoto(name: string): Promise<void> {
  try {
    if (Capacitor.isNativePlatform()) {
      await Filesystem.deleteFile({ path: name, directory: Directory.Data });
    } else {
      await Preferences.remove({ key: `photo-${name}` });
    }
  } catch {
    // already gone — fine
  }
}

// Absolute file URI for sharing/printing a stored photo (native only).
export async function photoUri(name: string): Promise<string | null> {
  try {
    if (!Capacitor.isNativePlatform()) return null;
    const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Data });
    return uri;
  } catch {
    return null;
  }
}
