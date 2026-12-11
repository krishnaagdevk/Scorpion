const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createLicenseService, loadLicenseConfig } = require('../src/services/license/license-service');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUBLIC_B64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const HOUR = 3600000;

function sign(payload, key = privateKey) {
  const body = Buffer.from(JSON.stringify({ v: 1, ...payload })).toString('base64url');
  return `${body}.${crypto.sign(null, Buffer.from(body), key).toString('base64url')}`;
}

function setup(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'license-test-'));
  const clock = { t: Date.UTC(2026, 0, 10, 12, 0, 0) };
  const opened = [];
  const make = (extra = {}) => createLicenseService({
    config: { enforced: true, serverUrl: 'https://lic.example.com', publicKey: PUBLIC_B64, graceHours: 4, ...overrides },
    dir,
    now: () => clock.t,
    openExternal: async (url) => opened.push(url),
    ...extra
  });
  return { dir, clock, opened, make, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('config: packaged builds ignore env overrides; unpackaged honours them', () => {
  const base = { enforced: false, serverUrl: '', publicKey: '', graceHours: 4 };
  const env = { SCORPION_LICENSE_ENFORCED: 'true', SCORPION_LICENSE_SERVER_URL: 'https://x.example', SCORPION_LICENSE_PUBLIC_KEY: 'k' };
  assert.equal(loadLicenseConfig({ isPackaged: true, env, base }).enforced, false);
  const dev = loadLicenseConfig({ isPackaged: false, env, base });
  assert.equal(dev.enforced, true);
  assert.equal(dev.serverUrl, 'https://x.example');
});

test('not enforced: always unlocked, nothing else needed', () => {
  const svc = createLicenseService({ config: { enforced: false } });
  assert.deepEqual(svc.getStatus(), { enforced: false, unlocked: true });
  assert.equal(svc.isUnlocked(), true);
});

test('enforced without server config fails loudly', () => {
  assert.throws(() => createLicenseService({ config: { enforced: true } }), /not configured/);
});

test('redeem: valid code unlocks until expiry; bad codes are refused', () => {
  const t = setup();
  try {
    const svc = t.make();
    assert.equal(svc.getStatus().reason, 'none');
    const exp = t.clock.t + 6 * HOUR;
    const device = svc.getDeviceId();

    assert.equal(svc.redeem(sign({ d: 'other-device-1234567890', exp })).success, false);
    assert.equal(svc.redeem(sign({ d: device, exp: t.clock.t - 1 })).success, false);
    const forged = crypto.generateKeyPairSync('ed25519').privateKey;
    assert.equal(svc.redeem(sign({ d: device, exp }, forged)).success, false);
    assert.equal(svc.redeem('garbage').success, false);
    assert.equal(svc.isUnlocked(), false);

    const ok = svc.redeem(sign({ d: device, exp }));
    assert.equal(ok.success, true);
    assert.equal(ok.status.unlocked, true);
    assert.equal(ok.status.expiresAt, exp);
  } finally { t.cleanup(); }
});

test('midnight: running session gets a grace period, a fresh launch is locked', () => {
  const t = setup();
  try {
    const svc = t.make();
    const exp = t.clock.t + HOUR;
    svc.redeem(sign({ d: svc.getDeviceId(), exp }));

    t.clock.t = exp + 1;
    assert.deepEqual([svc.getStatus().unlocked, svc.getStatus().inGrace], [true, true]);
    t.clock.t = exp + 4 * HOUR + 1;
    assert.equal(svc.getStatus().reason, 'expired');

    // New process the next morning: persisted token is expired, no grace.
    t.clock.t = exp + 2 * HOUR;
    assert.equal(t.make().getStatus().unlocked, false);
  } finally { t.cleanup(); }
});

test('clock rolled back is detected', () => {
  const t = setup();
  try {
    const svc = t.make();
    svc.redeem(sign({ d: svc.getDeviceId(), exp: t.clock.t + 20 * HOUR }));
    t.clock.t += 5 * HOUR;
    assert.equal(svc.getStatus().unlocked, true);
    t.clock.t -= 5 * HOUR;
    const status = svc.getStatus();
    assert.equal(status.unlocked, false);
    assert.equal(status.reason, 'clock');
  } finally { t.cleanup(); }
});

test('a ban survives redeeming an older code and is lifted only by the server', async () => {
  const t = setup();
  try {
    let banned = true;
    const svc = t.make({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ banned }) }) });
    assert.equal((await svc.refreshRemote()).reason, 'banned');
    const redeemed = svc.redeem(sign({ d: svc.getDeviceId(), exp: t.clock.t + HOUR }));
    assert.equal(redeemed.status.reason, 'banned', 'redeeming does not clear a ban');

    banned = false; // admin unbans
    assert.equal((await svc.refreshRemote()).unlocked, true);
  } finally { t.cleanup(); }
});

test('startGate opens the https gate link; rejects unsafe links and server errors', async () => {
  const t = setup();
  try {
    const reply = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });
    let svc = t.make({ fetchImpl: reply({ gateUrl: 'https://gate.example/go?t=abc' }) });
    assert.equal((await svc.startGate()).success, true);
    assert.deepEqual(t.opened, ['https://gate.example/go?t=abc']);

    svc = t.make({ fetchImpl: reply({ gateUrl: 'http://evil.example/x' }) });
    assert.equal((await svc.startGate()).success, false);
    svc = t.make({ fetchImpl: reply({ gateUrl: 'javascript:alert(1)' }) });
    assert.equal((await svc.startGate()).success, false);
    svc = t.make({ fetchImpl: reply({}, 403) });
    assert.match((await svc.startGate()).error, /blocked/);
    svc = t.make({ fetchImpl: reply({ error: 'no_gate' }, 503) });
    assert.match((await svc.startGate()).error, /temporarily unavailable/);
    svc = t.make({ fetchImpl: async () => { throw new Error('offline'); } });
    assert.match((await svc.startGate()).error, /internet/);
  } finally { t.cleanup(); }
});

test('refreshRemote: ban locks the device, free mode unlocks it, offline changes nothing', async () => {
  const t = setup();
  try {
    let svc = t.make({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ banned: true }) }) });
    svc.redeem(sign({ d: svc.getDeviceId(), exp: t.clock.t + HOUR }));
    assert.equal((await svc.refreshRemote()).reason, 'banned');

    // Fresh device (no stored token) on a free day gets a token from /api/free.
    fs.rmSync(path.join(t.dir, 'license.json'));
    const exp = t.clock.t + 5 * HOUR;
    svc = t.make({
      fetchImpl: async (url, init) => {
        if (String(url).includes('/api/status')) {
          return { ok: true, status: 200, json: async () => ({ banned: false, freeMode: true }) };
        }
        const deviceId = JSON.parse(init.body).deviceId;
        return { ok: true, status: 200, json: async () => ({ token: sign({ d: deviceId, exp }) }) };
      }
    });
    assert.equal((await svc.refreshRemote()).unlocked, true);

    const offline = t.make({ fetchImpl: async () => { throw new Error('offline'); } });
    assert.equal((await offline.refreshRemote()).unlocked, true, 'keeps the stored valid token');
  } finally { t.cleanup(); }
});
