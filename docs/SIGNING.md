# Code signing

Unsigned Windows `.exe` files trigger SmartScreen ("Windows protected your PC") and many antivirus
warnings; unsigned Mac apps will not open at all on current macOS. Sign every public build.

## Windows

1. Buy a code-signing certificate (OV is cheaper, EV removes SmartScreen warnings faster) or use a
   cloud signing service. Export it as a `.pfx`.
2. Build with the certificate in the environment (never commit it):

   ```powershell
   $env:CSC_LINK = "C:\secure\scorpion-cert.pfx"
   $env:CSC_KEY_PASSWORD = "the-password"
   npm run build:win:public
   ```
   electron-builder signs automatically when `CSC_LINK` is set.
3. Check: right-click the `.exe` -> Properties -> Digital Signatures.

## macOS

Needs an Apple Developer account. `package.json` already enables the hardened runtime and the
microphone entitlement (`build/entitlements.mac.plist`). Set `CSC_LINK` / `CSC_KEY_PASSWORD` for the
Developer ID certificate and notarize (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`),
then `npm run build:mac`. This path is configured but has not been run on a Mac.

## Notes

- The Windows build is a portable `.exe`; signing it is still worthwhile. Consider the NSIS installer
  (`npm run build:installer`) for a normal install experience.
- electron-builder 24 is kept on purpose: newer majors move some `win` options and need config edits.
