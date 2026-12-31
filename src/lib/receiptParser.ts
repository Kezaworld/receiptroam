// Pure receipt-text parser (no Capacitor imports, so it can be unit-tested
// in Node: tests/ocr-parser.test.mjs).
//
// Dec 19, 2026 fix (Abra's Wendy's receipt, Build 4): the receipt prints
// "Total Items 2" above "Tax" / "PUW Total", with the money in a separate
// right-hand column, so Vision returns labels and amounts as separate
// lines. The old parser matched "Total" in "Total Items 2" and filled
// Amount = 2, and never found the tax because "Tax" had no number on its
// own line. Rules now:
//   - "Total Items/Qty/Count/Savings/..." is NOT a money total.
//   - A label with no money on its line looks at neighbouring lines
//     (the right-hand column) for a standalone decimal amount.
//   - Amount prefers a real Total/Amount Due line, then the arithmetic
//     check subtotal + tax = total, then the largest decimal amount.
//   - Tax parses its label line or neighbour, skips percentages, and can
//     be derived as total - subtotal.
//   - Dates far from today (OCR year misreads like 2006 for 2026) are
//     repaired when a one-digit fix lands near today, else dropped so
//     the app falls back to today's date instead of storing 2006.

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

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

// Decimal money tokens on a line, e.g. "10.20", "$1,234.56", "0.82".
// Percentages ("8.75%") and per-unit prices ("@4.69") are excluded by
// the caller via line checks; here we just return the numbers in order.
// OCR digit confusions inside money: 1O.2O, 10,20 (comma decimal),
export function normalizeMoneyText(line: string): string {
  let t = line;
  // letter-for-digit only when adjacent to digits/dot in a money-like run
  t = t.replace(/(?<=\d)[Oo](?=[\d.])/g, '0').replace(/(?<=[\d.])[Oo](?=\d|\b)/g, '0');
  t = t.replace(/\b[Oo](?=\.\d{2}\b)/g, '0');
  t = t.replace(/(?<=\d)[lI|](?=[\d.])/g, '1');
  t = t.replace(/(\d)\s*,\s*(\d{2})\b(?!\d)/g, '$1.$2'); // 10,20 not 1,200.00
  t = t.replace(/(\d)\s*\.\s*(\d{2})\b/g, '$1.$2');
  // OCR dropped the dot: "$36 51" -> "$36.51" (only with a currency sign,
  // so plain "36 51" quantities/dates are untouched here).
  t = t.replace(/([$€£¥₹])\s*(\d+)\s+(\d{2})\b/g, '$1$2.$3');
  t = t.replace(/(^|\s)\.\s*(\d{2})\b/g, '$10.$2'); // .82 -> 0.82
  return t;
}

