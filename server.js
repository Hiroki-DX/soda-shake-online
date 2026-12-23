// シェイク・ソーダ オンライン版サーバー
// 噴き出す回数（target）はサーバーだけが持ち、クライアントには送らない。
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const MIN_TARGET = 60;   // 噴き出す回数の下限
const MAX_TARGET = 100;  // 噴き出す回数の上限
const PER_TURN = 10;     // 1ターンに振れる最大回数
const TURN_MS = 20000;   // 1ターンの持ち時間
const SHAKE_GAP_MS = 40; // これより短い間隔の「振り」は数えない（ブラウザ側は75ms間隔で送るので、通信の揺らぎを見込んで小さめ）
const MAX_PLAYERS = 12;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
// 切断の検知を早める（ページを閉じた人を最大でも約15秒で外す）
const io = new Server(server, { pingInterval: 8000, pingTimeout: 7000 });

const rooms = new Map();

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do {
    c = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(c));
  return c;
}

const cleanName = (n) => String(n ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 12) || 'ななしさん';

// 揺れの強さ。正確な残り回数が逆算しにくいよう 0.1 刻みに丸める
function heat(r) {
  if (r.phase === 'over') return 1;
  if (r.phase !== 'playing') return 0;
  const p = r.count / r.target;
  return Math.round(Math.max(0, (p - 0.25) / 0.75) * 10) / 10;
}

function publicState(r) {
  return {
    code: r.code,
    phase: r.phase,
    players: r.players.map((p) => ({ id: p.id, name: p.name, losses: p.losses })),
    hostId: r.players[0]?.id ?? null,
    turnId: r.turnId,
    turnShakes: r.turnShakes,
    perTurn: PER_TURN,
    turnMs: TURN_MS,
    turnLeftMs: r.phase === 'playing' ? Math.max(0, r.turnEndsAt - Date.now()) : 0,
    heat: heat(r),
    seq: r.seq,
    last: r.last,
  };
}

const broadcast = (r) => io.to(r.code).emit('state', publicState(r));

function setTurn(r, id) {
  r.turnId = id;
  r.turnShakes = 0;
  r.turnEndsAt = Date.now() + TURN_MS;
  clearTimeout(r.timer);
  r.timer = setTimeout(() => onTimeout(r, id), TURN_MS);
}

function nextTurn(r) {
  const i = r.players.findIndex((p) => p.id === r.turnId);
  const next = r.players[(i + 1) % r.players.length];
  setTurn(r, next.id);
}

// 振った回数を1つ進める。噴き出したら true
function doShake(r) {
  r.count++;
  r.turnShakes++;
  r.seq++;
  if (r.count >= r.target) {
    clearTimeout(r.timer);
    const loser = r.players.find((p) => p.id === r.turnId);
    loser.losses++;
    r.phase = 'over';
    r.last = { loserId: loser.id, loserName: loser.name, count: r.count };
    io.to(r.code).emit('burst', r.last);
    broadcast(r);
    return true;
  }
  if (r.turnShakes >= PER_TURN) nextTurn(r);
  broadcast(r);
  return false;
}

// 時間切れ：1回も振っていなければ強制的に1回振らせてから交代
function onTimeout(r, id) {
  if (!rooms.has(r.code) || r.phase !== 'playing' || r.turnId !== id) return;
  if (r.turnShakes === 0) {
    io.to(r.code).emit('forced', { id });
    if (doShake(r)) return;
  }
  if (r.phase === 'playing' && r.turnId === id) {
    nextTurn(r);
    broadcast(r);
  }
}

function startGame(r, firstId) {
  r.phase = 'playing';
  r.target = MIN_TARGET + Math.floor(Math.random() * (MAX_TARGET - MIN_TARGET + 1));
  r.count = 0;
  r.seq++;
  const first = r.players.find((p) => p.id === firstId) ?? r.players[0];
  setTurn(r, first.id);
  broadcast(r);
}

function leaveRoom(socket) {
  const code = socket.data.room;
  if (!code) return;
  socket.leave(code);
  socket.data.room = null;
  const r = rooms.get(code);
  if (!r) return;
  const i = r.players.findIndex((p) => p.id === socket.id);
  if (i < 0) return;
  const wasTurn = r.turnId === socket.id;
  r.players.splice(i, 1);
  if (r.players.length === 0) {
    clearTimeout(r.timer);
    rooms.delete(code);
    return;
  }
  if (r.phase === 'playing' && wasTurn) setTurn(r, r.players[i % r.players.length].id);
  broadcast(r);
}

io.on('connection', (socket) => {
  socket.data.lastShake = 0;

  socket.on('join', (msg, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const name = cleanName(msg?.name);
    const want = String(msg?.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    leaveRoom(socket);
    let r;
    if (want) {
      r = rooms.get(want);
      if (!r) return reply({ error: 'その部屋は見つからへんかった。コードを確認してな。' });
      if (r.players.length >= MAX_PLAYERS) return reply({ error: '満員や。' });
    } else {
      r = { code: makeCode(), phase: 'lobby', players: [], turnId: null, turnShakes: 0, turnEndsAt: 0, target: 0, count: 0, seq: 0, last: null, timer: null };
      rooms.set(r.code, r);
    }
    r.players.push({ id: socket.id, name, losses: 0 });
    socket.data.room = r.code;
    socket.join(r.code);
    reply({ ok: true, code: r.code, you: socket.id });
    broadcast(r);
  });

  const myRoom = () => rooms.get(socket.data.room);

  socket.on('start', () => {
    const r = myRoom();
    if (!r || r.phase === 'playing' || r.players[0]?.id !== socket.id) return;
    // 2戦目以降は前回の負けた人から
    startGame(r, r.last?.loserId);
  });

  socket.on('shake', () => {
    const r = myRoom();
    if (!r || r.phase !== 'playing' || r.turnId !== socket.id) return;
    const now = Date.now();
    if (now - socket.data.lastShake < SHAKE_GAP_MS) return;
    socket.data.lastShake = now;
    doShake(r);
  });

  socket.on('pass', () => {
    const r = myRoom();
    if (!r || r.phase !== 'playing' || r.turnId !== socket.id || r.turnShakes < 1) return;
    nextTurn(r);
    broadcast(r);
  });

  // 振っている人の瓶の位置を、ほかの人の画面に中継する（届かなくても困らない）
  socket.on('pose', (m) => {
    const r = myRoom();
    if (!r || r.turnId !== socket.id) return;
    const n = (v, lim) => (Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0);
    socket.to(r.code).volatile.emit('pose', { x: n(m?.x, 1), y: n(m?.y, 1), r: n(m?.r, 45) });
  });

  socket.on('leave', () => leaveRoom(socket));
  socket.on('disconnect', () => leaveRoom(socket));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`soda-shake-online: http://localhost:${PORT}`));
