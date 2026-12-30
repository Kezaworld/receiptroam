# ReceiptRoam Android / Samsung — started Dec 29, 2026 (Clare approved, not waiting for Apple)

- Capacitor Android added, appId com.receiptroam.app, min/target from Capacitor 7 defaults.
- OCR: ReceiptRoamOCRPlugin.java — Google ML Kit Text Recognition (bundled model, on-device),
  recognize({base64}) -> {lines}, rows rebuilt by bounding-box overlap (same approach as iOS Build 6).
  Reuses src/lib/receiptParser.ts unchanged. UNTESTED on device — Clare scan test decides.
- Billing: ReceiptRoamStoreKitPlugin.java — Play Billing 7.1.1, same JS interface as iOS
  (purchase/restore/getEntitlement -> {active}), products com.receiptroam.app.monthly $4.99 /
  com.receiptroam.app.yearly $49, first month free trial offer must be configured in Play Console.
  Products do not exist in Play Console yet; purchase will fail until created (preview unlock covers testing).
- Preview unlock: VITE_RECEIPTROAM_PREVIEW=1 only in android-preview-apk workflow; never in release.
- Preview signature: android/preview.p12 fixed preview-only key + time-based versionCode,
  so test builds update over each other (tap Update, data stays). Never for Play release.
- Icons: generated from ReceiptRoam iOS AppIcon (1024) only. No AllinView/Keza Split assets or strings
  (guard grep in Codemagic workflow). Adaptive-icon foreground is full-bleed; may crop on some launchers.
- Store wording platform-aware: Google Play on Android, App Store on iOS.
- Codemagic: android-preview-apk + android-release-aab (unsigned) workflows added, free tier mac_mini_m2.
- NOT submitted anywhere. Google Play identity verification pending (Clare, Dec 30).
- Next: commit to Kezaworld/receiptroam, run android-preview-apk, Clare installs + scans a real receipt
  (check company/amount/tax/date auto-fill, "What the scan read"), fix from her screenshot if needed.
