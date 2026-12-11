'use strict';
/* TypeRace Arena client. All dynamic text is rendered with textContent
   (never innerHTML with user data) to stay XSS-safe. */
const $ = (id) => document.getElementById(id);
const els = {};
['userArea','offlineBanner','homeView','raceView','resultsView','profileView',
 'difficulty','quickRaceBtn','guestRaceBtn','quickHint','customPassage',
 'createRoomBtn','joinCode','joinRoomBtn','lbWpm','lbWins','profileSearch','profileBtn',
 'hudWpm','hudTimer','positionBadge','lobbyBar','lobbyText','copyInviteBtn',
 'startRaceBtn','leaveRaceBtn','track','countdownOverlay','passageText','typeInput',
 'speedoWpm','speedoNeedle','speedoArc','raceStatus','validating','resultsTable',
 'resultsBody','badgesEarned','rematchBtn','resultsHomeBtn','profileName',
 'profileStats','profileBadges','profileHistory','profileHomeBtn','authModal',
 'authTitle','authUsername','authPassword','authError','authSubmit','authSwitch','authClose',
].forEach((id) => { els[id] = $(id); });

let token = localStorage.getItem('tra_token') || null;
let me = null;
try { me = JSON.parse(localStorage.getItem('tra_user') || 'null'); } catch { me = null; }
let online = false;
let race = null;        // {id, guestKey, code, isHost, offline}
let ws = null;
let pollTimer = null;
let serverOffset = 0;   // serverNow - Date.now()
let lastState = null;
let typing = { correct: 0, errors: 0, total: 0, lastSent: 0, prevValue: '' };
let hudTimerInt = null;

// ---------- API ----------
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function show(view) {
  for (const v of ['homeView', 'raceView', 'resultsView', 'profileView']) {
    els[v].classList.toggle('hidden', v !== view);
  }
  window.scrollTo(0, 0);
}

// ---------- Auth UI ----------
function renderUser() {
  els.userArea.textContent = '';
  if (me) {
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = me.username;
    const profile = document.createElement('button');
    profile.textContent = 'Profile';
    profile.onclick = () => loadProfile(me.username);
    const logout = document.createElement('button');
    logout.textContent = 'Log out';
    logout.onclick = () => {
      token = null; me = null;
      localStorage.removeItem('tra_token'); localStorage.removeItem('tra_user');
      renderUser();
    };
    els.userArea.append(who, profile, logout);
  } else {
    const login = document.createElement('button');
    login.textContent = 'Log in';
    login.onclick = () => openAuth('login');
    const register = document.createElement('button');
    register.className = 'primary';
    register.textContent = 'Register';
    register.onclick = () => openAuth('register');
    els.userArea.append(login, register);
  }
}

let authMode = 'login';
function openAuth(mode) {
  authMode = mode;
  els.authTitle.textContent = mode === 'login' ? 'Log in' : 'Create account';
  els.authSubmit.textContent = mode === 'login' ? 'Log in' : 'Register';
  els.authSwitch.textContent = mode === 'login' ? 'Need an account? Register' : 'Already registered? Log in';
  els.authError.textContent = '';
  els.authModal.classList.remove('hidden');
  els.authUsername.focus();
}
els.authSwitch.onclick = () => openAuth(authMode === 'login' ? 'register' : 'login');
els.authClose.onclick = () => els.authModal.classList.add('hidden');
els.authSubmit.onclick = async () => {
  els.authError.textContent = '';
  try {
    const data = await api('POST', `/api/auth/${authMode}`, {
      username: els.authUsername.value.trim(),
      password: els.authPassword.value,
    });
    token = data.token; me = data.user;
    localStorage.setItem('tra_token', token);
    localStorage.setItem('tra_user', JSON.stringify(me));
    els.authPassword.value = '';
    els.authModal.classList.add('hidden');
    renderUser();
  } catch (e) {
    els.authError.textContent = e.message;
  }
};
els.authPassword.addEventListener('keydown', (e) => { if (e.key === 'Enter') els.authSubmit.click(); });

