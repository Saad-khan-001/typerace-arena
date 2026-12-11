'use strict';
// Race engine: matchmaking, private rooms, bots, server-authoritative
// progress validation (anti-cheat), finish order, results + achievements.
//
// The server is the source of truth: it issues the passage, stamps the GO
// time, validates every progress event, and computes final WPM/accuracy.
// Client-reported speed is never trusted.
const crypto = require('node:crypto');
const { pickPassage, BOT_NAMES } = require('./passages');
const { stmts } = require('./db');

const MAX_LANES = 6;
const COUNTDOWN_MS = Number(process.env.COUNTDOWN_MS || 3000);
const PUBLIC_WAIT_MS = Number(process.env.PUBLIC_WAIT_MS || 10000);
const RACE_TIMEOUT_MS = Number(process.env.RACE_TIMEOUT_MS || 180000);
const MAX_SUSTAINED_WPM = 200;   // sustained speed above this is not human
const MAX_JUMP_CHARS = 25;       // chars gained in one event (paste guard)
const MAX_STRIKES = 3;

const races = new Map(); // id -> race
let notify = () => {};
function setNotifier(fn) { notify = fn; }

function newId() { return crypto.randomBytes(6).toString('hex'); }
function newCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += alphabet[crypto.randomInt(alphabet.length)];
  return code;
}

function createRace({ difficulty = 'medium', customPassage = null, isPrivate = false, guestOnly = false } = {}) {
  const race = {
    id: newId(),
    code: isPrivate ? newCode() : null,
    isPrivate,
    guestOnly,
    difficulty,
    passage: customPassage || pickPassage(difficulty),
    status: 'lobby', // lobby -> countdown -> racing -> validating -> finished
    players: [],     // {key,userId,username,isBot,botWpm,chars,errors,totalTyped,finishedAt,position,flagged,strikes,lastEventAt,fastEvents,connected}
    createdAt: Date.now(),
    countdownEndsAt: null,
    goAt: null,
    results: null,
    rematchId: null,
    timers: [],
  };
  races.set(race.id, race);
  scheduleCleanup(race);
  return race;
}

function scheduleCleanup(race) {
  const t = setTimeout(() => {
    if (race.status === 'lobby' || race.status === 'finished') {
      clearRaceTimers(race);
      races.delete(race.id);
    } else {
      scheduleCleanup(race);
    }
  }, 10 * 60 * 1000);
  t.unref();
  race.timers.push(t);
}
function clearRaceTimers(race) {
  for (const t of race.timers) { clearTimeout(t); clearInterval(t); }
  race.timers = [];
}

function humanCount(race) { return race.players.filter((p) => !p.isBot).length; }

function addPlayer(race, { userId = null, username, guestKey = null }) {
  const key = userId ? `u${userId}` : `g${guestKey}`;
  let player = race.players.find((p) => p.key === key);
  if (player) { player.connected = true; return player; }
  if (race.players.length >= MAX_LANES) return null;
  if (race.status !== 'lobby') return null;
  player = {
    key, userId, username, isBot: false, botWpm: 0,
    chars: 0, errors: 0, totalTyped: 0,
    finishedAt: null, position: null, flagged: false,
    strikes: 0, lastEventAt: 0, fastEvents: 0, connected: true,
  };
  race.players.push(player);
  notify(race);
  return player;
}

function addBots(race, targetLanes) {
  const used = new Set(race.players.map((p) => p.username));
  const names = BOT_NAMES.filter((n) => !used.has(n)).sort(() => Math.random() - 0.5);
  while (race.players.length < Math.min(targetLanes, MAX_LANES) && names.length) {
    const wpm = 30 + Math.floor(Math.random() * 81); // 30-110 WPM
    race.players.push({
      key: `bot${newId()}`, userId: null, username: names.pop(), isBot: true, botWpm: wpm,
      chars: 0, errors: 0, totalTyped: 0,
      finishedAt: null, position: null, flagged: false,
      strikes: 0, lastEventAt: 0, fastEvents: 0, connected: true,
      botAccuracy: 92 + Math.random() * 7,
    });
  }
}

// Public matchmaking: join an open public lobby with the same difficulty,
// otherwise create one. Starts when 2+ humans are in, or after a short wait
// (bots fill the remaining lanes so solo players always get a race).
function quickMatch(user, difficulty) {
  for (const race of races.values()) {
    if (!race.isPrivate && !race.guestOnly && race.status === 'lobby' &&
        race.difficulty === difficulty && race.players.length < MAX_LANES &&
        !race.players.some((p) => p.key === `u${user.id}`)) {
      addPlayer(race, { userId: user.id, username: user.username });
      maybeAutoStart(race);
      return race;
    }
  }
  const race = createRace({ difficulty });
  addPlayer(race, { userId: user.id, username: user.username });
  maybeAutoStart(race);
  return race;
}

