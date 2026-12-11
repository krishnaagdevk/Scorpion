const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { WebSocket } = require('ws');

const { createMobileServer } = require('../src/main-process/features/mobile-server/server');
const { validateBaseUrl } = require('../src/services/ai/url-policy');

const TOKEN = 'test-session-token-123456';

function request(port, { headers = {}, path = '/' } = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res));
    }).on('error', reject);
  });
}

function wsOutcome(url, options) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, options);
    ws.on('open', () => { ws.close(); resolve('open'); });
    ws.on('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode); });
    ws.on('error', () => {});
  });
}

async function withServer(fn) {
  const server = createMobileServer({
    getGeminiRuntime: () => null,
    getScreenshotManager: () => ({ getScreenshotsCount: () => 0 }),
    notifyDesktop: () => {},
    port: 0,
    sessionToken: TOKEN
  });
  await new Promise((r) => setTimeout(r, 100));
  try {
    await fn(server, server.getStatus().port);
  } finally {
    server.close();
  }
}

test('mobile server: cookie auth, host/origin checks, channel allowlist, payload cap', async () => {
  await withServer(async (server, port) => {
    const first = await request(port, { path: `/?token=${TOKEN}` });
    assert.equal(first.statusCode, 200);
    const cookie = String(first.headers['set-cookie']?.[0] || '');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.equal(first.headers['referrer-policy'], 'no-referrer');

    const cookiePair = cookie.split(';')[0];
    assert.equal((await request(port, { headers: { cookie: cookiePair } })).statusCode, 200);

    // DNS-rebinding style Host header
    assert.equal((await request(port, { headers: { host: 'evil.example.com', cookie: cookiePair } })).statusCode, 421);

    // Cross-origin WebSocket is refused even with a valid cookie; same-origin is accepted
    const base = `ws://127.0.0.1:${port}/`;
    assert.equal(await wsOutcome(base, { headers: { cookie: cookiePair, origin: 'http://evil.example.com' } }), 403);
    assert.equal(await wsOutcome(base, { headers: { cookie: cookiePair, origin: `http://127.0.0.1:${port}` } }), 'open');

    // Only allowlisted channels reach phones; oversized frames close the socket
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(base, { headers: { cookie: cookiePair } });
      const seen = [];
      ws.on('error', () => {});
      ws.on('message', (raw) => {
        const { channel } = JSON.parse(raw.toString());
        seen.push(channel);
        if (channel === 'connected') {
          server.broadcast('settings-secret-channel', { x: 1 });
          server.broadcast('ai-stream-end', {});
        } else if (channel === 'ai-stream-end') {
          try {
            assert.ok(!seen.includes('settings-secret-channel'));
          } catch (err) { reject(err); return; }
          ws.send('x'.repeat(70 * 1024));
        }
      });
      ws.on('close', (code) => {
        try { assert.equal(code, 1009); resolve(); } catch (err) { reject(err); }
      });
    });
  });
});

test('mobile server: repeated bad tokens get rate limited', async () => {
  await withServer(async (_server, port) => {
    for (let i = 0; i < 10; i += 1) {
      assert.equal((await request(port, { path: '/?token=wrong' })).statusCode, 401);
    }
    assert.equal((await request(port, { path: '/?token=wrong' })).statusCode, 429);
    assert.equal((await request(port, { path: `/?token=${TOKEN}` })).statusCode, 429);
  });
});

test('validateBaseUrl allows https and private http, rejects the rest', () => {
  assert.equal(validateBaseUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1');
  assert.equal(validateBaseUrl('http://localhost:11434'), 'http://localhost:11434');
  assert.equal(validateBaseUrl('http://192.168.1.20:1234/v1'), 'http://192.168.1.20:1234/v1');
  assert.equal(validateBaseUrl('http://[::1]:8080'), 'http://[::1]:8080');

  assert.throws(() => validateBaseUrl('http://api.example.com/v1'), /https/);
  assert.throws(() => validateBaseUrl('https://user:pw@api.example.com'), /credentials/);
  assert.throws(() => validateBaseUrl('ftp://example.com'), /http/);
  assert.throws(() => validateBaseUrl('http://169.254.169.254/latest'), /reserved/);
  assert.throws(() => validateBaseUrl('not a url'), /valid URL/);
});
