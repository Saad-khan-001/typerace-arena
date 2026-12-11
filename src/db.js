'use strict';
// SQLite storage via Node's built-in node:sqlite (no native compilation needed).
// All queries are parameterized — user input is never interpolated into SQL.
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'typerace.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pass_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    race_id TEXT NOT NULL,
    wpm REAL NOT NULL,
    accuracy REAL NOT NULL,
    position INTEGER NOT NULL,
    won INTEGER NOT NULL DEFAULT 0,
    racers INTEGER NOT NULL,
    passage_len INTEGER NOT NULL,
    flagged INTEGER NOT NULL DEFAULT 0,
    finished_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_results_user ON results(user_id, finished_at);
  CREATE INDEX IF NOT EXISTS idx_results_time ON results(finished_at);
  CREATE TABLE IF NOT EXISTS achievements (
    user_id INTEGER NOT NULL REFERENCES users(id),
    badge TEXT NOT NULL,
    earned_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, badge)
  );
`);

const stmts = {
  createUser: db.prepare('INSERT INTO users (username, pass_hash, salt, created_at) VALUES (?, ?, ?, ?)'),
  userByName: db.prepare('SELECT id, username, pass_hash, salt, created_at FROM users WHERE username = ? COLLATE NOCASE'),
  userById: db.prepare('SELECT id, username, created_at FROM users WHERE id = ?'),
  insertResult: db.prepare(`INSERT INTO results
    (user_id, race_id, wpm, accuracy, position, won, racers, passage_len, flagged, finished_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  userStats: db.prepare(`SELECT COUNT(*) AS races,
      COALESCE(SUM(won),0) AS wins,
      COALESCE(MAX(wpm),0) AS best_wpm,
      COALESCE(AVG(wpm),0) AS avg_wpm,
      COALESCE(AVG(accuracy),0) AS avg_accuracy
    FROM results WHERE user_id = ? AND flagged = 0`),
  userHistory: db.prepare(`SELECT race_id, wpm, accuracy, position, won, racers, flagged, finished_at
    FROM results WHERE user_id = ? ORDER BY finished_at DESC LIMIT 20`),
  addBadge: db.prepare('INSERT OR IGNORE INTO achievements (user_id, badge, earned_at) VALUES (?, ?, ?)'),
  userBadges: db.prepare('SELECT badge, earned_at FROM achievements WHERE user_id = ? ORDER BY earned_at ASC'),
};

function leaderboard(period) {
  // period: 'daily' | 'weekly' | 'all'
  const now = Date.now();
  const since = period === 'daily' ? now - 864e5 : period === 'weekly' ? now - 7 * 864e5 : 0;
  const bestWpm = db.prepare(`
    SELECT u.username, MAX(r.wpm) AS best_wpm, COUNT(*) AS races
    FROM results r JOIN users u ON u.id = r.user_id
    WHERE r.flagged = 0 AND r.finished_at >= ?
    GROUP BY r.user_id ORDER BY best_wpm DESC LIMIT 20`).all(since);
  const mostWins = db.prepare(`
    SELECT u.username, SUM(r.won) AS wins, COUNT(*) AS races, MAX(r.wpm) AS best_wpm
    FROM results r JOIN users u ON u.id = r.user_id
    WHERE r.flagged = 0 AND r.finished_at >= ?
    GROUP BY r.user_id HAVING wins > 0 ORDER BY wins DESC, best_wpm DESC LIMIT 20`).all(since);
  return { bestWpm, mostWins };
}

module.exports = { db, stmts, leaderboard, DB_PATH };