function maybeAutoStart(race) {
  if (race.status !== 'lobby') return;
  if (humanCount(race) >= 2) {
    startCountdown(race, true);
  } else if (!race.waitTimer) {
    race.waitTimer = setTimeout(() => {
      if (race.status === 'lobby' && humanCount(race) >= 1) startCountdown(race, true);
    }, PUBLIC_WAIT_MS);
    race.waitTimer.unref();
    race.timers.push(race.waitTimer);
  }
}

function startCountdown(race, fillBots) {
  if (race.status !== 'lobby' || humanCount(race) === 0) return false;
  if (fillBots) addBots(race, Math.max(4, race.players.length));
  race.status = 'countdown';
  race.countdownEndsAt = Date.now() + COUNTDOWN_MS;
  notify(race);
  const t = setTimeout(() => beginRace(race), COUNTDOWN_MS);
  t.unref();
  race.timers.push(t);
  return true;
}

function beginRace(race) {
  if (race.status !== 'countdown') return;
  race.status = 'racing';
  race.goAt = Date.now();
  notify(race);
  // Bot ticker
  const tick = setInterval(() => botTick(race), 250);
  tick.unref();
  race.timers.push(tick);
  race.botTick = tick;
  // Hard timeout so a race always ends
  const timeout = setTimeout(() => endRace(race), RACE_TIMEOUT_MS);
  timeout.unref();
  race.timers.push(timeout);
}

function botTick(race) {
  if (race.status !== 'racing') return;
  let changed = false;
  for (const p of race.players) {
    if (!p.isBot || p.finishedAt) continue;
    if (Math.random() < 0.05) continue; // brief human-like pause
    const variance = 0.7 + Math.random() * 0.6;
    const gain = (p.botWpm * 5 / 60) * 0.25 * variance;
    p.chars = Math.min(race.passage.length, p.chars + gain);
    changed = true;
    if (p.chars >= race.passage.length) finishPlayer(race, p);
  }
  if (changed) { updatePositions(race); notify(race); }
  checkRaceEnd(race);
}

function liveWpm(race, p, now = Date.now()) {
  if (!race.goAt) return 0;
  const end = p.finishedAt || now;
  const minutes = Math.max((end - race.goAt) / 60000, 0.001);
  return Math.round((p.chars / 5) / minutes);
}

function updatePositions(race) {
  const sorted = [...race.players].sort((a, b) => {
    if (a.finishedAt && b.finishedAt) return a.finishedAt - b.finishedAt;
    if (a.finishedAt) return -1;
    if (b.finishedAt) return 1;
    return b.chars - a.chars;
  });
  sorted.forEach((p, i) => { p.livePosition = i + 1; });
}

function finishPlayer(race, p) {
  if (p.finishedAt) return;
  p.finishedAt = Date.now();
  p.chars = race.passage.length;
  const finished = race.players.filter((x) => x.finishedAt).length;
  p.position = finished;
}

// --- Anti-cheat progress validation ------------------------------------------
// Returns {ok} or {ok:false, reason}. Strikes accumulate; 3 strikes flag the
// result (excluded from leaderboards). Flagged players may keep typing so the
// race UI stays smooth, but their result does not count.
function applyProgress(race, playerKey, chars, errors, totalTyped) {
  const p = race.players.find((x) => x.key === playerKey);
  if (!p || p.isBot) return { ok: false, reason: 'unknown player' };
  if (race.status !== 'racing') return { ok: false, reason: 'race not running' };
  if (p.finishedAt) return { ok: false, reason: 'already finished' };
  if (!Number.isFinite(chars) || !Number.isFinite(errors) || !Number.isFinite(totalTyped)) {
    return { ok: false, reason: 'bad numbers' };
  }
  chars = Math.floor(chars); errors = Math.floor(errors); totalTyped = Math.floor(totalTyped);
  const now = Date.now();
  const elapsedMs = now - race.goAt;

  const strike = (reason) => {
    p.strikes += 1;
    if (p.strikes >= MAX_STRIKES) p.flagged = true;
    return { ok: false, reason, flagged: p.flagged };
  };

  if (chars < p.chars) return strike('progress went backwards');
  if (chars > race.passage.length) return strike('progress beyond passage');
  if (chars - p.chars > MAX_JUMP_CHARS) return strike('progress jump too large (paste?)');
  // Sustained-speed cap: chars typed so far must be humanly possible.
  const maxCharsByNow = (elapsedMs / 60000) * MAX_SUSTAINED_WPM * 5 + 8;
  if (chars > maxCharsByNow) return strike('inhuman sustained speed');
  // Inhuman keystroke intervals: repeated gains <15ms apart.
  if (chars > p.chars && p.lastEventAt && now - p.lastEventAt < 15) {
    p.fastEvents += 1;
    if (p.fastEvents >= 10) { p.flagged = true; return { ok: false, reason: 'inhuman keystroke intervals', flagged: true }; }
  }
  // Accuracy inputs must be internally consistent.
  if (totalTyped < chars || errors < 0 || errors > totalTyped || totalTyped > chars * 3 + 100) {
    return strike('inconsistent typing stats');
  }

  p.chars = chars;
  p.errors = errors;
  p.totalTyped = totalTyped;
  p.lastEventAt = now;
  if (chars >= race.passage.length) finishPlayer(race, p);
  updatePositions(race);
  notify(race);
  checkRaceEnd(race);
  return { ok: true, flagged: p.flagged };
}