function moneyTokens(line: string): number[] {
  const cleaned = normalizeMoneyText(line).replace(/(\d),(\d{3})\./g, '$1$2.');
  const out: number[] = [];
  const re = /-?\d+\.\d{2}\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    // Skip percentages: number immediately followed by %.
    if (cleaned[m.index + m[0].length] === '%') continue;
    const n = parseFloat(m[0]);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

// A line that is only a money amount (the right-hand column Vision split
// off), e.g. "10.20", "$10.20", "0.82".
function standaloneMoney(line: string): number | null {
  // A lone "36 51" line is a detached amount column with the dot dropped.
  const spaced = line.trim().match(/^-?(\d+)\s+(\d{2})$/);
  if (spaced) return parseFloat(`${spaced[1]}.${spaced[2]}`);
  const t = normalizeMoneyText(line.trim()).replace(/^[$€£¥₹]\s*/, '').replace(/\s/g,'');
  if (!/^-?\d{1,3}(?:,\d{3})*\.\d{2}$/.test(t) && !/^-?\d+\.\d{2}$/.test(t)) return null;
  const n = parseFloat(t.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

// Money for a label at lines[i]: same line first (last token wins, so
// "Tax 8.75% 0.82" -> 0.82), then neighbouring standalone-money lines
// (right column), nearest first, preferring the line below the label.
function moneyNearLabel(lines: string[], i: number): number | null {
  const same = moneyTokens(lines[i]).filter((n) => n >= 0);
  if (same.length > 0) return same[same.length - 1];
  const oneDec = normalizeMoneyText(lines[i]).match(/-?\d+\.\d\b(?!%)/);
  if (oneDec) return parseFloat(oneDec[0]);
  for (const d of [1, -1, 2, -2]) {
    const j = i + d;
    if (j < 0 || j >= lines.length) continue;
    const n = standaloneMoney(lines[j]);
    if (n !== null && n >= 0) return n;
  }
  return null;
}

const NON_MONEY_TOTAL =
  /\btotal\s*(items?|qty|quantity|count|savings?|discounts?|points?|rewards?|weight|pieces?|units?)\b/i;
const SUBTOTAL_LABEL = /\bsub\s*-?\s*total\b/i;
// Partial totals are never the amount paid when a real total exists:
// Amazon slips print a "Shipment total" ($20.21) for one box while the
// order itself was $36 and change (Clare, Dec 30, 2026).
const PARTIAL_TOTAL_LABEL =
  /\b(shipment\s+total|total\s+for\s+this\s+(shipment|package|box)|items?\s+total|merchandise\s+total|products?\s+total|shipping\s+total|delivery\s+total|total\s+before\s+tax)\b/i;
// Explicitly labelled whole-order totals win over every other total,
// even when larger (order total > shipment total).
const STRONG_TOTAL_LABEL =
  /\b(grand\s+total|order\s+(grand\s+)?total|total\s+for\s+this\s+order|total\s+due|amount\s+due|balance\s+due|total\s+amount\s+due|total\s+charged|amount\s+charged|paid\s+via|paid\s+with|amount\s+paid|total\s+paid|payment\s+total|payment\s+amount|charged\s+to)\b/i;
// "Paid via Credit/Debit $36.51" is what Clare actually paid on the
// Amazon slip (Dec 30, 2026 v6 device test) — tier 1, beats the
// $20.21 shipment total even though no "total" word appears.
const TOTAL_LABEL =
  /\b(grand\s+total|order\s+total|total\s+due|amount\s+due|balance\s+due|total\s+amount|amount\s+paid|total\s+paid|to\s+pay|please\s+pay|puw\s+total|total)\b/i;
const NOT_A_TOTAL_LABEL = new RegExp(
  `${SUBTOTAL_LABEL.source}|${PARTIAL_TOTAL_LABEL.source}`, 'i');
const TAX_LABEL = /\b(sales\s+tax|tax|vat|gst|hst)\b/i;
// Lines whose decimal numbers are never the amount paid.
const AMOUNT_EXCLUDE_LINE =
  /\b(change|cash|tender(ed)?|savings?|discount|coupon|points?|balance\s+remaining|auth|site|store|phone|tel)\b/i;

function labelledMoney(
  lines: string[],
  label: RegExp,
  exclude?: RegExp,
  prefer: 'first' | 'last' | 'max' = 'first',
): number | null {
  const found: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!label.test(lines[i])) continue;
    if (exclude && exclude.test(lines[i])) continue;
    if (NON_MONEY_TOTAL.test(lines[i])) continue;
    const n = moneyNearLabel(lines, i);
    if (n !== null && n > 0) found.push(n);
  }
  if (!found.length) return null;
  if (prefer === 'max') return Math.max(...found);
  if (prefer === 'last') return found[found.length - 1];
  return found[0];
}

function allDecimalAmounts(lines: string[]): { value: number; line: number }[] {
  const out: { value: number; line: number }[] = [];
  lines.forEach((line, i) => {
    if (AMOUNT_EXCLUDE_LINE.test(line)) return;
    // standalone amount whose neighbouring label is Cash/Change/Tendered
    if (standaloneMoney(line) !== null &&
        [lines[i-1], lines[i+1]].some((l) => l && /\b(change|cash|tender(ed)?)\b/i.test(l) && moneyTokens(l).length === 0)) return;
    if (/@\s*\d/.test(line)) return; // per-unit price line
    for (const n of moneyTokens(line)) {
      if (n > 0) out.push({ value: n, line: i });
    }
  });
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function findAmountAndTax(lines: string[]): { amount: number | null; tax: number | null } {
  const subtotal = labelledMoney(lines, SUBTOTAL_LABEL);
  let tax = labelledMoney(lines, TAX_LABEL, SUBTOTAL_LABEL);
  // Tier 1: explicitly labelled grand/order/total-due. Tier 2: generic
  // Total, with shipment/item/shipping partial totals excluded so a
  // "Shipment total" can never beat (or stand in for) the order total.
  let strongTotal = labelledMoney(lines, STRONG_TOTAL_LABEL, PARTIAL_TOTAL_LABEL, 'max');
  // Detached-column OCR (sideways scan, Clare Dec 30, 2026): labels come
  // as one block, amounts as a separate column block, so "Paid via
  // Credit/Debit" sits next to the WRONG amount ($20.21 shipment total)
  // and the real $36.51 is lines away. When a strong label has no money
  // on its own line and 2+ standalone amounts exist, the amount paid is
  // the LARGEST standalone amount (paid >= shipment/item partials).
  const strongLabelIdx = lines.findIndex(
    (l) => STRONG_TOTAL_LABEL.test(l) && !PARTIAL_TOTAL_LABEL.test(l));
  if (strongLabelIdx >= 0 && moneyTokens(lines[strongLabelIdx]).length === 0) {
    const standalone = lines
      .map((l, i) => ({ n: standaloneMoney(l), i }))
      .filter((x): x is { n: number; i: number } => x.n !== null && x.n > 0)
      .filter((x) => ![lines[x.i - 1], lines[x.i + 1]].some(
        (l) => l && AMOUNT_EXCLUDE_LINE.test(l) && moneyTokens(l).length === 0))
      .map((x) => x.n);
    if (standalone.length >= 2) {
      strongTotal = Math.max(...standalone);
    } else if (standalone.length === 1 && strongTotal === null) {
      strongTotal = standalone[0];
    }
  }
  // v11 (Clare v10 device test, Dec 30, 2026): scan completed but total
  // was still $20.21. OCR grouping can put the shipment amount on the
  // "Paid via Credit/Debit" line itself, defeating label+neighbour logic.
  // Rule: a paid/payment label anywhere means the amount paid is the
  // LARGEST money amount on the receipt (paid >= any partial), excluding
  // insurance/coverage/limit amounts ("Up to $100.00 included"), cash/
  // change, and outliers >3x the next largest (misread tracking numbers).
  const PAID_LABEL = /\b(paid\s+via|paid\s+with|amount\s+paid|total\s+paid|payment(\s+total|\s+amount)?|charged\s+to)\b/i;
  const COVERAGE_LINE = /\b(insurance|coverage|limit|included|declared\s+value)\b/i;
  if (lines.some((l) => PAID_LABEL.test(l))) {
    const cands = new Set<number>();
    lines.forEach((line, i) => {
      if (COVERAGE_LINE.test(line) || AMOUNT_EXCLUDE_LINE.test(line)) return;
      if (/@\s*\d/.test(line)) return;
      const neighbourExcluded = [lines[i - 1], lines[i + 1]].some(
        (l) => l && (COVERAGE_LINE.test(l) || /\b(change|cash|tender(ed)?)\b/i.test(l)) &&
          moneyTokens(l).length === 0);
      if (standaloneMoney(line) !== null && neighbourExcluded) return;
      for (const n of moneyTokens(line)) if (n > 0) cands.add(round2(n));
      const sa = standaloneMoney(line);
      if (sa !== null && sa > 0) cands.add(round2(sa));
      // "36 51" with the dot dropped, on a labelled line.
      if (PAID_LABEL.test(line) || TOTAL_LABEL.test(line)) {
        const sp = line.match(/\b(\d+)\s+(\d{2})\b/);
        if (sp) cands.add(round2(parseFloat(`${sp[1]}.${sp[2]}`)));
      }
    });
    const sorted = [...cands].sort((a, b) => b - a);
    while (sorted.length > 1 && sorted[0] > sorted[1] * 3) sorted.shift();
    if (sorted.length) strongTotal = sorted[0];
  }
  let amount = strongTotal ??
    labelledMoney(lines, TOTAL_LABEL, NOT_A_TOTAL_LABEL, 'max');

  const decimals = allDecimalAmounts(lines);
  const values = [...new Set(decimals.map((d) => round2(d.value)))];

  // Arithmetic cross-check: subtotal + tax = total. Prefer a triple whose
  // total is the largest decimal on the receipt (Wendy's: 9.38 + 0.82 =
  // 10.20), which also rescues split-column receipts with no usable label.
  // It also overrides a labelled amount that is really just the subtotal
  // part (grouped-column reading order can put 9.38 right after "Total").
  if (strongTotal === null) {
    const sorted = [...values].sort((a, b) => b - a);
    outer: for (const total of sorted) {
      for (const a of values) {
        if (a >= total) continue;
        const b = round2(total - a);
        if (b > 0 && values.includes(b) && a !== b) {
          // Smaller part is the tax when it is much smaller than the rest.
          const taxPart = Math.min(a, b);
          const subPart = Math.max(a, b);
          if (taxPart <= subPart * 0.35) {
            if (amount === null || amount === subPart || amount === taxPart) {
              amount = total;
              if (tax === null || tax === subPart) tax = taxPart;
            } else if (tax === null && amount === total) {
              tax = taxPart;
            }
            break outer;
          }
        }
      }
    }
  }

  // Implied total/tax: subtotal known, a larger decimal exists, and the
  // difference is a plausible tax even if the tax token itself was missed
  // by OCR (e.g. ".82" dropped). Also rescues amount==subtotal mis-picks.
  if (strongTotal === null && subtotal !== null && values.length) {
    const largest = Math.max(...values);
    if (largest > subtotal) {
      const diff = round2(largest - subtotal);
      if (diff > 0 && diff <= subtotal * 0.4 &&
          (amount === null || amount <= subtotal || amount === largest)) {
        amount = largest;
        if (tax === null || Math.abs(round2(subtotal + tax) - amount) > 0.02) tax = diff;
      }
    }
  }
  // Implausible tax (neighbour column gave subtotal/total) -> drop, derive below.
  if (tax !== null && subtotal !== null && tax > subtotal * 0.4) tax = null;
  if (tax !== null && amount !== null && tax >= amount * 0.5) tax = null;
  // Inconsistent tax vs subtotal+tax=amount -> trust amount-subtotal.
  if (tax !== null && subtotal !== null && amount !== null && amount > subtotal &&
      Math.abs(round2(subtotal + tax) - amount) > 0.02) {
    const diff = round2(amount - subtotal);
    tax = diff <= subtotal * 0.4 ? diff : null;
  }
  // Tax label present but its amount token was missed by OCR, and an
  // unlabelled subtotal-sized decimal sits below the total: tax = diff.
  if (tax === null && amount !== null && lines.some((l) => TAX_LABEL.test(l))) {
    const amt = amount;
    const cands = values.filter((v) => v < amt && v > amt * 0.6 &&
      round2(amt - v) <= v * 0.4);
    if (cands.length) tax = round2(amt - Math.max(...cands));
  }
  // Derive tax from a labelled total and subtotal.
  if (tax === null && amount !== null && subtotal !== null && amount > subtotal) {
    tax = round2(amount - subtotal);
  }
  // Derive amount from subtotal + tax when no total was readable.
  if (amount === null && subtotal !== null && tax !== null) {
    amount = round2(subtotal + tax);
  }
  // Last resort: largest decimal amount (never a bare quantity like "2").
  if (amount === null && values.length > 0) {
    amount = Math.max(...values);
  }
  // A tax larger than the amount paid is a misread; drop it.
  if (tax !== null && amount !== null && tax >= amount) tax = null;
  return { amount, tax };
}

function saneYear(year: number, now: Date): number | null {
  const current = now.getFullYear();
  if (year >= current - 2 && year <= current + 1) return year;
  // OCR one-digit year misreads: 2006 -> 2026, 2028 -> 2026, 7026 -> 2026.
  const s = String(year).padStart(4, '0');
  const candidates = new Set<number>();
  for (let i = 0; i < 4; i++) {
    for (let d = 0; d <= 9; d++) {
      candidates.add(parseInt(s.slice(0, i) + d + s.slice(i + 1), 10));
    }
  }
  const near = [...candidates]
    .filter((y) => y >= current - 2 && y <= current + 1)
    .sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
  return near.length > 0 ? near[0] : null;
}

function makeDate(year: number, month: number, day: number, now: Date): string {
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  const y = saneYear(year, now);
  if (y === null) return '';
  return `${y}-${pad(month)}-${pad(day)}`;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const MONTH_RE = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*';

// First valid date of any common format inside a text fragment.
// Long-month forms tolerate OCR variants: "December 28, 2026",
// "December 28,2026", "December 28th 2026", "28 December 2026".
function dateInFragment(text: string, now: Date): string {
  let m = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (m) { const d = makeDate(+m[1], +m[2], +m[3], now); if (d) return d; }
  m = text.match(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*(20\\d{2})\\b`, 'i'));
  if (m) { const d = makeDate(+m[3], MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2], now); if (d) return d; }
  m = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\.?\\s*,?\\s*(20\\d{2})\\b`, 'i'));
  if (m) { const d = makeDate(+m[3], MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1], now); if (d) return d; }
  m = text.match(/\b(\d{1,2})[-/](\d{1,2})[-/](20\d{2})\b/);
  if (m) {
    let a = +m[1], b = +m[2];
    if (a > 12 && b <= 12) [a, b] = [b, a];
    const d = makeDate(+m[3], a, b, now); if (d) return d;
  }
  m = text.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2})\b/);
  if (m) {
    let a = +m[1], b = +m[2];
    if (a > 12 && b <= 12) [a, b] = [b, a];
    const d = makeDate(2000 + +m[3], a, b, now); if (d) return d;
  }
  return '';
}

