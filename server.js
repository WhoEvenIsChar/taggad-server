// Taggad realtime server: rooms of up to 10, server-owned round timer and tag authority.
// Clients simulate their own movement and send state ~20x/s; the server relays it and decides who is IT.
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const MAX_PLAYERS = 10;
const COUNT_LEN = +process.env.COUNT_LEN || 4, ROUND_LEN = +process.env.ROUND_LEN || 180, RESULT_LEN = +process.env.RESULT_LEN || 8;
const TAG_RANGE = 3.2;          // generous: positions are client-reported and ~100 ms old
const TAG_COOLDOWN = 0.6;       // s between tags in a room
const IMMUNE_T = 3.5, FIRST_NOTAG = 2.5;
const TICK_HZ = 20;
const SPAWNS = 24;

const fs = require('fs'), path = require('path');
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/game') {                      // the game itself: update by replacing game.html in the repo
    fs.readFile(path.join(__dirname, 'game.html'), (err, buf) => {
      if (err) { res.writeHead(404, { 'access-control-allow-origin': '*' }); return res.end('no game uploaded yet'); }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' });
      res.end(buf);
    });
    return;
  }
  if (url === '/' || url === '/index.html') {   // the loader page, so a plain link works too
    fs.readFile(path.join(__dirname, 'index.html'), (err, buf) => {
      if (err) { res.writeHead(404); return res.end('no loader'); }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(buf);
    });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' });
  res.end(`taggad ok · ${[...rooms.values()].reduce((n, r) => n + r.players.size, 0)} players\n`);
});
const wss = new WebSocketServer({ server, maxPayload: 2048 });