function checkRaceEnd(race) {
  if (race.status !== 'racing') return;
  const humans = race.players.filter((p) => !p.isBot);
  if (humans.length && humans.every((p) => p.finishedAt || !p.connected)) endRace(race);
}

const BADGES = [
  ['first_race', 'First Race', (s) => s.races >= 1],
  ['first_win', 'First Win', (s) => s.wins >= 1],
  ['wpm_50', '50 WPM Club', (s) => s.bestWpm >= 50],
  ['wpm_80', '80 WPM Club', (s) => s.bestWpm >= 80],
  ['wpm_100', '100 WPM Club', (s) => s.bestWpm >= 100],
  ['races_10', '10 Races', (s) => s.races >= 10],
  ['races_50', '50 Races', (s) => s.races >= 50],
  ['perfect_accuracy', 'Perfect Accuracy', (s) => s.perfect],
];

function endRace(race) {
  if (race.status !== 'racing') return;
  race.status = 'validating';
  if (race.botTick) clearInterval(race.botTick);
  notify(race); // clients show "validating and storing your results"

  setTimeout(() => {
    const now = Date.now();
    // Final order: finishers by time, then unfinished by progress.
    const ordered = [...race.players].sort((a, b) => {
      if (a.finishedAt && b.finishedAt) return a.finishedAt - b.finishedAt;
      if (a.finishedAt) return -1;
      if (b.finishedAt) return 1;
      return b.chars - a.chars;
    });
    ordered.forEach((p, i) => { p.position = i + 1; });

    race.results = ordered.map((p) => {
      const minutes = Math.max(((p.finishedAt || now) - race.goAt) / 60000, 0.001);
      const wpm = Math.round(((p.chars / 5) / minutes) * 10) / 10;
      let accuracy;
      if (p.isBot) accuracy = Math.round(p.botAccuracy * 10) / 10;
      else accuracy = p.totalTyped > 0 ? Math.round((p.chars / p.totalTyped) * 1000) / 10 : 100;
      return {
        key: p.key, username: p.username, isBot: p.isBot,
        position: p.position, wpm, accuracy,
        finished: Boolean(p.finishedAt), flagged: p.flagged,
        won: p.position === 1 && Boolean(p.finishedAt),
        newBadges: [],
      };
    });

    // Store ranked results for logged-in humans (flagged ones stored but
    // excluded from leaderboards/stats).
    if (!race.guestOnly) {
      for (const p of race.players) {
        if (p.isBot || !p.userId) continue;
        const r = race.results.find((x) => x.key === p.key);
        stmts.insertResult.run(
          p.userId, race.id, r.wpm, r.accuracy, r.position, r.won ? 1 : 0,
          race.players.length, race.passage.length, p.flagged ? 1 : 0, now
        );
        if (!p.flagged) {
          const stats = stmts.userStats.get(p.userId);
          const ctx = {
            races: stats.races, wins: stats.wins, bestWpm: stats.best_wpm,
            perfect: r.accuracy >= 100 && r.finished && race.passage.length >= 50,
          };
          for (const [badge, label, test] of BADGES) {
            if (test(ctx)) {
              const info = stmts.addBadge.run(p.userId, badge, now);
              if (info.changes > 0) r.newBadges.push(label);
            }
          }
        }
      }
    }
    race.status = 'finished';
    notify(race);
  }, 800).unref();
}

function snapshot(race, forKey = null) {
  updatePositions(race);
  return {
    id: race.id,
    code: race.code,
    isPrivate: race.isPrivate,
    difficulty: race.difficulty,
    status: race.status,
    // Passage is revealed only once the countdown starts (anti pre-typing).
    passage: race.status === 'lobby' ? null : race.passage,
    passageLength: race.passage.length,
    serverNow: Date.now(),
    countdownEndsAt: race.countdownEndsAt,
    goAt: race.goAt,
    rematchId: race.rematchId,
    players: race.players.map((p) => ({
      key: p.key,
      username: p.username,
      isBot: p.isBot,
      isYou: forKey ? p.key === forKey : false,
      chars: Math.floor(p.chars),
      progress: race.passage.length ? Math.floor(p.chars) / race.passage.length : 0,
      wpm: race.status === 'racing' || race.status === 'finished' ? liveWpm(race, p) : 0,
      position: p.position || p.livePosition || null,
      finished: Boolean(p.finishedAt),
      flagged: p.flagged,
      connected: p.connected,
    })),
    results: race.status === 'finished' ? race.results : null,
  };
}

function getRace(id) { return races.get(id) || null; }
function getRaceByCode(code) {
  for (const race of races.values()) if (race.code && race.code === code) return race;
  return null;
}

module.exports = {
  createRace, addPlayer, addBots, quickMatch, startCountdown, applyProgress,
  snapshot, getRace, getRaceByCode, setNotifier, humanCount, MAX_LANES,
};
