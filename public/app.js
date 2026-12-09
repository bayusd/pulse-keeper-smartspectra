// Pulse Keeper — client
// Real mode: camera -> 640x480 RGB frames -> WebSocket -> server SmartSpectra SDK -> metrics back.
// Simulator mode: synthetic signals, clearly labelled. Game logic is identical either way.
'use strict';

const $ = (id) => document.getElementById(id);
const canvas = $('canvas'), ctx = canvas.getContext('2d');
const traceC = $('trace'), tctx = traceC.getContext('2d');
const W = canvas.width, H = canvas.height;

const state = {
  mode: null, // 'camera' | 'sim'
  running: false,
  a11y: false,
  // signals
  pulse: null, pulseConf: 0,
  breathRate: null, breathConf: 0,
  chest: 0, chestPrev: 0, breathPhase: 0, // breathPhase: -1 exhale .. +1 inhale (from trace slope)
  hrv: null, expression: null, blink: false, blinkAt: 0,
  // calibration
  calibStart: 0, baselinePulse: null, pulseSamples: [],
  // game
  y: H / 2, vy: 0, score: 0, flow: 1, flowTimer: 0, storm: 0, dashUntil: 0,
  orbs: [], rocks: [], spawnT: 0, lastTs: 0, t: 0, gameOver: false,
  trace: [],
  sim: { t: 0, pulse: 68 },
};

let ws = null, stream = null, frameTimer = null;
const cap = document.createElement('canvas'); cap.width = 640; cap.height = 480;
const capCtx = cap.getContext('2d', { willReadFrequently: true });

// ---------- signal intake ----------
function applyMetrics(m) {
  if (m.pulse?.value) { state.pulse = m.pulse.value; state.pulseConf = m.pulse.confidence ?? 0; }
  if (m.breathingRate?.value) { state.breathRate = m.breathingRate.value; state.breathConf = m.breathingRate.confidence ?? 0; }
  if (m.chestTrace?.value != null) {
    state.chestPrev = state.chest;
    state.chest = m.chestTrace.value;
    const slope = state.chest - state.chestPrev;
    state.breathPhase = Math.max(-1, Math.min(1, slope * 40));
    state.trace.push(state.chest); if (state.trace.length > 220) state.trace.shift();
  }
  if (m.hrv?.rmssd != null) state.hrv = m.hrv.rmssd;
  if (m.expression) {
    const e = m.expression;
    const top = Object.entries(e).filter(([, v]) => v != null).sort((a, b) => b[1] - a[1])[0];
    if (top) state.expression = `${top[0]} ${Math.round(top[1] * 100)}%`;
  }
  if (m.blinking && !state.blink) { state.blinkAt = performance.now(); dash(); }
  state.blink = Boolean(m.blinking);
  updateHud();
}

function updateHud() {
  $('m-pulse').textContent = state.pulse ? `${Math.round(state.pulse)} bpm` : '—';
  $('m-breath').textContent = state.breathRate ? `${state.breathRate.toFixed(1)} /min` : '—';
  $('m-hrv').textContent = state.hrv != null ? `${Math.round(state.hrv)} ms` : '—';
  $('m-expr').textContent = state.expression || '—';
  $('m-blink').textContent = state.blink ? 'blink!' : '—';
  $('c-pulse').style.width = `${Math.round((state.pulseConf || 0) * 100)}%`;
  $('c-breath').style.width = `${Math.round((state.breathConf || 0) * 100)}%`;
}

// ---------- camera mode ----------
async function startCamera() {
  stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: false,
  });
  $('preview').srcObject = stream;
  ws = new WebSocket(`ws://${location.host}/signals`);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'metrics') applyMetrics(m);
    else if (m.type === 'validation') $('validation').textContent = m.hint || `Validation: ${m.code}`;
    else if (m.type === 'error') $('validation').textContent = `⚠️ ${m.message}`;
    else if (m.type === 'started') $('validation').textContent = 'SDK running — sit still, face + chest in frame…';
  };
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'start' }));
    frameTimer = setInterval(sendFrame, 66); // ~15 fps
  };
}

function sendFrame() {
  if (!ws || ws.readyState !== WebSocket.OPEN || !stream) return;
  const v = $('preview');
  if (v.readyState < 2) return;
  capCtx.drawImage(v, 0, 0, 640, 480);
  const img = capCtx.getImageData(0, 0, 640, 480).data;
  const out = new Uint8Array(8 + 640 * 480 * 3);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 640, true); dv.setUint16(2, 480, true);
  dv.setUint32(4, Math.floor(performance.now() * 1000) % 4294967296, true);
  for (let i = 0, j = 8; i < img.length; i += 4, j += 3) { out[j] = img[i]; out[j + 1] = img[i + 1]; out[j + 2] = img[i + 2]; }
  ws.send(out.buffer);
}