// ---------- Leaderboard ----------
async function loadLeaderboard(period = 'all') {
  if (!online) return;
  try {
    const data = await api('GET', `/api/leaderboard?period=${period}`);
    renderLb(els.lbWpm, data.bestWpm, (r) => `${r.best_wpm.toFixed(1)} WPM`);
    renderLb(els.lbWins, data.mostWins, (r) => `${r.wins} wins`);
  } catch { /* keep old board */ }
}
function renderLb(list, rows, fmt) {
  list.textContent = '';
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No ranked races yet — be the first!';
    list.appendChild(li);
    return;
  }
  rows.forEach((r, i) => {
    const li = document.createElement('li');
    const left = document.createElement('span');
    left.textContent = `${i + 1}. ${r.username}`;
    const val = document.createElement('span');
    val.className = 'val';
    val.textContent = fmt(r);
    li.append(left, val);
    list.appendChild(li);
  });
}
document.querySelectorAll('.tab').forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    loadLeaderboard(tab.dataset.period);
  };
});

// ---------- Profile ----------
async function loadProfile(username) {
  if (!online) { alert('Profiles need the game server (offline demo mode).'); return; }
  try {
    const p = await api('GET', `/api/profile/${encodeURIComponent(username)}`);
    els.profileName.textContent = `👤 ${p.username}`;
    els.profileStats.textContent = '';
    const stats = [
      ['Races', p.stats.races], ['Wins', p.stats.wins],
      ['Best WPM', p.stats.bestWpm], ['Avg WPM', p.stats.avgWpm],
      ['Avg accuracy', `${p.stats.avgAccuracy}%`],
    ];
    for (const [k, v] of stats) {
      const box = document.createElement('div');
      box.className = 'statBox';
      const vv = document.createElement('div'); vv.className = 'v'; vv.textContent = v;
      const kk = document.createElement('div'); kk.className = 'k'; kk.textContent = k;
      box.append(vv, kk);
      els.profileStats.appendChild(box);
    }
    els.profileBadges.textContent = '';
    if (!p.badges.length) els.profileBadges.textContent = 'No badges yet.';
    for (const b of p.badges) {
      const s = document.createElement('span');
      s.className = 'badge';
      s.textContent = `🏅 ${b.replace(/_/g, ' ')}`;
      els.profileBadges.appendChild(s);
    }
    els.profileHistory.textContent = '';
    for (const h of p.history) {
      const tr = document.createElement('tr');
      const cells = [
        new Date(h.finished_at).toLocaleDateString(),
        `#${h.position} of ${h.racers}${h.won ? ' 🏆' : ''}`,
        h.wpm.toFixed(1), `${h.accuracy.toFixed(1)}%`,
      ];
      for (const c of cells) {
        const td = document.createElement('td');
        td.textContent = c;
        tr.appendChild(td);
      }
      els.profileHistory.appendChild(tr);
    }
    show('profileView');
  } catch (e) { alert(e.message); }
}
els.profileBtn.onclick = () => {
  const name = els.profileSearch.value.trim();
  if (name) loadProfile(name);
};
els.profileHomeBtn.onclick = () => show('homeView');

// ---------- Race flows ----------
function requireLogin() {
  if (!online) { alert('This needs the game server. Try Guest Race vs Bots in offline demo mode.'); return false; }
  if (!me) { openAuth('login'); return false; }
  return true;
}

els.quickRaceBtn.onclick = async () => {
  if (!requireLogin()) return;
  try {
    const data = await api('POST', '/api/race/quick', { difficulty: els.difficulty.value });
    enterRace({ id: data.raceId, isHost: false }, data.state);
  } catch (e) { alert(e.message); }
};

els.guestRaceBtn.onclick = async () => {
  if (!online) { startOfflineRace(els.difficulty.value); return; }
  try {
    const data = await api('POST', '/api/race/guest', { difficulty: els.difficulty.value, name: me ? me.username : 'Guest' });
    enterRace({ id: data.raceId, guestKey: data.guestKey, isHost: false }, data.state);
  } catch (e) { alert(e.message); }
};

els.createRoomBtn.onclick = async () => {
  if (!requireLogin()) return;
  try {
    const data = await api('POST', '/api/race/room', {
      difficulty: els.difficulty.value,
      customPassage: els.customPassage.value.trim() || undefined,
    });
    enterRace({ id: data.raceId, code: data.code, isHost: true }, data.state);
  } catch (e) { alert(e.message); }
};

els.joinRoomBtn.onclick = async () => {
  if (!requireLogin()) return;
  const code = els.joinCode.value.trim().toUpperCase();
  if (!code) { alert('Enter the room code first.'); return; }
  try {
    const data = await api('POST', '/api/race/join', { code });
    enterRace({ id: data.raceId, code, isHost: false }, data.state);
  } catch (e) { alert(e.message); }
};

