'use strict';

/**
 * Stealth Virtual Pointer Controller
 *
 * Completely suppresses the OS hardware mouse pointer over protected windows
 * so screen sharing tools (Zoom, Microsoft Teams, Google Meet, Discord, OBS)
 * capture NO mouse movement.
 *
 * Simultaneously renders a silky, high-FPS in-DOM virtual cursor that is
 * visible to the user on their screen, but excluded from most screen-share
 * capture because the window uses SetWindowDisplayAffinity
 * (WDA_EXCLUDEFROMCAPTURE). This does not cover every capture path.
 */

const CURSOR_ID = 'stealth-virtual-cursor';

function createCursorSvg() {
  return `
    <svg class="stealth-cursor-svg" width="22" height="26" viewBox="0 0 22 26" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M2 2L8.8 21.2L12.4 14.2L19.8 11.2L2 2Z" fill="#FFFFFF" stroke="#0F172A" stroke-width="1.8" stroke-linejoin="round"/>
      <circle class="stealth-cursor-accent" cx="3" cy="3" r="1.5" fill="#0EA5E9" />
    </svg>
  `;
}

function initStealthCursor({
  onModeChange = null,
  getInitialStatus = null,
  toggleApi = null,
  onPointerVisibilityChanged = null
} = {}) {
  let currentMode = 'stealth'; // 'stealth' | 'hidden' | 'system'
  let cursorEl = document.getElementById(CURSOR_ID);

  if (!cursorEl) {
    cursorEl = document.createElement('div');
    cursorEl.id = CURSOR_ID;
    cursorEl.className = 'stealth-virtual-cursor';
    cursorEl.setAttribute('aria-hidden', 'true');
    cursorEl.innerHTML = createCursorSvg();
    document.body.appendChild(cursorEl);
  }

  let targetX = -100;
  let targetY = -100;
  let isRafScheduled = false;
  let isInsideWindow = false;

  function renderCursorPosition() {
    if (cursorEl) {
      cursorEl.style.transform = `translate3d(${targetX}px, ${targetY}px, 0)`;
    }
    isRafScheduled = false;
  }

  function schedulePositionUpdate(x, y) {
    targetX = x;
    targetY = y;
    if (!isRafScheduled) {
      isRafScheduled = true;
      requestAnimationFrame(renderCursorPosition);
    }
  }

  function checkInteractiveElement(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return !!target.closest(
      'button, a, input, select, textarea, [role="button"], [data-tooltip], ' +
      '.action-btn, .titlebar-btn, .copy-btn, .action-pill-btn, .filter-pill, ' +
      '.close-btn, .pin-app-btn, .transcription-btn, .mode-pill, .preset-button'
    );
  }

  function applyMode(mode) {
    currentMode = mode || 'stealth';
    const docEl = document.documentElement;

    if (currentMode === 'stealth') {
      docEl.classList.add('stealth-cursor-mode');
      document.body?.style?.setProperty?.('cursor', 'none', 'important');
      cursorEl.classList.remove('cursor-hidden');
      if (isInsideWindow) {
        cursorEl.classList.add('cursor-visible');
      }
    } else if (currentMode === 'hidden') {
      docEl.classList.add('stealth-cursor-mode');
      document.body?.style?.setProperty?.('cursor', 'none', 'important');
      cursorEl.classList.add('cursor-hidden');
      cursorEl.classList.remove('cursor-visible');
    } else if (currentMode === 'system') {
      docEl.classList.remove('stealth-cursor-mode');
      document.body?.style?.removeProperty?.('cursor');
      cursorEl.classList.add('cursor-hidden');
      cursorEl.classList.remove('cursor-visible');
    }

    if (typeof onModeChange === 'function') {
      onModeChange(currentMode);
    }
  }

  function handlePointerMove(e) {
    isInsideWindow = true;
    schedulePositionUpdate(e.clientX, e.clientY);

    if (currentMode === 'stealth') {
      cursorEl.classList.add('cursor-visible');
      if (checkInteractiveElement(e.target)) {
        cursorEl.classList.add('cursor-pointer');
      } else {
        cursorEl.classList.remove('cursor-pointer');
      }
    }
  }

  function handlePointerDown() {
    if (cursorEl) {
      cursorEl.classList.add('cursor-clicking');
    }
  }

  function handlePointerUp() {
    if (cursorEl) {
      cursorEl.classList.remove('cursor-clicking');
    }
  }

  function handlePointerEnter(e) {
    isInsideWindow = true;
    schedulePositionUpdate(e.clientX, e.clientY);
    if (currentMode === 'stealth') {
      cursorEl.classList.add('cursor-visible');
    }
  }

  function handlePointerLeave() {
    isInsideWindow = false;
    if (cursorEl) {
      cursorEl.classList.remove('cursor-visible');
      cursorEl.classList.remove('cursor-clicking');
    }
  }

  const pointerEventTarget = typeof document.addEventListener === 'function' ? document : window;
  const boundaryEventTarget = typeof document.documentElement?.addEventListener === 'function'
    ? document.documentElement
    : window;

  pointerEventTarget.addEventListener('pointermove', handlePointerMove, { capture: true, passive: true });
  pointerEventTarget.addEventListener('mousemove', handlePointerMove, { capture: true, passive: true });
  pointerEventTarget.addEventListener('pointerdown', handlePointerDown, { capture: true, passive: true });
  pointerEventTarget.addEventListener('pointerup', handlePointerUp, { capture: true, passive: true });
  boundaryEventTarget.addEventListener('mouseenter', handlePointerEnter, { passive: true });
  boundaryEventTarget.addEventListener('mouseleave', handlePointerLeave, { passive: true });
  window.addEventListener('blur', handlePointerLeave, { passive: true });

  // Initial default mode
  applyMode('stealth');

  // Subscribe to IPC mode changes
  let unsubscribe = null;
  if (typeof onPointerVisibilityChanged === 'function') {
    unsubscribe = onPointerVisibilityChanged((data) => {
      const nextMode = typeof data === 'string' ? data : data?.mode;
      if (nextMode) {
        applyMode(nextMode);
      }
    });
  }

  // Query initial status from main process if available
  if (typeof getInitialStatus === 'function') {
    Promise.resolve(getInitialStatus())
      .then((res) => {
        if (res?.mode) {
          applyMode(res.mode);
        }
      })
      .catch(() => {});
  }

  async function toggle() {
    if (typeof toggleApi === 'function') {
      try {
        const res = await toggleApi();
        if (res?.mode) {
          applyMode(res.mode);
          return res.mode;
        }
      } catch (_) {}
    }
    const next = currentMode === 'stealth' ? 'hidden' : 'stealth';
    applyMode(next);
    return next;
  }

  function destroy() {
    pointerEventTarget.removeEventListener('pointermove', handlePointerMove, { capture: true });
    pointerEventTarget.removeEventListener('mousemove', handlePointerMove, { capture: true });
    pointerEventTarget.removeEventListener('pointerdown', handlePointerDown, { capture: true });
    pointerEventTarget.removeEventListener('pointerup', handlePointerUp, { capture: true });
    boundaryEventTarget.removeEventListener('mouseenter', handlePointerEnter);
    boundaryEventTarget.removeEventListener('mouseleave', handlePointerLeave);
    window.removeEventListener('blur', handlePointerLeave);
    if (typeof unsubscribe === 'function') {
      unsubscribe();
    }
    if (cursorEl && cursorEl.parentNode) {
      cursorEl.parentNode.removeChild(cursorEl);
    }
    document.documentElement.classList.remove('stealth-cursor-mode');
    document.body?.style?.removeProperty?.('cursor');
  }

  return {
    getMode: () => currentMode,
    setMode: applyMode,
    toggle,
    destroy
  };
}

