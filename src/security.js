'use strict';
// Security middleware: headers, rate limiting, login throttling, validation helpers.

// --- Security headers on every response -------------------------------------
function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
      "connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'none'; " +
      "form-action 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  });
  // No CORS headers are sent: the API is same-origin only by default.
  next();
}

// --- Sliding-window rate limiter (per IP) ------------------------------------
function rateLimit({ windowMs, max, message }) {
  const hits = new Map(); // ip -> [timestamps]
  return (req, res, next) => {
    const now = Date.now();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    let arr = hits.get(ip) || [];
    arr = arr.filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      hits.set(ip, arr);
      return res.status(429).json({ error: message || 'Too many requests, slow down.' });
    }
    arr.push(now);
    hits.set(ip, arr);
    if (hits.size > 10000) hits.clear(); // crude memory guard
    next();
  };
}

// --- Login failure throttling (per username+IP) ------------------------------
const MAX_LOGIN_FAILS = Number(process.env.MAX_LOGIN_FAILS || 5);
const LOGIN_LOCK_MS = Number(process.env.LOGIN_LOCK_MS || 5 * 60 * 1000);
const loginFails = new Map(); // key -> {count, lockedUntil}

function loginThrottle(req, res, next) {
  const key = `${(req.body && req.body.username) || ''}|${req.ip || ''}`.toLowerCase();
  const rec = loginFails.get(key);
  if (rec && rec.lockedUntil > Date.now()) {
    return res.status(429).json({ error: 'Too many failed login attempts. Try again in a few minutes.' });
  }
  req.loginKey = key;
  next();
}

function recordLoginFail(key) {
  const rec = loginFails.get(key) || { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= MAX_LOGIN_FAILS) {
    rec.lockedUntil = Date.now() + LOGIN_LOCK_MS;
    rec.count = 0;
  }
  loginFails.set(key, rec);
}

function clearLoginFails(key) {
  loginFails.delete(key);
}

// --- Validation / escaping ----------------------------------------------------
// Usernames: letters, digits, underscore only. This makes stored-XSS via
// username impossible; the frontend also renders names with textContent.
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
function validUsername(u) {
  return typeof u === 'string' && USERNAME_RE.test(u);
}
function validPassword(p) {
  return typeof p === 'string' && p.length >= 8 && p.length <= 128;
}

// Custom passages: plain printable text only, length-limited, no angle
// brackets or control characters — neutralizes HTML/script injection.
function sanitizePassage(text) {
  if (typeof text !== 'string') return null;
  const cleaned = text.replace(/[<>\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length < 20 || cleaned.length > 400) return null;
  return cleaned;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

module.exports = {
  securityHeaders, rateLimit, loginThrottle, recordLoginFail, clearLoginFails,
  validUsername, validPassword, sanitizePassage, escapeHtml,
};