els.startRaceBtn.onclick = async () => {
  if (!race || race.offline) return;
  try {
    const data = await api('POST', `/api/race/${race.id}/start`, { fillBots: true });
    renderState(data.state);
  } catch (e) { alert(e.message); }
};

els.copyInviteBtn.onclick = async () => {
  if (!race || !race.code) return;
  const link = `${location.origin}${location.pathname}?room=${race.code}`;
  try {
    await navigator.clipboard.writeText(link);
    els.copyInviteBtn.textContent = '✅ Link copied!';
    setTimeout(() => { els.copyInviteBtn.textContent = '📋 Copy invite link'; }, 2000);
  } catch { prompt('Copy this invite link:', link); }
};

els.leaveRaceBtn.onclick = () => { leaveRace(); show('homeView'); loadLeaderboard(); };
els.resultsHomeBtn.onclick = () => { leaveRace(); show('homeView'); loadLeaderboard(); };

els.rematchBtn.onclick = async () => {
  if (race && race.offline) { startOfflineRace(els.difficulty.value); return; }
  if (!requireLogin()) return;
  try {
    const data = await api('POST', `/api/race/${race.id}/rematch`, {});
    enterRace({ id: data.raceId, code: data.code, isHost: true }, data.state);
  } catch (e) { alert(e.message); }
};

function leaveRace() {
  if (ws) { try { ws.close(); } catch { /* ignore */ } ws = null; }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (hudTimerInt) { clearInterval(hudTimerInt); hudTimerInt = null; }
  if (offlineEngine) { offlineEngine.stop(); offlineEngine = null; }
  race = null; lastState = null;
}

function enterRace(info, state) {
  leaveRace();
  race = info;
  typing = { correct: 0, errors: 0, total: 0, lastSent: 0, prevValue: '' };
  els.typeInput.value = '';
  show('raceView');
  renderState(state);
  connectWs();
  hudTimerInt = setInterval(updateHud, 200);
}

function connectWs() {
  if (!race || race.offline) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ raceId: race.id });
  if (race.guestKey) params.set('guestKey', race.guestKey);
  else if (token) params.set('token', token);
  try {
    ws = new WebSocket(`${proto}//${location.host}/ws?${params}`);
  } catch { startPolling(); return; }
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'state') renderState(msg.state);
    if (msg.type === 'progress-rejected') {
      els.raceStatus.textContent = msg.flagged
        ? '⚠️ Anti-cheat flagged this result — it will not count on the leaderboard.'
        : `Progress rejected: ${msg.reason}`;
    }
  };
  ws.onclose = () => { if (race && !race.offline && lastState && lastState.status !== 'finished') startPolling(); };
  ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
}

function startPolling() {
  if (pollTimer || !race) return;
  pollTimer = setInterval(async () => {
    if (!race) return;
    try {
      const q = race.guestKey ? `?guestKey=${race.guestKey}` : '';
      const data = await api('GET', `/api/race/${race.id}/state${q}`);
      renderState(data.state);
      if (data.state.status === 'finished') { clearInterval(pollTimer); pollTimer = null; }
    } catch { /* keep polling */ }
  }, 600);
}

