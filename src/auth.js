'use strict';
// Authentication: scrypt password hashing with per-user salt, and HMAC-SHA256
// signed expiring tokens (JWT-style, implemented with Node crypto only).
const crypto = require('node:crypto');

let SECRET = process.env.JWT_SECRET;
if (!SECRET) {
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[auth] JWT_SECRET not set — using a random per-boot secret. Tokens will not survive restarts. Set JWT_SECRET in production.');
}
const TOKEN_TTL_MS = Number(process.env.TOKEN_TTL_MS || 7 * 24 * 3600 * 1000);

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  const hash = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function signToken(user) {
  const payload = { sub: user.id, username: user.username, exp: Date.now() + TOKEN_TTL_MS };
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

// Returns payload or null. Any tampering, bad format, or expiry => null.
function verifyToken(token) {
  if (typeof token !== 'string' || token.length > 512) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload.sub !== 'number' || typeof payload.exp !== 'number') return null;
  if (payload.exp < Date.now()) return null;
  return payload;
}

function authMiddleware(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: 'Login required' });
  req.user = { id: payload.sub, username: payload.username };
  next();
}

// Optional auth: attaches req.user when a valid token is present, never blocks.
function optionalAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  req.user = payload ? { id: payload.sub, username: payload.username } : null;
  next();
}

module.exports = { hashPassword, verifyPassword, signToken, verifyToken, authMiddleware, optionalAuth };
