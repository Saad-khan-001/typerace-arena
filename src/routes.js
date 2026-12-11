'use strict';
const express = require('express');
const crypto = require('node:crypto');
const { stmts, leaderboard } = require('./db');
const { hashPassword, verifyPassword, signToken, authMiddleware, optionalAuth } = require('./auth');
const {
  rateLimit, loginThrottle, recordLoginFail, clearLoginFails,
  validUsername, validPassword, sanitizePassage,
} = require('./security');
const race = require('./race');

const router = express.Router();

const authLimit = rateLimit({ windowMs: 60000, max: 20, message: 'Too many auth requests, slow down.' });
const apiLimit = rateLimit({ windowMs: 60000, max: 240, message: 'Too many requests, slow down.' });
router.use(apiLimit);

router.get('/health', (req, res) => res.json({ ok: true, app: 'typerace-arena', time: Date.now() }));

// --- Accounts -----------------------------------------------------------------
router.post('/auth/register', authLimit, (req, res) => {
  const { username, password } = req.body || {};
  if (!validUsername(username)) {
    return res.status(400).json({ error: 'Username must be 3-20 characters: letters, numbers, underscore.' });
  }
  if (!validPassword(password)) {
    return res.status(400).json({ error: 'Password must be 8-128 characters.' });
  }
  if (stmts.userByName.get(username)) {
    return res.status(409).json({ error: 'That username is already taken.' });
  }
  const { salt, hash } = hashPassword(password);
  const info = stmts.createUser.run(username, hash, salt, Date.now());
  const user = { id: Number(info.lastInsertRowid), username };
  res.status(201).json({ token: signToken(user), user });
});

router.post('/auth/login', authLimit, loginThrottle, (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Username and password required.' });
  }
  const row = stmts.userByName.get(username);
  // Always run scrypt (even for unknown users) to avoid timing oracles.
  const salt = row ? row.salt : '0'.repeat(32);
  const expected = row ? row.pass_hash : '0'.repeat(128);
  const ok = verifyPassword(password, salt, expected);
  if (!row || !ok) {
    recordLoginFail(req.loginKey);
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  clearLoginFails(req.loginKey);
  const user = { id: row.id, username: row.username };
  res.json({ token: signToken(user), user });
});

router.get('/auth/me', authMiddleware, (req, res) => {
  const row = stmts.userById.get(req.user.id);
  if (!row) return res.status(401).json({ error: 'Login required' });
  res.json({ user: { id: row.id, username: row.username } });
});

// --- Races --------------------------------------------------------------------
const DIFFICULTIES = ['easy', 'medium', 'hard'];
function cleanDifficulty(d) { return DIFFICULTIES.includes(d) ? d : 'medium'; }

// Ranked public matchmaking (login required).
router.post('/race/quick', authMiddleware, (req, res) => {
  const r = race.quickMatch(req.user, cleanDifficulty(req.body && req.body.difficulty));
  res.json({ raceId: r.id, state: race.snapshot(r, `u${req.user.id}`) });
});

// Guest quick-play vs bots (no account, not ranked, results not stored).
router.post('/race/guest', (req, res) => {
  const guestKey = crypto.randomBytes(8).toString('hex');
  const name = (req.body && typeof req.body.name === 'string' && /^[A-Za-z0-9_ ]{1,16}$/.test(req.body.name.trim()))
    ? req.body.name.trim() : 'Guest';
  const r = race.createRace({ difficulty: cleanDifficulty(req.body && req.body.difficulty), guestOnly: true });
  race.addPlayer(r, { username: name, guestKey });
  race.startCountdown(r, true);
  res.json({ raceId: r.id, guestKey, state: race.snapshot(r, `g${guestKey}`) });
});

// Private room with invite code (login required to create).
router.post('/race/room', authMiddleware, (req, res) => {
  const body = req.body || {};
  let customPassage = null;
  if (body.customPassage) {
    customPassage = sanitizePassage(body.customPassage);
    if (!customPassage) {
      return res.status(400).json({ error: 'Custom passage must be 20-400 plain characters (no < or >).' });
    }
  }
  const r = race.createRace({
    difficulty: cleanDifficulty(body.difficulty), customPassage, isPrivate: true,
  });
  r.hostKey = `u${req.user.id}`;
  race.addPlayer(r, { userId: req.user.id, username: req.user.username });
  res.status(201).json({ raceId: r.id, code: r.code, state: race.snapshot(r, `u${req.user.id}`) });
});

