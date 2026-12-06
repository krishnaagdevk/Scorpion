const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { WebSocket } = require('ws');

const { createMobileServer } = require('../src/main-process/features/mobile-server/server');
const { loadAppState, saveAppState, getAppStatePath } = require('../src/services/state/app-state');
const { checkScreenProtection } = require('../src/services/system/system-readiness');
const { createQaManager } = require('../src/main-process/features/qa-history/qa-manager');
const { runPrivacyAudit } = require('../src/services/telemetry/environment-audit');
const { createSessionTelemetry } = require('../src/services/telemetry/session-telemetry');

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body }));
    }).on('error', reject);
  });
}

test('createMobileServer binds 127.0.0.1 by default, requires token, and disables remote clear', async () => {
  const server = createMobileServer({
    getGeminiRuntime: () => null,
    getScreenshotManager: () => ({ getScreenshotsCount: () => 2 }),
    notifyDesktop: () => {},
    port: 0,
    sessionToken: 'test-session-token-123456'
  });

  await new Promise((resolve) => setTimeout(resolve, 100));

  try {
    const status = server.getStatus();
    assert.equal(status.listening, true);
    assert.equal(status.host, '127.0.0.1');
    assert.equal(status.allowLan, false);
    assert.equal(status.authRequired, true);
    assert.ok(status.port > 0);
    assert.ok(status.urls[0].url.includes('?token=test-session-token-123456'));

    const baseUrl = `http://127.0.0.1:${status.port}`;

    // Unauthenticated HTTP request must fail with 401
    const unauthRes = await httpGet(baseUrl);
    assert.equal(unauthRes.statusCode, 401);

    // Authenticated HTTP request must succeed
    const authRes = await httpGet(`${baseUrl}/?token=test-session-token-123456`);
    assert.equal(authRes.statusCode, 200);
    assert.ok(authRes.body.includes('<!DOCTYPE html>'));

    // Unauthenticated WebSocket connection must be rejected
    await assert.rejects(() => new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${status.port}`);
      ws.on('open', () => {
        ws.close();
        resolve();
      });
      ws.on('error', reject);
    }));

    // Authenticated WebSocket connection succeeds and blocks clear-conversation by default
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${status.port}/?token=test-session-token-123456`);
      const events = [];
      ws.on('error', reject);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        events.push(msg);
        if (msg.channel === 'connected') {
          assert.equal(msg.data.screenshotsCount, 2);
          ws.send(JSON.stringify({ type: 'clear-conversation' }));
        } else if (msg.channel === 'error') {
          assert.match(msg.data.message, /disabled/i);
          ws.close();
          resolve();
        }
      });
    });
  } finally {
    server.close();
  }
});

