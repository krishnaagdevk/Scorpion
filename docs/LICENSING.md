# Daily unlock (optional paywall) and CLI installers

## How it is switched on or off

The lock is decided **when you build**, not by the user's environment:

| Build | Command | Lock |
| --- | --- | --- |
| Internal (default) | `npm run build:internal` or `npm run build` | Off. App behaves exactly as before. |
| Public | `npm run build:public` (or `build:win:public`) | On. |

A public build needs two env vars at build time:

```powershell
$env:SCORPION_LICENSE_SERVER_URL = "https://scorpion-server.<you>.workers.dev"
$env:SCORPION_LICENSE_PUBLIC_KEY = "<PUBLIC KEY from npm run keys in scorpion-server>"
npm run build:public
```

The build writes these into `src/services/license/config.json`, packages, then restores the file.
In a packaged app, environment variables cannot turn the lock off.

## Test it locally (unpackaged app)

1. In `scorpion-server`: `npm run keys -- --dev`, `npm run db:local`, `npm run dev`.
2. In this repo (new terminal), using the PUBLIC KEY printed in step 1:

   ```powershell
   $env:SCORPION_LICENSE_ENFORCED = "true"
   $env:SCORPION_LICENSE_SERVER_URL = "http://localhost:8787"
   $env:SCORPION_LICENSE_PUBLIC_KEY = "<PUBLIC KEY>"
   npm start
   ```
3. The lock screen appears. Press **Get today's unlock**; wait about 20 seconds on the page, reload it,
   copy the code, paste it in the app, press **Unlock**. The badge shows "Unlocked until ...".
4. Unset `SCORPION_LICENSE_ENFORCED` (or set it to `false`) and restart: no lock.

Useful checks:
- Open `/admin` and turn on **Free mode**, restart the app: it unlocks itself.
- Ban the device id (see `cache/license.json`) in `/admin`, restart: "device blocked".
- Delete `cache/license.json`: new device id, locked again.

## Behaviour

- Unlock lasts until local midnight (server setting `TZ_OFFSET_MINUTES`).
- A session already running at midnight gets `graceHours` (4) more; a fresh launch after midnight is locked.
- Locked: AI answers, transcription and the mobile companion's actions are refused.
- A moved-back system clock locks the app until the clock is fixed.

## Installing missing CLIs

Settings -> Antigravity shows whether `agy` is installed. If not, **Install Antigravity CLI** asks for
confirmation, downloads Google's official installer (`https://antigravity.google/cli/install.ps1` or
`install.sh`, official host only), runs it, then re-checks. Run `agy` once in a terminal to sign in.
OpenCode already installs itself from the **Sync** button in its settings.
