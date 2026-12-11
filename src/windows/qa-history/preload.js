const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('qaApi', {
  getQaHistory: () => ipcRenderer.invoke('get-qa-history'),
  clearQaHistory: () => ipcRenderer.invoke('clear-qa-history'),
  deleteQaItem: (id) => ipcRenderer.invoke('delete-qa-item', id),
  restoreQaItems: (items) => ipcRenderer.invoke('restore-qa-items', items),
  translateCodeSnippet: (payload) => ipcRenderer.invoke('translate-code-snippet', payload),
  askFollowUpQuestion: (payload) => ipcRenderer.invoke('ask-follow-up-question', payload),
  closeQaWindow: () => ipcRenderer.invoke('close-qa-window'),
  copyToClipboard: (text) => ipcRenderer.invoke('copy-to-clipboard', text),
  toggleAlwaysOnTop: (enabled) => ipcRenderer.invoke('qa-window-toggle-pin', enabled),
  getWindowBounds: () => ipcRenderer.invoke('get-window-bounds'),
  moveWindowBy: (deltaX, deltaY, opts) => ipcRenderer.invoke('move-window-by', {
    deltaX,
    deltaY,
    ...(opts && typeof opts === 'object' ? opts : {})
  }),
  resizeWindowBy: (params) => ipcRenderer.invoke('resize-window-by', params),
  setWindowFocusable: (enabled) => ipcRenderer.invoke('set-window-focusable', enabled),
  toggleClickThrough: (enabled) => ipcRenderer.invoke('toggle-click-through', enabled),
  getClickThroughStatus: () => ipcRenderer.invoke('get-click-through-status'),
  onClickThroughModeChanged: (callback) => {
    const handler = (_event, enabled) => callback(enabled);
    ipcRenderer.on('set-click-through-mode', handler);
    return () => ipcRenderer.removeListener('set-click-through-mode', handler);
  },
  togglePointerVisibility: (mode) => ipcRenderer.invoke('toggle-pointer-visibility', mode),
  getPointerVisibilityStatus: () => ipcRenderer.invoke('get-pointer-visibility-status'),
  onPointerVisibilityChanged: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('set-pointer-visibility', handler);
    return () => ipcRenderer.removeListener('set-pointer-visibility', handler);
  },
  onQaItemAdded: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('qa-history-item-added', handler);
    return () => ipcRenderer.removeListener('qa-history-item-added', handler);
  },
  onQaAnswerChunk: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('qa-history-answer-chunk', handler);
    return () => ipcRenderer.removeListener('qa-history-answer-chunk', handler);
  },
  onQaAnswerComplete: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('qa-history-answer-complete', handler);
    return () => ipcRenderer.removeListener('qa-history-answer-complete', handler);
  },
  onQaHistoryCleared: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('qa-history-cleared', handler);
    return () => ipcRenderer.removeListener('qa-history-cleared', handler);
  }
});
