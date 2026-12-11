'use strict';
/* TypeRace Arena automated tests.
   Boots the real server on an ephemeral port with a temp DB and exercises
   auth, rooms, race flow over HTTP + WebSocket, anti-cheat, leaderboards,
   rate limiting, security headers, and XSS defenses. */
process.env.DB_PATH = `/tmp/typerace-test-${process.pid}.db`;
process.env.JWT_SECRET = 'test-secret-for-automated-tests';
process.env.COUNTDOWN_MS = '300';
process.env.PUBLIC_WAIT_MS = '600';

const { server } = require('../server');
const WebSocket = require('ws');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS ${name}`); }
  else { failed++; failures.push(name); console.log(`  FAIL ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let base;
async function req(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

async function main() {
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  console.log(`Test server on ${base}\n`);

  console.log('== Health & security headers ==');
  let r = await req('GET', '/api/health');
  check('health ok', r.status === 200 && r.data.ok === true);
  check('CSP header present', (r.headers.get('content-security-policy') || '').includes("default-src 'self'"));
  check('X-Content-Type-Options nosniff', r.headers.get('x-content-type-options') === 'nosniff');
  check('X-Frame-Options DENY', r.headers.get('x-frame-options') === 'DENY');
  check('Referrer-Policy set', r.headers.get('referrer-policy') === 'no-referrer');
  check('no CORS wildcard', !r.headers.get('access-control-allow-origin'));

  console.log('== Registration & validation ==');
  r = await req('POST', '/api/auth/register', { body: { username: 'alice_racer', password: 'correct horse battery' } });
  check('register alice 201 + token', r.status === 201 && typeof r.data.token === 'string');
  const aliceToken = r.data.token;
  r = await req('POST', '/api/auth/register', { body: { username: 'alice_racer', password: 'another password' } });
  check('duplicate username rejected 409', r.status === 409);
  r = await req('POST', '/api/auth/register', { body: { username: 'bob', password: 'short' } });
  check('weak password rejected 400', r.status === 400);
  r = await req('POST', '/api/auth/register', { body: { username: '<script>alert(1)</script>', password: 'long enough password' } });
  check('XSS username rejected 400', r.status === 400);
  r = await req('POST', '/api/auth/register', { body: { username: 'bob_racer', password: 'bob secret password' } });
  check('register bob 201', r.status === 201);
  const bobToken = r.data.token;

  console.log('== Login & tokens ==');
  r = await req('POST', '/api/auth/login', { body: { username: 'alice_racer', password: 'wrong password here' } });
  check('wrong password 401', r.status === 401);
  r = await req('POST', '/api/auth/login', { body: { username: 'alice_racer', password: 'correct horse battery' } });
  check('login ok', r.status === 200 && typeof r.data.token === 'string');
  r = await req('GET', '/api/auth/me', { token: aliceToken });
  check('me with valid token', r.status === 200 && r.data.user.username === 'alice_racer');
  const tampered = aliceToken.slice(0, -3) + 'xyz';
  r = await req('GET', '/api/auth/me', { token: tampered });
  check('tampered token rejected 401', r.status === 401);
  const forgedPayload = Buffer.from(JSON.stringify({ sub: 1, username: 'alice_racer', exp: Date.now() + 1e9 })).toString('base64url');
  r = await req('GET', '/api/auth/me', { token: `${forgedPayload}.invalidsignature` });
  check('forged payload rejected 401', r.status === 401);
  r = await req('POST', '/api/race/quick', { body: { difficulty: 'easy' } });
  check('ranked quick race requires login 401', r.status === 401);

  console.log('== Private room, custom passage sanitization, join by code ==');
  const passage = 'the quick brown fox jumps high'; // 30 chars
  r = await req('POST', '/api/race/room', {
    token: aliceToken,
    body: { difficulty: 'easy', customPassage: `${passage} <script>alert(1)</script>` },
  });
  check('create room 201 with code', r.status === 201 && /^[A-Z0-9]{6}$/.test(r.data.code));
  const roomId = r.data.raceId, roomCode = r.data.code;
  r = await req('POST', '/api/race/join', { token: bobToken, body: { code: 'ZZZZZZ' } });
  check('join with wrong code 404', r.status === 404);
  r = await req('POST', '/api/race/join', { token: bobToken, body: { code: roomCode } });
  check('bob joins by code', r.status === 200 && r.data.raceId === roomId);
  check('passage hidden in lobby', r.data.state.passage === null);
  r = await req('POST', `/api/race/${roomId}/start`, { token: bobToken, body: {} });
  check('non-host cannot start 403', r.status === 403);
  r = await req('POST', `/api/race/${roomId}/start`, { token: aliceToken, body: { fillBots: true } });
  check('host starts race', r.status === 200 && r.data.state.status === 'countdown');
  check('bots filled lanes (>=4 racers)', r.data.state.players.length >= 4);
  check('passage revealed at countdown', typeof r.data.state.passage === 'string');
  check('custom passage sanitized (no < or >)', !/[<>]/.test(r.data.state.passage));
  const racePassage = r.data.state.passage;
  const len = racePassage.length;

  console.log('== WebSocket race + anti-cheat ==');
  await sleep(450); // countdown 300ms -> racing
  const wsUrl = `ws://127.0.0.1:${server.address().port}/ws?raceId=${roomId}&token=${aliceToken}`;
  const ws = new WebSocket(wsUrl);
  const wsStates = [];
  let rejected = null;
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'state') wsStates.push(m.state);
      if (m.type === 'progress-rejected') rejected = m;
    });
  });
  check('websocket connected + initial state', wsStates.length >= 1 && wsStates[0].status === 'racing');

  // Cheating: one giant jump to the end (paste/script) must be rejected.
  ws.send(JSON.stringify({ type: 'progress', chars: len, errors: 0, totalTyped: len }));
  await sleep(250);
  check('cheating jump rejected', rejected !== null);

  // Honest typing at a human pace (~100 WPM) in small steps.
  const steps = Math.ceil(len / 6);
  for (let i = 1; i <= steps; i++) {
    const chars = Math.min(len, i * 6);
    ws.send(JSON.stringify({ type: 'progress', chars, errors: 1, totalTyped: chars + 1 }));
    await sleep(700);
  }
  // Wait for validation + finish (bob never typed, but bob is connected via
  // HTTP only; race ends when humans finish or disconnect — bob counts as
  // connected in lobby. Force end by waiting for timeout is too slow, so
  // check alice finished and results arrive after bob disconnects is not
  // possible here; instead verify alice finished in state.)
  await sleep(300);
  const latest = wsStates[wsStates.length - 1];
  const aliceState = latest.players.find((p) => p.username === 'alice_racer');
  check('honest progress accepted, alice finished', aliceState && aliceState.finished === true);
  check('alice not flagged for honest typing', aliceState && aliceState.flagged === false);
  ws.close();

  console.log('== Guest race vs bots (no account) ==');
  r = await req('POST', '/api/race/guest', { body: { difficulty: 'easy', name: 'Guest' } });
  check('guest race created', r.status === 200 && r.data.raceId && r.data.guestKey);
  const guestRaceId = r.data.raceId, guestKey = r.data.guestKey;
  await sleep(450);
  r = await req('GET', `/api/race/${guestRaceId}/state?guestKey=${guestKey}`);
  check('guest race running with bots', r.data.state.status === 'racing' && r.data.state.players.some((p) => p.isBot));
  const gLen = r.data.state.passageLength;
  // Inhuman speed via HTTP fallback: full passage instantly -> rejected.
  r = await req('POST', `/api/race/${guestRaceId}/progress`, { body: { guestKey, chars: gLen, errors: 0, totalTyped: gLen } });
  check('inhuman-speed progress rejected 422', r.status === 422);
  // Small honest progress accepted.
  await sleep(600);
  r = await req('POST', `/api/race/${guestRaceId}/progress`, { body: { guestKey, chars: 5, errors: 0, totalTyped: 5 } });
  check('honest guest progress accepted', r.status === 200 && r.data.ok === true);

  console.log('== Full ranked race to stored results + leaderboard ==');
  // Solo quick match: bots fill after PUBLIC_WAIT_MS; type honestly to finish.
  r = await req('POST', '/api/race/quick', { token: aliceToken, body: { difficulty: 'easy' } });
  check('quick match created', r.status === 200 && r.data.raceId);
  const qId = r.data.raceId;
  let state = r.data.state;
  for (let i = 0; i < 40 && state.status !== 'racing'; i++) {
    await sleep(250);
    const s = await req('GET', `/api/race/${qId}/state`, { token: aliceToken });
    state = s.data.state;
  }
  check('quick race reached racing', state.status === 'racing');
  const qLen = state.passageLength;
  const qSteps = Math.ceil(qLen / 6);
  for (let i = 1; i <= qSteps; i++) {
    const chars = Math.min(qLen, i * 6);
    await req('POST', `/api/race/${qId}/progress`, {
      token: aliceToken, body: { chars, errors: 2, totalTyped: chars + 2 },
    });
    await sleep(700); // ~100 WPM human pace
  }
  for (let i = 0; i < 30 && state.status !== 'finished'; i++) {
    await sleep(300);
    const s = await req('GET', `/api/race/${qId}/state`, { token: aliceToken });
    state = s.data.state;
  }
  check('race finished with results', state.status === 'finished' && Array.isArray(state.results));
  const aliceResult = (state.results || []).find((x) => x.username === 'alice_racer');
  check('alice result has server-computed WPM > 0', aliceResult && aliceResult.wpm > 0);
  check('alice result not flagged', aliceResult && aliceResult.flagged === false);
  r = await req('GET', '/api/leaderboard?period=all');
  check('leaderboard lists alice', r.data.bestWpm.some((x) => x.username === 'alice_racer'));
  r = await req('GET', '/api/profile/alice_racer');
  check('profile stats recorded (races >= 1)', r.status === 200 && r.data.stats.races >= 1);
  check('first-race badge earned', r.data.badges.includes('first_race'));

  console.log('== Login throttling / rate limit ==');
  await req('POST', '/api/auth/register', { body: { username: 'carol_racer', password: 'carol secret password' } });
  let lastStatus = 0;
  for (let i = 0; i < 7; i++) {
    const rr = await req('POST', '/api/auth/login', { body: { username: 'carol_racer', password: 'wrong wrong wrong' } });
    lastStatus = rr.status;
  }
  check('repeated failed logins throttled 429', lastStatus === 429);

  console.log('== Body size limit ==');
  const big = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'x'.repeat(40000), password: 'y' }),
  });
  check('oversized body rejected 413', big.status === 413);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length) console.log('Failures:', failures.join('; '));
  server.close();
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('Test harness error:', e);
  process.exit(1);
});
