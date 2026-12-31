package com.receiptroam.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * On-device OCR + document scanner for ReceiptRoam Android (Google ML Kit
 * — no server, no data leaves the phone). Mirrors the iOS ReceiptRoamOCR
 * Swift bridge: recognize({base64}) -> {lines: string[]}.
 *
 * v9 freeze fix (Clare, Dec 30, 2026): scanner clipped her receipt
 * perfectly, then the app froze on "Opening camera…". Causes fixed:
 * pending scanner call now setKeepAlive(true) so its callback survives
 * the scanner activity; scanner image is downscaled/recompressed on a
 * background thread before base64 (full-size JPEG over the bridge could
 * hang the UI); OCR after the scanner is ONE pass (already straightened)
 * on a downscaled bitmap; every path (result/cancel/error/timeout)
 * resolves or rejects exactly once.
 *
 * v8 (Clare, Dec 30, 2026): her Amazon slip was scanned SIDEWAYS — date
 * read, company blank, wrong total — because rows were rebuilt from a
 * 90°-rotated image. recognize() now tries rotations 0/90/270/180 and
 * keeps the result scoring highest on receipt keywords (total / paid /
 * amazon / date / money tokens). scanDocument() opens the ML Kit
 * Document Scanner (edge detection, crop to the receipt, straighten —
 * a real scanner frame, not a plain photo) and returns the cropped
 * page as base64 JPEG; JS falls back to the plain camera if the
 * scanner is unavailable on the device.
 */
// v10 ROOT CAUSE (Clare, Dec 30, 2026): Capacitor Bridge.onActivityResult
// only routes a result to a plugin whose @CapacitorPlugin annotation
// DECLARES the request code (getPluginWithRequestCode). v8/v9 launched
// the ML Kit scanner with a custom code but never declared it, so the
// scanner result was silently dropped and handleOnActivityResult was
// NEVER called — freeze on "Opening scanner…" until timeout. ML Kit
// gives an IntentSender (not an Intent), so the legacy requestCodes
// declaration is the correct official Capacitor path here.
@CapacitorPlugin(name = "ReceiptRoamOCR", requestCodes = {ReceiptRoamOCRPlugin.SCAN_REQUEST})
public class ReceiptRoamOCRPlugin extends Plugin {

    static final int SCAN_REQUEST = 0x5252; // "RR"
    private static final long SCAN_TIMEOUT_MS = 180_000;
    private static final long OCR_PASS_TIMEOUT_MS = 8_000;
    private static final int MAX_IMAGE_DIM = 2000;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private PluginCall pendingScanCall;
    private Runnable pendingScanTimeout;

    private static class Item {
        final String text;
        final Rect box;
        Item(String text, Rect box) { this.text = text; this.box = box; }
    }

    // ---------- Document scanner (crop/straighten to receipt size) ----------

