const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { isTrustedUrl, createSecureIpc } = require('../src/main-process/shared/secure-ipc');
const { buildChildEnv } = require('../src/services/ai/safe-spawn');
const { normalizeApplicationEnvironment } = require('../src/bootstrap/environment');
const { saveAppState, loadAppState, getAppStatePath } = require('../src/services/state/app-state');

test('secure IPC accepts only Scorpion pages loaded from disk', () => {
  assert.equal(isTrustedUrl('file:///C:/Program%20Files/Scorpion/resources/app/src/windows/assistant/renderer.html'), true);
  assert.equal(isTrustedUrl('file:///home/u/app/src/windows/qa-history/renderer.html'), true);
  assert.equal(isTrustedUrl('https://evil.example/windows/assistant/renderer.html'), false);
  assert.equal(isTrustedUrl('file:///tmp/other.html'), false);
  assert.equal(isTrustedUrl(''), false);

  const handlers = {};
  const fake = { handle: (c, fn) => { handlers[c] = fn; }, on: (c, fn) => { handlers[`on:${c}`] = fn; } };
  const ipc = createSecureIpc(fake, { isTrusted: (e) => e.ok });
  let ran = 0;
  ipc.handle('x', () => { ran += 1; return 'done'; });
  ipc.on('y', () => { ran += 1; });

  assert.equal(handlers.x({ ok: true }), 'done');
  assert.throws(() => handlers.x({ ok: false }), /Untrusted/);
  handlers['on:y']({ ok: false });
  assert.equal(ran, 1);
});

test('child env drops Scorpion secrets and Node hooks but keeps tool credentials', () => {
  const env = buildChildEnv({ EXTRA: '1' }, {
    PATH: 'p', OPENAI_API_KEY: 'user-own', GEMINI_API_KEY: 'g', ASSEMBLY_AI_API_KEY: 'a',
    NODE_OPTIONS: '--require x.js', SCORPION_ENABLE_MOBILE_SERVER: 'true'
  });
  assert.deepEqual(env, { PATH: 'p', OPENAI_API_KEY: 'user-own', EXTRA: '1' });
});

test('NODE_OPTIONS from .env may only set the heap size', () => {
  assert.equal(normalizeApplicationEnvironment({ NODE_OPTIONS: '--require C:/evil.js' }).nodeOptions, '--max-old-space-size=4096');
  assert.equal(normalizeApplicationEnvironment({ NODE_OPTIONS: '--max-old-space-size=2048' }).nodeOptions, '--max-old-space-size=2048');
});

test('resume and other personal text are encrypted on disk when the keychain is available, kept when not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorpion-priv-'));
  const app = { isPackaged: true, getPath: () => dir };
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (v) => Buffer.from(`ENC:${v}`),
    decryptString: (b) => b.toString().slice(4)
  };
  try {
    saveAppState(app, { candidateResume: 'Jane Doe, 10 years Java', jobDescription: 'Backend role' }, { safeStorage: storage });
    const raw = fs.readFileSync(getAppStatePath(app), 'utf8');
    assert.ok(!raw.includes('Jane Doe') && !raw.includes('Backend role'));
    assert.equal(loadAppState(app, { safeStorage: storage }).candidateResume, 'Jane Doe, 10 years Java');

    const none = { isEncryptionAvailable: () => false };
    saveAppState(app, { candidateResume: 'Plain resume' }, { safeStorage: none });
    assert.equal(loadAppState(app, { safeStorage: none }).candidateResume, 'Plain resume', 'not lost without a keychain');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