// ---------- Rendering ----------
const CAR_EMOJI = ['🏎️', '🚗', '🚙', '🚕', '🚓', '🚐'];
function renderState(state) {
  if (!state) return;
  lastState = state;
  serverOffset = state.serverNow - Date.now();
  if (state.code && race) race.code = state.code;

  // Lobby bar
  const inLobby = state.status === 'lobby';
  els.lobbyBar.classList.toggle('hidden', !inLobby);
  if (inLobby) {
    const humans = state.players.filter((p) => !p.isBot).length;
    els.lobbyText.textContent = state.isPrivate
      ? `Private room ${state.code} — ${humans} player(s) in lobby. Share the invite link, then the host starts the race. Bots fill empty lanes.`
      : `Finding racers… ${humans} player(s) in lobby. The race starts soon; bots fill empty lanes.`;
    els.copyInviteBtn.classList.toggle('hidden', !state.isPrivate);
    els.startRaceBtn.classList.toggle('hidden', !(race && race.isHost && state.isPrivate));
  }

  // Lanes
  els.track.textContent = '';
  state.players.forEach((p, i) => {
    const lane = document.createElement('div');
    lane.className = 'lane' + (p.isYou ? ' you' : '') + (p.finished ? ' finished' : '');
    const road = document.createElement('div'); road.className = 'road';
    const finish = document.createElement('div'); finish.className = 'finish';
    const car = document.createElement('div');
    car.className = 'car';
    car.textContent = CAR_EMOJI[i % CAR_EMOJI.length];
    car.style.left = `calc(${(p.progress * 88).toFixed(2)}% )`;
    const tag = document.createElement('div');
    tag.className = 'nameTag';
    tag.textContent = `${p.username}${p.isBot ? ' 🤖' : ''} `;
    if (p.isYou) {
      const you = document.createElement('span');
      you.className = 'youMark';
      you.textContent = '(You)';
      tag.appendChild(you);
    }
    if (p.finished && p.position) tag.textContent += ` — #${p.position} 🏁`;
    const wpm = document.createElement('div');
    wpm.className = 'laneWpm';
    wpm.textContent = `${p.wpm} WPM`;
    lane.append(road, finish, car, tag, wpm);
    els.track.appendChild(lane);
  });

  // Passage + input
  if (state.passage) renderPassage(state.passage);
  const racing = state.status === 'racing';
  els.typeInput.disabled = !racing;
  if (racing && document.activeElement !== els.typeInput) els.typeInput.focus();
  els.typeInput.placeholder = racing ? 'Type the passage here…' :
    state.status === 'countdown' ? 'Get ready…' : 'Waiting for the race to start…';

  // Status line
  const you = state.players.find((p) => p.isYou);
  if (state.status === 'countdown') els.raceStatus.textContent = 'Race starting…';
  else if (racing) els.raceStatus.textContent = you && you.finished ? 'You finished! Waiting for others…' : 'Go! Type the passage exactly.';
  else if (state.status === 'validating') els.raceStatus.textContent = 'Validating and storing your results…';

  if (state.status === 'validating') showValidating();
  if (state.status === 'finished') showResults(state);
  updateHud();
}

function renderPassage(passage) {
  const typed = els.typeInput.value;
  let correct = 0;
  while (correct < typed.length && correct < passage.length && typed[correct] === passage[correct]) correct++;
  typing.correct = correct;
  els.passageText.textContent = '';
  for (let i = 0; i < passage.length; i++) {
    const span = document.createElement('span');
    span.textContent = passage[i];
    if (i < correct) span.className = 'done';
    else if (i < typed.length) span.className = 'wrong';
    else if (i === correct) span.className = 'current';
    els.passageText.appendChild(span);
  }
}

function updateHud() {
  const state = lastState;
  if (!state) return;
  const serverNow = Date.now() + serverOffset;
  // Countdown overlay
  if (state.status === 'countdown' && state.countdownEndsAt) {
    const remain = Math.ceil((state.countdownEndsAt - serverNow) / 1000);
    els.countdownOverlay.textContent = remain > 0 ? String(remain) : 'GO!';
    els.countdownOverlay.classList.remove('hidden');
  } else if (state.status === 'racing' && state.goAt && serverNow - state.goAt < 700) {
    els.countdownOverlay.textContent = 'GO!';
    els.countdownOverlay.classList.remove('hidden');
  } else {
    els.countdownOverlay.classList.add('hidden');
  }
  // Timer + WPM + position + speedometer
  let elapsed = 0;
  if (state.goAt) elapsed = Math.max(0, (state.status === 'finished' ? state.serverNow : serverNow) - state.goAt);
  const secs = Math.floor(elapsed / 1000);
  els.hudTimer.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const you = state.players.find((p) => p.isYou);
  let wpm = you ? you.wpm : 0;
  if (state.status === 'racing' && elapsed > 1000) {
    wpm = Math.round((typing.correct / 5) / (elapsed / 60000));
  }
  els.hudWpm.textContent = wpm;
  els.speedoWpm.textContent = wpm;
  const frac = Math.min(wpm / 150, 1);
  els.speedoNeedle.setAttribute('transform', `rotate(${-90 + frac * 180} 60 65)`);
  els.speedoArc.setAttribute('stroke-dashoffset', String(173 - frac * 173));
  els.positionBadge.textContent = you && you.position ? `#${you.position}` : '#–';
}

// ---------- Typing ----------
els.typeInput.addEventListener('paste', (e) => {
  e.preventDefault();
  els.typeInput.classList.add('shake');
  setTimeout(() => els.typeInput.classList.remove('shake'), 200);
  els.raceStatus.textContent = 'Pasting is blocked — type it yourself! ⌨️';
});
els.typeInput.addEventListener('input', () => {
  if (!lastState || !lastState.passage || lastState.status !== 'racing') return;
  const passage = lastState.passage;
  const value = els.typeInput.value;
  if (value.length > typing.prevValue.length) {
    for (let i = typing.prevValue.length; i < value.length; i++) {
      typing.total += 1;
      if (value[i] !== passage[i]) typing.errors += 1;
    }
  }
  typing.prevValue = value;
  renderPassage(passage);
  sendProgress(typing.correct >= passage.length);
});