const rooms = new Map();
let nextId = 1;
const clean = (s, n) => String(s ?? '').replace(/[<>&"]/g, '').slice(0, n);
const cleanCode = c => (/^[0-9]{3}$/.test(c) ? c : '999');

function makeRoom(code, isPublic) {
  const r = { code, isPublic, players: new Map(), phase: 'lobby', left: 0, it: 0, lastTag: 0, mode: 'tag' };
  rooms.set(code, r);
  return r;
}
function findRoom() {                       // one public lobby for everybody
  const r = rooms.get('LOBBY') || makeRoom('LOBBY', true);
  return r.players.size < MAX_PLAYERS ? r : null;
}
function send(ws, m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
function bcast(room, m, except) { const s = JSON.stringify(m); for (const p of room.players.values()) if (p.ws !== except && p.ws.readyState === 1) p.ws.send(s); }

function setPhase(room, phase, extra = {}) {
  if (room.phase === 'playing') flushItTime(room);   // bank the current IT's time before the phase changes
  room.phase = phase;
  if (phase === 'countdown') {
    room.left = COUNT_LEN;
    const ids = [...room.players.keys()].sort(() => Math.random() - 0.5);
    const base = Math.floor(Math.random() * SPAWNS);
    const spawn = {}; ids.forEach((id, i) => spawn[id] = (base + i * 5) % SPAWNS);
    for (const p of room.players.values()) { p.itTime = 0; p.immune = 0; p.inf = false; p.infAt = -1; p.nt = 0; p.lastTag = 0; }
    room.it = 0;
    bcast(room, { t: 'phase', ph: 'countdown', left: COUNT_LEN, spawn, mode: room.mode });
  } else if (phase === 'playing') {
    room.left = ROUND_LEN;
    const ids = [...room.players.keys()];
    room.it = ids[Math.floor(Math.random() * ids.length)];
    room.itSince = Date.now(); room.noTag = FIRST_NOTAG;
    if (room.mode === 'infect') { const z = room.players.get(room.it); z.inf = true; z.infAt = 0; z.nt = FIRST_NOTAG; }
    bcast(room, { t: 'phase', ph: 'playing', left: ROUND_LEN, it: room.it });
  } else if (phase === 'results') {
    room.left = RESULT_LEN;
    flushItTime(room);
    const rank = room.mode === 'infect'
      ? [...room.players.entries()].map(([id, p]) => [id, p.inf ? +Math.max(0, p.infAt).toFixed(1) : -1])
      : [...room.players.entries()].map(([id, p]) => [id, +p.itTime.toFixed(1)]).sort((a, b) => a[1] - b[1]);
    bcast(room, { t: 'phase', ph: 'results', left: RESULT_LEN, rank });
  } else if (phase === 'lobby') {
    room.it = 0;
    bcast(room, { t: 'phase', ph: 'lobby' });
  }
}
function flushItTime(room) {
  if (room.phase === 'playing' && room.it && room.players.has(room.it)) {
    const now = Date.now(); room.players.get(room.it).itTime += (now - room.itSince) / 1000; room.itSince = now;
  }
}
function removePlayer(ws) {
  const room = ws.room; if (!room) return;
  room.players.delete(ws.pid);
  bcast(room, { t: 'leave', id: ws.pid });
  if (room.players.size === 0) { rooms.delete(room.code); return; }
  if (room.phase !== 'lobby' && room.players.size < 1) setPhase(room, 'lobby');
  if (room.phase === 'playing' && room.mode === 'infect') {
    const ps = [...room.players.values()];
    if (ps.every(q => q.inf)) setPhase(room, 'results');
    else if (!ps.some(q => q.inf)) {                 // every infected player left: infect somebody new
      const z = ps[Math.floor(Math.random() * ps.length)]; z.inf = true; z.infAt = ROUND_LEN - room.left; z.nt = 0.5;
      bcast(room, { t: 'tag', a: 0, v: z.id });
    }
    return;
  }
  if (room.phase === 'playing' && room.it === ws.pid) {            // IT left: hand it to someone else
    const ids = [...room.players.keys()];
    room.it = ids[Math.floor(Math.random() * ids.length)]; room.itSince = Date.now(); room.noTag = FIRST_NOTAG;
    bcast(room, { t: 'tag', a: 0, v: room.it });
  }
}

wss.on('connection', ws => {
  ws.alive = true; ws.room = null; ws.pid = 0; ws.msgs = 0;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    if (++ws.msgs > 60 * 5) return;                          // crude flood guard, reset every 5 s below
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'getgame') {                       // fallback delivery of game.html over the socket (when plain fetch is blocked)
      fs.readFile(path.join(__dirname, 'game.html'), 'utf8', (err, txt) => {
        if (err || ws.readyState !== 1) return;
        const CH = 120000, n = Math.ceil(txt.length / CH);
        for (let i = 0; i < n; i++) ws.send(JSON.stringify({ t: 'g', i, n, d: txt.slice(i * CH, (i + 1) * CH) }));
      });
      return;
    }
    if (m.t === 'hello' && !ws.room) {
      const room = findRoom();
      if (!room) return send(ws, { t: 'full' });
      ws.pid = nextId++; ws.room = room;
      const p = { ws, id: ws.pid, name: clean(m.name, 14) || 'Player', code: cleanCode(m.code), st: [0, 0, 0, 0, 0], itTime: 0, immune: 0 };
      room.players.set(ws.pid, p);
      send(ws, { t: 'welcome', id: ws.pid, room: room.code, ph: room.phase, it: room.it, left: room.left,
        players: [...room.players.values()].map(q => ({ id: q.id, n: q.name, c: q.code })) });
      bcast(room, { t: 'join', id: p.id, n: p.name, c: p.code }, ws);
      return;
    }
    const room = ws.room; if (!room) return;
    const p = room.players.get(ws.pid); if (!p) return;
    if (m.t === 'st') {
      const a = m.s; if (!Array.isArray(a) || a.length < 12 || !a.every(Number.isFinite)) return;
      p.s = a.slice(0, 12); p.fl = m.fl || null;
    } else if (m.t === 'prof') {
      p.name = clean(m.name, 14) || p.name; p.code = cleanCode(m.code);
      bcast(room, { t: 'prof', id: p.id, n: p.name, c: p.code }, ws);
    } else if (m.t === 'portal') {
      if (room.phase === 'lobby') { room.mode = m.mode === 'infect' ? 'infect' : 'tag'; setPhase(room, 'countdown'); }
    } else if (m.t === 'tag' && room.mode === 'infect') {
      if (room.phase !== 'playing' || !p.inf || p.nt > 0) return;
      const v = room.players.get(m.v | 0); if (!v || v === p || v.inf || !p.s || !v.s) return;
      const now = Date.now(); if (now - p.lastTag < TAG_COOLDOWN * 1000) return;
      const dx = v.s[0] - p.s[0], dz = v.s[2] - p.s[2], dy = v.s[1] - p.s[1];
      if (dx * dx + dz * dz > TAG_RANGE * TAG_RANGE || Math.abs(dy) > 2.6) return;
      p.lastTag = now; v.inf = true; v.infAt = ROUND_LEN - room.left; v.nt = 0.5;
      bcast(room, { t: 'tag', a: p.id, v: v.id });
      if ([...room.players.values()].every(q => q.inf)) setPhase(room, 'results');
    } else if (m.t === 'tag') {
      if (room.phase !== 'playing' || room.it !== p.id || room.noTag > 0) return;
      const v = room.players.get(m.v | 0); if (!v || v === p || !p.s || !v.s) return;
      if (v.immune > 0) return;
      const now = Date.now(); if (now - room.lastTag < TAG_COOLDOWN * 1000) return;
      const dx = v.s[0] - p.s[0], dz = v.s[2] - p.s[2], dy = v.s[1] - p.s[1];
      if (dx * dx + dz * dz > TAG_RANGE * TAG_RANGE || Math.abs(dy) > 2.6) return;
      flushItTime(room);
      room.lastTag = now; room.it = v.id; room.itSince = now; p.immune = IMMUNE_T; room.noTag = 0.5;
      bcast(room, { t: 'tag', a: p.id, v: v.id });
    }
  });
  ws.on('close', () => removePlayer(ws));
  ws.on('error', () => {});
});

// room clock + state broadcast
let last = Date.now();
setInterval(() => {
  const now = Date.now(), dt = (now - last) / 1000; last = now;
  for (const room of rooms.values()) {
    for (const p of room.players.values()) { if (p.immune > 0) p.immune -= dt; if (p.nt > 0) p.nt -= dt; }
    if (room.noTag > 0) room.noTag -= dt;
    if (room.phase === 'countdown') { room.left -= dt; if (room.left <= 0) setPhase(room, 'playing'); }
    else if (room.phase === 'playing') { room.left -= dt; if (room.left <= 0) setPhase(room, 'results'); }
    else if (room.phase === 'results') { room.left -= dt; if (room.left <= 0) setPhase(room, 'lobby'); }
    if (room.players.size > 1) {
      const out = [];
      for (const p of room.players.values()) if (p.s) { const f = p.fl; p.fl = null; out.push([p.id, ...p.s, f ? f.dir : 0, f ? f.dur : 0]); }
      if (out.length) bcast(room, { t: 'snap', p: out, left: +room.left.toFixed(1) });
    } else if (room.players.size === 1) {
      const p = [...room.players.values()][0]; send(p.ws, { t: 'snap', p: [], left: +room.left.toFixed(1) });
    }
  }
}, 1000 / TICK_HZ);
setInterval(() => { for (const ws of wss.clients) { ws.msgs = 0; if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 5000);

server.listen(PORT, () => console.log('taggad server on', PORT));