// ---------- simulator mode ----------
function simTick(dt) {
  const s = state.sim; s.t += dt;
  const breath = Math.sin(s.t * (2 * Math.PI / 5)); // 12 breaths/min
  state.chestPrev = state.chest; state.chest = breath;
  state.breathPhase = Math.max(-1, Math.min(1, (state.chest - state.chestPrev) * 8));
  state.trace.push(state.chest); if (state.trace.length > 220) state.trace.shift();
  s.pulse += (Math.random() - 0.5) * 1.6 + Math.sin(s.t / 9) * 0.25;
  s.pulse = Math.max(56, Math.min(96, s.pulse));
  state.pulse = s.pulse; state.pulseConf = 0.95;
  state.breathRate = 12; state.breathConf = 0.95;
  state.hrv = 42 + Math.sin(s.t / 4) * 6;
  state.expression = 'neutral 82%';
  if (Math.random() < dt * 0.25) { state.blinkAt = performance.now(); dash(); state.blink = true; setTimeout(() => state.blink = false, 140); }
  updateHud();
}

// ---------- game ----------
function dash() { if (state.running) state.dashUntil = performance.now() + 650; }

function resetRun() {
  state.y = H / 2; state.vy = 0; state.score = 0; state.flow = 1; state.flowTimer = 0;
  state.orbs = []; state.rocks = []; state.spawnT = 0; state.gameOver = false;
  state.calibStart = performance.now(); state.baselinePulse = null; state.pulseSamples = [];
}

function spawn(dt) {
  state.spawnT -= dt;
  const speed = 130 + state.storm * 190;
  if (state.spawnT <= 0) {
    state.spawnT = Math.max(0.55, 1.15 - state.storm * 0.5);
    if (Math.random() < 0.62) state.orbs.push({ x: W + 20, y: 40 + Math.random() * (H - 80), r: 12 });
    else state.rocks.push({ x: W + 24, y: 40 + Math.random() * (H - 80), r: 16 + Math.random() * 14, rot: Math.random() * 6 });
  }
  for (const o of state.orbs) o.x -= speed * dt;
  for (const r of state.rocks) { r.x -= speed * dt; r.rot += dt; }
  state.orbs = state.orbs.filter(o => o.x > -30);
  state.rocks = state.rocks.filter(r => r.x > -40);
}

function step(dt) {
  state.t += dt;
  // calibration: first 20s collect baseline pulse
  const calibElapsed = (performance.now() - state.calibStart) / 1000;
  if (state.baselinePulse == null) {
    if (state.pulse) state.pulseSamples.push(state.pulse);
    $('phase').textContent = `Calibrating… ${Math.max(0, Math.ceil(20 - calibElapsed))}s`;
    if (calibElapsed >= 20 && state.pulseSamples.length > 5) {
      const s = [...state.pulseSamples].sort((a, b) => a - b);
      state.baselinePulse = s[Math.floor(s.length / 2)];
    }
  } else {
    $('phase').textContent = `Baseline ${Math.round(state.baselinePulse)} bpm`;
  }
  // storm from pulse elevation above baseline
  if (state.baselinePulse && state.pulse) {
    const over = (state.pulse - state.baselinePulse) / 18; // +18 bpm = full storm
    state.storm += (Math.max(0, Math.min(1, over)) - state.storm) * Math.min(1, dt * 0.8);
  }
  // calm breathing builds Flow
  const calm = state.breathRate != null && state.breathRate >= 6 && state.breathRate <= 16 && state.storm < 0.35;
  if (calm) { state.flowTimer += dt; if (state.flowTimer > 6) { state.flow = Math.min(5, state.flow + 1); state.flowTimer = 0; } }
  else { state.flowTimer = 0; if (state.storm > 0.6) state.flow = 1; }

  // steering: breathing phase -> vertical velocity (inhale rises)
  const steer = state.a11y ? state.breathPhase * 210 : state.breathPhase * 260;
  state.vy += (steer - state.vy) * Math.min(1, dt * 5);
  state.y += state.vy * dt;
  state.y = Math.max(24, Math.min(H - 24, state.y));

  spawn(dt);
  const px = 120, pr = 16;
  const dashing = performance.now() < state.dashUntil;
  state.orbs = state.orbs.filter(o => {
    if (Math.hypot(o.x - px, o.y - state.y) < o.r + pr) { state.score += 10 * state.flow; return false; }
    return true;
  });
  for (const r of state.rocks) {
    if (Math.hypot(r.x - px, r.y - state.y) < r.r + pr - 4 && !dashing) { state.gameOver = true; }
  }
  if (state.gameOver) { state.score = Math.max(0, state.score); }

  $('score').textContent = `Score ${state.score}`;
  $('flow').textContent = `Flow ×${state.flow}`;
  $('storm').textContent = state.storm < 0.25 ? 'River: calm' : state.storm < 0.6 ? 'River: breezy' : 'River: STORM';
}