function sendProgress(force) {
  const now = Date.now();
  if (!force && now - typing.lastSent < 120) return;
  typing.lastSent = now;
  const payload = { chars: typing.correct, errors: typing.errors, totalTyped: typing.total };
  if (race && race.offline && offlineEngine) { offlineEngine.progress(payload); return; }
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'progress', ...payload }));
  } else if (race) {
    api('POST', `/api/race/${race.id}/progress`, { ...payload, guestKey: race.guestKey })
      .catch(() => { /* polling will resync */ });
  }
}

// ---------- Results ----------
function showValidating() {
  show('resultsView');
  els.validating.classList.remove('hidden');
  els.resultsTable.classList.add('hidden');
  els.badgesEarned.textContent = '';
}
function showResults(state) {
  show('resultsView');
  els.validating.classList.add('hidden');
  els.resultsTable.classList.remove('hidden');
  els.resultsBody.textContent = '';
  els.badgesEarned.textContent = '';
  for (const r of state.results || []) {
    const tr = document.createElement('tr');
    const isYou = lastState.players.find((p) => p.key === r.key && p.isYou);
    if (isYou) tr.className = 'youRow';
    const cells = [
      `#${r.position}${r.won ? ' 🏆' : ''}`,
      `${r.username}${r.isBot ? ' 🤖' : ''}${isYou ? ' (You)' : ''}`,
      r.wpm.toFixed(1),
      `${r.accuracy.toFixed(1)}%`,
      r.flagged ? '⚠️ flagged' : (r.finished ? '🏁' : 'DNF'),
    ];
    for (const c of cells) {
      const td = document.createElement('td');
      td.textContent = c;
      tr.appendChild(td);
    }
    els.resultsBody.appendChild(tr);
    if (isYou && r.newBadges && r.newBadges.length) {
      const p = document.createElement('p');
      p.textContent = 'New badges earned: ';
      els.badgesEarned.appendChild(p);
      for (const b of r.newBadges) {
        const s = document.createElement('span');
        s.className = 'badge';
        s.textContent = `🏅 ${b}`;
        els.badgesEarned.appendChild(s);
      }
    }
  }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  loadLeaderboard();
}

