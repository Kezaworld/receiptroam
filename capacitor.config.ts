import type { CapacitorConfig } from '@capacitor/core';

const config: CapacitorConfig = {
  appId: 'com.receiptroam.app',
  appName: 'ReceiptRoam',
  webDir: 'dist',
  backgroundColor: '#FAF6F0',
  ios: {
    // First binary must be built with Xcode 26 / iOS 26 SDK (Apple rule since 28 Apr 2026).
    // Signing is NOT configured here — it uses the App Store Connect API key integration
    // in Codemagic, never Clare's Apple password or 2FA code.
    // Native plugins in this project: Preferences, Filesystem, Camera, Share, and the
    // ReceiptRoamStoreKit + ReceiptRoamOCR Swift bridges (ios/App/App/).
    contentInset: 'automatic',
  },
};

export default config;