    @PluginMethod
    public void scanDocument(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("scanner_unavailable");
            return;
        }
        if (pendingScanCall != null) {
            call.reject("scanner_unavailable");
            return;
        }
        GmsDocumentScannerOptions options =
                new GmsDocumentScannerOptions.Builder()
                        .setGalleryImportAllowed(false)
                        .setPageLimit(1)
                        .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
                        .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
                        .build();
        // v9: keep the callback alive across the scanner activity —
        // without this the JS promise could never settle (freeze).
        call.setKeepAlive(true);
        pendingScanCall = call;
        pendingScanTimeout = () -> rejectPendingScan("scanner_timeout");
        mainHandler.postDelayed(pendingScanTimeout, SCAN_TIMEOUT_MS);
        try {
            GmsDocumentScanning.getClient(options)
                    .getStartScanIntent(activity)
                    .addOnSuccessListener(intentSender -> {
                        try {
                            activity.startIntentSenderForResult(
                                    intentSender, SCAN_REQUEST, null, 0, 0, 0);
                        } catch (Exception e) {
                            rejectPendingScan("scanner_unavailable");
                        }
                    })
                    .addOnFailureListener(e -> rejectPendingScan("scanner_unavailable"))
                    .addOnCanceledListener(() -> rejectPendingScan("cancelled"));
        } catch (Exception e) {
            rejectPendingScan("scanner_unavailable");
        }
    }

    /** Settle the pending scanner call exactly once, whatever happened. */
    private PluginCall takePendingScanCall() {
        PluginCall call = pendingScanCall;
        pendingScanCall = null;
        if (pendingScanTimeout != null) {
            mainHandler.removeCallbacks(pendingScanTimeout);
            pendingScanTimeout = null;
        }
        if (call != null) call.setKeepAlive(false);
        return call;
    }

    private void rejectPendingScan(String message) {
        PluginCall call = takePendingScanCall();
        if (call != null) call.reject(message);
    }

    @Override
    protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
        super.handleOnActivityResult(requestCode, resultCode, data);
        Log.d("ReceiptRoam", "scan activity result rc=" + requestCode
                + " result=" + resultCode);
        if (requestCode != SCAN_REQUEST) return;
        // Tell JS immediately: switch label to "Reading receipt…" and
        // start the short post-return watchdog (never stuck >15s).
        JSObject stage = new JSObject();
        stage.put("stage", "returned");
        notifyListeners("scanStage", stage);
        PluginCall call = takePendingScanCall();
        if (call == null) return;
        if (resultCode != Activity.RESULT_OK || data == null) {
            call.reject("cancelled");
            return;
        }
        final Uri uri;
        try {
            GmsDocumentScanningResult result =
                    GmsDocumentScanningResult.fromActivityResultIntent(data);
            if (result == null || result.getPages() == null
                    || result.getPages().isEmpty()) {
                call.reject("scanner_unavailable");
                return;
            }
            uri = result.getPages().get(0).getImageUri();
        } catch (Exception e) {
            Log.e("ReceiptRoam", "scan result parse failed", e);
            call.reject("scanner_error");
            return;
        }
        // Read + downscale + recompress OFF the main thread: a full-size
        // scanner JPEG as base64 over the bridge can hang the UI (v9).
        new Thread(() -> {
            try {
                Bitmap bitmap;
                try (InputStream in = getContext().getContentResolver()
                        .openInputStream(uri)) {
                    if (in == null) throw new IllegalStateException("no image");
                    bitmap = BitmapFactory.decodeStream(in);
                }
                if (bitmap == null) throw new IllegalStateException("no image");
                bitmap = downscale(bitmap);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                bitmap.compress(Bitmap.CompressFormat.JPEG, 82, out);
                JSObject ret = new JSObject();
                ret.put("base64",
                        Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                call.resolve(ret);
            } catch (Exception e) {
                Log.e("ReceiptRoam", "scan image read failed", e);
                call.reject("scanner_error");
            }
        }, "receiptroam-scan-read").start();
    }

    private Bitmap downscale(Bitmap bitmap) {
        int w = bitmap.getWidth(), h = bitmap.getHeight();
        int max = Math.max(w, h);
        if (max <= MAX_IMAGE_DIM) return bitmap;
        float scale = (float) MAX_IMAGE_DIM / max;
        return Bitmap.createScaledBitmap(bitmap,
                Math.round(w * scale), Math.round(h * scale), true);
    }

    // ---------- OCR with rotation retry ----------

    @PluginMethod
    public void recognize(PluginCall call) {
        String base64 = call.getString("base64");
        if (base64 == null || base64.isEmpty()) {
            call.reject("No image provided");
            return;
        }
        // v9: scanner images arrive cropped/straightened — ONE pass.
        // Rotation loop only for upload/plain-camera photos.
        boolean singlePass = Boolean.TRUE.equals(call.getBoolean("singlePass", false));
        new Thread(() -> {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bitmap == null) {
                    call.reject("Could not read image");
                    return;
                }
                bitmap = downscale(bitmap);
                TextRecognizer recognizer = TextRecognition.getClient(
                        TextRecognizerOptions.DEFAULT_OPTIONS);
                int[] rotations = singlePass
                        ? new int[]{0} : new int[]{0, 90, 270, 180};
                tryRotation(recognizer, bitmap, rotations, 0, null, -1, call);
            } catch (Exception e) {
                call.reject("Text recognition failed: " + e.getMessage());
            }
        }, "receiptroam-ocr").start();
    }

    private void tryRotation(TextRecognizer recognizer, Bitmap bitmap,
                             int[] rotations, int idx,
                             List<String> bestLines, int bestScore,
                             PluginCall call) {
        if (idx >= rotations.length) {
            try { recognizer.close(); } catch (Exception ignored) {}
            resolveLines(call, bestLines);
            return;
        }
        Bitmap rotated = rotations[idx] == 0 ? bitmap : rotate(bitmap, rotations[idx]);
        // Per-pass hard timeout: a hung ML Kit pass moves on / settles.
        AtomicBoolean settled = new AtomicBoolean(false);
        Runnable timeout = () -> {
            if (settled.compareAndSet(false, true)) {
                tryRotation(recognizer, bitmap, rotations, idx + 1,
                        bestLines, bestScore, call);
            }
        };
        mainHandler.postDelayed(timeout, OCR_PASS_TIMEOUT_MS);
        recognizer.process(InputImage.fromBitmap(rotated, 0))
                .addOnSuccessListener(result -> {
                    mainHandler.removeCallbacks(timeout);
                    if (!settled.compareAndSet(false, true)) return;
                    List<String> lines = rebuildRows(result);
                    int score = receiptScore(lines);
                    List<String> nextBest = score > bestScore ? lines : bestLines;
                    int nextScore = Math.max(score, bestScore);
                    if (idx == 0 && (rotations.length == 1 || score >= 10)) {
                        try { recognizer.close(); } catch (Exception ignored) {}
                        resolveLines(call, lines);
                        return;
                    }
                    tryRotation(recognizer, bitmap, rotations, idx + 1,
                            nextBest, nextScore, call);
                })
                .addOnFailureListener(e -> {
                    mainHandler.removeCallbacks(timeout);
                    if (!settled.compareAndSet(false, true)) return;
                    if (idx == rotations.length - 1 && bestLines == null) {
                        try { recognizer.close(); } catch (Exception ignored) {}
                        call.reject("Text recognition failed: " + e.getMessage());
                    } else {
                        tryRotation(recognizer, bitmap, rotations, idx + 1,
                                bestLines, bestScore, call);
                    }
                })
                .addOnCanceledListener(() -> {
                    mainHandler.removeCallbacks(timeout);
                    if (settled.compareAndSet(false, true)) {
                        tryRotation(recognizer, bitmap, rotations, idx + 1,
                                bestLines, bestScore, call);
                    }
                });
    }

    private void resolveLines(PluginCall call, List<String> lines) {
        JSObject ret = new JSObject();
        JSArray arr = new JSArray();
        if (lines != null) for (String line : lines) arr.put(line);
        ret.put("lines", arr);
        call.resolve(ret);
    }

    private Bitmap rotate(Bitmap bitmap, int degrees) {
        Matrix matrix = new Matrix();
        matrix.postRotate(degrees);
        return Bitmap.createBitmap(bitmap, 0, 0,
                bitmap.getWidth(), bitmap.getHeight(), matrix, true);
    }

    private static final Pattern MONEY = Pattern.compile("\\d+\\.\\d{2}\\b");
    private static final Pattern DATE = Pattern.compile(
            "\\b\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}\\b"
                    + "|\\b(january|february|march|april|may|june|july|august"
                    + "|september|october|november|december)\\s+\\d{1,2}",
            Pattern.CASE_INSENSITIVE);
    private static final String[] KEYWORDS = {
            "total", "subtotal", "paid", "amazon", "order", "tax",
            "amount", "receipt", "due", "visa", "mastercard",
    };

    /** Receipt-likeness of an OCR result; rotated reads score low. */
    private int receiptScore(List<String> lines) {
        String text = String.join("\n", lines).toLowerCase(Locale.US);
        int score = 0;
        for (String kw : KEYWORDS) if (text.contains(kw)) score += 2;
        java.util.regex.Matcher m = MONEY.matcher(text);
        int money = 0;
        while (m.find() && money < 6) money++;
        score += money;
        if (DATE.matcher(text).find()) score += 3;
        // Label+amount on the SAME line = upright row rebuild worked.
        for (String line : lines) {
            String l = line.toLowerCase(Locale.US);
            if ((l.contains("total") || l.contains("paid"))
                    && MONEY.matcher(l).find()) score += 4;
        }
        return score;
    }

    /** Group ML Kit lines into visual rows by vertical overlap, left-to-right. */
    private List<String> rebuildRows(Text result) {
        List<Item> items = new ArrayList<>();
        for (Text.TextBlock block : result.getTextBlocks()) {
            for (Text.Line line : block.getLines()) {
                Rect box = line.getBoundingBox();
                String text = line.getText() == null ? "" : line.getText().trim();
                if (box != null && !text.isEmpty()) items.add(new Item(text, box));
            }
        }
        items.sort(Comparator.comparingInt(i -> i.box.centerY()));

        List<List<Item>> rows = new ArrayList<>();
        for (Item item : items) {
            List<Item> best = null;
            for (List<Item> row : rows) {
                Rect r = row.get(0).box;
                int overlap = Math.min(r.bottom, item.box.bottom)
                        - Math.max(r.top, item.box.top);
                int minHeight = Math.min(r.height(), item.box.height());
                if (minHeight > 0 && overlap > minHeight / 2) { best = row; break; }
            }
            if (best == null) {
                best = new ArrayList<>();
                rows.add(best);
            }
            best.add(item);
        }
        rows.sort(Comparator.comparingInt(r -> r.get(0).box.centerY()));

        List<String> lines = new ArrayList<>();
        for (List<Item> row : rows) {
            row.sort(Comparator.comparingInt(i -> i.box.left));
            StringBuilder sb = new StringBuilder();
            for (Item item : row) {
                if (sb.length() > 0) sb.append("  ");
                sb.append(item.text);
            }
            lines.add(sb.toString());
        }
        return lines;
    }
}
