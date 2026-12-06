'use strict';

/**
 * In-memory-only session telemetry tracker (zero disk writes, zero network beacons).
 */
function createSessionTelemetry({ now = () => Date.now() } = {}) {
  const startedAt = now();
  const counters = {
    screenshotsTaken: 0,
    aiQueries: 0,
    privacyAudits: 0
  };
  let lastPrivacyAudit = null;

  function recordEvent(eventName) {
    if (Object.prototype.hasOwnProperty.call(counters, eventName)) {
      counters[eventName] += 1;
    }
  }

  function setLastPrivacyAudit(report) {
    lastPrivacyAudit = report || null;
  }

  function getSnapshot() {
    return {
      startedAt,
      uptimeMs: Math.max(0, now() - startedAt),
      counters: { ...counters },
      lastPrivacyAudit
    };
  }

  function reset() {
    counters.screenshotsTaken = 0;
    counters.aiQueries = 0;
    counters.privacyAudits = 0;
    lastPrivacyAudit = null;
  }

  return {
    recordEvent,
    setLastPrivacyAudit,
    getSnapshot,
    reset
  };
}

module.exports = {
  createSessionTelemetry
};