function isTextEditableElement(el) {
  if (!el || typeof el.closest !== 'function') return false;
  const target = el.closest('textarea, select, input, [contenteditable="true"]');
  if (!target) return false;
  if (target.tagName === 'INPUT') {
    const type = String(target.type || 'text').toLowerCase();
    if (['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file'].includes(type)) {
      return false;
    }
  }
  return !target.disabled && !target.readOnly;
}

/**
 * Keeps overlay windows non-focusable during button/drag interactions and
 * enables focus only while typing inside a text input/textarea/select.
 */
function initInputOnlyFocus(setFocusable) {
  if (typeof setFocusable !== 'function' || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return () => {};
  }

  let focusActive = false;
  const updateFocusable = (next) => {
    const desired = Boolean(next);
    if (focusActive === desired) {
      return Promise.resolve();
    }
    focusActive = desired;
    return Promise.resolve(setFocusable(desired)).catch(() => {});
  };

  const handlePointerDown = (event) => {
    if (isTextEditableElement(event.target)) {
      const target = event.target.closest('textarea, select, input, [contenteditable="true"]');
      updateFocusable(true).then(() => {
        try {
          if (target && typeof target.focus === 'function') {
            target.focus();
          }
        } catch (_) {}
      });
    } else if (focusActive) {
      updateFocusable(false);
    }
  };

  const handleFocusOut = (event) => {
    if (!isTextEditableElement(event.relatedTarget)) {
      updateFocusable(false);
    }
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && isTextEditableElement(document.activeElement)) {
      try {
        document.activeElement.blur();
      } catch (_) {}
      updateFocusable(false);
    }
  };

  const handleWindowBlur = () => {
    focusActive = false;
  };

  document.addEventListener('pointerdown', handlePointerDown, { capture: true, passive: true });
  document.addEventListener('focusout', handleFocusOut, { capture: true, passive: true });
  document.addEventListener('keydown', handleKeyDown, { capture: true, passive: true });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', handleWindowBlur);
  }

  return () => {
    document.removeEventListener('pointerdown', handlePointerDown, { capture: true });
    document.removeEventListener('focusout', handleFocusOut, { capture: true });
    document.removeEventListener('keydown', handleKeyDown, { capture: true });
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('blur', handleWindowBlur);
    }
  };
}