// Explicit purchase/order date phrases win over every other date on the
// slip (Clare, Dec 30, 2026: "Your order of December 28, 2026" was
// ignored and the app filled today). Expected-delivery dates are the
// lowest priority — they are not the purchase date.
const EXPLICIT_DATE_LABEL =
  /\b(your\s+order\s+of|order\s+date|date\s+of\s+purchase|purchase\s+date|ordered\s+on|transaction\s+date|invoice\s+date|receipt\s+date|date\s+of\s+order)\b/i;
const DELIVERY_DATE_LABEL =
  /\b(expected\s+delivery|delivery\s+date|deliver(?:y|ed)?\s+by|arriv(?:al|es|ing)|ship(?:ped|ping)?\s+date|estimated\s+delivery)\b/i;

function findDate(lines: string[], now: Date): string {
  const text = lines.join('\n');
  // Tier 1: explicit order/purchase date phrase, date near the phrase
  // (same line, or the following ~60 chars for column-split OCR).
  const labelRe = new RegExp(EXPLICIT_DATE_LABEL.source, 'gi');
  let lm: RegExpExecArray | null;
  while ((lm = labelRe.exec(text)) !== null) {
    const frag = text.slice(lm.index, lm.index + lm[0].length + 60);
    const d = dateInFragment(frag, now);
    if (d) return d;
  }
  // Tier 2: any date on a line that is not a delivery-date line.
  for (const line of lines) {
    if (DELIVERY_DATE_LABEL.test(line)) continue;
    const d = dateInFragment(line, now);
    if (d) return d;
  }
  // Tier 3: joined text (date split across lines), then delivery lines.
  const joined = dateInFragment(
    lines.filter((l) => !DELIVERY_DATE_LABEL.test(l)).join(' '), now);
  if (joined) return joined;
  for (const line of lines) {
    const d = dateInFragment(line, now);
    if (d) return d;
  }
  return '';
}

