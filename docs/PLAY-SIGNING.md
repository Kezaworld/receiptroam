# ReceiptRoam — Play upload signing (prepared Dec 31, 2026)

## What exists
- Separate upload keystore (PKCS12, RSA 4096, 25-year cert, CN/O=Keza World Adventures):
  `~/workspace/signing-keys/receiptroam/receiptroam-upload.p12` (chmod 600, NOT in repo, never commit)
- Passwords: `~/workspace/signing-keys/receiptroam/keystore-password.txt` and
  `key-password.txt` (chmod 600; PKCS12 uses one password for store+key, files match).
  Never paste passwords into chat, GitHub, or this doc.
- Key alias: `receiptroam-upload`
- Public cert: `~/workspace/signing-keys/receiptroam/upload-certificate.pem`
- Package: `com.receiptroam.app` · Codemagic app id: `6b16119e6a733ed5d5ade804` · workflow: `android-release-aab`

## One-time Codemagic setup (browser, Clare/MC)
1. Codemagic > ReceiptRoam app > Team settings / Code signing identities > Android keystores > Add keystore.
2. Upload `receiptroam-upload.p12`, reference name EXACTLY `receiptroam_upload`.
3. Enter keystore password + key password from the local 600 files above, key alias `receiptroam-upload`.
   (Entering these in Codemagic UI is the only place they go; do not commit them.)
4. Upload changed files to GitHub main: `codemagic.yaml`, `android/app/build.gradle`,
   `.gitignore`, `docs/PLAY-SIGNING.md` (package zip provided; keystore NOT in zip).
5. Run workflow `android-release-aab`. It fails fast if signing env is missing,
   builds with NO preview flag, and verifies the AAB signature (jarsigner + META-INF).
6. Download `app-release.aab` artifact. Upload to Play Console internal/closed track
   only with Clare's approval. Enroll in Play App Signing on first upload (Google holds
   the app signing key; this keystore is the upload key — if lost, request upload-key reset).

## Rules
- Preview keystore is preview-only; never sign Play releases with it.
- Back up the .p12 + password files somewhere safe offline (losing them blocks updates
  until Google resets the upload key).
- Nothing publish/submit without Clare's explicit approval.
