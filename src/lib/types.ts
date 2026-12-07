// ReceiptRoam core data types.
// Everything lives on the device only (v1): receipt records in Preferences,
// receipt photos as files in the app's data directory.

export interface Receipt {
  id: string;
  merchant: string;          // shop / company / restaurant name (first-class search)
  receiptNumber: string;     // printed receipt or invoice number (first-class search)
  date: string;              // ISO date YYYY-MM-DD
  time: string;              // HH:MM or ''
  amount: number;            // total paid
  currency: string;          // ISO code, e.g. USD
  tax: number | null;
  category: string;          // e.g. Food, Hotel, Transport, Shopping, Other
  purpose: string;           // "What was this for?" — business-purpose note (IRS)
  tripId: string | null;     // trip this receipt belongs to (auto by date, fixable)
  imagePath: string | null;  // file name in the app data dir, or null for manual entries
  manual: boolean;           // true when typed by hand (lost paper receipt)
  createdAt: number;
}

export interface Trip {
  id: string;
  name: string;
  startDate: string;         // YYYY-MM-DD
  endDate: string;           // YYYY-MM-DD
  kind: 'leisure' | 'business';
  createdAt: number;
}

export interface ReceiptRoamData {
  receipts: Receipt[];
  trips: Trip[];
}

export const CATEGORIES = ['Food', 'Hotel', 'Transport', 'Shopping', 'Activities', 'Other'] as const;

export function emptyData(): ReceiptRoamData {
  return { receipts: [], trips: [] };
}

export function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}
