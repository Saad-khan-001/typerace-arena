'use strict';
// TypeRace Arena server: Express + WebSocket, SQLite storage.
// Security: headers, body limits, same-origin only, signed tokens,
// server-authoritative race validation (see src/race.js).
const express = require('express');
const http = require('node:http');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const { securityHeaders } = require('./src/security');
const { verifyToken } = require('./src/auth');
const race = require('./src/race');
const routes = require('./src/routes');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(securityHeaders);
app.use(express.json({ limit: '16kb' }));
app.use('/api', routes);
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: 0 }));
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' });
  if (err && err instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON.' });
  console.error('[server] error:', err && err.message);
  res.status(500).json({ error: 'Server error.' });
});

const server = http.createServer(app);

// --- WebSocket layer: live race state + progress -------------------------------
// Clients connect to /ws?raceId=...&token=... (logged in) or &guestKey=...
const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const raceSockets = new Map(); // raceId -> Set<ws>

function broadcast(raceObj) {
  const set = raceSockets.get(raceObj.id);
  if (!set) return;
  for (const ws of set) {
    if (ws.readyState !== ws.OPEN) continue;
    try {
      ws.send(JSON.stringify({ type: 'state', state: race.snapshot(raceObj, ws.playerKey) }));
    } catch { /* socket closing */ }
  }
}
race.setNotifier(broadcast);

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  const raceId = url.searchParams.get('raceId');
  const r = raceId ? race.getRace(raceId) : null;
  if (!r) { socket.destroy(); return; }
  let playerKey = null;
  const token = url.searchParams.get('token');
  const guestKey = url.searchParams.get('guestKey');
  if (token) {
    const payload = verifyToken(token);
    if (payload) playerKey = `u${payload.sub}`;
  } else if (guestKey && /^[a-f0-9]{16}$/.test(guestKey)) {
    playerKey = `g${guestKey}`;
  }
  if (!playerKey || !r.players.some((p) => p.key === playerKey)) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.playerKey = playerKey;
    ws.raceId = raceId;
    ws.msgCount = 0;
    ws.msgWindowStart = Date.now();
    if (!raceSockets.has(raceId)) raceSockets.set(raceId, new Set());
    raceSockets.get(raceId).add(ws);
    const player = r.players.find((p) => p.key === playerKey);
    if (player) player.connected = true;
    ws.send(JSON.stringify({ type: 'state', state: race.snapshot(r, playerKey) }));

    ws.on('message', (data) => {
      // Per-socket flood guard: max 30 messages/second.
      const now = Date.now();
      if (now - ws.msgWindowStart > 1000) { ws.msgWindowStart = now; ws.msgCount = 0; }
      ws.msgCount += 1;
      if (ws.msgCount > 30) { ws.close(1008, 'too many messages'); return; }
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg && msg.type === 'progress') {
        const result = race.applyProgress(r, playerKey, msg.chars, msg.errors, msg.totalTyped);
        if (!result.ok) {
          try { ws.send(JSON.stringify({ type: 'progress-rejected', reason: result.reason, flagged: Boolean(result.flagged) })); } catch { /* ignore */ }
        }
      } else if (msg && msg.type === 'ping') {
        try { ws.send(JSON.stringify({ type: 'pong', serverNow: Date.now() })); } catch { /* ignore */ }
      }
    });

    ws.on('close', () => {
      const set = raceSockets.get(raceId);
      if (set) { set.delete(ws); if (set.size === 0) raceSockets.delete(raceId); }
      const p = r.players.find((x) => x.key === playerKey);
      if (p) { p.connected = false; broadcast(r); }
    });
  });
});

const PORT = Number(process.env.PORT || 3000);
if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`TypeRace Arena listening on http://localhost:${PORT}`);
  });
}

module.exports = { app, server };