function findTime(text: string): string {
  const m = text.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?\b/);
  if (!m) return '';
  let h = +m[1];
  const ap = (m[3] || '').toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (h > 23 || +m[2] > 59) return '';
  return `${pad(h)}:${m[2]}`;
}

function findReceiptNumber(lines: string[]): string {
  const text = lines.join('\n');
  // Amazon order IDs have a fixed shape (111-5449334-7115469) and OCR often
  // splits the "Order ID" label onto another line/column, so match the
  // shape anywhere first.
  const amazon = text.match(/\b\d{3}-\d{7}-\d{7}\b/);
  if (amazon) return amazon[0];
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

function findCurrency(text: string): string {
  const code = text.match(/\b(USD|EUR|GBP|JPY|INR|CAD|AUD|KES|UGX|TZS|MXN|CHF|CNY)\b/);
  if (code) return code[1];
  for (const [sym, cur] of Object.entries(CURRENCY_SYMBOLS)) {
    if (text.includes(sym)) return cur;
  }
  return 'USD';
}

// Known merchants detectable anywhere on the slip (packing slips put the
// name in a footer/returns URL, not at the top).
const KNOWN_MERCHANTS: [RegExp, string][] = [
  // Sideways/vertical OCR variants (Clare, Dec 30, 2026 v7 device video:
  // slip scanned rotated 90°, amazon.com logo vertical, company blank):
  // spaced letters "a m a z o n . c o m", m->rn "arnazon", o->0 "amaz0n",
  // upside-down "nozama".
  [/amazon\.(com|ca|co\.uk|de|fr|it|es|in|com\.au|co\.jp)\b|\bamazon\b|a\s*m\s*a\s*z\s*o\s*n|arnazon|amaz0n|nozama/i, 'Amazon'],
  [/walmart\.com|\bwalmart\b/i, 'Walmart'],
  [/target\.com|\btarget\b/i, 'Target'],
  [/costco\.com|\bcostco\b/i, 'Costco'],
  [/bestbuy\.com|\bbest buy\b/i, 'Best Buy'],
  [/ebay\.com|\bebay\b/i, 'eBay'],
];

// A line that is a code/barcode/carton label, never a shop name:
// "0/NBBKQDzGc/-1 of 1-//DX7-CART-B/next..." (Clare's Amazon slip,
// Dec 29, 2026). Blank merchant beats garbage merchant.
function isCodeLikeLine(line: string): boolean {
  if (/\//.test(line)) return true;                       // slashes = codes/paths
  if (/\b(cart|carton|pkg|tracking|barcode|returns?|www\.|https?:|\.com\b|\.net\b)/i.test(line)) return true;
  if (/\b\d+\s+of\s+\d+\b/i.test(line)) return true;    // "-1 of 1"
  const tokens = line.split(/\s+/).filter(Boolean);
  // Long mixed-case alphanumeric token with digits = code, not a word.
  if (tokens.some((t) => t.length >= 7 && /[A-Za-z]/.test(t) && /\d/.test(t) &&
      /[a-z]/.test(t) && /[A-Z]/.test(t))) return true;
  // Mostly non-letters.
  const letters = (line.match(/[A-Za-z]/g) || []).length;
  if (letters < line.length * 0.5) return true;
  // No vowel in a long token = consonant-code gibberish.
  if (tokens.some((t) => t.length >= 6 && !/[aeiouAEIOU]/.test(t))) return true;
  return false;
}

function findMerchant(lines: string[]): string {
  const text = lines.join('\n');
  for (const [re, name] of KNOWN_MERCHANTS) {
    if (re.test(text)) return name;
  }
  // The shop name is almost always one of the first lines: skip lines that are
  // mostly numbers, addresses, phone numbers, or codes. Prefer a clean
  // title-case line; if none in the first lines, leave blank.
  const candidates: string[] = [];
  for (const raw of lines.slice(0, 8)) {
    const line = raw.trim();
    if (line.length < 2 || line.length > 60) continue;
    if (/^[\d\s\-+().]+$/.test(line)) continue;              // phone / numbers only
    if (/\b(st|street|ave|avenue|rd|road|blvd|suite|ste|floor)\b/i.test(line)) continue;
    if (/\b(tel|phone|www\.|http|@)/i.test(line)) continue;
    if (isCodeLikeLine(line)) continue;
    if (/\b(total|subtotal|tax|amount|order|receipt|invoice|date|ship|deliver|qty|item)\b/i.test(line)) continue;
    candidates.push(line);
  }
  // Title-case / capitalised words first (shop names), else first candidate.
  const titled = candidates.find((l) => /^[A-Z][A-Za-z'&.\-]*(\s+[A-Z0-9][A-Za-z'&.\-]*)*$/.test(l));
  return titled || candidates[0] || '';
}

// Clean a stored/displayed company name (Clare, Dec 30, 2026: extreme
// clean — company, date, total only). Old saved receipts can hold a whole
// OCR paragraph as the "name" (Amazon slip saved by v1); recover a known
// merchant from it, else a short clean segment, else '' so the UI can
// show a "Receipt" fallback instead of a garbage paragraph.
export function cleanMerchantName(raw: string): string {
  const text = (raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  for (const [re, name] of KNOWN_MERCHANTS) {
    if (re.test(text)) return name;
  }
  const words = text.split(' ').filter(Boolean);
  if (text.length <= 60 && words.length <= 8 && !isCodeLikeLine(text)) return text;
  // Long/garbage: look for one short, clean, name-like segment.
  for (const seg of text.split(/[\n.;|]/)) {
    const cand = seg.trim();
    if (cand.length < 2 || cand.length > 60) continue;
    if (cand.split(' ').filter(Boolean).length > 8) continue;
    if (isCodeLikeLine(cand)) continue;
    if (/\b(total|subtotal|tax|amount|order|receipt|invoice|date|ship|deliver|qty|item|return|replace|visit)\b/i.test(cand)) continue;
    if (/^[A-Z][A-Za-z'&.\-]*(\s+[A-Z0-9][A-Za-z'&.\-]*)*$/.test(cand)) return cand;
  }
  return '';
}

export function parseReceipt(lines: string[], now: Date = new Date()): ParsedReceipt {
  const text = lines.join('\n');
  const { amount, tax } = findAmountAndTax(lines);
  return {
    merchant: findMerchant(lines),
    receiptNumber: findReceiptNumber(lines),
    date: findDate(lines, now),
    time: findTime(text),
    amount,
    currency: findCurrency(text),
    tax,
  };
}
