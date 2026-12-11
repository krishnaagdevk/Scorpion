# Assets Directory

This folder stores application icons and visual packaging assets referenced by [package.json](../package.json).

---

## Active Application Icons

| File | Usage | Referenced In |
| :--- | :--- | :--- |
| `scorpion.ico` | Windows application, portable `.exe`, NSIS installer & uninstaller icon | `build.win.icon`, `build.portable.icon`, `build.nsis.*` in `package.json` |
| `scorpion.png` | macOS & Linux application package icon | `build.mac.icon`, `build.linux.icon` in `package.json` |

*(Any legacy icon files not referenced in `package.json` are unused by default builds.)*

---

## Generating or Updating Icons

Scorpion includes a lightweight PNG-to-ICO converter at [scripts/png-to-ico.js](../scripts/png-to-ico.js):

1. Place a square PNG (recommended **256×256** or **512×512** RGBA with transparent background) at `assets/scorpion.png`.
2. Convert it to Windows `.ico` format:
   ```bash
   node scripts/png-to-ico.js assets/scorpion.png assets/scorpion.ico
   ```
3. Package the app to embed the updated icon:
   ```bash
   npm run build:win
   ```

For more packaging options, see [BUILD_INSTRUCTIONS.md](../BUILD_INSTRUCTIONS.md).