// Join a private room by code (login required for ranked play).
router.post('/race/join', authMiddleware, (req, res) => {
  const code = String((req.body && req.body.code) || '').toUpperCase().trim();
  const r = race.getRaceByCode(code);
  if (!r) return res.status(404).json({ error: 'Room not found. Check the code.' });
  if (r.status !== 'lobby') return res.status(409).json({ error: 'That race has already started.' });
  const p = race.addPlayer(r, { userId: req.user.id, username: req.user.username });
  if (!p) return res.status(409).json({ error: 'Room is full.' });
  res.json({ raceId: r.id, state: race.snapshot(r, `u${req.user.id}`) });
});

// Host starts a private room (bots fill lanes if requested).
router.post('/race/:id/start', authMiddleware, (req, res) => {
  const r = race.getRace(req.params.id);
  if (!r) return res.status(404).json({ error: 'Race not found.' });
  if (r.hostKey && r.hostKey !== `u${req.user.id}`) {
    return res.status(403).json({ error: 'Only the room host can start the race.' });
  }
  const fillBots = !(req.body && req.body.fillBots === false);
  if (!race.startCountdown(r, fillBots)) {
    return res.status(409).json({ error: 'Race cannot be started now.' });
  }
  res.json({ state: race.snapshot(r, `u${req.user.id}`) });
});

// Rematch: creates a fresh race with the same settings; other players see
// rematchId in the state broadcast and can join.
router.post('/race/:id/rematch', authMiddleware, (req, res) => {
  const old = race.getRace(req.params.id);
  if (!old) return res.status(404).json({ error: 'Race not found.' });
  if (old.rematchId && race.getRace(old.rematchId)) {
    const existing = race.getRace(old.rematchId);
    race.addPlayer(existing, { userId: req.user.id, username: req.user.username });
    return res.json({ raceId: existing.id, code: existing.code, state: race.snapshot(existing, `u${req.user.id}`) });
  }
  const r = race.createRace({ difficulty: old.difficulty, isPrivate: old.isPrivate });
  r.hostKey = `u${req.user.id}`;
  old.rematchId = r.id;
  race.addPlayer(r, { userId: req.user.id, username: req.user.username });
  res.json({ raceId: r.id, code: r.code, state: race.snapshot(r, `u${req.user.id}`) });
});

// Polling fallback for race state.
router.get('/race/:id/state', optionalAuth, (req, res) => {
  const r = race.getRace(req.params.id);
  if (!r) return res.status(404).json({ error: 'Race not found.' });
  const key = req.user ? `u${req.user.id}` : (req.query.guestKey ? `g${req.query.guestKey}` : null);
  res.json({ state: race.snapshot(r, key) });
});

// HTTP progress fallback (WebSocket is the primary channel).
router.post('/race/:id/progress', optionalAuth, (req, res) => {
  const r = race.getRace(req.params.id);
  if (!r) return res.status(404).json({ error: 'Race not found.' });
  const body = req.body || {};
  const key = req.user ? `u${req.user.id}` : (body.guestKey ? `g${body.guestKey}` : null);
  if (!key) return res.status(401).json({ error: 'Login or guest key required.' });
  const result = race.applyProgress(r, key, body.chars, body.errors, body.totalTyped);
  res.status(result.ok ? 200 : 422).json(result);
});

// --- Leaderboards & profiles ----------------------------------------------------
router.get('/leaderboard', (req, res) => {
  const period = ['daily', 'weekly', 'all'].includes(req.query.period) ? req.query.period : 'all';
  res.json({ period, ...leaderboard(period) });
});

router.get('/profile/:username', (req, res) => {
  const row = stmts.userByName.get(String(req.params.username || ''));
  if (!row) return res.status(404).json({ error: 'Player not found.' });
  const stats = stmts.userStats.get(row.id);
  res.json({
    username: row.username,
    memberSince: row.created_at,
    stats: {
      races: stats.races, wins: stats.wins,
      bestWpm: Math.round(stats.best_wpm * 10) / 10,
      avgWpm: Math.round(stats.avg_wpm * 10) / 10,
      avgAccuracy: Math.round(stats.avg_accuracy * 10) / 10,
    },
    badges: stmts.userBadges.all(row.id).map((b) => b.badge),
    history: stmts.userHistory.all(row.id),
  });
});

module.exports = router;