/**
 * Enables selecting any text in non-editable areas and copying with Ctrl+C / Cmd+C
 * while keeping the overlay non-focusable (stealth) during normal usage.
 */
function initSelectionCopySupport({ setFocusable = null, writeTextToClipboard = null } = {}) {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return () => {};
  }

  let selectionFocusActive = false;

  const getSelectedText = () => {
    try {
      return String(window.getSelection?.()?.toString() || '');
    } catch (_) {
      return '';
    }
  };

  const setSelectionFocusable = (next) => {
    const desired = Boolean(next);
    if (selectionFocusActive === desired) return;
    selectionFocusActive = desired;
    if (typeof setFocusable === 'function') {
      Promise.resolve(setFocusable(desired)).catch(() => {});
    }
  };

  const syncSelectionFocus = () => {
    if (isTextEditableElement(document.activeElement)) {
      selectionFocusActive = false;
      return;
    }
    const hasSelection = getSelectedText().trim().length > 0;
    if (hasSelection) {
      setSelectionFocusable(true);
    } else if (selectionFocusActive) {
      setSelectionFocusable(false);
    }
  };

  const handlePointerUp = () => {
    setTimeout(syncSelectionFocus, 0);
  };

  const handleSelectionChange = () => {
    if (selectionFocusActive && getSelectedText().trim().length === 0 && !isTextEditableElement(document.activeElement)) {
      setSelectionFocusable(false);
    }
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && selectionFocusActive) {
      try {
        window.getSelection?.()?.removeAllRanges?.();
      } catch (_) {}
      setSelectionFocusable(false);
      return;
    }

    const isCopyShortcut = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && String(event.key || '').toLowerCase() === 'c';
    if (!isCopyShortcut) return;
    if (isTextEditableElement(document.activeElement)) return;

    const selectedText = getSelectedText();
    if (!selectedText) return;

    event.preventDefault();
    if (typeof writeTextToClipboard === 'function') {
      Promise.resolve(writeTextToClipboard(selectedText)).catch(() => {});
    } else if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(selectedText).catch(() => {});
    }
  };

  const handleWindowBlur = () => {
    selectionFocusActive = false;
  };

  document.addEventListener('pointerup', handlePointerUp, { capture: true, passive: true });
  document.addEventListener('selectionchange', handleSelectionChange, { passive: true });
  document.addEventListener('keydown', handleKeyDown, { capture: true });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', handleWindowBlur);
  }

  return () => {
    document.removeEventListener('pointerup', handlePointerUp, { capture: true });
    document.removeEventListener('selectionchange', handleSelectionChange);
    document.removeEventListener('keydown', handleKeyDown, { capture: true });
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('blur', handleWindowBlur);
    }
  };
}

if (typeof window !== 'undefined') {
  window.StealthCursor = { initStealthCursor, initInputOnlyFocus, initSelectionCopySupport };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { initStealthCursor, initInputOnlyFocus, initSelectionCopySupport, isTextEditableElement };
}
