// Spike 3: does a hidden host tab keep relaying at 10 Hz?
// Host sends snapshots three ways at once, tagged by mode:
//   timer  – setInterval(100 ms) on the main thread
//   msg    – on each incoming rider state, if the last msg-snapshot is >= 100 ms old
//   worker – on each tick from a dedicated Worker's setInterval(100 ms)
// The rider (visible) sends a state every 100 ms and measures arrival rates per mode.
import { createPeer, makeOffer, acceptOffer, acceptAnswer } from './lib/rtc.js';

const role = new URLSearchParams(location.search).get('role');
document.getElementById('title').textContent = `Hidden-host spike · ${role}`;
const peer = createPeer([], false); // same machine: host candidates are enough
const now = () => performance.now();

const hh = (window.hh = {
  offer: () => makeOffer(peer, 2000),
  answer: (sdp) => acceptOffer(peer, sdp, 2000),
  accept: (sdp) => acceptAnswer(peer, sdp),
  connected: () => peer.ctrl.readyState === 'open' && peer.state.readyState === 'open',
});

const summarize = (gaps, sec) => {
  if (!gaps.length) return { hz: 0, medianMs: null, p95Ms: null, maxGapMs: null };
  const s = [...gaps].sort((a, b) => a - b);
  return {
    hz: +(gaps.length / sec).toFixed(2),
    medianMs: Math.round(s[Math.floor(s.length / 2)]),
    p95Ms: Math.round(s[Math.floor(s.length * 0.95)]),
    maxGapMs: Math.round(s[s.length - 1]),
  };
};

if (role === 'host') {
  let windowStart = now();
  let seq = 0;
  let lastMsgSnap = 0;
  const c = { timer: 0, worker: 0, statesIn: 0, vis: [] };
  const send = (m) => {
    if (peer.state.readyState === 'open') peer.state.send(JSON.stringify({ m, s: seq++, t: now() }));
  };
  setInterval(() => {
    c.timer++;
    send('timer');
  }, 100);
  const worker = new Worker(new URL('./hidden-host-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = () => {
    c.worker++;
    send('worker');
  };
  // 75 ms, not 100: rider states arrive every ~100 ms with jitter, and a 100 ms threshold skips every other one.
  peer.state.onmessage = () => {
    c.statesIn++;
    if (now() - lastMsgSnap >= 75) {
      lastMsgSnap = now();
      send('msg');
    }
  };
  document.addEventListener('visibilitychange', () => c.vis.push([Math.round(now() - windowStart), document.visibilityState]));
  hh.reset = () => {
    Object.assign(c, { timer: 0, worker: 0, statesIn: 0, vis: [] });
    windowStart = now();
  };
  hh.stats = () => {
    const sec = (now() - windowStart) / 1000;
    return {
      role,
      visibility: document.visibilityState,
      seconds: +sec.toFixed(1),
      timerHz: +(c.timer / sec).toFixed(2),
      workerHz: +(c.worker / sec).toFixed(2),
      statesInHz: +(c.statesIn / sec).toFixed(2),
      visibilityChanges: c.vis,
    };
  };
}

if (role === 'rider') {
  let windowStart = now();
  let seq = 0;
  const gaps = { timer: [], msg: [], worker: [] };
  const last = {};
  // The rider's own 10 Hz loop runs on a Worker clock, so it keeps sending even if its window is hidden.
  const riderClock = new Worker(new URL('./hidden-host-worker.js', import.meta.url), { type: 'module' });
  riderClock.onmessage = () => {
    if (peer.state.readyState === 'open') peer.state.send(JSON.stringify({ r: seq++ }));
  };
  peer.state.onmessage = (e) => {
    const { m } = JSON.parse(e.data);
    const t = now();
    if (last[m] != null) gaps[m].push(t - last[m]);
    last[m] = t;
  };
  hh.reset = () => {
    for (const k of Object.keys(gaps)) gaps[k] = [];
    for (const k of Object.keys(last)) delete last[k];
    windowStart = now();
  };
  hh.stats = () => {
    const sec = (now() - windowStart) / 1000;
    const out = { role, visibility: document.visibilityState, seconds: +sec.toFixed(1) };
    for (const [m, g] of Object.entries(gaps)) out[m] = summarize(g, sec);
    return out;
  };
}

setInterval(() => {
  document.getElementById('out').textContent = JSON.stringify(hh.stats?.(), null, 2);
}, 1000);
