{
const $ = (id) => document.getElementById(id);
const stage = $('stage'), rig = $('rig'), liq = $('liq'), surf = $('surf'), bubG = $('bub'), cap = $('cap'), mouth = $('mouth');
const cv = $('fx'), cx = cv.getContext('2d');
const NS = 'http://www.w3.org/2000/svg';
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

const socket = io();
let me = null, joined = null, st = null, lastSeq = 0, prevTurn = null;
let over = false, drag = null, level = 175, emitT = 0, lastShake = 0, kick = 0, lastKey = '', phase = 0;
let heatNow = 0, turnEnd = 0, remote = null, lastPose = 0, animLock = false;
const pos = { x: 0, y: 0, vx: 0, vy: 0 };
let rot = 0, capP = null, parts = [], dpr = 1;

const myTurn = () => !!st && st.phase === 'playing' && st.turnId === me && !over;
const isHost = () => !!st && st.hostId === me;
const nameOf = (id) => st?.players.find((p) => p.id === id)?.name ?? '';

// ---------- 泡 ----------
const bubbles = [];
for (let i = 0; i < 110; i++) {
  const c = document.createElementNS(NS, 'circle');
  c.setAttribute('fill', '#fff'); c.setAttribute('r', '0'); bubG.appendChild(c);
  bubbles.push({ el: c, on: false, x: 0, y: 0, r: 0, v: 0, w: 0 });
}
function addBubble(anywhere) {
  const b = bubbles.find((b) => !b.on); if (!b) return;
  b.on = true; b.x = rnd(44, 156); b.y = anywhere ? rnd(level + 20, 480) : rnd(440, 485); b.r = rnd(1.5, 5); b.v = rnd(.8, 2.4); b.w = rnd(0, 6.28);
}

function resetBottle() {
  over = false; level = 175; capP = null; emitT = 0; parts = []; heatNow = 0; animLock = false;
  cap.removeAttribute('transform');
  $('result').hidden = true; $('boom').className = ''; document.body.classList.remove('boom');
}

// ---------- 音 ----------
let ac = null, noiseBuf = null;
function audioInit() {
  if (ac) { ac.resume?.(); return; }
  try {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  } catch (e) { ac = null; }
}
function noise(dur, f0, f1, vol, type) {
  if (!ac) return;
  const t = ac.currentTime, s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  s.buffer = noiseBuf; f.type = type || 'bandpass';
  f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + dur);
  s.connect(f).connect(g).connect(ac.destination); s.start(t); s.stop(t + dur);
}
const fizz = () => { const q = heatNow; noise(.08 + q * .12, 2500 + q * 3000, 6000 + q * 3000, .05 + q * .12); };
function boomSound() {
  if (!ac) return;
  const t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
  o.frequency.setValueAtTime(320, t); o.frequency.exponentialRampToValueAtTime(50, t + .25);
  g.gain.setValueAtTime(.7, t); g.gain.exponentialRampToValueAtTime(.001, t + .3);
  o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .3);
  noise(2.6, 9000, 400, .6, 'lowpass');
}

// ---------- 表示 ----------
let toastT = 0;
function toast(msg) {
  const el = $('toast'); el.textContent = msg; el.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 1600);
}

function render() {
  if (!st) return;
  $('code').textContent = st.code;
  const ul = $('players'); ul.textContent = '';
  for (const p of st.players) {
    const li = document.createElement('li');
    li.textContent = (p.id === st.hostId ? '👑 ' : '') + p.name + (p.id === me ? '（自分）' : '');
    if (p.losses) { const s = document.createElement('small'); s.textContent = `負け${p.losses}`; li.appendChild(s); }
    if (st.phase === 'playing' && p.id === st.turnId) li.className = 'turn';
    else if (p.id === me) li.className = 'me';
    ul.appendChild(li);
  }

  const t = $('turn'), mine = myTurn();
  t.classList.toggle('mine', mine);
  if (st.phase === 'lobby') {
    t.textContent = isHost() ? 'みんなそろったらスタートしてな' : 'ホストがスタートするのを待ってな';
  } else if (st.phase === 'playing') {
    t.textContent = mine
      ? `あんたの番！ あと${st.perTurn - st.turnShakes}回まで振れる`
      : `${nameOf(st.turnId)} が振っとる…（${st.turnShakes}/${st.perTurn}）`;
  } else {
    t.textContent = st.last ? `${st.last.loserName} が噴き出させた！` : '';
  }
  $('timer').style.visibility = st.phase === 'playing' ? 'visible' : 'hidden';
  $('pass').hidden = !mine;
  $('pass').disabled = st.turnShakes < 1;
  $('start').hidden = !(isHost() && st.phase === 'lobby');
  stage.classList.toggle('can', mine);
  if (!mine) endDrag();

  // 結果パネル（途中参加で終わった直後に入った人にも出す）
  if (st.phase === 'over' && !animLock) showResult();
  $('again').hidden = !isHost();
  $('waitHost').hidden = isHost();
}

