# Installing Scorpion on macOS

Scorpion for Mac is not notarized by Apple (that needs a paid developer account), so macOS shows a
warning the first time. The app is the same code as the Windows build; you just have to tell macOS
you trust it. Download the `.dmg` that matches your Mac:

- `Scorpion-<version>-arm64.dmg` for Apple Silicon (M1/M2/M3/M4)
- `Scorpion-<version>.dmg` for Intel

Open the `.dmg` and drag **Scorpion** into **Applications**.

## First launch — pick one method

**Method 1: System Settings (macOS 13 and later)**
1. Open Scorpion from Applications. macOS says it can't verify the app. Click **Done**.
2. Open **System Settings → Privacy & Security**, scroll to **Security**.
3. Click **Open Anyway** next to "Scorpion was blocked", then confirm with your password.

**Method 2: Right-click (macOS 12 and earlier)**
Right-click Scorpion → **Open** → **Open**.

**Method 3: Terminal (fixes the "Scorpion is damaged and can't be opened" message)**
```bash
xattr -cr /Applications/Scorpion.app
```
Then open the app normally.

## Permissions to allow

- **Microphone**: for live transcription.
- **Screen Recording** (System Settings → Privacy & Security → Screen Recording): for screenshots.
  Quit and reopen Scorpion after enabling it.

## Mac limitations

- Only your **microphone** is captured. Desktop/system audio capture is Windows-only.
- Offline speech recognition is Windows-only. Add an **AssemblyAI** key in Settings for transcription.
- Hiding the window from screen sharing may not work on macOS 15 and later. Do not rely on it.
- The Dock icon is hidden. Quit with the in-app quit shortcut or from Activity Monitor.
- Mac builds are less tested than Windows.

## Privacy

API keys are stored in the macOS Keychain. When you use a cloud AI or speech provider, the
transcripts and screenshots you send go to that provider.
