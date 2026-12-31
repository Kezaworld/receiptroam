// ReceiptRoam — one job per screen, big buttons, no settings maze.
// Screens: Home, Scan (review + save), Receipt, Trips, Months, Search.
// Membership lock screen carries the Privacy Policy + Terms of Use links
// (Apple Guideline 3.1.2(c)) — built in from the start.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';
import type { Receipt, ReceiptRoamData, Trip, TripType } from './lib/types';
import { CATEGORIES, TRIP_TYPE_OPTIONS, newId, normalizeTripType, tripTypeLabel } from './lib/types';
import { loadData, saveData, savePhoto, loadPhoto, deletePhoto } from './lib/store';
import { recognizeReceipt, parseReceipt, scanDocumentPhoto, withTimeout, TimeoutError } from './lib/ocr';
import receiptRoamLogo from './assets/receiptroam-logo.png';
import { cleanMerchantName } from './lib/receiptParser';
import { PRODUCT_IDS, PREMIUM_PRICES, purchase, restorePurchases, checkEntitlement } from './lib/storekit';
import { exportCsv, exportAllZip, shareReceiptPhoto, printReceipt } from './lib/export';
import './App.css';

const PRIVACY_URL = 'https://kezaworld.github.io/receiptroam-pages/privacy.html';
const TERMS_URL = Capacitor.getPlatform() === 'android'
  ? 'https://play.google.com/about/play-terms/'
  : 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';
const TERMS_LABEL = Capacitor.getPlatform() === 'android' ? 'Google Play Terms' : 'Apple Standard EULA';
const SUPPORT_URL = 'https://kezaworld.github.io/receiptroam-pages/support.html';

type Screen =
  | { name: 'home' }
  | { name: 'review'; draft: DraftReceipt }
  | { name: 'receipt'; id: string }
  | { name: 'trips' }
  | { name: 'trip'; id: string }
  | { name: 'months' }
  | { name: 'month'; key: string }
  | { name: 'search' };

interface DraftReceipt {
  merchant: string;
  receiptNumber: string;
  date: string;
  time: string;
  amount: string;
  currency: string;
  tax: string;
  category: string;
  purpose: string;
  imageBase64: string | null;
  manual: boolean;
  ocrLines: string[];
  tripId?: string | null; // v14: set when adding from a trip
}