function showResult() {
  if (!st?.last) return;
  $('rc').textContent = st.last.count;
  $('loser').textContent = st.last.loserId === me ? 'あんた' : st.last.loserName;
  if (!over) { over = true; level = 395; capP = { x: 0, y: -4000, vx: 0, vy: 0, r: 0, vr: 0 }; }
  $('result').hidden = false;
}

// ---------- 通信 ----------
socket.on('state', (s) => {
  const wasPlaying = st?.phase === 'playing';
  st = s;
  turnEnd = performance.now() + s.turnLeftMs;
  if (s.phase === 'playing' && (!wasPlaying || over)) resetBottle();
  if (s.seq > lastSeq && s.phase !== 'lobby') {
    kick = 1; fizz();
    for (let i = 0; i < 3 + s.heat * 10; i++) addBubble(true);
  }
  lastSeq = s.seq;
  if (s.phase === 'playing' && s.turnId !== prevTurn && s.turnId === me) {
    toast('あんたの番や！'); navigator.vibrate?.(120);
  }
  prevTurn = s.phase === 'playing' ? s.turnId : null;
  render();
});

socket.on('pose', (p) => { remote = { x: p.x, y: p.y, t: performance.now() }; });
socket.on('forced', ({ id }) => toast(id === me ? '時間切れ！ 強制で1回振らされた' : `${nameOf(id)} が時間切れ。強制で1回`));
socket.on('burst', () => burst());

// ページを閉じたときは、切断の検知を待たずにすぐ抜ける
addEventListener('pagehide', () => { if (joined) socket.emit('leave'); });

socket.on('connect', () => {
  // 回線が切れて再接続したら、同じ部屋に入り直す
  if (joined) join(joined.name, joined.code, true);
});

function join(name, code, silent) {
  socket.emit('join', { name, code }, (res) => {
    if (res?.error) {
      joined = null;
      $('err').textContent = res.error;
      $('lobby').hidden = false; $('hud').hidden = true; $('bar').hidden = true; $('players').hidden = true;
      return;
    }
    me = res.you; joined = { name, code: res.code };
    try { localStorage.setItem('soda-name', name); } catch (e) {}
    history.replaceState(null, '', '?r=' + res.code);
    $('lobby').hidden = true; $('hud').hidden = false; $('bar').hidden = false; $('players').hidden = false;
    if (!silent) stage.focus();
  });
}

