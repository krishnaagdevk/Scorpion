'use strict';

// Installs Google's Antigravity CLI (`agy`) using the vendor's official
// installer script. Only ever runs after the user confirms in the main process.

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const ALLOWED_HOST = 'antigravity.google';
const MAX_SCRIPT_BYTES = 1024 * 1024;
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

let activeInstall = null;

function getInstallSource(platform = process.platform) {
  return platform === 'win32'
    ? { url: 'https://antigravity.google/cli/install.ps1', ext: '.ps1' }
    : { url: 'https://antigravity.google/cli/install.sh', ext: '.sh' };
}

function getRunCommand(scriptPath, platform = process.platform) {
  return platform === 'win32'
    ? { cmd: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath] }
    : { cmd: 'bash', args: [scriptPath] };
}

// HTTPS only, official host only (including after redirects), size-capped.
function downloadScript(url, { redirects = 3 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch (_) { return reject(new Error('Invalid installer URL.')); }
    if (parsed.protocol !== 'https:' || parsed.hostname !== ALLOWED_HOST) {
      return reject(new Error(`Refusing to download installer from ${parsed.hostname}.`));
    }

    const req = https.get(parsed, { timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error('Too many redirects.'));
        return resolve(downloadScript(new URL(res.headers.location, parsed).toString(), { redirects: redirects - 1 }));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Installer download failed (HTTP ${res.statusCode}).`));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_SCRIPT_BYTES) {
          req.destroy(new Error('Installer script is unexpectedly large.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Installer download timed out.')));
    req.on('error', reject);
  });
}

function runScript({ cmd, args }) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { shell: false, windowsHide: true, timeout: INSTALL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const output = `${stdout || ''}\n${stderr || ''}`.trim().slice(-1500);
      if (error) {
        reject(new Error(output || error.message));
      } else {
        resolve(output);
      }
    });
  });
}

// `download`, `run` and `isInstalled` are injectable for tests.
async function installAntigravityCli({
  onProgress = () => {},
  download = downloadScript,
  run = runScript,
  isInstalled,
  platform = process.platform
} = {}) {
  if (activeInstall) return activeInstall;

  activeInstall = (async () => {
    const check = isInstalled || (async () => require('./antigravity-service').isAntigravityInstalled());
    if (await check()) {
      return { success: true, alreadyInstalled: true };
    }

    const source = getInstallSource(platform);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-install-'));
    const scriptPath = path.join(tempDir, `install${source.ext}`);
    try {
      onProgress({ stage: 'downloading', message: 'Downloading the Antigravity CLI installer...' });
      fs.writeFileSync(scriptPath, await download(source.url), { mode: 0o600 });

      onProgress({ stage: 'installing', message: 'Installing Antigravity CLI (this can take a minute)...' });
      await run(getRunCommand(scriptPath, platform));

      onProgress({ stage: 'verifying', message: 'Verifying install...' });
      if (!(await check())) {
        throw new Error('Installer finished but `agy` was not found. Open a new terminal and run `agy --version`.');
      }
      onProgress({ stage: 'ready', message: 'Antigravity CLI installed. Run `agy` once in a terminal to sign in.' });
      return { success: true, alreadyInstalled: false };
    } catch (error) {
      onProgress({ stage: 'error', message: error.message });
      return { success: false, error: error.message };
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  })().finally(() => { activeInstall = null; });

  return activeInstall;
}

module.exports = { ALLOWED_HOST, downloadScript, getInstallSource, getRunCommand, installAntigravityCli };
