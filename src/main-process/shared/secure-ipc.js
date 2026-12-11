'use strict';

// Only Scorpion's own windows (loaded from disk) may call main-process IPC.
// A page that somehow got loaded elsewhere, or an injected frame, is refused.

const TRUSTED_PAGES = [
  '/windows/assistant/renderer.html',
  '/windows/qa-history/renderer.html'
];

function isTrustedUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'file:') return false;
    const pathname = decodeURIComponent(parsed.pathname).replace(/\\/g, '/');
    return TRUSTED_PAGES.some((page) => pathname.endsWith(page));
  } catch (_) {
    return false;
  }
}

function isTrustedEvent(event) {
  const url = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
  return isTrustedUrl(url);
}

function createSecureIpc(ipcMain, { isTrusted = isTrustedEvent } = {}) {
  return {
    handle(channel, handler) {
      ipcMain.handle(channel, (event, ...args) => {
        if (!isTrusted(event)) {
          console.warn(`[IPC] Refused "${channel}" from untrusted sender`);
          throw new Error('Untrusted sender');
        }
        return handler(event, ...args);
      });
    },
    on(channel, listener) {
      ipcMain.on(channel, (event, ...args) => {
        if (!isTrusted(event)) {
          console.warn(`[IPC] Ignored "${channel}" from untrusted sender`);
          return;
        }
        listener(event, ...args);
      });
    }
  };
}

module.exports = { createSecureIpc, isTrustedEvent, isTrustedUrl };