// ---------- ロビー ----------
{
  const params = new URLSearchParams(location.search);
  const code = (params.get('r') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  $('room').value = code;
  try { $('name').value = localStorage.getItem('soda-name') || ''; } catch (e) {}
  if (!code) { $('create').classList.remove('alt'); $('join').classList.add('alt'); }
  ($('name').value ? (code ? $('join') : $('create')) : $('name')).focus();
}
$('lobby').addEventListener('submit', (e) => {
  e.preventDefault(); audioInit();
  const code = $('room').value.trim();
  if (!code) { $('err').textContent = '部屋コードを入れるか、「部屋を作る」を押してな'; return; }
  join($('name').value.trim(), code);
});
$('create').addEventListener('click', () => {
  audioInit();
  if (!$('name').value.trim()) { $('err').textContent = '先に名前を入れてな'; $('name').focus(); return; }
  join($('name').value.trim(), '');
});
$('start').addEventListener('click', () => { audioInit(); socket.emit('start'); });
$('again').addEventListener('click', () => { audioInit(); socket.emit('start'); });
$('pass').addEventListener('click', () => socket.emit('pass'));
$('copy').addEventListener('click', async () => {
  const url = location.origin + location.pathname + '?r=' + (st?.code || '');
  try { await navigator.clipboard.writeText(url); toast('招待リンクをコピーしたで'); }
  catch (e) { toast(url); }
});

// ---------- 操作（自分の番だけ） ----------
stage.addEventListener('pointerdown', (e) => {
  audioInit();
  if (!myTurn()) { if (st?.phase === 'playing') toast(`今は ${nameOf(st.turnId)} の番やで`); return; }
  drag = { ox: e.clientX - pos.x, oy: e.clientY - pos.y, lx: e.clientX, ly: e.clientY, tx: pos.x, ty: pos.y, ax: 0, ay: 0, dx: 0, dy: 0 };
  stage.setPointerCapture(e.pointerId); stage.classList.add('grab');
});
stage.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const lim = Math.min(innerWidth * .35, 200);
  drag.tx = clamp(e.clientX - drag.ox, -lim, lim); drag.ty = clamp(e.clientY - drag.oy, -150, 150);
  const mx = e.clientX - drag.lx, my = e.clientY - drag.ly;
  axis('x', mx); axis('y', my);
  if (!drag) return;
  drag.lx = e.clientX; drag.ly = e.clientY;
});
function endDrag() { drag = null; stage.classList.remove('grab'); }
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);
function axis(k, m) {
  const s = Math.sign(m); if (!s || !drag) return;
  if (s !== drag['d' + k]) { if (Math.abs(drag['a' + k]) >= 24) shake(); if (!drag) return; drag['a' + k] = 0; drag['d' + k] = s; }
  drag['a' + k] += m;
}
stage.addEventListener('keydown', (e) => {
  if (!/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return;
  e.preventDefault(); audioInit();
  if (!myTurn()) return;
  if (e.key !== lastKey) { pos.vx += /Left|Up/.test(e.key) ? -14 : 14; shake(); }
  lastKey = e.key;
});

function shake() {
  const t = performance.now();
  if (!myTurn() || t - lastShake < 75) return;
  lastShake = t;
  socket.emit('shake');
}

function burst() {
  animLock = true; over = true; endDrag(); emitT = 2.6;
  capP = { x: 0, y: 0, vx: rnd(-4, 4), vy: -34, r: 0, vr: rnd(-30, 30) };
  boomSound(); navigator.vibrate?.([200, 80, 300]);
  document.body.classList.remove('boom'); void document.body.offsetWidth; document.body.classList.add('boom');
  $('boom').className = 'show';
  setTimeout(() => { animLock = false; if (st?.phase === 'over') { showResult(); render(); } }, 1700);
}

// ---------- 描画 ----------
function resize() { dpr = Math.min(2, devicePixelRatio || 1); cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; }
const ro = new ResizeObserver(resize); ro.observe(document.body); resize();

let last = performance.now();
function frame(t) {
  const f = Math.min(3, (t - last) / 16.7); last = t; phase += .15 * f;
  heatNow += ((st?.heat ?? 0) - heatNow) * .06 * f;
  const h = over ? 1 : heatNow, q = h > 0 ? .25 + .75 * h : .2;
  const rigH = rig.clientHeight || 400;

  // 自分の番ならポインタ、ほかの人の番ならその人の瓶の位置を追いかける
  let tx = 0, ty = 0;
  if (drag) { tx = drag.tx; ty = drag.ty; }
  else if (!myTurn() && remote && t - remote.t < 400) { tx = remote.x * rigH; ty = remote.y * rigH; }
  const follow = drag || (remote && t - remote.t < 400 && !myTurn());
  const k = follow ? .35 : .12, damp = follow ? .55 : .8;
  pos.vx = (pos.vx + (tx - pos.x) * k * f) * Math.pow(damp, f); pos.x += pos.vx * f;
  pos.vy = (pos.vy + (ty - pos.y) * k * f) * Math.pow(damp, f); pos.y += pos.vy * f;
  rot = clamp(pos.vx * 1.1 + pos.x * .06, -38, 38);

  if (myTurn() && t - lastPose > 50 && (drag || Math.abs(pos.x) + Math.abs(pos.y) > .5)) {
    lastPose = t;
    socket.volatile.emit('pose', { x: pos.x / rigH, y: pos.y / rigH, r: rot });
  }

  // 限界が近いほど震える
  let amp = over ? (emitT > 0 ? 10 : 0) : Math.pow(h, 2.2) * 16;
  if (reduce) amp *= .5;
  const jx = rnd(-amp, amp), jy = rnd(-amp, amp) * .6, jr = rnd(-amp, amp) * .35;
  const R = rot + jr;
  rig.style.transform = `translate(${pos.x + jx}px,${pos.y + jy + (over && emitT > 0 ? 8 : 0)}px) rotate(${R}deg)`;

  // 液面
  if (over && emitT > 0) level += (395 - level) * .012 * f;
  const wa = Math.min(14, Math.abs(pos.vx) * .5 + q * 5 + kick * 7 + (over && emitT > 0 ? 10 : 0));
  let d = `M-120 700 L-120 ${level}`;
  for (let x = -120; x <= 320; x += 20) d += ` L${x} ${(level + Math.sin(x * .05 + phase * (1 + q * 2)) * wa).toFixed(1)}`;
  surf.setAttribute('d', d + ' L320 700 Z');
  liq.setAttribute('transform', `rotate(${(-R * .75).toFixed(2)} 100 330)`);

  // 泡
  const rate = (over ? (emitT > 0 ? 60 : 2) : .4 + Math.pow(q, 1.5) * 22) * f * .05;
  if (Math.random() < rate % 1) addBubble(false);
  for (let i = 0; i < Math.floor(rate); i++) addBubble(over);
  for (const b of bubbles) {
    if (!b.on) continue;
    b.y -= b.v * (1 + q + (over ? 2 : 0)) * f; b.w += .1 * f;
    if (b.y < level + 4) { b.on = false; b.el.setAttribute('r', '0'); continue; }
    b.el.setAttribute('cx', (b.x + Math.sin(b.w) * 2).toFixed(1)); b.el.setAttribute('cy', b.y.toFixed(1));
    b.el.setAttribute('r', b.r); b.el.setAttribute('opacity', .55);
  }

  // 王冠
  if (capP) {
    if (capP.y > -3000) { capP.vy += .9 * f; capP.x += capP.vx * f; capP.y += capP.vy * f; capP.r += capP.vr * f; }
    cap.setAttribute('transform', `translate(${capP.x} ${capP.y}) rotate(${capP.r} 100 30)`);
  } else {
    const lift = h > .73 ? (h - .73) / .27 * 7 : 0;
    cap.setAttribute('transform', lift ? `translate(${rnd(-1, 1) * lift * .5} ${-lift + rnd(-1, 1) * lift * .3})` : '');
  }

  document.documentElement.style.setProperty('--heat', (over ? 0 : Math.min(1, h * 1.2) * .85).toFixed(3));
  kick *= Math.pow(.85, f);

  // 残り時間バー
  if (st?.phase === 'playing') $('timebar').style.transform = `scaleX(${clamp((turnEnd - t) / st.turnMs, 0, 1)})`;

  // 噴出
  cx.setTransform(dpr, 0, 0, dpr, 0, 0); cx.clearRect(0, 0, innerWidth, innerHeight);
  if (over && emitT > 0) {
    emitT -= f / 60;
    const m = mouth.getBoundingClientRect(), mx = m.left + m.width / 2, my = m.top + m.height / 2;
    const sc = innerHeight / 800, a = R * Math.PI / 180, n = Math.round(14 * f * Math.min(1, emitT / .6 + .2));
    for (let i = 0; i < n; i++) {
      const aa = a + rnd(-.28, .28), sp = rnd(10, 24) * sc;
      parts.push({ x: mx, y: my, vx: Math.sin(aa) * sp, vy: -Math.cos(aa) * sp, r: rnd(3, 11) * sc, l: 1, c: Math.random() < .55 ? '#ffffff' : Math.random() < .5 ? '#c8f4ff' : '#7fe3ff' });
    }
  }
  const g = .38 * (innerHeight / 800);
  for (const s of parts) {
    s.vy += g * f; s.vx *= Math.pow(.995, f); s.x += s.vx * f; s.y += s.vy * f; s.l -= .006 * f;
    if (s.y > innerHeight - 6 && s.vy > 0) { s.y = innerHeight - 6; s.vy *= -.2; s.vx *= .6; }
    cx.globalAlpha = Math.max(0, s.l); cx.fillStyle = s.c; cx.beginPath(); cx.arc(s.x, s.y, s.r, 0, 6.283); cx.fill();
  }
  cx.globalAlpha = 1;
  if (parts.length) parts = parts.filter((s) => s.l > 0 && s.x > -50 && s.x < innerWidth + 50);

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
}
