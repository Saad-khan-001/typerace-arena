# 🏁 TypeRace Arena

A full-stack online typing race game. Your car advances as you type the passage correctly — race real players online, challenge friends with a private room code, or warm up against bots. Dark racing theme with live lanes, WPM counter, timer, speedometer, position badge, and a checkered finish line.

## Features

- **Accounts** — register/login/logout, unique usernames, scrypt-hashed passwords, signed expiring tokens. Guests can race bots instantly without an account.
- **Online competition** — public matchmaking queue (bots fill empty lanes after a short wait), private rooms with a 6-character invite code + copyable invite link, up to 6 lanes, 3-2-1-GO countdown, rematch button.
- **Race engine** — server-issued passages (36 built in: easy/medium/hard), per-character highlighting (green = correct, red = wrong, underlined = current), live WPM, accuracy, timer, speedometer, position badge, results screen with a "validating and storing your results" step.
- **Bots** — 30–110 WPM with human-like variance and pauses, so solo play always works.
- **Leaderboards** — daily / weekly / all-time, best WPM and most wins.
- **Profiles** — races, wins, best/average WPM, accuracy, race history.
- **Achievements** — First Race, First Win, 50/80/100 WPM Club, 10/50 Races, Perfect Accuracy.
- **Advanced** — difficulty selection, custom passage for private rooms (sanitized), mobile-friendly responsive UI, no external assets, offline bot demo mode when the server is unreachable (works on static hosting like GitHub Pages).
- **Real-time** — WebSocket race updates with automatic HTTP polling fallback.

## Security & anti-cheat

- Passwords hashed with **scrypt + per-user salt**; never stored or logged in plain text.
- Tokens are **HMAC-SHA256 signed** with expiry; tampered/forged tokens are rejected.
- **Rate limiting** on API + auth endpoints; **login throttling** after repeated failures.
- Strict input validation (username allow-list, passage sanitization), parameterized SQL only, 16 KB body limit, output rendered via `textContent` (XSS-safe).
- Security headers: CSP, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. No CORS — same-origin only.
- **Anti-cheat (server is source of truth):** server picks the passage and stamps the GO time; progress must be monotonic; single-event jumps over 25 chars are rejected (paste guard — paste is also blocked in the UI); sustained speed above 200 WPM is rejected; inhuman keystroke intervals are detected; strikes flag the result and flagged results are excluded from leaderboards and stats; final WPM/accuracy are computed server-side, never trusted from the client.
- Secrets come from environment variables only (see `.env.example`).

## Run locally

Requires Node.js **22.5+** (uses built-in `node:sqlite` — no database install, no native compilation).

```bash
npm install
npm start          # http://localhost:3000
npm test           # automated test suite (44 checks)
```

## Deploy free (full-stack server)

The game needs a Node server for accounts/online races. Free no-card options:

### Option A — Render (recommended, config included)
1. Push this folder to a GitHub repo (e.g. `typerace-arena`).
2. On [render.com](https://render.com): **New → Blueprint**, pick the repo — `render.yaml` is auto-detected. (Or **New → Web Service**, build `npm install`, start `npm start`.)
3. Set env var `JWT_SECRET` to a long random string. Deploy — you get a public `https://…onrender.com` URL. Free tier sleeps when idle (first load ~1 minute).

### Option B — Railway / Fly.io / any Node host
`Procfile` is included (`web: node server.js`). Set `JWT_SECRET` and `PORT` (hosts usually inject `PORT` automatically).

### Static demo (bots only, no server)
The `public/` folder works on its own: host it on GitHub Pages / Netlify / Vercel and the game runs in **offline demo mode** (guest races vs bots). Accounts, online competition and leaderboards need the Node server above.

> Note: SQLite file storage (`data/typerace.db`) persists on a normal server/disk. On ephemeral free tiers the database may reset on redeploy/restart — fine for casual play; use a persistent disk or external DB for permanent leaderboards.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `JWT_SECRET` | random per boot | Token signing secret — **set this in production** |
| `DB_PATH` | `data/typerace.db` | SQLite file location |
| `TOKEN_TTL_MS` | 7 days | Login token lifetime |

## Project structure

```
server.js          Express + WebSocket server, security headers
src/db.js          SQLite schema + parameterized queries
src/auth.js        scrypt hashing, signed tokens
src/security.js    headers, rate limits, login throttle, validation
src/passages.js    36 passages (easy/medium/hard), bot names
src/race.js        matchmaking, rooms, bots, anti-cheat, results, badges
src/routes.js      REST API
public/            vanilla HTML/CSS/JS frontend (+ offline bot mode)
tests/test.js      automated tests (npm test)
```
