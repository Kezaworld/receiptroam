package com.receiptroam.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.net.Uri;
import android.util.Base64;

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
import java.util.regex.Pattern;

/**
 * On-device OCR + document scanner for ReceiptRoam Android (Google ML Kit
 * — no server, no data leaves the phone). Mirrors the iOS ReceiptRoamOCR
 * Swift bridge: recognize({base64}) -> {lines: string[]}.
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
@CapacitorPlugin(name = "ReceiptRoamOCR")
public class ReceiptRoamOCRPlugin extends Plugin {

    private static final int SCAN_REQUEST = 0x5252; // "RR"
    private PluginCall pendingScanCall;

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
        GmsDocumentScannerOptions options =
                new GmsDocumentScannerOptions.Builder()
                        .setGalleryImportAllowed(false)
                        .setPageLimit(1)
                        .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
                        .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
                        .build();
        pendingScanCall = call;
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
                .addOnFailureListener(e -> rejectPendingScan("scanner_unavailable"));
    }

    private void rejectPendingScan(String message) {
        if (pendingScanCall != null) {
            pendingScanCall.reject(message);
            pendingScanCall = null;
        }
    }

    @Override
    protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
        super.handleOnActivityResult(requestCode, resultCode, data);
        if (requestCode != SCAN_REQUEST || pendingScanCall == null) return;
        PluginCall call = pendingScanCall;
        pendingScanCall = null;
        if (resultCode != Activity.RESULT_OK || data == null) {
            call.reject("cancelled");
            return;
        }
        try {
            GmsDocumentScanningResult result =
                    GmsDocumentScanningResult.fromActivityResultIntent(data);
            if (result == null || result.getPages() == null
                    || result.getPages().isEmpty()) {
                call.reject("scanner_unavailable");
                return;
            }
            Uri uri = result.getPages().get(0).getImageUri();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = getContext().getContentResolver()
                    .openInputStream(uri)) {
                if (in == null) throw new IllegalStateException("no image");
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            JSObject ret = new JSObject();
            ret.put("base64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("scanner_unavailable");
        }
    }

    // ---------- OCR with rotation retry ----------

    @PluginMethod
    public void recognize(PluginCall call) {
        String base64 = call.getString("base64");
        if (base64 == null || base64.isEmpty()) {
            call.reject("No image provided");
            return;
        }
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            if (bitmap == null) {
                call.reject("Could not read image");
                return;
            }
            TextRecognizer recognizer =
                    TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
            tryRotation(recognizer, bitmap, new int[]{0, 90, 270, 180}, 0,
                    null, -1, call);
        } catch (Exception e) {
            call.reject("Text recognition failed: " + e.getMessage());
        }
    }

    private void tryRotation(TextRecognizer recognizer, Bitmap bitmap,
                             int[] rotations, int idx,
                             List<String> bestLines, int bestScore,
                             PluginCall call) {
        if (idx >= rotations.length) {
            resolveLines(call, bestLines);
            return;
        }
        Bitmap rotated = rotations[idx] == 0 ? bitmap : rotate(bitmap, rotations[idx]);
        recognizer.process(InputImage.fromBitmap(rotated, 0))
                .addOnSuccessListener(result -> {
                    List<String> lines = rebuildRows(result);
                    int score = receiptScore(lines);
                    List<String> nextBest = score > bestScore ? lines : bestLines;
                    int nextScore = Math.max(score, bestScore);
                    // Strong upright read: stop early, don't burn time.
                    if (idx == 0 && score >= 10) {
                        resolveLines(call, lines);
                        return;
                    }
                    tryRotation(recognizer, bitmap, rotations, idx + 1,
                            nextBest, nextScore, call);
                })
                .addOnFailureListener(e -> {
                    if (idx == rotations.length - 1 && bestLines == null) {
                        call.reject("Text recognition failed: " + e.getMessage());
                    } else {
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
