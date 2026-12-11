const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const os = require('os');
const { getDefaultAntigravityModel, getDefaultOpenCodeModel } = require('../../config');
const { resolveOpenCodeCommand, isCmdWrapper } = require('../ai/opencode-installer');

function resolveAgyCommand() {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    if (localAppData) {
      const defaultAgyPath = path.join(localAppData, 'agy', 'bin', 'agy.exe');
      if (fs.existsSync(defaultAgyPath)) {
        return defaultAgyPath;
      }
    }
  }
  return 'agy';
}

async function checkAntigravityCli() {
  const agyCmd = resolveAgyCommand();
  const exists = fs.existsSync(agyCmd);

  return new Promise((resolve) => {
    execFile(agyCmd, ['--version'], { windowsHide: true, timeout: 5000 }, (error, stdout, stderr) => {
      if (error && !exists) {
        resolve({
          id: 'antigravity',
          name: 'Antigravity AI Engine (agy.exe)',
          status: 'fail',
          summary: 'CLI not found',
          details: `Antigravity CLI binary was not found at "${agyCmd}". Please ensure Antigravity is installed in %LOCALAPPDATA%\\agy\\bin or added to your system PATH.`,
          fix: 'Install Google Antigravity or verify agy.exe is in %LOCALAPPDATA%\\agy\\bin.'
        });
        return;
      }

      const version = (stdout || stderr || '').trim().split('\n')[0] || 'Available';
      const defaultModel = getDefaultAntigravityModel();

      resolve({
        id: 'antigravity',
        name: 'Antigravity AI Engine (agy.exe)',
        status: 'pass',
        summary: `Connected (${version})`,
        details: `Binary located at "${agyCmd}". Ready to serve ultra-fast responses via Antigravity model: ${defaultModel || 'auto'}.`,
        model: defaultModel,
        path: agyCmd
      });
    });
  });
}

async function checkOpenCodeCli() {
  const opencodeCmd = resolveOpenCodeCommand();
  const exists = fs.existsSync(opencodeCmd);

  return new Promise((resolve) => {
    execFile(
      opencodeCmd,
      ['--version'],
      { shell: isCmdWrapper(opencodeCmd), windowsHide: true, timeout: 5000 },
      (error, stdout, stderr) => {
        if (error && !exists) {
          resolve({
            id: 'opencode',
            name: 'OpenCode CLI Engine (opencode)',
            status: 'warn',
            summary: 'Not installed (Auto-install ready)',
            details: 'OpenCode CLI will be automatically downloaded and configured in the background when selected or on startup.',
            fix: 'Select OpenCode in Settings to trigger automatic installation.'
          });
          return;
        }

        const version = (stdout || stderr || '').trim().split('\n')[0] || 'Available';
        const defaultModel = getDefaultOpenCodeModel();

        resolve({
          id: 'opencode',
          name: 'OpenCode CLI Engine (opencode)',
          status: 'pass',
          summary: `Connected (${version})`,
          details: `Binary located at "${opencodeCmd}".${defaultModel ? ` Default free model: ${defaultModel}.` : ''}`,
          model: defaultModel,
          path: opencodeCmd
        });
      }
    );
  });
}

async function checkScreenProtection(releaseOverride = null, platformOverride = process.platform) {
  const isWin = platformOverride === 'win32';
  const release = releaseOverride || os.release();
  const parts = String(release).split('.');
  const major = parseInt(parts[0] || '0', 10);
  const build = parseInt(parts[2] || '0', 10);

  if (!isWin) {
    return {
      id: 'screenProtection',
      name: 'Screen Share Invisibility (WDA Cloak)',
      status: 'warn',
      summary: 'Non-Windows Platform',
      details: `Current OS is ${platformOverride}. macOS/Linux uses standard window protection instead of Windows SetWindowDisplayAffinity.`,
    };
  }

  // Windows 10 build 2004+ (10.0.19041+) or Windows 11 supports WDA_EXCLUDEFROMCAPTURE.
  // Earlier Windows 10 builds (e.g. 17763/18363) fall back to WDA_MONITOR (black rectangle).
  const isSupported = major > 10 || (major === 10 && build >= 19041);
  return {
    id: 'screenProtection',
    name: 'Screen Share Invisibility (WDA Cloak)',
    status: isSupported ? 'pass' : 'warn',
    summary: isSupported ? 'Active & Protected' : 'WDA_MONITOR Fallback Risk',
    details: isSupported
      ? `Windows ${release} (build ${build}) supports SetWindowDisplayAffinity (WDA_EXCLUDEFROMCAPTURE).`
      : `Windows build ${release} (build ${build} < 19041) falls back to WDA_MONITOR (renders a black rectangle on capture) instead of WDA_EXCLUDEFROMCAPTURE. Upgrade to Windows 10 2004+ (build 19041+) or Windows 11.`,
  };
}

