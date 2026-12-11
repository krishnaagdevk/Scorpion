'use strict';

const crypto = require('crypto');
const { createStreamForwarder } = require('../../shared/stream-forwarder');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { WebSocketServer } = require('ws');

// Names that almost always belong to virtual adapters (Docker, WSL, VPN,
// hypervisors). Phones cannot route to these IPs, so we want the real
// Wi-Fi/Ethernet adapter to appear first in the URL list.
const VIRTUAL_ADAPTER_PATTERNS = [
  /vethernet/i,
  /wsl/i,
  /vmware/i,
  /virtualbox/i,
  /hyper-?v/i,
  /docker/i,
  /tailscale/i,
  /zerotier/i,
  /\btap\b/i,
  /\btun\b/i,
  /loopback/i,
  /^ppp/i,
  /openvpn/i,
  /utun/i
];

function isVirtualAdapter(name = '') {
  return VIRTUAL_ADAPTER_PATTERNS.some((re) => re.test(name));
}

function getLanAddresses() {
  const real = [];
  const virtual = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        const entry = { name, address: iface.address, virtual: isVirtualAdapter(name) };
        if (entry.virtual) virtual.push(entry); else real.push(entry);
      }
    }
  }
  return [...real, ...virtual];
}

const MOBILE_PORT = 7823;
const COOKIE_NAME = 'scorpion_mobile';
const MAX_CLIENTS = 3;
const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_CONTEXT_CHARS = 20000;
const AUTH_FAIL_LIMIT = 10;
const AUTH_FAIL_WINDOW_MS = 60 * 1000;

// Only what the phone UI renders; everything else (settings, status, shortcuts...) stays on the desktop.
const MOBILE_CHANNELS = new Set([
  'connected',
  'screenshot-taken-stealth',
  'ai-stream-start',
  'ai-stream-chunk',
  'ai-stream-end',
  'vosk-final',
  'clear-done',
  'error'
]);

// Host must be an IP literal or localhost: blocks DNS-rebinding from web pages.
const SAFE_HOST_RE = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])$/i;

function hostnameOf(hostHeader) {
  return String(hostHeader || '').replace(/:\d+$/, '');
}

function readCookie(req, name) {
  const header = req?.headers?.cookie;
  if (typeof header !== 'string') return '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return '';
}
const MOBILE_HTML_PATH = path.join(__dirname, 'mobile.html');

