'use strict';

const { checkScreenProtection } = require('../system/system-readiness');

/**
 * Audits the local runtime configuration for privacy and visibility risks.
 * Returns a list of structured findings without mutating system state.
 */
async function runPrivacyAudit({
  appEnvironment = {},
  appState = {},
  mobileServerStatus = null,
  pointerMode = 'stealth',
  safeStorageAvailable = true,
  releaseOverride = null,
  platformOverride = process.platform
} = {}) {
  const findings = [];

  const screenCheck = await checkScreenProtection(releaseOverride, platformOverride);
  const hideFromCapture = appEnvironment.hideFromScreenCapture !== false;
  findings.push({
    id: 'screen-capture-protection',
    ok: hideFromCapture && screenCheck.status === 'pass',
    severity: !hideFromCapture ? 'high' : (screenCheck.status === 'pass' ? 'none' : 'medium'),
    summary: !hideFromCapture
      ? 'HIDE_FROM_SCREEN_CAPTURE is disabled; window is visible in screen shares.'
      : screenCheck.details
  });

  const listening = Boolean(mobileServerStatus?.listening);
  const allowLan = Boolean(mobileServerStatus?.allowLan);
  findings.push({
    id: 'mobile-server-exposure',
    ok: !listening,
    severity: listening ? (allowLan ? 'high' : 'low') : 'none',
    summary: !listening
      ? 'Mobile companion server is disabled (no local listening port).'
      : `Mobile companion server listening on ${mobileServerStatus.host || '127.0.0.1'}:${mobileServerStatus.port || 7823}.`
  });

  const stealthPointerOk = pointerMode === 'stealth' || pointerMode === 'hidden';
  findings.push({
    id: 'pointer-visibility',
    ok: stealthPointerOk,
    severity: stealthPointerOk ? 'none' : 'low',
    summary: stealthPointerOk
      ? `Pointer mode is "${pointerMode}" (OS cursor suppressed over protected window).`
      : 'Pointer mode is "system"; OS cursor is not suppressed over the window.'
  });

  const encryptionReady = Boolean(safeStorageAvailable);
  findings.push({
    id: 'at-rest-encryption',
    ok: encryptionReady,
    severity: encryptionReady ? 'none' : 'medium',
    summary: encryptionReady
      ? 'OS keychain encryption (safeStorage) is available for secrets and Q&A history.'
      : 'OS keychain encryption (safeStorage) is unavailable; API secrets will not be written to disk.'
  });

  const wipeOnExit = Boolean(appState?.wipeHistoryOnExit);
  findings.push({
    id: 'history-retention',
    ok: wipeOnExit,
    severity: wipeOnExit ? 'none' : 'info',
    summary: wipeOnExit
      ? 'Q&A history is configured to wipe automatically on exit.'
      : 'Q&A history persists encrypted on disk across exits.'
  });

  return {
    ok: findings.every((item) => item.severity !== 'high'),
    findings
  };
}

module.exports = {
  runPrivacyAudit
};