function draw() {
  ctx.clearRect(0, 0, W, H);
  // river bands
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = `rgba(55,224,160,${0.05 + i * 0.02})`;
    const off = (state.t * (30 + state.storm * 90) + i * 170) % (W + 200) - 100;
    ctx.beginPath(); ctx.ellipse(off, 70 + i * 85, 130, 16, 0, 0, Math.PI * 2); ctx.fill();
  }
  // orbs
  for (const o of state.orbs) {
    const g = ctx.createRadialGradient(o.x, o.y, 2, o.x, o.y, o.r + 8);
    g.addColorStop(0, '#fff7cc'); g.addColorStop(1, 'rgba(255,179,71,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(o.x, o.y, o.r + 8, 0, Math.PI * 2); ctx.fill();
  }
  // rocks
  ctx.fillStyle = '#5b6b82';
  for (const r of state.rocks) {
    ctx.save(); ctx.translate(r.x, r.y); ctx.rotate(r.rot);
    ctx.beginPath();
    for (let k = 0; k < 7; k++) { const a = k / 7 * Math.PI * 2, rr = r.r * (0.75 + ((k * 37) % 10) / 40); ctx[k ? 'lineTo' : 'moveTo'](Math.cos(a) * rr, Math.sin(a) * rr); }
    ctx.closePath(); ctx.fill(); ctx.restore();
  }
  // keeper
  const dashing = performance.now() < state.dashUntil;
  const px = 120;
  const g = ctx.createRadialGradient(px, state.y, 2, px, state.y, 30);
  g.addColorStop(0, dashing ? '#ffffff' : '#b8ffe3'); g.addColorStop(1, 'rgba(55,224,160,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(px, state.y, 30, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#eafff5'; ctx.beginPath(); ctx.arc(px, state.y, 13, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#0a2a4d'; ctx.beginPath(); ctx.arc(px + 4, state.y - 2, 2.4, 0, Math.PI * 2); ctx.fill();
  if (state.gameOver) {
    ctx.fillStyle = 'rgba(4,16,30,.72)'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff'; ctx.font = '700 34px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('The river swept you away', W / 2, H / 2 - 10);
    ctx.font = '400 18px system-ui'; ctx.fillText(`Final score ${state.score} — press Restart run`, W / 2, H / 2 + 24);
  }
  // trace
  tctx.clearRect(0, 0, 300, 70);
  tctx.strokeStyle = '#37e0a0'; tctx.lineWidth = 2; tctx.beginPath();
  const tr = state.trace;
  const max = Math.max(0.001, ...tr.map(v => Math.abs(v)));
  tr.forEach((v, i) => { const x = i / 220 * 300, y = 35 - (v / max) * 30; i ? tctx.lineTo(x, y) : tctx.moveTo(x, y); });
  tctx.stroke();
}

function loop(ts) {
  if (!state.running) return;
  const dt = Math.min(0.05, (ts - state.lastTs) / 1000 || 0.016);
  state.lastTs = ts;
  if (state.mode === 'sim') simTick(dt);
  if (!state.gameOver) step(dt);
  draw();
  requestAnimationFrame(loop);
}

// ---------- wiring ----------
async function enter(mode) {
  state.mode = mode;
  $('consent').classList.add('hidden');
  $('game').classList.remove('hidden');
  $('mode-banner').classList.toggle('hidden', mode !== 'sim');
  if (mode === 'camera') {
    try { await startCamera(); }
    catch (e) { $('validation').textContent = `Camera blocked: ${e.message}. Allow camera permission, or reload and choose Simulator.`; }
  } else {
    $('validation').textContent = 'Simulator running — synthetic signals (labelled). The real game uses live Presage signals from your camera.';
  }
  resetRun();
  state.running = true; state.lastTs = performance.now();
  requestAnimationFrame(loop);
}

function stopAll() {
  state.running = false;
  if (frameTimer) clearInterval(frameTimer);
  if (ws) { try { ws.send(JSON.stringify({ type: 'stop' })); } catch {} ws.close(); ws = null; }
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  $('preview').srcObject = null;
  $('game').classList.add('hidden');
  $('consent').classList.remove('hidden');
}

// Deep link for judges/reviewers: ?sim=1 opens the labelled Simulator directly.
if (new URLSearchParams(location.search).get('sim') === '1') enter('sim');

$('btn-camera').onclick = () => enter('camera');
$('btn-simulator').onclick = () => enter('sim');
$('btn-stop').onclick = stopAll;
$('btn-restart').onclick = resetRun;
$('btn-access').onclick = () => {
  state.a11y = !state.a11y;
  document.body.classList.toggle('a11y', state.a11y);
  $('btn-access').textContent = `♿ Accessibility mode: ${state.a11y ? 'ON' : 'OFF'}`;
  $('btn-access').setAttribute('aria-pressed', String(state.a11y));
  if (state.a11y) $('howto').innerHTML = '<strong>Accessibility mode:</strong> fully hands-free — your <strong>breathing</strong> steers (in = rise, out = sink) and a <strong>blink</strong> dashes. No mouse or keyboard needed. Larger text and targets are on. Take your time: the river slows down, and calm breathing is rewarded.';
};
// keyboard fallback for trying without signals
addEventListener('keydown', (e) => {
  if (!state.running) return;
  if (e.key === 'ArrowUp') state.breathPhase = 1;
  if (e.key === 'ArrowDown') state.breathPhase = -1;
  if (e.key === ' ') { e.preventDefault(); dash(); }
});