// ---------- Offline demo engine (static hosting / server unreachable) ----------
const OFFLINE_PASSAGES = {
  easy: ['the quick brown fox jumps over the lazy dog near the river bank',
         'we went to the park to play ball and eat lunch under a big tree'],
  medium: ['Practice makes progress, and every small step forward brings you closer to the goal you set for yourself.',
           'The old lighthouse stood at the edge of the harbor, guiding ships safely home through the darkest nights.'],
  hard: ['The committee announced that approximately 47% of participants had exceeded expectations, while the remainder required additional support.',
         'Encryption protects data in transit, but authentication verifies identity; a secure system requires both, correctly implemented.'],
};
let offlineEngine = null;
function startOfflineRace(difficulty) {
  leaveRace();
  const pool = OFFLINE_PASSAGES[difficulty] || OFFLINE_PASSAGES.medium;
  const passage = pool[Math.floor(Math.random() * pool.length)];
  const botNames = ['SpeedySam', 'TurboTina', 'NitroNina', 'RapidRaj', 'SwiftSana'];
  const players = [{ key: 'you', username: me ? me.username : 'Guest', isBot: false, isYou: true, chars: 0, finishedAt: null, position: null }];
  for (let i = 0; i < 4; i++) {
    players.push({
      key: `bot${i}`, username: botNames[i], isBot: true, isYou: false, chars: 0,
      botWpm: 30 + Math.floor(Math.random() * 70), finishedAt: null, position: null,
    });
  }
  const engine = {
    status: 'countdown', goAt: null, timers: [],
    state() {
      const now = Date.now();
      const sorted = [...players].sort((a, b) =>
        (a.finishedAt && b.finishedAt) ? a.finishedAt - b.finishedAt :
        a.finishedAt ? -1 : b.finishedAt ? 1 : b.chars - a.chars);
      sorted.forEach((p, i) => { p.livePosition = i + 1; });
      return {
        id: 'offline', code: null, isPrivate: false, difficulty, status: this.status,
        passage: this.status === 'lobby' ? null : passage, passageLength: passage.length,
        serverNow: now, countdownEndsAt: this.countdownEndsAt, goAt: this.goAt, rematchId: null,
        players: players.map((p) => ({
          key: p.key, username: p.username, isBot: p.isBot, isYou: p.isYou,
          chars: Math.floor(p.chars), progress: Math.floor(p.chars) / passage.length,
          wpm: this.goAt ? Math.round((p.chars / 5) / Math.max(((p.finishedAt || now) - this.goAt) / 60000, 0.001)) : 0,
          position: p.position || p.livePosition, finished: Boolean(p.finishedAt),
          flagged: false, connected: true,
        })),
        results: this.results || null,
      };
    },
    progress({ chars }) {
      const you = players[0];
      if (this.status !== 'racing' || you.finishedAt) return;
      you.chars = Math.min(chars, passage.length);
      if (you.chars >= passage.length) this.finish(you);
      renderState(this.state());
      this.checkEnd();
    },
    finish(p) {
      if (p.finishedAt) return;
      p.finishedAt = Date.now();
      p.chars = passage.length;
      p.position = players.filter((x) => x.finishedAt).length;
    },
    checkEnd() {
      if (this.status === 'racing' && players[0].finishedAt) this.end();
    },
    end() {
      if (this.status !== 'racing') return;
      this.status = 'validating';
      renderState(this.state());
      this.timers.push(setTimeout(() => {
        const now = Date.now();
        const ordered = [...players].sort((a, b) =>
          (a.finishedAt && b.finishedAt) ? a.finishedAt - b.finishedAt :
          a.finishedAt ? -1 : b.finishedAt ? 1 : b.chars - a.chars);
        ordered.forEach((p, i) => { p.position = i + 1; });
        this.results = ordered.map((p) => ({
          key: p.key, username: p.username, isBot: p.isBot, position: p.position,
          wpm: Math.round(((p.chars / 5) / Math.max(((p.finishedAt || now) - this.goAt) / 60000, 0.001)) * 10) / 10,
          accuracy: p.isYou
            ? (typing.total ? Math.round((typing.correct / typing.total) * 1000) / 10 : 100)
            : Math.round((92 + Math.random() * 7) * 10) / 10,
          finished: Boolean(p.finishedAt), flagged: false,
          won: p.position === 1 && Boolean(p.finishedAt), newBadges: [],
        }));
        this.status = 'finished';
        renderState(this.state());
      }, 800));
    },
    stop() { this.timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); },
  };
  engine.countdownEndsAt = Date.now() + 3000;
  offlineEngine = engine;
  race = { id: 'offline', offline: true, isHost: false };
  typing = { correct: 0, errors: 0, total: 0, lastSent: 0, prevValue: '' };
  els.typeInput.value = '';
  show('raceView');
  renderState(engine.state());
  hudTimerInt = setInterval(updateHud, 200);
  engine.timers.push(setTimeout(() => {
    engine.status = 'racing';
    engine.goAt = Date.now();
    renderState(engine.state());
    const tick = setInterval(() => {
      for (const p of players) {
        if (!p.isBot || p.finishedAt) continue;
        if (Math.random() < 0.05) continue;
        p.chars = Math.min(passage.length, p.chars + (p.botWpm * 5 / 60) * 0.25 * (0.7 + Math.random() * 0.6));
        if (p.chars >= passage.length) engine.finish(p);
      }
      renderState(engine.state());
      engine.checkEnd();
    }, 250);
    engine.timers.push(tick);
    engine.timers.push(setTimeout(() => engine.end(), 180000));
  }, 3000));
}

// ---------- Boot ----------
(async function boot() {
  renderUser();
  try {
    const res = await fetch('/api/health');
    online = res.ok;
  } catch { online = false; }
  if (!online) {
    els.offlineBanner.classList.remove('hidden');
    els.quickHint.textContent = 'Offline demo: Guest Race vs Bots works locally. Ranked/online features need the full server.';
  } else {
    loadLeaderboard();
    if (token) {
      try {
        const data = await api('GET', '/api/auth/me');
        me = data.user;
        localStorage.setItem('tra_user', JSON.stringify(me));
        renderUser();
      } catch {
        token = null; me = null;
        localStorage.removeItem('tra_token'); localStorage.removeItem('tra_user');
        renderUser();
      }
    }
  }
  const roomParam = new URLSearchParams(location.search).get('room');
  if (roomParam) els.joinCode.value = roomParam.toUpperCase().slice(0, 6);
})();