function createMobileServer({
  getGeminiRuntime,
  getScreenshotManager,
  notifyDesktop,
  port = MOBILE_PORT,
  allowLan = process.env.SCORPION_MOBILE_ALLOW_LAN === 'true',
  allowRemoteClear = false,
  isUnlocked = () => true,
  sessionToken = crypto.randomBytes(24).toString('hex')
}) {
  const clients = new Set();
  const authFailures = new Map(); // ip -> { count, since }
  const bindHost = allowLan ? '0.0.0.0' : '127.0.0.1';
  const status = {
    listening: false,
    port,
    host: bindHost,
    allowLan: Boolean(allowLan),
    authRequired: true,
    urls: [],
    clientCount: 0,
    error: null
  };

  function isRateLimited(req) {
    const ip = req?.socket?.remoteAddress || '';
    const entry = authFailures.get(ip);
    if (!entry) return false;
    if (Date.now() - entry.since > AUTH_FAIL_WINDOW_MS) {
      authFailures.delete(ip);
      return false;
    }
    return entry.count >= AUTH_FAIL_LIMIT;
  }

  function recordAuthFailure(req) {
    const ip = req?.socket?.remoteAddress || '';
    const entry = authFailures.get(ip);
    if (!entry || Date.now() - entry.since > AUTH_FAIL_WINDOW_MS) {
      authFailures.set(ip, { count: 1, since: Date.now() });
    } else {
      entry.count += 1;
    }
  }

  // Browsers always send Origin on WebSocket handshakes; it must match this server.
  function isAllowedOrigin(req) {
    const origin = req?.headers?.origin;
    if (!origin) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch (_) {
      return false;
    }
  }

  function isAllowedHost(req) {
    return SAFE_HOST_RE.test(hostnameOf(req?.headers?.host));
  }

  function isAuthorizedRequest(req) {
    let candidate = '';
    const authHeader = req?.headers?.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      candidate = authHeader.slice(7).trim();
    } else if (readCookie(req, COOKIE_NAME)) {
      candidate = readCookie(req, COOKIE_NAME);
    } else {
      try {
        const parsedUrl = new URL(req?.url || '/', 'http://127.0.0.1');
        candidate = parsedUrl.searchParams.get('token') || '';
      } catch (_) {
        candidate = '';
      }
    }

    if (!candidate || candidate.length !== sessionToken.length) {
      return false;
    }

    try {
      return crypto.timingSafeEqual(
        Buffer.from(candidate, 'utf8'),
        Buffer.from(sessionToken, 'utf8')
      );
    } catch (_) {
      return false;
    }
  }

  function emitStatus() {
    if (typeof notifyDesktop === 'function') {
      try { notifyDesktop('mobile-server-status', { ...status }); } catch (_) { /* ignore */ }
    }
  }

  function refreshUrls() {
    const activePort = status.port;
    const tokenQuery = `?token=${encodeURIComponent(sessionToken)}`;
    if (!allowLan) {
      status.urls = [{
        name: 'Loopback',
        address: '127.0.0.1',
        virtual: false,
        url: `http://127.0.0.1:${activePort}/${tokenQuery}`
      }];
      return;
    }

    status.urls = getLanAddresses().map(({ name, address, virtual }) => ({
      name,
      address,
      virtual: !!virtual,
      url: `http://${address}:${activePort}/${tokenQuery}`
    }));
  }

  function setClientCount(n) {
    status.clientCount = n;
    emitStatus();
  }

  function broadcast(channel, data) {
    if (clients.size === 0 || !MOBILE_CHANNELS.has(channel)) return;
    const message = JSON.stringify({ channel, data });
    for (const ws of clients) {
      if (ws.readyState === 1 /* WebSocket.OPEN */) {
        try { ws.send(message); } catch (_) { /* ignore dead socket */ }
      }
    }
  }

  function sendTo(ws, channel, data) {
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify({ channel, data }));
    } catch (_) { /* ignore */ }
  }

  // ── HTTP server (serves mobile UI) ────────────────────────────────────────

  const httpServer = http.createServer((req, res) => {
    const url = (req.url || '/').split('?')[0];

    if (!isAllowedHost(req)) {
      res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Misdirected request');
      return;
    }

    if (isRateLimited(req)) {
      res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Too many failed attempts');
      return;
    }

    if (!isAuthorizedRequest(req)) {
      recordAuthFailure(req);
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Unauthorized: valid session token required');
      return;
    }

    if (url === '/' || url === '/index.html') {
      try {
        const html = fs.readFileSync(MOBILE_HTML_PATH, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          // Cookie lets the page drop the token from its URL (history, screenshots, Referer).
          'Set-Cookie': `${COOKIE_NAME}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`,
          'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          // Token lives in the URL: keep it out of Referer headers and caches.
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end(html);
      } catch (err) {
        res.writeHead(500);
        res.end('Mobile UI unavailable');
      }
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  // ── WebSocket server ───────────────────────────────────────────────────────

  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: MAX_MESSAGE_BYTES,
    verifyClient: ({ req }, done) => {
      if (!isAllowedHost(req) || !isAllowedOrigin(req)) {
        done(false, 403, 'Forbidden');
        return;
      }
      if (isRateLimited(req)) {
        done(false, 429, 'Too many failed attempts');
        return;
      }
      if (!isAuthorizedRequest(req)) {
        recordAuthFailure(req);
        done(false, 401, 'Unauthorized');
        return;
      }
      if (clients.size >= MAX_CLIENTS) {
        done(false, 503, 'Too many connected devices');
        return;
      }
      done(true);
    }
  });

  wss.on('connection', (ws) => {
    clients.add(ws);
    setClientCount(clients.size);
    console.log(`[MobileServer] Client connected (total: ${clients.size})`);

    // Send initial state
    const screenshotMgr = getScreenshotManager();
    sendTo(ws, 'connected', {
      screenshotsCount: screenshotMgr ? screenshotMgr.getScreenshotsCount() : 0
    });

    ws.on('message', async (rawData, _isBinary) => {
      let msg;
      try {
        msg = JSON.parse(rawData.toString());
      } catch (_) {
        sendTo(ws, 'error', { message: 'Invalid message format' });
        return;
      }

      const geminiRuntime = getGeminiRuntime();
      const screenshotManager = getScreenshotManager();

      switch (msg.type) {

        // ── Screenshot ─────────────────────────────────────────────────────
        case 'take-screenshot': {
          if (!isUnlocked()) {
            sendTo(ws, 'error', { message: 'Unlock Scorpion on the computer first.' });
            break;
          }
          if (!screenshotManager) {
            sendTo(ws, 'error', { message: 'Screenshot manager not ready' });
            break;
          }
          try {
            await screenshotManager.takeStealthScreenshot();
            // screenshot-taken-stealth is emitted via augmented sendToRenderer → broadcast
          } catch (err) {
            sendTo(ws, 'error', { message: `Screenshot failed: ${err.message}` });
          }
          break;
        }

        // ── Ask AI ─────────────────────────────────────────────────────────
        case 'ask-ai': {
          if (!isUnlocked()) {
            sendTo(ws, 'error', { message: 'Unlock Scorpion on the computer first.' });
            break;
          }
          if (!geminiRuntime || !geminiRuntime.hasApiKeys()) {
            sendTo(ws, 'error', { message: 'No API key configured. Add it in the desktop Settings.' });
            break;
          }

          const contextString = typeof msg.contextString === 'string' ? msg.contextString.trim() : '';
          if (contextString.length > MAX_CONTEXT_CHARS) {
            sendTo(ws, 'error', { message: 'Message too long.' });
            break;
          }

          if (!contextString && !screenshotManager?.hasScreenshots()) {
            sendTo(ws, 'error', { message: 'Take a screenshot or type a question first.' });
            break;
          }

          // Fire-and-forget; stream events go back via broadcast
          (async () => {
            try {
              broadcast('ai-stream-start', { actionId: 'askAi' });

              const onChunk = createStreamForwarder((payload) => {
                broadcast('ai-stream-chunk', { actionId: 'askAi', ...payload });
              });

              let text = '';

              if (screenshotManager && screenshotManager.hasScreenshots()) {
                const { imageParts } = await screenshotManager.buildImagePartsFromScreenshots({ strict: false });
                if (imageParts.length > 0) {
                  text = await geminiRuntime.executeWithKeyFailover((svc) => {
                    if (!svc || !svc.model) throw new Error('AI model not initialized');
                    return svc.askAiWithSessionContextAndScreenshots(imageParts, {
                      contextString,
                      transcriptContext: '',
                      sessionSummary: '',
                      screenshotCount: imageParts.length,
                      onChunk
                    });
                  });
                }
              }

              if (!text) {
                text = await geminiRuntime.executeWithKeyFailover((svc) => {
                  if (!svc || !svc.model) throw new Error('AI model not initialized');
                  return svc.askAiWithSessionContext({
                    contextString,
                    transcriptContext: '',
                    sessionSummary: '',
                    screenshotCount: 0,
                    onChunk
                  });
                });
              }

              broadcast('ai-stream-end', { actionId: 'askAi' });
            } catch (err) {
              console.error('[MobileServer] ask-ai error:', err.message);
              broadcast('ai-stream-end', { actionId: 'askAi' });
              broadcast('error', { message: err.message });
            }
          })();
          break;
        }

        // ── Clear conversation history ──────────────────────────────────────
        case 'clear-conversation': {
          if (!allowRemoteClear) {
            sendTo(ws, 'error', { message: 'Remote conversation clearing is disabled' });
            break;
          }
          try {
            const geminiService = geminiRuntime?.getService();
            if (geminiService) geminiService.clearHistory();
            if (screenshotManager?.clearStealth) screenshotManager.clearStealth();
            // Tell the desktop renderer to wipe its chat UI as well.
            if (typeof notifyDesktop === 'function') {
              notifyDesktop('clear-from-mobile', {});
            }
            broadcast('clear-done', {});
          } catch (err) {
            sendTo(ws, 'error', { message: `Clear failed: ${err.message}` });
          }
          break;
        }

        default:
          sendTo(ws, 'error', { message: `Unknown command: ${msg.type}` });
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      setClientCount(clients.size);
      console.log(`[MobileServer] Client disconnected (total: ${clients.size})`);
    });

    ws.on('error', (err) => {
      console.error('[MobileServer] WebSocket error:', err.message);
      clients.delete(ws);
      setClientCount(clients.size);
    });
  });

  // ── Start listening ────────────────────────────────────────────────────────

  httpServer.listen(port, bindHost, () => {
    const addr = httpServer.address();
    if (addr && typeof addr === 'object' && addr.port) {
      status.port = addr.port;
    }
    refreshUrls();
    status.listening = true;
    status.error = null;
    emitStatus();
    console.log(`[MobileServer] Listening on ${bindHost}:${status.port} (token auth enabled)`);
    // Token stays out of logs; the desktop UI shows the full pairing URL.
    for (const { name, url, virtual } of status.urls) {
      const tag = virtual ? '  [virtual — phone probably cannot reach]' : '';
      console.log(`[MobileServer] URL (${name}): ${url.split('?')[0]}${tag}`);
    }
  });

  httpServer.on('error', (err) => {
    status.listening = false;
    status.error = err.message;
    emitStatus();
    if (err.code === 'EADDRINUSE') {
      console.error(`[MobileServer] Port ${status.port} already in use — mobile companion disabled`);
    } else {
      console.error('[MobileServer] HTTP server error:', err.message);
    }
  });

  return {
    broadcast,
    getStatus: () => ({ ...status }),
    getToken: () => sessionToken,
    emitStatus,
    close() {
      try {
        wss.close();
        httpServer.close();
        status.listening = false;
        status.clientCount = 0;
        emitStatus();
      } catch (_) { /* ignore */ }
    }
  };
}

module.exports = { createMobileServer };
