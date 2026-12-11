const fs = require('fs');
const path = require('path');
const { createQaHistoryWindow } = require('../../../windows/qa-history/window');

const ENCRYPTED_PREFIX = 'enc:v1:';

function resolveUsableSafeStorage(override) {
  try {
    const storage = override || require('electron')?.safeStorage;
    return storage && storage.isEncryptionAvailable() ? storage : null;
  } catch (_) {
    return null;
  }
}

function createQaManager({ app, screen, getAppEnvironment, getInitialOpacity, getInitialClickThrough, safeStorage, sendToMainWindow }) {
  // Privacy: history is encrypted at rest with the OS keychain when available.
  // Plaintext files from older versions still load and are re-saved encrypted.
  const storage = resolveUsableSafeStorage(safeStorage);
  let qaWindow = null;
  let qaHistory = [];
  const baseDir = app && typeof app.getPath === 'function'
    ? app.getPath('userData')
    : process.cwd();
  const historyPath = path.join(baseDir, 'cache', 'qa-history.json');

  // Load persisted history
  try {
    if (fs.existsSync(historyPath)) {
      let raw = fs.readFileSync(historyPath, 'utf8');
      if (raw.startsWith(ENCRYPTED_PREFIX)) {
        raw = storage.decryptString(Buffer.from(raw.slice(ENCRYPTED_PREFIX.length), 'base64'));
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        qaHistory = parsed;
      }
    }
  } catch (err) {
    console.error('Failed to load qa-history cache:', err.message);
    qaHistory = [];
  }

  function persistHistory() {
    try {
      const cacheDir = path.dirname(historyPath);
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      }
      const json = JSON.stringify(qaHistory.slice(-100), null, 2);
      const out = storage
        ? ENCRYPTED_PREFIX + storage.encryptString(json).toString('base64')
        : json;
      fs.writeFileSync(historyPath, out, { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      console.error('Failed to persist qa-history:', err.message);
    }
  }

  // Privacy: drop in-memory history and delete the on-disk copy.
  function wipeHistory() {
    qaHistory = [];
    try {
      fs.rmSync(historyPath, { force: true });
    } catch (err) {
      console.error('Failed to delete qa-history cache:', err.message);
    }
  }

  function ensureQaWindowCreated() {
    if (qaWindow && !qaWindow.isDestroyed()) {
      return qaWindow;
    }

    try {
      const appEnv = typeof getAppEnvironment === 'function' ? getAppEnvironment() : {};
      const initialOpacity = typeof getInitialOpacity === 'function' ? getInitialOpacity() : 1;
      const initialClickThrough = typeof getInitialClickThrough === 'function' ? getInitialClickThrough() : false;
      qaWindow = createQaHistoryWindow({
        app,
        screen,
        hideFromScreenCapture: true,
        initialOpacity,
        initialClickThrough,
        autoShow: false,
        onClosed: () => {
          qaWindow = null;
        }
      });
    } catch (err) {
      // In unit test runner / headless environments without full Electron BrowserWindow
    }

    return qaWindow;
  }

  function sendToQaWindow(channel, data) {
    if (typeof sendToMainWindow === 'function') {
      try {
        sendToMainWindow(channel, data);
      } catch (_) {}
    }
    if (qaWindow && !qaWindow.isDestroyed() && qaWindow.webContents) {
      try {
        if (qaWindow.webContents.isLoading && qaWindow.webContents.isLoading()) {
          qaWindow.webContents.once('did-finish-load', () => {
            try {
              if (qaWindow && !qaWindow.isDestroyed() && qaWindow.webContents) {
                qaWindow.webContents.send(channel, data);
              }
            } catch (err) {}
          });
          return;
        }
        qaWindow.webContents.send(channel, data);
      } catch (err) {
        console.error(`Failed to send to QA window [${channel}]:`, err.message);
      }
    }
  }

  function openQaWindow() {
    if (qaWindow && !qaWindow.isDestroyed()) {
      try {
        if (qaWindow.isMinimized && qaWindow.isMinimized()) {
          qaWindow.restore();
        }
        qaWindow.showInactive();
        if (typeof qaWindow.moveTop === 'function') {
          qaWindow.moveTop();
        }
      } catch (err) {}
      if (typeof sendToMainWindow === 'function') {
        try { sendToMainWindow('qa-window-status', { isOpen: true }); } catch (_) {}
      }
      return qaWindow;
    }

    try {
      const appEnv = typeof getAppEnvironment === 'function' ? getAppEnvironment() : {};
      const initialOpacity = typeof getInitialOpacity === 'function' ? getInitialOpacity() : 1;
      const initialClickThrough = typeof getInitialClickThrough === 'function' ? getInitialClickThrough() : false;
      qaWindow = createQaHistoryWindow({
        app,
        screen,
        hideFromScreenCapture: true,
        initialOpacity,
        initialClickThrough,
        autoShow: true,
        onClosed: () => {
          qaWindow = null;
          if (typeof sendToMainWindow === 'function') {
            try { sendToMainWindow('qa-window-status', { isOpen: false }); } catch (_) {}
          }
        }
      });
      if (typeof sendToMainWindow === 'function') {
        try { sendToMainWindow('qa-window-status', { isOpen: true }); } catch (_) {}
      }
    } catch (err) {}

    return qaWindow;
  }

  function closeQaWindow() {
    if (qaWindow && !qaWindow.isDestroyed()) {
      try {
        if (typeof qaWindow.setFocusable === 'function') {
          qaWindow.setFocusable(false);
        }
        qaWindow.hide();
      } catch (err) {
        try {
          qaWindow.destroy();
        } catch (closeErr) {}
        qaWindow = null;
      }
    }
    if (typeof sendToMainWindow === 'function') {
      try { sendToMainWindow('qa-window-status', { isOpen: false }); } catch (_) {}
    }
  }

  function toggleQaWindow(forceState) {
    if (forceState === true) {
      return openQaWindow();
    }
    if (forceState === false) {
      closeQaWindow();
      return null;
    }

    if (qaWindow && !qaWindow.isDestroyed() && qaWindow.isVisible()) {
      closeQaWindow();
      return null;
    }
    return openQaWindow();
  }

  function recordQuestion({ question, source = 'voice', sessionSummary = '' }) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const item = {
      id,
      question: String(question || '').trim(),
      answer: '',
      source,
      hasCode: false,
      sessionSummary,
      timestamp: new Date().toISOString(),
      status: 'evaluating'
    };

    qaHistory.push(item);
    if (qaHistory.length > 100) {
      qaHistory = qaHistory.slice(-100);
    }

    persistHistory();

    // Automatically display separate stealth window for candidate
    try {
      openQaWindow();
    } catch (err) {}

    sendToQaWindow('qa-history-item-added', item);
    return id;
  }

  function appendChunk(id, chunk) {
    const item = qaHistory.find(i => i.id === id);
    if (!item) return;

    item.answer = (item.answer || '') + (chunk || '');
    sendToQaWindow('qa-history-answer-chunk', { id, chunk });
  }

  function finalizeAnswer(id, answer) {
    const item = qaHistory.find(i => i.id === id);
    if (!item) return;

    item.answer = answer || item.answer;
    item.status = 'completed';
    item.hasCode = /```/.test(item.answer);

    const aiQMatch = item.answer.match(/(?:\*{0,2}🎯\s*Question:\*{0,2}|🎯\s*Question:?)\s*([^\n\r]+)/i);
    if (aiQMatch && aiQMatch[1] && aiQMatch[1].trim().length > 3) {
      item.identifiedQuestion = aiQMatch[1].trim();
    }

    persistHistory();

    try {
      openQaWindow();
    } catch (err) {}

    sendToQaWindow('qa-history-answer-complete', {
      id,
      answer: item.answer,
      identifiedQuestion: item.identifiedQuestion
    });
  }

  function getHistory() {
    return [...qaHistory];
  }

  function clearHistory() {
    qaHistory = [];
    persistHistory();
    sendToQaWindow('qa-history-cleared');
    return { success: true };
  }

  function deleteItem(id) {
    qaHistory = qaHistory.filter(i => String(i.id) !== String(id));
    persistHistory();
    return { success: true };
  }

  function restoreItems(items = []) {
    if (Array.isArray(items) && items.length > 0) {
      const existingIds = new Set(qaHistory.map(i => String(i.id)));
      for (const it of items) {
        if (!existingIds.has(String(it.id))) {
          qaHistory.unshift(it);
          existingIds.add(String(it.id));
        }
      }
      persistHistory();
      return { success: true, count: qaHistory.length };
    }
    return { success: false };
  }

  function registerIpc(ipcMain) {
    ipcMain.handle('close-qa-window', (event) => {
      closeQaWindow();
      try {
        const { BrowserWindow } = require('electron');
        const senderWin = event?.sender ? BrowserWindow.fromWebContents(event.sender) : null;
        if (senderWin && !senderWin.isDestroyed() && senderWin.isVisible()) {
          senderWin.hide();
        }
      } catch (_) {}
      return { success: true, isOpen: false };
    });

    ipcMain.handle('toggle-qa-window', (_event, forceState) => {
      const win = toggleQaWindow(forceState);
      return { success: true, isOpen: Boolean(win) };
    });

    ipcMain.handle('get-qa-history', () => {
      return getHistory();
    });

    ipcMain.handle('clear-qa-history', () => {
      return clearHistory();
    });

    ipcMain.handle('delete-qa-item', (_event, id) => {
      return deleteItem(id);
    });

    ipcMain.handle('restore-qa-items', (_event, items) => {
      return restoreItems(items);
    });

    ipcMain.handle('qa-window-toggle-pin', (_event, enabled) => {
      if (qaWindow && !qaWindow.isDestroyed()) {
        qaWindow.setAlwaysOnTop(true, Boolean(enabled) ? 'pop-up-menu' : 'floating');
      }
      return { success: true };
    });

    ipcMain.handle('qa-window-get-status', () => {
      return {
        isOpen: Boolean(qaWindow && !qaWindow.isDestroyed() && qaWindow.isVisible()),
        count: qaHistory.length
      };
    });
  }

  return {
    openQaWindow,
    ensureQaWindowCreated,
    closeQaWindow,
    toggleQaWindow,
    recordQuestion,
    appendChunk,
    finalizeAnswer,
    getHistory,
    clearHistory,
    wipeHistory,
    deleteItem,
    restoreItems,
    registerIpc,
    getQaWindow: () => qaWindow
  };
}

module.exports = {
  createQaManager
};
