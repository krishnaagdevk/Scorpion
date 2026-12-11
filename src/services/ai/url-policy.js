'use strict';

// Base URLs receive API keys, screenshots and transcripts, so restrict where
// they may point: https anywhere, plain http only on this machine / private LAN.

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '::1') return true;
  if (/^fc[0-9a-f]{2}:|^fd[0-9a-f]{2}:/.test(h)) return true; // IPv6 unique local
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isMetadataHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return /^169\.254\./.test(h) || h === 'metadata.google.internal';
}

// Returns the normalized URL (no trailing slash, query or fragment) or throws.
function validateBaseUrl(raw, label = 'Base URL') {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch (_) {
    throw new Error(`${label} is not a valid URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must start with http:// or https://.`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} must not contain credentials.`);
  }
  if (isMetadataHost(url.hostname)) {
    throw new Error(`${label} points at a reserved address.`);
  }
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) {
    throw new Error(`${label} must use https unless it points at this machine or a private network.`);
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

// Lenient form for restoring saved state: bad value falls back to the default.
function validateBaseUrlOrDefault(raw, fallback, label) {
  try {
    return validateBaseUrl(raw || fallback, label);
  } catch (error) {
    console.warn(`[url-policy] ${error.message} Using default.`);
    return validateBaseUrl(fallback, label);
  }
}

module.exports = { isPrivateHost, validateBaseUrl, validateBaseUrlOrDefault };
