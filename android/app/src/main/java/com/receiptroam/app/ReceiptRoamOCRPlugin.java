package com.receiptroam.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * On-device OCR for ReceiptRoam Android (Google ML Kit, bundled model —
 * no server, no data leaves the phone). Mirrors the iOS ReceiptRoamOCR
 * Swift bridge: recognize({base64}) -> {lines: string[]}.
 *
 * Lines are rebuilt into visual rows by bounding-box vertical overlap
 * (same approach as the iOS Build 6 fix) so a label and its amount on
 * the same receipt row stay on one line for receiptParser.ts.
 *
 * UNTESTED on a real device until Clare scans a receipt with the preview.
 */
@CapacitorPlugin(name = "ReceiptRoamOCR")
public class ReceiptRoamOCRPlugin extends Plugin {

    private static class Item {
        final String text;
        final Rect box;
        Item(String text, Rect box) { this.text = text; this.box = box; }
    }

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
            InputImage image = InputImage.fromBitmap(bitmap, 0);
            TextRecognizer recognizer =
                    TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
            recognizer.process(image)
                    .addOnSuccessListener(result -> {
                        JSObject ret = new JSObject();
                        JSArray lines = new JSArray();
                        for (String line : rebuildRows(result)) lines.put(line);
                        ret.put("lines", lines);
                        call.resolve(ret);
                    })
                    .addOnFailureListener(e ->
                            call.reject("Text recognition failed: " + e.getMessage()));
        } catch (Exception e) {
            call.reject("Text recognition failed: " + e.getMessage());
        }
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
