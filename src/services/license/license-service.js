'use strict';

// Daily-unlock license: the server signs a token (Ed25519) for this device that
// expires at the next local midnight; the app verifies it offline.
// Enforcement is decided at BUILD time (config.json), see scripts/license-config.js.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isPrivateHost, validateBaseUrl } = require('../ai/url-policy');

const CLOCK_ROLLBACK_MS = 10 * 60 * 1000;
const PERSIST_EVERY_MS = 60 * 1000;
const REMOTE_TIMEOUT_MS = 8000;

// Packaged builds use only the baked-in config. Env overrides exist for local
// testing of an unpackaged app, so end users cannot switch the lock off.
function loadLicenseConfig({ isPackaged, env = process.env, base = require('./config.json') } = {}) {
  const config = { ...base };
  if (!isPackaged) {
    if (env.SCORPION_LICENSE_ENFORCED === 'true') config.enforced = true;
    if (env.SCORPION_LICENSE_ENFORCED === 'false') config.enforced = false;
    if (env.SCORPION_LICENSE_SERVER_URL) config.serverUrl = env.SCORPION_LICENSE_SERVER_URL;
    if (env.SCORPION_LICENSE_PUBLIC_KEY) config.publicKey = env.SCORPION_LICENSE_PUBLIC_KEY;
  }
  return config;
}

function verifyToken(token, publicKeyB64, deviceId) {
  try {
    const [payloadB64, sigB64, extra] = String(token || '').trim().split('.');
    if (!payloadB64 || !sigB64 || extra !== undefined) return { valid: false, reason: 'format' };

    const key = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
    if (!crypto.verify(null, Buffer.from(payloadB64), key, Buffer.from(sigB64, 'base64url'))) {
      return { valid: false, reason: 'signature' };
    }
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (payload.v !== 1 || !Number.isFinite(payload.exp)) return { valid: false, reason: 'format' };
    if (payload.d !== deviceId) return { valid: false, reason: 'device' };
    return { valid: true, exp: payload.exp };
  } catch (_) {
    return { valid: false, reason: 'format' };
  }
}

function createLicenseService({
  config,
  dir,
  now = Date.now,
  fetchImpl = (...args) => fetch(...args),
  openExternal = async () => {},
  onChange = () => {}
}) {
  const enforced = Boolean(config?.enforced);
  const graceMs = Math.max(0, Number(config?.graceHours ?? 4)) * 3600000;
  let serverUrl = '';

  if (enforced) {
    if (!config.serverUrl || !config.publicKey) {
      throw new Error('License is enforced but serverUrl/publicKey are not configured.');
    }
    serverUrl = validateBaseUrl(config.serverUrl, 'License server URL');
  }

  const filePath = dir ? path.join(dir, 'license.json') : null;
  let state = { deviceId: '', token: '', lastSeen: 0 };
  let banned = false;
  let sessionHadValid = false;
  let lastPersist = 0;

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      state = { ...state, ...parsed };
    } catch (_) { /* first run */ }
    if (!/^[A-Za-z0-9-]{16,64}$/.test(state.deviceId || '')) {
      state.deviceId = crypto.randomUUID();
      persist(true);
    }
  }

  function persist(force = false) {
    if (!filePath) return;
    const t = now();
    if (!force && t - lastPersist < PERSIST_EVERY_MS) return;
    lastPersist = t;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(filePath, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
    } catch (error) {
      console.warn('[License] Could not save license state:', error.message);
    }
  }

  function getStatus() {
    if (!enforced) return { enforced: false, unlocked: true };

    const t = now();
    if (t < state.lastSeen - CLOCK_ROLLBACK_MS) {
      return { enforced: true, unlocked: false, reason: 'clock' };
    }
    if (t > state.lastSeen) {
      state.lastSeen = t;
      persist();
    }
    if (banned) return { enforced: true, unlocked: false, reason: 'banned' };

    const verdict = state.token ? verifyToken(state.token, config.publicKey, state.deviceId) : null;
    if (!verdict?.valid) return { enforced: true, unlocked: false, reason: 'none' };

    if (t < verdict.exp) {
      sessionHadValid = true;
      return { enforced: true, unlocked: true, expiresAt: verdict.exp };
    }
    // Past midnight: a session that was already running may finish (grace), new launches may not.
    if (sessionHadValid && t < verdict.exp + graceMs) {
      return { enforced: true, unlocked: true, expiresAt: verdict.exp, inGrace: true };
    }
    return { enforced: true, unlocked: false, reason: 'expired' };
  }

  function redeem(code) {
    if (!enforced) return { success: true, status: getStatus() };
    const verdict = verifyToken(code, config.publicKey, state.deviceId);
    if (!verdict.valid) {
      const message = verdict.reason === 'device'
        ? 'This code was issued for a different computer.'
        : 'That code is not valid. Copy the whole code from the unlock page.';
      return { success: false, error: message };
    }
    if (verdict.exp <= now()) return { success: false, error: 'That code has already expired.' };

    state.token = String(code).trim();
    persist(true);
    // A ban is lifted only by the server (refreshRemote), never by redeeming an older code.
    const status = getStatus();
    onChange(status);
    return { success: true, status };
  }

  async function api(pathname, options) {
    const response = await fetchImpl(`${serverUrl}${pathname}`, { ...options, signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, body };
  }

  async function startGate() {
    if (!enforced) return { success: true };
    try {
      const res = await api('/api/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deviceId: state.deviceId })
      });
      if (res.status === 403) return { success: false, error: 'This device is blocked.' };
      if (res.status === 503) return { success: false, error: 'Unlock is temporarily unavailable. Please try again later.' };
      if (res.status === 429) return { success: false, error: 'Too many attempts. Try again in a while.' };
      if (!res.ok || !res.body.gateUrl) return { success: false, error: 'Could not start the unlock. Try again.' };

      const gate = new URL(res.body.gateUrl);
      if (gate.protocol !== 'https:' && !(gate.protocol === 'http:' && isPrivateHost(gate.hostname))) {
        return { success: false, error: 'Unlock link was rejected.' };
      }
      await openExternal(gate.toString());
      return { success: true };
    } catch (_) {
      return { success: false, error: 'Could not reach the unlock server. Check your internet connection.' };
    }
  }

  // Best effort at launch: pick up bans and an admin-enabled free day. Offline = no change.
  async function refreshRemote() {
    if (!enforced) return getStatus();
    try {
      const res = await api(`/api/status?d=${encodeURIComponent(state.deviceId)}`);
      if (res.ok) {
        banned = Boolean(res.body.banned);
        if (res.body.freeMode && !banned && !getStatus().unlocked) {
          const free = await api('/api/free', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ deviceId: state.deviceId })
          });
          if (free.ok && free.body.token) {
            state.token = free.body.token;
            persist(true);
          }
        }
      }
    } catch (_) { /* offline: keep current state */ }
    const status = getStatus();
    onChange(status);
    return status;
  }

  load();
  getStatus(); // anchors the "session started unlocked" grace

  return {
    getStatus,
    isUnlocked: () => getStatus().unlocked,
    redeem,
    startGate,
    refreshRemote,
    getDeviceId: () => state.deviceId
  };
}

module.exports = { createLicenseService, loadLicenseConfig, verifyToken };
