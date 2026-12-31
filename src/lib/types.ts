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

export type TripType = 'leisure' | 'business-trip' | 'school-expense' | 'work-trip';

export const TRIP_TYPE_OPTIONS: { value: TripType; label: string }[] = [
  { value: 'business-trip', label: 'Business Trip' },
  { value: 'school-expense', label: 'School Expense' },
  { value: 'work-trip', label: 'Work Trip' },
  { value: 'leisure', label: 'Leisure' },
];

// Trips saved before v19 used 'business' — that is now Business Trip.
export function normalizeTripType(kind: string | undefined): TripType {
  if (kind === 'business' || kind === 'business-trip') return 'business-trip';
  if (kind === 'school-expense' || kind === 'work-trip') return kind;
  return 'leisure';
}

export function tripTypeLabel(kind: string | undefined): string {
  const value = normalizeTripType(kind);
  return TRIP_TYPE_OPTIONS.find((o) => o.value === value)?.label ?? 'Leisure';
}

export interface Trip {
  id: string;
  name: string;
  startDate: string;         // YYYY-MM-DD
  endDate: string;           // YYYY-MM-DD
  // Stored field name kept for compatibility; shown as "Trip Type".
  // Legacy value 'business' (pre-v19) maps to 'business-trip'.
  kind: TripType | 'business';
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