test('app-state encrypts API secrets with safeStorage and migrates plaintext secrets', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorpion-state-test-'));
  const mockApp = {
    isPackaged: true,
    getPath: (name) => {
      assert.equal(name, 'userData');
      return tempDir;
    }
  };
  const mockSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (val) => Buffer.from(`ENC:${val}`, 'utf8'),
    decryptString: (buf) => {
      const str = buf.toString('utf8');
      assert.ok(str.startsWith('ENC:'));
      return str.slice(4);
    }
  };

  try {
    const saved = saveAppState(mockApp, {
      geminiApiKey: 'gem-secret-123',
      assemblyAiApiKey: 'aai-secret-456',
      openaiCompatibleApiKey: 'oai-secret-789'
    }, { safeStorage: mockSafeStorage });

    assert.equal(saved.geminiApiKey, 'gem-secret-123');
    assert.equal(saved.assemblyAiApiKey, 'aai-secret-456');
    assert.equal(saved.openaiCompatibleApiKey, 'oai-secret-789');

    const diskRaw = JSON.parse(fs.readFileSync(getAppStatePath(mockApp), 'utf8'));
    assert.ok(diskRaw.geminiApiKey.startsWith('enc:v1:'));
    assert.ok(diskRaw.assemblyAiApiKey.startsWith('enc:v1:'));
    assert.ok(diskRaw.openaiCompatibleApiKey.startsWith('enc:v1:'));
    assert.ok(!JSON.stringify(diskRaw).includes('gem-secret-123'));

    // Now write a legacy plaintext file and verify loadAppState migrates it to encrypted on disk
    fs.writeFileSync(getAppStatePath(mockApp), JSON.stringify({
      assemblyAiApiKey: 'legacy-plaintext-key'
    }, null, 2), 'utf8');

    const loaded = loadAppState(mockApp, { safeStorage: mockSafeStorage });
    assert.equal(loaded.assemblyAiApiKey, 'legacy-plaintext-key');

    const migratedRaw = JSON.parse(fs.readFileSync(getAppStatePath(mockApp), 'utf8'));
    assert.ok(migratedRaw.assemblyAiApiKey.startsWith('enc:v1:'));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('checkScreenProtection validates Windows build >= 19041 for WDA_EXCLUDEFROMCAPTURE', async () => {
  const legacyWin10 = await checkScreenProtection('10.0.18363', 'win32');
  assert.equal(legacyWin10.status, 'warn');
  assert.equal(legacyWin10.summary, 'WDA_MONITOR Fallback Risk');

  const win10_2004 = await checkScreenProtection('10.0.19041', 'win32');
  assert.equal(win10_2004.status, 'pass');

  const win11 = await checkScreenProtection('10.0.22631', 'win32');
  assert.equal(win11.status, 'pass');
});

test('createQaManager persists qa-history.json under app userData directory', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorpion-qa-test-'));
  const mockApp = {
    getPath: (name) => {
      assert.equal(name, 'userData');
      return tempDir;
    }
  };

  try {
    const qaManager = createQaManager({
      app: mockApp,
      screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
      getAppEnvironment: () => ({ hideFromScreenCapture: true })
    });

    const id = qaManager.recordQuestion({ question: 'What is Raft?', source: 'manual' });
    qaManager.finalizeAnswer(id, 'Raft is a consensus algorithm.');

    const expectedPath = path.join(tempDir, 'cache', 'qa-history.json');
    assert.equal(fs.existsSync(expectedPath), true);
    const saved = JSON.parse(fs.readFileSync(expectedPath, 'utf8'));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].question, 'What is Raft?');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('qaManager.wipeHistory deletes in-memory and on-disk history; app state keeps wipeHistoryOnExit', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorpion-qa-wipe-'));
  try {
    const qaManager = createQaManager({
      app: { getPath: () => tempDir },
      screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
      getAppEnvironment: () => ({ hideFromScreenCapture: true })
    });
    const id = qaManager.recordQuestion({ question: 'secret?', source: 'manual' });
    qaManager.finalizeAnswer(id, 'secret answer');
    const file = path.join(tempDir, 'cache', 'qa-history.json');
    assert.equal(fs.existsSync(file), true);

    qaManager.wipeHistory();
    assert.equal(fs.existsSync(file), false);
    assert.equal(qaManager.getHistory().length, 0);

    const { sanitizeAppState } = require('../src/services/state/app-state');
    assert.equal(sanitizeAppState({ wipeHistoryOnExit: true }).wipeHistoryOnExit, true);
    assert.equal(sanitizeAppState({}).wipeHistoryOnExit, false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('createQaManager encrypts history at rest and still loads legacy plaintext', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorpion-qa-enc-'));
  const fakeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`X${s}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').slice(1)
  };
  const make = () => createQaManager({
    app: { getPath: () => tempDir },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
    getAppEnvironment: () => ({ hideFromScreenCapture: true }),
    safeStorage: fakeStorage
  });
  try {
    const file = path.join(tempDir, 'cache', 'qa-history.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify([{ id: 'old', question: 'legacy?', answer: 'yes' }]));

    const qa = make();
    assert.equal(qa.getHistory()[0].question, 'legacy?');

    const id = qa.recordQuestion({ question: 'private question', source: 'manual' });
    qa.finalizeAnswer(id, 'private answer');
    const onDisk = fs.readFileSync(file, 'utf8');
    assert.ok(onDisk.startsWith('enc:v1:'));
    assert.ok(!onDisk.includes('private'));

    assert.equal(make().getHistory().length, 2);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('runPrivacyAudit flags disabled capture protection and LAN mobile server exposure', async () => {
  const safeReport = await runPrivacyAudit({
    appEnvironment: { hideFromScreenCapture: true },
    appState: { wipeHistoryOnExit: true },
    mobileServerStatus: { listening: false },
    pointerMode: 'stealth',
    releaseOverride: '10.0.22631',
    platformOverride: 'win32'
  });
  assert.equal(safeReport.ok, true);
  assert.ok(safeReport.findings.every((item) => item.ok));

  const riskyReport = await runPrivacyAudit({
    appEnvironment: { hideFromScreenCapture: false },
    appState: { wipeHistoryOnExit: false },
    mobileServerStatus: { listening: true, allowLan: true, host: '0.0.0.0', port: 7823 },
    pointerMode: 'system',
    releaseOverride: '10.0.22631',
    platformOverride: 'win32'
  });
  assert.equal(riskyReport.ok, false);
  const byId = Object.fromEntries(riskyReport.findings.map((f) => [f.id, f]));
  assert.equal(byId['screen-capture-protection'].severity, 'high');
  assert.equal(byId['mobile-server-exposure'].severity, 'high');
  assert.equal(byId['pointer-visibility'].severity, 'low');
});

test('createSessionTelemetry tracks in-memory counters and resets cleanly', () => {
  let clock = 1000;
  const telemetry = createSessionTelemetry({ now: () => clock });
  telemetry.recordEvent('privacyAudits');
  telemetry.recordEvent('unknownEvent');
  clock = 2500;

  const snap = telemetry.getSnapshot();
  assert.equal(snap.startedAt, 1000);
  assert.equal(snap.uptimeMs, 1500);
  assert.equal(snap.counters.privacyAudits, 1);

  telemetry.reset();
  assert.equal(telemetry.getSnapshot().counters.privacyAudits, 0);
});

test('app-state refuses to write plaintext API secrets when safeStorage is unavailable', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorpion-noenc-test-'));
  const mockApp = {
    isPackaged: true,
    getPath: () => tempDir
  };
  const unavailableStorage = {
    isEncryptionAvailable: () => false
  };

  try {
    const saved = saveAppState(mockApp, {
      geminiApiKey: 'plain-secret-key',
      assemblyAiApiKey: 'plain-aai-key'
    }, { safeStorage: unavailableStorage });

    // Kept in returned in-memory state, stripped from disk
    assert.equal(saved.geminiApiKey, 'plain-secret-key');
    const diskRaw = JSON.parse(fs.readFileSync(getAppStatePath(mockApp), 'utf8'));
    assert.equal(diskRaw.geminiApiKey, null);
    assert.equal(diskRaw.assemblyAiApiKey, null);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