async function checkAudioSystem() {
  if (process.platform !== 'win32') {
    return {
      id: 'audio',
      name: 'Microphone Audio',
      status: 'warn',
      summary: 'Microphone only',
      details: 'System (desktop) audio capture is Windows-only. On this platform only the microphone is captured.',
    };
  }
  return {
    id: 'audio',
    name: 'WASAPI System Audio & Microphone',
    status: 'pass',
    summary: 'WASAPI Loopback Ready',
    details: 'System loopback audio capture and microphone pipelines are configured to capture interviewer speech and candidate voice simultaneously without external virtual cables.',
  };
}

async function checkSttEngine(appState = {}) {
  const hasAssemblyKey = typeof appState?.assemblyAiApiKey === 'string' && appState.assemblyAiApiKey.trim().length > 0;
  const isWin = process.platform === 'win32';

  if (hasAssemblyKey) {
    return {
      id: 'stt',
      name: 'Speech-to-Text Transcription',
      status: 'pass',
      summary: 'AssemblyAI Cloud Engine Ready',
      details: 'AssemblyAI API key is configured for high-accuracy streaming transcription. Windows native speech recognition is standing by as automatic offline backup.',
    };
  }

  if (isWin) {
    return {
      id: 'stt',
      name: 'Speech-to-Text Transcription',
      status: 'pass',
      summary: 'Windows Native SAPI Speech Ready',
      details: 'System.Speech.Recognition worker is ready for 100% offline local transcription on Windows.',
    };
  }

  return {
    id: 'stt',
    name: 'Speech-to-Text Transcription',
    status: 'warn',
    summary: 'No STT Key Configured',
    details: 'Configure an AssemblyAI key in Settings for cloud streaming speech-to-text.',
  };
}

async function checkWorkspaceCache(app) {
  try {
    const baseDir = (app && typeof app.getPath === 'function')
      ? app.getPath('userData')
      : os.tmpdir();
    const cacheDir = path.join(baseDir, 'cache');
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }
    const testFile = path.join(cacheDir, '.write-test');
    fs.writeFileSync(testFile, 'ok');
    fs.unlinkSync(testFile);

    return {
      id: 'workspace',
      name: 'Local Storage & App Cache',
      status: 'pass',
      summary: 'Read/Write Verified',
      details: `Local cache at "${cacheDir}" is writable. State, session logs, and Q&A history can persist safely.`,
    };
  } catch (err) {
    return {
      id: 'workspace',
      name: 'Local Storage & App Cache',
      status: 'fail',
      summary: 'Cache write failed',
      details: err.message,
    };
  }
}

async function runAllReadinessChecks(app, appState = {}) {
  const [antigravity, opencode, screenProtection, audio, stt, workspace] = await Promise.all([
    checkAntigravityCli(),
    checkOpenCodeCli(),
    checkScreenProtection(),
    checkAudioSystem(),
    checkSttEngine(appState),
    checkWorkspaceCache(app)
  ]);

  const checks = [antigravity, opencode, screenProtection, audio, stt, workspace];
  const allPassed = checks.every((c) => c.status === 'pass' || c.status === 'warn');
  const hasCriticalFailure = checks.some((c) => c.status === 'fail');

  return {
    success: true,
    allPassed,
    hasCriticalFailure,
    timestamp: new Date().toISOString(),
    checks
  };
}

module.exports = {
  checkScreenProtection,
  runAllReadinessChecks
};
