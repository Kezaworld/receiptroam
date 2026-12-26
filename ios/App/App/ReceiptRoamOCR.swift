// ReceiptRoamOCR — on-device receipt text recognition bridge for ReceiptRoam.
//
// STATUS: WRITTEN ON A LINUX VM — NOT YET COMPILED. This file has not been
// built with Xcode, not run on a Mac, and not tested on a real iPhone.
// MAC BUILD STEP (required): this file is wired into the App target in
// project.pbxproj (Dec 6, 2026) — confirm it appears in the App target's
// Compile Sources on the Mac. Also register the plugin class name "ReceiptRoamOCR" in
// capacitor.config.json packageClassList after every `npx cap sync ios`
// (sync otherwise wipes it).
//
// What it does:
// - JavaScript calls ReceiptRoamOCR.recognize({ base64 }) with a JPEG/PNG
//   image encoded as base64 (see src/lib/ocr.ts).
// - This bridge decodes the image and runs Apple's Vision framework
//   (VNRecognizeTextRequest) entirely ON THE DEVICE. No image, no text,
//   and no receipt data ever leaves the phone — there is no server.
// - It returns { lines: [String] } — the recognized text lines in reading
//   order (top to bottom). The JavaScript parser (parseReceipt in ocr.ts)
//   turns those lines into merchant / date / amount / receipt number.
// - If recognition fails or finds nothing, it resolves with an empty lines
//   array instead of rejecting, so the app can fall back to saving the
//   photo and letting the user type the fields by hand. A receipt is
//   never lost to a bad scan.
//
// Vision settings chosen for paper receipts:
// - recognitionLevel .accurate (receipts are dense small print).
// - usesLanguageCorrection true (helps with merchant names).
// - automaticallyDetectsLanguage true (receipts come in many languages).

import Foundation
import Capacitor
import Vision
import UIKit

@objc(ReceiptRoamOCR)
public class ReceiptRoamOCR: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ReceiptRoamOCR"
    public let jsName = "ReceiptRoamOCR"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "recognize", returnType: CAPPluginReturnPromise),
    ]

    @objc func recognize(_ call: CAPPluginCall) {
        guard let base64 = call.getString("base64"), !base64.isEmpty else {
            call.reject("Missing base64 image data")
            return
        }
        // Accept a bare base64 string or a data: URL prefix.
        let cleanBase64: String
        if let commaIndex = base64.firstIndex(of: ",") {
            cleanBase64 = String(base64[base64.index(after: commaIndex)...])
        } else {
            cleanBase64 = base64
        }
        guard let imageData = Data(base64Encoded: cleanBase64),
              let uiImage = UIImage(data: imageData),
              let cgImage = uiImage.cgImage else {
            call.reject("Could not decode image data")
            return
        }

        let request = VNRecognizeTextRequest { [weak call] request, error in
            if error != nil {
                // Never fail the scan: resolve empty so the app falls back
                // to save-the-photo + manual entry.
                call?.resolve(["lines": [String]()])
                return
            }
            let observations = (request.results as? [VNRecognizedTextObservation]) ?? []
            // Reconstruct ROWS: label (left) and amount (right column) are
            // separate observations on the same row. Group by vertical
            // overlap, sort left-to-right within a row, join with two
            // spaces so parser sees "Tax  0.82" / "PUW Total  10.20".
            // Vision boundingBox origin is bottom-left (larger Y = higher).
            let items: [(text: String, box: CGRect)] = observations.compactMap { o in
                guard let c = o.topCandidates(1).first else { return nil }
                let t = c.string.trimmingCharacters(in: .whitespacesAndNewlines)
                return t.isEmpty ? nil : (t, o.boundingBox)
            }.sorted { $0.box.midY > $1.box.midY }
            var rows: [[(text: String, box: CGRect)]] = []
            for item in items {
                if let idx = rows.indices.last,
                   let first = rows[idx].first,
                   abs(first.box.midY - item.box.midY) < max(first.box.height, item.box.height) * 0.6 {
                    rows[idx].append(item)
                } else { rows.append([item]) }
            }
            let lines: [String] = rows.map { row in
                row.sorted { $0.box.minX < $1.box.minX }.map(\.text).joined(separator: "  ")
            }
            call?.resolve(["lines": lines])
        }
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false // correction corrupts numbers/labels on receipts
        request.minimumTextHeight = 0.005 // small receipt print; default misses tax/total lines
        request.customWords = ["Subtotal", "PUW", "Tax", "Total", "Amount Due"]
        // automaticallyDetectsLanguage needs iOS 16+; deployment target is
        // iOS 15, so guard it and fall back to English on older devices.
        if #available(iOS 16.0, *) {
            request.automaticallyDetectsLanguage = true
        } else {
            request.recognitionLanguages = ["en-US"]
        }

        // Respect the photo's orientation so sideways receipts still read.
        // NOTE: UIImage.Orientation and CGImagePropertyOrientation use
        // DIFFERENT raw values, so map case by case — never rawValue.
        let orientation: CGImagePropertyOrientation
        switch uiImage.imageOrientation {
        case .up: orientation = .up
        case .down: orientation = .down
        case .left: orientation = .left
        case .right: orientation = .right
        case .upMirrored: orientation = .upMirrored
        case .downMirrored: orientation = .downMirrored
        case .leftMirrored: orientation = .leftMirrored
        case .rightMirrored: orientation = .rightMirrored
        @unknown default: orientation = .up
        }
        let handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try handler.perform([request])
            } catch {
                call.resolve(["lines": [String]()])
            }
        }
    }
}