function todayIso(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function monthKey(iso: string): string {
  return iso.slice(0, 7); // YYYY-MM
}

function monthLabel(key: string): string {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function fmtMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function totalsByCurrency(receipts: Receipt[]): [string, number][] {
  const map = new Map<string, number>();
  for (const r of receipts) map.set(r.currency, (map.get(r.currency) ?? 0) + r.amount);
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

function autoTripFor(date: string, trips: Trip[]): string | null {
  const t = trips.find((tr) => date >= tr.startDate && date <= tr.endDate);
  return t ? t.id : null;
}

export default function App() {
  const [data, setData] = useState<ReceiptRoamData>({ receipts: [], trips: [] });
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const [entitled, setEntitled] = useState<boolean | null>(null);
  const [notice, setNotice] = useState('');
  const [undoReceipt, setUndoReceipt] = useState<Receipt | null>(null);
  const undoTimer = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  // Button stage label (v9): Opening scanner / Reading receipt / Done —
  // never a stuck "Opening camera…". Always cleared in finally.
  const [busyLabel, setBusyLabel] = useState('');

  useEffect(() => {
    loadData().then((loaded) => {
      // Extreme-clean (Dec 30, 2026): old saved receipts may hold an OCR
      // paragraph as the company name. Clean on load; uncleanable shows
      // "Receipt". Amount/date are never touched.
      let changed = false;
      const receipts = loaded.receipts.map((r) => {
        const merchant = cleanMerchantName(r.merchant) || 'Receipt';
        if (merchant !== r.merchant) changed = true;
        return merchant === r.merchant ? r : { ...r, merchant };
      });
      const next = changed ? { ...loaded, receipts } : loaded;
      setData(next);
      if (changed) void saveData(next);
    });
    checkEntitlement().then((e) => setEntitled(e.active)).catch(() => setEntitled(false));
  }, []);

  const update = (next: ReceiptRoamData) => {
    setData(next);
    void saveData(next);
  };

  const flash = (msg: string, ms = 3500) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(''), ms);
  };

  // ---------- Scan ----------
  const startScan = async (source: CameraSource, tripId?: string) => {
    if (busy) return;
    try {
      setBusy(true);
      // Scan receipt = document scanner first (frames/crops just the
      // receipt, straightens it); plain camera only as fallback.
      // Upload receipt photo keeps the photo picker.
      let base64: string | null = null;
      let fromScanner = false;
      if (source === CameraSource.Camera) {
        setBusyLabel('Opening scanner…');
        const scanned = await scanDocumentPhoto(() => setBusyLabel('Reading receipt…'));
        if (scanned === 'cancelled') return;
        if (scanned === 'timeout') {
          flash('The scanner did not finish. Please tap Scan receipt to try again, or Upload receipt photo.', 10000);
          return;
        }
        if (scanned === 'error') {
          flash('The scanner could not read that receipt. Please try Scan receipt again, or Upload receipt photo.', 10000);
          return;
        }
        base64 = scanned;
        fromScanner = scanned !== null;
      }
      if (!base64) {
        setBusyLabel(source === CameraSource.Camera ? 'Opening camera…' : 'Choosing photo…');
        const photo = await withTimeout(Camera.getPhoto({
          quality: 85,
          width: 1600,
          allowEditing: false,
          resultType: CameraResultType.Base64,
          source,
        }), 180_000, 'Camera');
        base64 = photo.base64String ?? null;
      }
      let lines: string[] = [];
      let ocrTimedOut = false;
      if (base64) {
        setBusyLabel('Reading receipt…');
        try {
          // Scanner image is already straightened: ONE OCR pass.
          // Upload/plain camera: rotation loop for sideways receipts.
          lines = await recognizeReceipt(base64, { singlePass: fromScanner });
        } catch (err) {
          console.error('ReceiptRoam OCR failed:', err);
          ocrTimedOut = err instanceof TimeoutError;
          lines = [];
        }
      }
      console.log(`ReceiptRoam OCR lines: ${lines.length}`);
      if (ocrTimedOut) {
        flash('Reading that receipt took too long. Your photo is on the next screen — type the company, date and total, or go back and scan again.', 10000);
      } else if (lines.length === 0) {
        flash("I couldn't read that receipt — check the light and try again, or type it in.", 8000);
      }
      const parsed = parseReceipt(lines);
      setBusyLabel('Done');
      setScreen({
        name: 'review',
        draft: {
          merchant: parsed.merchant,
          receiptNumber: parsed.receiptNumber,
          date: parsed.date || todayIso(),
          time: '',
          amount: parsed.amount !== null ? String(parsed.amount) : '',
          currency: parsed.currency,
          tax: '',
          category: 'Other',
          purpose: '',
          imageBase64: base64,
          manual: false,
          ocrLines: lines,
          tripId: tripId,
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message
        : typeof (e as { message?: unknown })?.message === 'string'
          ? (e as { message: string }).message : '';
      if (e instanceof TimeoutError) {
        flash('That took too long and was closed. Please try again.', 8000);
      } else if (!/cancel/i.test(msg)) {
        flash(/permission|denied|access/i.test(msg)
          ? 'Camera or photo access is off. Turn it on in Settings, then try again.'
          : 'The camera could not open. Please try again.');
      }
    } finally {
      // v9: busy state ALWAYS resets — button re-enabled, no freeze.
      setBusy(false);
      setBusyLabel('');
    }
  };

  const startManual = (tripId?: string) => {
    setScreen({
      name: 'review',
      draft: {
        merchant: '', receiptNumber: '', date: todayIso(), time: '', amount: '',
        currency: 'USD', tax: '', category: 'Other', purpose: '',
        imageBase64: null, manual: true, ocrLines: [], tripId: tripId,
      },
    });
  };

  // ---------- Save ----------
  const saveDraft = async (draft: DraftReceipt, scanAnother: boolean) => {
    const amount = parseFloat(draft.amount);
    if (!draft.merchant.trim() || !Number.isFinite(amount)) {
      flash('Please add the company name and the total amount.');
      return;
    }
    const dupe = data.receipts.find(
      (r) => r.merchant.trim().toLowerCase() === draft.merchant.trim().toLowerCase()
        && Math.abs(r.amount - amount) < 0.005 && r.date === draft.date,
    );
    if (dupe && !window.confirm('This looks like a receipt you already saved (same company, total, and date). Save it anyway?')) {
      return;
    }
    const id = newId();
    let imagePath: string | null = null;
    if (draft.imageBase64) {
      imagePath = await savePhoto(id, draft.imageBase64);
    }
    const receipt: Receipt = {
      id,
      merchant: cleanMerchantName(draft.merchant) || draft.merchant.trim().slice(0, 60),
      receiptNumber: draft.receiptNumber.trim(),
      date: draft.date || todayIso(),
      time: draft.time,
      amount,
      currency: draft.currency || 'USD',
      tax: draft.tax.trim() === '' ? null : parseFloat(draft.tax),
      category: draft.category,
      purpose: draft.purpose.trim(),
      tripId: draft.tripId === undefined ? autoTripFor(draft.date || todayIso(), data.trips) : draft.tripId,
      imagePath,
      manual: draft.manual,
      createdAt: Date.now(),
    };
    update({ ...data, receipts: [receipt, ...data.receipts] });
    flash('Receipt saved.');
    // v13 (Clare, Dec 30, 2026): Save closes/clears the form and returns
    // to the top of Home (monthly total + latest receipts). Save + scan
    // another also leaves the form first, so cancelling the scanner
    // lands on Home, not back on the saved receipt's form.
    // v14: added from a trip -> back to that trip so she sees it there.
    // Otherwise v13 home. Scan another keeps the same trip.
    if (receipt.tripId && data.trips.some((t) => t.id === receipt.tripId)) {
      setScreen({ name: 'trip', id: receipt.tripId });
    } else {
      setScreen({ name: 'home' });
    }
    window.scrollTo(0, 0);
    if (scanAnother) {
      void startScan(CameraSource.Camera, receipt.tripId ?? undefined);
    }
  };

  // ---------- Delete + undo ----------
  const deleteReceipt = (r: Receipt) => {
    update({ ...data, receipts: data.receipts.filter((x) => x.id !== r.id) });
    setUndoReceipt(r);
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => {
      if (r.imagePath) void deletePhoto(r.imagePath);
      setUndoReceipt(null);
    }, 6000);
    setScreen({ name: 'home' });
  };

  const undoDelete = () => {
    if (!undoReceipt) return;
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    update({ ...data, receipts: [undoReceipt, ...data.receipts] });
    setUndoReceipt(null);
  };

  // ---------- Membership ----------
  if (entitled === null) {
    return <div className="app"><p className="center">Loading…</p></div>;
  }
  if (!entitled) {
    return (
      <div className="app">
        <header className="brand"><img className="brand-logo" src={receiptRoamLogo} alt="ReceiptRoam logo" /><div className="brand-text"><h1>ReceiptRoam</h1><p>Scan it. Find it. Done.</p></div></header>
        <section className="card">
          <h2>ReceiptRoam membership</h2>
          <p>ReceiptRoam is a membership app. Your first month is free for everyone. After that, membership is {PREMIUM_PRICES.monthly}, or {PREMIUM_PRICES.yearly}, to keep using ReceiptRoam. Nothing is free after the first month.</p>
          <p>Tap a plan to start your free month. {Capacitor.getPlatform() === 'android' ? 'You can cancel anytime in Google Play.' : 'You can cancel anytime in your App Store account settings.'}</p>
          <div className="row">
            <button className="btn" onClick={async () => { if (await purchase(PRODUCT_IDS.monthly)) setEntitled(true); }}>Monthly — $4.99, first month free</button>
            <button className="btn" onClick={async () => { if (await purchase(PRODUCT_IDS.yearly)) setEntitled(true); }}>Yearly — $49, first month free</button>
            <button className="btn ghost" onClick={async () => { if (await restorePurchases()) setEntitled(true); else flash('No membership found to restore.'); }}>Restore purchases</button>
          </div>
          <p className="hint">{Capacitor.getPlatform() === 'android' ? 'Membership is billed through Google Play. Subscriptions renew automatically unless cancelled in Google Play.' : 'Membership is billed through the App Store. Subscriptions renew automatically unless cancelled in your App Store account settings.'} If you already subscribed on another device, tap “Restore purchases.”</p>
          <p className="hint"><a href={PRIVACY_URL} target="_blank" rel="noreferrer">Privacy Policy</a> · <a href={TERMS_URL} target="_blank" rel="noreferrer">Terms of Use (EULA)</a></p>
          {notice && <p className="notice">{notice}</p>}
        </section>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="brand">
        <img className="brand-logo" src={receiptRoamLogo} alt="ReceiptRoam logo" />
        <div className="brand-text">
          <h1>ReceiptRoam</h1>
          <p>Scan it. Find it. Done.</p>
        </div>
      </header>
      {notice && <p className="notice">{notice}</p>}
      {undoReceipt && (
        <div className="undo-bar">
          <span>Receipt deleted.</span>
          <button className="btn small" onClick={undoDelete}>Undo</button>
        </div>
      )}

      {screen.name === 'home' && (
        <HomeScreen
          data={data}
          busy={busy}
          busyLabel={busyLabel}
          onScan={() => void startScan(CameraSource.Camera)}
          onUpload={() => void startScan(CameraSource.Photos)}
          onManual={startManual}
          onSearch={() => setScreen({ name: 'search' })}
          onTrips={() => setScreen({ name: 'trips' })}
          onMonths={() => setScreen({ name: 'months' })}
          onOpen={(id) => setScreen({ name: 'receipt', id })}
        />
      )}
      {screen.name === 'review' && (
        <ReviewScreen
          draft={screen.draft}
          trips={data.trips}
          onSave={(d, another) => void saveDraft(d, another)}
          onCancel={() => setScreen({ name: 'home' })}
        />
      )}
      {screen.name === 'receipt' && (
        <ReceiptScreen
          receipt={data.receipts.find((r) => r.id === screen.id)}
          trips={data.trips}
          onBack={() => setScreen({ name: 'home' })}
          onTripChange={(tripId) => {
            update({ ...data, receipts: data.receipts.map((r) => (r.id === screen.id ? { ...r, tripId } : r)) });
          }}
          onDelete={deleteReceipt}
          flash={flash}
        />
      )}
      {screen.name === 'trips' && (
        <TripsScreen
          data={data}
          onBack={() => setScreen({ name: 'home' })}
          onOpen={(id) => setScreen({ name: 'trip', id })}
          onCreate={(trip) => update({ ...data, trips: [trip, ...data.trips] })}
        />
      )}
      {screen.name === 'trip' && (
        <TripScreen
          trip={data.trips.find((t) => t.id === screen.id)}
          receipts={data.receipts.filter((r) => r.tripId === screen.id)}
          allReceipts={data.receipts}
          trips={data.trips}
          busy={busy}
          busyLabel={busyLabel}
          onBack={() => setScreen({ name: 'trips' })}
          onOpen={(id) => setScreen({ name: 'receipt', id })}
          onAddScan={() => void startScan(CameraSource.Camera, screen.id)}
          onAddUpload={() => void startScan(CameraSource.Photos, screen.id)}
          onAddManual={() => startManual(screen.id)}
          onAssign={(rid) => { update({ ...data, receipts: data.receipts.map((r) => r.id === rid ? { ...r, tripId: screen.id } : r) }); flash('Receipt added to this trip.'); }}
          onRemove={(rid) => { update({ ...data, receipts: data.receipts.map((r) => r.id === rid ? { ...r, tripId: null } : r) }); flash('Receipt removed from this trip. It is still saved.'); }}
          onEdit={(trip) => { update({ ...data, trips: data.trips.map((t) => t.id === trip.id ? trip : t) }); flash('Trip updated.'); }}
          onDelete={() => {
            update({ trips: data.trips.filter((t) => t.id !== screen.id), receipts: data.receipts.map((r) => r.tripId === screen.id ? { ...r, tripId: null } : r) });
            setScreen({ name: 'trips' }); window.scrollTo(0, 0); flash('Trip deleted. Its receipts are still saved.');
          }}
          flash={flash}
        />
      )}
      {screen.name === 'months' && (
        <MonthsScreen
          data={data}
          onBack={() => setScreen({ name: 'home' })}
          onOpen={(key) => setScreen({ name: 'month', key })}
        />
      )}
      {screen.name === 'month' && (
        <MonthScreen
          monthKey={screen.key}
          receipts={data.receipts.filter((r) => monthKey(r.date) === screen.key)}
          trips={data.trips}
          onBack={() => setScreen({ name: 'months' })}
          onOpen={(id) => setScreen({ name: 'receipt', id })}
          flash={flash}
        />
      )}
      {screen.name === 'search' && (
        <SearchScreen
          data={data}
          onBack={() => setScreen({ name: 'home' })}
          onOpen={(id) => setScreen({ name: 'receipt', id })}
        />
      )}

      <footer className="foot">
        <PremiumSection flash={flash} />
        <CollapsibleCard title="Your data">
          <p>Your receipts live on this device only. Nothing is sent to a server by this app.</p>
          <div className="row">
            <button className="btn ghost" onClick={() => void exportAllZip(data.receipts, data.trips, 'all-receipts').then((n) => flash(`Download ready — ${n} photos included.`))}>Download all my receipts</button>
            <button className="btn ghost" onClick={() => void exportCsv(data.receipts, data.trips, 'all-receipts')}>Send all to Excel</button>
          </div>
        </CollapsibleCard>
        <CollapsibleCard title="Help">
          <ul className="help">
            <li>Tap Scan receipt, point camera at receipt — total, business and date fill automatically. Or tap Upload receipt photo to pick one you already took. Check, then tap Save.</li>
            <li>Find a receipt: type any part of a company or trip name, then tap the matching name that pops up.</li>
            <li>Trips: tap a trip, then Add receipt to scan, upload, type, or pick a receipt you already saved. Edit or delete a trip on its page — deleting a trip never deletes receipts.</li>
            <li>Privacy policy: <a href={PRIVACY_URL} target="_blank" rel="noreferrer">ReceiptRoam Privacy Policy</a>. Terms of use: <a href={TERMS_URL} target="_blank" rel="noreferrer">{TERMS_LABEL}</a>. Support: <a href={SUPPORT_URL} target="_blank" rel="noreferrer">ReceiptRoam Support</a>.</li>
          </ul>
        </CollapsibleCard>
      </footer>
    </div>
  );
}

// Collapsible sections keep the page clean and short; tap the title or
// arrow to open one, tap again to collapse it. Footer sections start
// collapsed; a caller can start one open, control it, or put content
// (e.g. a Back button) above the header so it stays visible either way.
function CollapsibleCard({ title, children, defaultCollapsed = true, collapsed: controlledCollapsed, onCollapsedChange, before }: {
  title: string; children: ReactNode;
  defaultCollapsed?: boolean;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  before?: ReactNode;
}) {
  const [internalCollapsed, setInternalCollapsed] = useState(defaultCollapsed);
  const collapsed = controlledCollapsed ?? internalCollapsed;
  const toggle = () => {
    const next = !collapsed;
    setInternalCollapsed(next);
    onCollapsedChange?.(next);
  };
  return (
    <section className="card">
      {before}
      <button type="button" className="section-head" onClick={toggle} aria-expanded={!collapsed}>
        <span className="section-title">{title}</span>
        <span className="section-arrow" aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
      </button>
      {!collapsed && <div className="section-body">{children}</div>}
    </section>
  );
}

function PremiumSection({ flash }: { flash: (m: string) => void }) {
  return (
    <CollapsibleCard title="Premium">
      <p>First month free on both plans. Then {PREMIUM_PRICES.monthly}, or {PREMIUM_PRICES.yearly}. Cancel anytime.</p>
      <div className="row">
        <button className="btn ghost" onClick={async () => { if (await purchase(PRODUCT_IDS.monthly)) flash('Monthly plan active.'); }}>Monthly — $4.99</button>
        <button className="btn ghost" onClick={async () => { if (await purchase(PRODUCT_IDS.yearly)) flash('Yearly plan active.'); }}>Yearly — $49</button>
        <button className="btn ghost" onClick={async () => { if (await restorePurchases()) flash('Membership restored.'); else flash('No membership found to restore.'); }}>Restore purchases</button>
      </div>
      <p className="hint">{Capacitor.getPlatform() === 'android' ? 'Premium is billed through Google Play. Subscriptions renew automatically unless cancelled in Google Play.' : 'Premium is billed through the App Store. Subscriptions renew automatically unless cancelled in your App Store account settings.'}</p>
      <p className="hint"><a href={PRIVACY_URL} target="_blank" rel="noreferrer">Privacy Policy</a> · <a href={TERMS_URL} target="_blank" rel="noreferrer">Terms of Use (EULA)</a></p>
    </CollapsibleCard>
  );
}

function ReceiptRow({ r, onOpen }: { r: Receipt; onOpen: (id: string) => void }) {
  return (
    <button className="receipt-row" onClick={() => onOpen(r.id)}>
      <span className="rr-main">
        <strong>{cleanMerchantName(r.merchant) || 'Receipt'}</strong>
        <small>{r.date}</small>
      </span>
      <span className="rr-amount">{fmtMoney(r.amount, r.currency)}</span>
    </button>
  );
}

function HomeScreen(props: {
  data: ReceiptRoamData; busy: boolean; busyLabel: string;
  onScan: () => void; onUpload: () => void; onManual: () => void;
  onSearch: () => void; onTrips: () => void; onMonths: () => void;
  onOpen: (id: string) => void;
}) {
  const thisMonth = monthKey(todayIso());
  const monthReceipts = props.data.receipts.filter((r) => monthKey(r.date) === thisMonth);
  const totals = totalsByCurrency(monthReceipts);
  // Latest receipts stays short: newest 3, with Show all for the rest,
  // inside a collapsible section Clare can fold away entirely.
  const [showAllLatest, setShowAllLatest] = useState(false);
  const allReceipts = props.data.receipts;
  const visibleLatest = showAllLatest ? allReceipts : allReceipts.slice(0, 3);
  return (
    <main>
      <button className="search-box" onClick={props.onSearch}>Company or trip name</button>
      <button className="btn big" onClick={props.onScan} disabled={props.busy}>{props.busy ? (props.busyLabel || 'Working…') : '📷 Scan receipt'}</button>
      <p className="hint">Point camera at receipt — total, business and date fill automatically.</p>
      <button className="btn" onClick={props.onUpload} disabled={props.busy}>Upload receipt photo</button>
      <div className="row">
        <button className="btn ghost" onClick={props.onManual}>Type it in</button>
      </div>
      <section className="card">
        <h2>This month</h2>
        {totals.length === 0 ? <p>No receipts yet this month.</p> : totals.map(([cur, total]) => (
          <p key={cur} className="total">{fmtMoney(total, cur)}</p>
        ))}
        <p className="hint">{monthReceipts.length} receipt{monthReceipts.length === 1 ? '' : 's'} in {monthLabel(thisMonth)}</p>
      </section>
      <div className="row">
        <button className="btn" onClick={props.onTrips}>Trips</button>
        <button className="btn" onClick={props.onMonths}>Months</button>
      </div>
      {allReceipts.length > 0 && (
        <CollapsibleCard title={`Latest receipts (${allReceipts.length})`} defaultCollapsed={false}>
          {visibleLatest.map((r) => <ReceiptRow key={r.id} r={r} onOpen={props.onOpen} />)}
          {allReceipts.length > 3 && (
            <button type="button" className="btn ghost show-all-btn" onClick={() => setShowAllLatest((v) => !v)}>
              {showAllLatest ? 'Show less' : `Show all ${allReceipts.length} receipts`}
            </button>
          )}
        </CollapsibleCard>
      )}
    </main>
  );
}

function ReviewScreen(props: {
  draft: DraftReceipt;
  trips: Trip[];
  onSave: (d: DraftReceipt, scanAnother: boolean) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState<DraftReceipt>(props.draft);
  const set = (patch: Partial<DraftReceipt>) => setD((prev) => ({ ...prev, ...patch }));
  return (
    <main>
      <section className="card">
        <h2>{d.manual ? 'Type in a receipt' : 'Check what we read'}</h2>
        {d.imageBase64 && <img className="receipt-photo" src={`data:image/jpeg;base64,${d.imageBase64}`} alt="Receipt" />}
        {!d.manual && d.ocrLines.length === 0 && (
          <p className="hint">We could not read this one automatically. The photo is saved — just type the few fields below.</p>
        )}
        {!d.manual && d.ocrLines.length > 0 && (
          <details className="scan-read"><summary>What the scan read</summary>
            <pre>{d.ocrLines.join('\n')}</pre>
          </details>
        )}
        <label>Company name<input value={d.merchant} onChange={(e) => set({ merchant: e.target.value })} /></label>
        <label>Date of purchase<input type="date" value={d.date} onChange={(e) => set({ date: e.target.value })} /></label>
        <label>Total amount<input inputMode="decimal" value={d.amount} onChange={(e) => set({ amount: e.target.value })} /></label>
        <div className="row">
          <label>Category
            <select value={d.category} onChange={(e) => set({ category: e.target.value })}>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
        </div>
        <label>What was this for? (for work receipts)<input value={d.purpose} onChange={(e) => set({ purpose: e.target.value })} /></label>
        {props.trips.length > 0 && (
          <label>Trip
            <select value={d.tripId ?? ''} onChange={(e) => set({ tripId: e.target.value || null })}>
              <option value="">No trip</option>
              {props.trips.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        )}
        <div className="row">
          <button className="btn" onClick={() => props.onSave(d, false)}>Save</button>
          {!d.manual && <button className="btn ghost" onClick={() => props.onSave(d, true)}>Save + scan another</button>}
          <button className="btn ghost" onClick={props.onCancel}>Cancel</button>
        </div>
      </section>
    </main>
  );
}

function ReceiptScreen(props: {
  receipt: Receipt | undefined;
  trips: Trip[];
  onBack: () => void;
  onTripChange: (tripId: string | null) => void;
  onDelete: (r: Receipt) => void;
  flash: (m: string) => void;
}) {
  const r = props.receipt;
  const [photo, setPhoto] = useState<string | null>(null);
  // v24 (Clare, Dec 31, 2026): safety net — Delete asks Yes/No first,
  // so a receipt is never deleted by accident.
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (r?.imagePath) void loadPhoto(r.imagePath).then(setPhoto);
  }, [r?.imagePath]);
  if (!r) {
    return <main><section className="card"><p>This receipt is gone.</p><button className="btn back-btn" onClick={props.onBack}>Back</button></section></main>;
  }
  return (
    <main>
      <section className="card">
        <button className="btn ghost small back-btn" onClick={props.onBack}>← Back</button>
        {photo && <img className="receipt-photo" src={photo} alt="Receipt" />}
        <h2 className="merchant-title">{cleanMerchantName(r.merchant) || 'Receipt'}</h2>
        <p className="total">{fmtMoney(r.amount, r.currency)}</p>
        <dl className="details">
          <div><dt>Date</dt><dd>{r.date}</dd></div>
          <div><dt>Category</dt><dd>{r.category}</dd></div>
          {r.purpose && <div><dt>What was this for?</dt><dd>{r.purpose}</dd></div>}
          {r.manual && <div><dt>Entry</dt><dd>Typed in by hand (no photo)</dd></div>}
        </dl>
        <label>Trip
          <select value={r.tripId ?? ''} onChange={(e) => props.onTripChange(e.target.value || null)}>
            <option value="">No trip</option>
            {props.trips.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <div className="row">
          <button className="btn" onClick={() => void shareReceiptPhoto(r).then((ok) => { if (!ok) props.flash('No photo to download for this receipt.'); })}>Download</button>
          <button className="btn ghost" onClick={() => void printReceipt(r).then((ok) => { if (!ok) props.flash('No photo to print for this receipt.'); })}>Print</button>
          <button className="btn danger" onClick={() => setConfirmDelete(true)}>Delete</button>
        </div>
      </section>
      {confirmDelete && (
        <div className="confirm-overlay" role="presentation" onClick={() => setConfirmDelete(false)}>
          <div
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-label="Are you sure you want to delete this?"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="confirm-question">Are you sure you want to delete this?</p>
            <div className="row confirm-actions">
              <button className="btn ghost" onClick={() => setConfirmDelete(false)}>No</button>
              <button
                className="btn danger"
                onClick={() => {
                  setConfirmDelete(false);
                  props.onDelete(r);
                }}
              >
                Yes
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function TripsScreen(props: {
  data: ReceiptRoamData;
  onBack: () => void;
  onOpen: (id: string) => void;
  onCreate: (trip: Trip) => void;
}) {
  const [name, setName] = useState('');
  const [start, setStart] = useState(todayIso());
  const [end, setEnd] = useState(todayIso());
  const [kind, setKind] = useState<TripType>('business-trip');
  // Keep this screen short: the trips list can fold away, and the New trip
  // form starts folded — tap its title to open it.
  const [tripsCollapsed, setTripsCollapsed] = useState(false);
  const [newTripCollapsed, setNewTripCollapsed] = useState(true);
  return (
    <main>
      <CollapsibleCard
        title={`Trips (${props.data.trips.length})`}
        collapsed={tripsCollapsed}
        onCollapsedChange={setTripsCollapsed}
        before={<button className="btn ghost small back-btn" onClick={props.onBack}>← Back</button>}
      >
        <p className="hint">Tap a trip to add receipts, edit it, or delete it.</p>
        {props.data.trips.length === 0 && <p>No trips yet. Open New trip below to create one — receipts with dates inside the trip land in it by themselves.</p>}
        {props.data.trips.map((t) => {
          const rs = props.data.receipts.filter((r) => r.tripId === t.id);
          const totals = totalsByCurrency(rs);
          return (
            <button key={t.id} className="receipt-row" onClick={() => props.onOpen(t.id)}>
              <span className="rr-main"><strong>{t.name}</strong><small>{t.startDate} → {t.endDate} · {tripTypeLabel(t.kind)} · {rs.length} receipts</small></span>
              <span className="rr-amount">{totals.map(([c, v]) => fmtMoney(v, c)).join(' · ')}</span><span aria-hidden="true">›</span>
            </button>
          );
        })}
      </CollapsibleCard>
      <CollapsibleCard title="New trip" collapsed={newTripCollapsed} onCollapsedChange={setNewTripCollapsed}>
        <label>Trip name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Hawaii with family" /></label>
        <div className="row">
          <label>First day<input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label>Last day<input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        <label>Trip Type
          <select value={kind} onChange={(e) => setKind(e.target.value as TripType)}>
            {TRIP_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <button className="btn" onClick={() => {
          if (!name.trim()) return;
          props.onCreate({ id: newId(), name: name.trim(), startDate: start, endDate: end, kind, createdAt: Date.now() });
          setName('');
          setKind('business-trip');
          // Fold the form away and show the list with the new trip in it.
          setNewTripCollapsed(true);
          setTripsCollapsed(false);
        }}>Create trip</button>
      </CollapsibleCard>
    </main>
  );
}

function TripScreen(props: {
  trip: Trip | undefined;
  receipts: Receipt[];
  allReceipts: Receipt[];
  trips: Trip[];
  busy: boolean; busyLabel: string;
  onBack: () => void;
  onOpen: (id: string) => void;
  onAddScan: () => void; onAddUpload: () => void; onAddManual: () => void;
  onAssign: (receiptId: string) => void;
  onRemove: (receiptId: string) => void;
  onEdit: (trip: Trip) => void;
  onDelete: () => void;
  flash: (m: string) => void;
}) {
  const t = props.trip;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [kind, setKind] = useState<TripType>('leisure');
  const [showExisting, setShowExisting] = useState(false);
  if (!t) return <main><section className="card"><p>This trip is gone.</p><button className="btn back-btn" onClick={props.onBack}>Back</button></section></main>;
  const sorted = [...props.receipts].sort((a, b) => a.date.localeCompare(b.date));
  const totals = totalsByCurrency(sorted);
  const others = props.allReceipts.filter((r) => r.tripId !== t.id);
  const openEdit = () => { setName(t.name); setStart(t.startDate); setEnd(t.endDate); setKind(normalizeTripType(t.kind)); setEditing(true); };
  return (
    <main>
      <section className="card">
        <button className="btn ghost small back-btn" onClick={props.onBack}>← Trips</button>
        <h2>{t.name}</h2>
        <p className="hint">{t.startDate} → {t.endDate} · {tripTypeLabel(t.kind)} · {sorted.length} receipt{sorted.length === 1 ? '' : 's'}</p>
        {totals.map(([c, v]) => <p key={c} className="total">{fmtMoney(v, c)}</p>)}

        <h3 className="trip-subhead">Add a receipt to this trip</h3>
        <button className="btn big" onClick={props.onAddScan} disabled={props.busy}>{props.busy ? (props.busyLabel || 'Working…') : '📷 Scan receipt'}</button>
        <div className="row">
          <button className="btn" onClick={props.onAddUpload} disabled={props.busy}>Upload photo</button>
          <button className="btn ghost" onClick={props.onAddManual}>Type it in</button>
        </div>
        {others.length > 0 && (
          <>
            <button className="btn ghost" onClick={() => setShowExisting((v) => !v)}>{showExisting ? 'Hide saved receipts' : 'Add a receipt you already saved'}</button>
            {showExisting && others.map((r) => (
              <div key={r.id} className="assign-row">
                <span className="rr-main"><strong>{cleanMerchantName(r.merchant) || 'Receipt'}</strong><small>{r.date} · {fmtMoney(r.amount, r.currency)}{r.tripId ? ' · in another trip' : ''}</small></span>
                <button className="btn small assign-btn" onClick={() => props.onAssign(r.id)}>Add</button>
              </div>
            ))}
          </>
        )}

        <h3 className="trip-subhead">Receipts in this trip</h3>
        {sorted.length === 0
          ? <p>No receipts in this trip yet. Use Add a receipt above.</p>
          : sorted.map((r) => (
            <div key={r.id} className="assign-row">
              <button className="receipt-row assign-main" onClick={() => props.onOpen(r.id)}>
                <span className="rr-main"><strong>{cleanMerchantName(r.merchant) || 'Receipt'}</strong><small>{r.date}</small></span>
                <span className="rr-amount">{fmtMoney(r.amount, r.currency)}</span>
              </button>
              <button className="btn ghost small assign-btn" onClick={() => props.onRemove(r.id)}>Remove</button>
            </div>
          ))}

        {sorted.length > 0 && (
          <div className="row">
            <button className="btn" onClick={() => void exportCsv(sorted, props.trips, t.name.replace(/\s+/g, '-'))}>Send to Excel</button>
            <button className="btn ghost" onClick={() => void exportAllZip(sorted, props.trips, t.name.replace(/\s+/g, '-')).then((n) => props.flash(`Download ready — ${n} photos included.`))}>Download all</button>
          </div>
        )}

        <h3 className="trip-subhead">Fix this trip</h3>
        {!editing ? (
          <div className="row">
            <button className="btn ghost" onClick={openEdit}>Edit trip</button>
            <button className="btn danger" onClick={() => {
              if (window.confirm(`Delete the trip “${t.name}”? Its ${sorted.length} receipt${sorted.length === 1 ? '' : 's'} will stay saved — they just won't be in a trip.`)) props.onDelete();
            }}>Delete trip</button>
          </div>
        ) : (
          <>
            <label>Trip name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <div className="row">
              <label>First day<input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
              <label>Last day<input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
            </div>
            <label>Trip Type
              <select value={kind} onChange={(e) => setKind(e.target.value as TripType)}>
                {TRIP_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            <div className="row">
              <button className="btn" onClick={() => {
                if (!name.trim()) { props.flash('Please add a trip name.'); return; }
                const [a, b] = start <= end ? [start, end] : [end, start];
                props.onEdit({ ...t, name: name.trim(), startDate: a, endDate: b, kind });
                setEditing(false);
              }}>Save changes</button>
              <button className="btn ghost" onClick={() => setEditing(false)}>Cancel</button>
            </div>
          </>
        )}
      </section>
    </main>
  );
}

function MonthsScreen(props: {
  data: ReceiptRoamData;
  onBack: () => void;
  onOpen: (key: string) => void;
}) {
  const months = useMemo(() => {
    const map = new Map<string, Receipt[]>();
    for (const r of props.data.receipts) {
      const k = monthKey(r.date);
      map.set(k, [...(map.get(k) ?? []), r]);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [props.data]);
  return (
    <main>
      <section className="card">
        <button className="btn ghost small back-btn" onClick={props.onBack}>← Back</button>
        <h2>Months</h2>
        {months.length === 0 && <p>No receipts yet.</p>}
        {months.map(([key, rs]) => (
          <button key={key} className="receipt-row" onClick={() => props.onOpen(key)}>
            <span className="rr-main"><strong>{monthLabel(key)}</strong><small>{rs.length} receipts</small></span>
            <span className="rr-amount">{totalsByCurrency(rs).map(([c, v]) => fmtMoney(v, c)).join(' · ')}</span>
          </button>
        ))}
      </section>
    </main>
  );
}

function MonthScreen(props: {
  monthKey: string;
  receipts: Receipt[];
  trips: Trip[];
  onBack: () => void;
  onOpen: (id: string) => void;
  flash: (m: string) => void;
}) {
  const sorted = [...props.receipts].sort((a, b) => a.date.localeCompare(b.date));
  const totals = totalsByCurrency(sorted);
  return (
    <main>
      <section className="card">
        <button className="btn ghost small back-btn" onClick={props.onBack}>← Months</button>
        <h2>{monthLabel(props.monthKey)}</h2>
        {totals.map(([c, v]) => <p key={c} className="total">{fmtMoney(v, c)}</p>)}
        <div className="row">
          <button className="btn" onClick={() => void exportCsv(sorted, props.trips, props.monthKey)}>Send to Excel</button>
          <button className="btn ghost" onClick={() => void exportAllZip(sorted, props.trips, props.monthKey).then((n) => props.flash(`Download ready — ${n} photos included.`))}>Download all</button>
        </div>
        {sorted.map((r) => <ReceiptRow key={r.id} r={r} onOpen={props.onOpen} />)}
      </section>
    </main>
  );
}

function SearchScreen(props: {
  data: ReceiptRoamData;
  onBack: () => void;
  onOpen: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  // v23: ONE search box, but suggestions now cover BOTH company names and
  // trip names. Clare typed "Buena Park" and only receipts appeared below —
  // no matching company name popped up to tap. Typing any part of a name
  // (any word, case-insensitive) now pops up ONLY the matching company /
  // trip names; tapping one filters strictly to that company or trip.
  const [selected, setSelected] = useState<
    | { kind: 'company'; name: string }
    | { kind: 'trip'; id: string; name: string }
    | null
  >(null);
  const [minAmount, setMinAmount] = useState('');
  const [month, setMonth] = useState('');
  const norm = (v: string) => v.trim().toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Contains-match: every typed word must appear somewhere in the name,
  // so "buena", "park", and "buena park" all match "CITY OF BUENA PARK".
  const nameMatches = (name: string, needle: string) => {
    if (!needle) return false;
    const n = norm(name);
    return needle.split(' ').every((w) => n.includes(w));
  };
  const suggestions = useMemo(() => {
    const needle = norm(q);
    if (!needle || selected) return [];
    const companies = new Map<string, { name: string; count: number }>();
    for (const r of props.data.receipts) {
      const display = cleanMerchantName(r.merchant) || 'Receipt';
      if (!nameMatches(display, needle)) continue;
      const key = norm(display);
      const entry = companies.get(key);
      if (entry) entry.count += 1;
      else companies.set(key, { name: display, count: 1 });
    }
    const companyHits = [...companies.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => ({ kind: 'company' as const, name: c.name, count: c.count, detail: '' }));
    const tripHits = props.data.trips
      .filter((t) => nameMatches(t.name, needle))
      .map((t) => ({
        kind: 'trip' as const,
        id: t.id,
        name: t.name,
        count: props.data.receipts.filter((r) => r.tripId === t.id).length,
        detail: `${t.startDate} → ${t.endDate}`,
      }));
    return [...companyHits, ...tripHits].slice(0, 8);
  }, [props.data, q, selected]);
  const results = useMemo(() => {
    const needle = norm(q);
    const min = parseFloat(minAmount);
    return props.data.receipts.filter((r) => {
      if (selected?.kind === 'company') {
        // Strict: only receipts from the exact company she tapped.
        if (norm(cleanMerchantName(r.merchant) || 'Receipt') !== norm(selected.name)) return false;
      } else if (selected?.kind === 'trip') {
        // Strict: only receipts assigned to the exact trip she tapped.
        if (r.tripId !== selected.id) return false;
      } else if (needle) {
        const trip = props.data.trips.find((t) => t.id === r.tripId);
        const companyHit = nameMatches(cleanMerchantName(r.merchant) || 'Receipt', needle);
        const tripHit = !!trip && nameMatches(trip.name, needle);
        if (!companyHit && !tripHit) return false;
      }
      if (Number.isFinite(min) && r.amount < min) return false;
      if (month && monthKey(r.date) !== month) return false;
      return true;
    });
  }, [props.data, q, selected, minAmount, month]);
  return (
    <main>
      <section className="card">
        <button className="btn ghost small back-btn" onClick={props.onBack}>← Back</button>
        <h2>Find a receipt</h2>
        <div className="trip-search">
          <label>Company or trip name
            <input
              value={q}
              onChange={(e) => { setQ(e.target.value); setSelected(null); }}
              placeholder="Start typing, e.g. Buena Park"
              autoComplete="off"
              autoFocus
            />
          </label>
          {suggestions.length > 0 && (
            <div className="trip-suggestions" role="listbox" aria-label="Matching company and trip names">
              {suggestions.map((sug) => (
                <button
                  key={sug.kind === 'trip' ? `trip-${sug.id}` : `company-${norm(sug.name)}`}
                  type="button"
                  className="trip-suggestion"
                  onClick={() => {
                    setQ(sug.name);
                    setSelected(sug.kind === 'trip'
                      ? { kind: 'trip', id: sug.id, name: sug.name }
                      : { kind: 'company', name: sug.name });
                  }}
                >
                  <strong>{sug.name}</strong>
                  <small>{sug.kind === 'trip' ? 'Trip' : 'Company'}{sug.detail ? ` · ${sug.detail}` : ''} · {sug.count} receipt{sug.count === 1 ? '' : 's'}</small>
                </button>
              ))}
            </div>
          )}
          {q && (
            <button type="button" className="btn ghost small" onClick={() => { setQ(''); setSelected(null); }}>
              Clear search
            </button>
          )}
        </div>
        <div className="row">
          <label>Amount over<input inputMode="decimal" value={minAmount} onChange={(e) => setMinAmount(e.target.value)} /></label>
          <label>Month<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        </div>
        <p className="hint">{results.length} found{q && results.length === 0 ? ' — try any part of the company or trip name' : ''}</p>
        {results.map((r) => <ReceiptRow key={r.id} r={r} onOpen={props.onOpen} />)}
      </section>
    </main>
  );
}
