// The ride (plan §5.2, 5.3, 5.8). Each tab simulates its own rider from its own power source; the host relays
// everyone's positions. This module has:
//   - the power-source card (lobby and ride): Bluetooth smart trainer or power meter, or simulated power
//   - Ride: the physics loop on a Worker clock (keeps running in a hidden window), the ride screen and the results
// Graphics are deliberately plain for now: numbers, a route profile and a rider table.
import { getRoute, withLaps } from './lib/routes.js';
import { circuitInfo } from './lib/circuits.js';
import { speedStep, draftFactor, BIKE_KG } from './lib/physics.js';
import { SimPower, connectBluetooth, bluetoothSupport } from './lib/power.js';

const $ = (id) => document.getElementById(id);
const td = (text, cls) => {
  const c = document.createElement('td');
  c.textContent = text;
  if (cls) c.className = cls;
  return c;
};
export const COUNTDOWN_MS = 5000;
const BIKE_LEN = 1.8; // m, for the gap to the wheel ahead

const pad2 = (n) => String(n).padStart(2, '0');
export function fmtTime(ms) {
  if (ms == null) return '–';
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad2(Math.floor(s / 60) % 60)}:${pad2(s % 60)}` : `${Math.floor(s / 60)}:${pad2(s % 60)}`;
}
const fmtKm = (m) => (m / 1000).toFixed(2);

export function deviceLabel(dev) {
  if (!dev) return 'no power source yet';
  const base =
    dev.kind === 'sim' ? 'simulated power' : dev.kind === 'trainer' ? `smart trainer (${dev.label})` : dev.kind === 'powermeter' ? `power meter (${dev.label})` : dev.label || 'device';
  if (dev.status === 'reconnecting') return `${base}, reconnecting…`;
  if (dev.status === 'lost') return `${base}, connection lost`;
  return base;
}
/** A rider's device description comes from another browser: keep only known values. */
export function sanitizeDevice(d) {
  if (!d || typeof d !== 'object') return null;
  return {
    kind: ['sim', 'trainer', 'powermeter'].includes(d.kind) ? d.kind : 'other',
    label: typeof d.label === 'string' ? d.label.slice(0, 40) : '',
    status: ['connected', 'reconnecting', 'lost'].includes(d.status) ? d.status : 'connected',
  };
}
export const isReady = (dev) => !!dev && dev.status !== 'lost';

/** Finished riders first (by time), then everyone else by distance. */
export function rankEntries(list) {
  return [...list].sort((a, b) => {
    if (a.fin != null && b.fin != null) return a.fin - b.fin;
    if (a.fin != null) return -1;
    if (b.fin != null) return 1;
    return b.d - a.d;
  });
}
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;

// ---- power-source card ----------------------------------------------------------------------------
export function setupPowerCard({ onChange }) {
  let source = null;
  let choosing = false;
  let lastDesc = 'null';
  const msg = (text, cls = 'hint') => {
    $('pwMsg').textContent = text;
    $('pwMsg').className = cls;
  };

  $('pwWeight').value = localStorage.getItem('cw.weight') ?? '75';
  $('pwWeight').addEventListener('change', () => {
    const w = Math.max(30, Math.min(200, Math.round(Number($('pwWeight').value) || 75)));
    $('pwWeight').value = w;
    localStorage.setItem('cw.weight', String(w));
  });

  bluetoothSupport().then((s) => {
    if (s === 'ok') return;
    $('pwBle').disabled = true;
    $('pwBleNote').className = 'hint bad';
    $('pwBleNote').textContent =
      s === 'missing'
        ? "This browser can't use Bluetooth devices. Use Chrome or Edge on a computer or an Android phone, or use simulated power for now."
        : 'Bluetooth is switched off, or this computer has none. Switch it on and reload the page, or use simulated power for now.';
  });

  const describe = () => (source ? { kind: source.kind, label: source.label, status: source.status } : null);

  function render() {
    const ok = !!source && source.status === 'connected';
    $('powerCard').classList.toggle('ready', ok);
    $('pwChoose').hidden = !!source && !choosing && source.status !== 'lost';
    $('pwStatus').hidden = !source;
    if (source) {
      const { power, cadence } = source.read();
      $('pwName').textContent = source.kind === 'sim' ? 'Simulated power' : source.label;
      $('pwWatts').textContent = power;
      $('pwCad').textContent = cadence ?? '–';
      $('pwSimCtl').hidden = source.kind !== 'sim';
      if (source.kind === 'sim' && document.activeElement !== $('pwSlider')) $('pwSlider').value = source.power;
      let state;
      let cls = 'hint good';
      if (source.status === 'reconnecting') [state, cls] = ['The device dropped out. Reconnecting… keep pedalling.', 'hint bad'];
      else if (source.status === 'lost') [state, cls] = ['The device is gone. Pedal to wake it up, then connect it again above.', 'hint bad'];
      else if (source.kind === 'sim') state = '✓ Ready. Set your watts with the slider, the buttons, or the ↑ / ↓ keys (Shift for bigger steps).';
      else if (source.kind === 'trainer')
        state = source.controllable
          ? '✓ Ready. Smart trainer: your watts and cadence come from the trainer, and its resistance follows the road (half the real grade).'
          : '✓ Ready. Smart trainer: your watts and cadence come from the trainer.';
      else state = '✓ Ready. Power meter: your watts come from the device; the trainer resistance stays as you set it.';
      $('pwState').textContent = state;
      $('pwState').className = cls;
      $('pwNote').textContent = source.note || '';
      $('pwNote').hidden = !source.note;
    }
    const desc = JSON.stringify(describe());
    if (desc !== lastDesc) {
      lastDesc = desc;
      onChange(describe());
    }
  }
  setInterval(render, 1000); // keeps the live watts honest when a device goes quiet

  function use(src) {
    if (source && source !== src) {
      source.listeners.clear();
      source.disconnect();
    }
    source = src;
    choosing = false;
    src.listeners.add(render);
    msg('');
    render();
  }

  $('pwSim').onclick = () => use(new SimPower(Number(localStorage.getItem('cw.simWatts')) || 150));
  $('pwBle').onclick = async () => {
    msg('Pick your device in the window the browser opened. Not listed? Pedal to wake it up, and close other apps that use it.');
    try {
      use(await connectBluetooth());
    } catch (e) {
      if (e.name === 'NotFoundError') msg('No device picked. Pedal to wake it up, then try again.', 'hint bad');
      else msg(`Could not connect: ${e.message}. Pedal to wake the device, close other apps that use it (Zwift, Wahoo…), then try again.`, 'hint bad');
    }
  };
  $('pwChange').onclick = () => {
    choosing = !choosing;
    render();
  };
  const setSim = (w) => {
    if (source?.kind !== 'sim') return;
    source.set(w);
    localStorage.setItem('cw.simWatts', String(source.power));
  };
  $('pwSlider').addEventListener('input', () => setSim(Number($('pwSlider').value)));
  for (const b of document.querySelectorAll('[data-dw]')) b.addEventListener('click', () => setSim(source.power + Number(b.dataset.dw)));
  document.addEventListener('keydown', (e) => {
    if (source?.kind !== 'sim' || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.id !== 'pwSlider') return;
    e.preventDefault();
    setSim(source.power + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 50 : 10));
  });

  return {
    get source() {
      return source;
    },
    describe,
    weightKg: () => Number($('pwWeight').value) || 75,
    place(slot, { compact = false } = {}) {
      slot.append($('powerCard'));
      $('powerCard').hidden = false;
      $('powerCard').classList.toggle('compact', compact);
    },
  };
}

// ---- the ride -------------------------------------------------------------------------------------
export class Ride {
  /**
   * routeId, meId: this rider; card: the power-source card; others(): the other riders right now,
   * [{ id, name, d, v, p, fin, gone }]; onState(state): called at 10 Hz with this rider's state; isHost.
   */
  constructor({ routeId, laps = 1, meId, card, others, onState, isHost = false }) {
    Object.assign(this, { meId, card, others, onState, isHost });
    this.route = withLaps(getRoute(routeId), laps); // laps: circuits ridden more than once
    this.d = 0;
    this.v = 0;
    this.k = 1;
    this.fin = null;
    this.startAt = null;
    this.power = 0;
    this.cadence = null;
    this.p3 = [];
    this.ticks = 0;
    this.lastT = null;
    this.ended = false;
    $('rideRoute').textContent = `${this.route.name}: ${(this.route.length / 1000).toFixed(1)} km, ${this.route.gain} m climbing. ${this.route.about}`;
    $('hDistOf').textContent = `of ${(this.route.length / 1000).toFixed(1)} km`;
    $('rideLive').hidden = false;
    $('results').hidden = true;
    $('rideView').hidden = false;
    window.scrollTo(0, 0);
    this.clock = new Worker(new URL('./lib/tick-worker.js', import.meta.url), { type: 'module' });
    this.clock.onmessage = () => this.#tick();
    this.clock.postMessage(50); // 20 Hz physics, 10 Hz state messages, 4 Hz screen
    this.#keepAwake();
    this.#start3d(routeId);
  }

  /** startAt: performance.now() time of the start (in the future during the countdown). d0: resume distance. */
  start(startAt, d0 = 0) {
    this.startAt = startAt;
    this.d = Math.min(d0, this.route.length - 1);
  }

  state() {
    return { d: Math.round(this.d * 10) / 10, v: Math.round(this.v * 100) / 100, p: this.power, c: this.cadence, fin: this.fin };
  }

  #tick() {
    if (this.ended) return;
    const now = performance.now();
    // Up to 10 s at once: if the page was blocked (e.g. while the 3D world was being built), the physics catches up
    // instead of losing the time, so nobody falls behind the others for it.
    const dt = this.lastT == null ? 0.05 : Math.min(10, (now - this.lastT) / 1000);
    this.lastT = now;
    const src = this.card.source;
    const { power, cadence } = src ? src.read() : { power: 0, cadence: null };
    this.power = power;
    this.cadence = cadence;
    this.p3.push([now, power]);
    while (this.p3[0][0] < now - 3000) this.p3.shift();
    const moving = this.startAt != null && now >= this.startAt && this.fin == null;
    if (moving) this.#move(now, Math.min(dt, (now - this.startAt) / 1000), power); // not the time before the start
    src?.setGrade?.(moving ? this.route.gradeAt(this.d) : 0);
    this.ticks++;
    if (this.ticks % 2 === 0) this.onState(this.state());
    if (this.ticks % 5 === 0) this.#render(now);
  }

  #move(now, dt, power) {
    // Drafting: the nearest rider ahead who is still riding (one lane for now).
    let gap = null;
    for (const o of this.others()) {
      if (o.fin != null || o.gone) continue;
      const ahead = o.d - this.d;
      if (ahead > 0.5 && (gap == null || ahead - BIKE_LEN < gap)) gap = Math.max(0.3, ahead - BIKE_LEN);
    }
    this.k += (draftFactor(gap) - this.k) * Math.min(1, dt / 0.8); // smoothed, so jitter doesn't flick it on and off
    const massKg = this.card.weightKg() + BIKE_KG;
    let rem = dt;
    while (rem > 1e-6) {
      const h = Math.min(0.05, rem);
      rem -= h;
      this.v = speedStep(this.v, { power, grade: this.route.gradeAt(this.d), massKg, kDraft: this.k, altM: this.route.eleAt(this.d) }, h);
      this.d += this.v * h;
      if (this.d >= this.route.length) {
        const over = this.d - this.route.length; // interpolate the moment of crossing the line
        this.fin = Math.round(now - this.startAt - rem * 1000 - (this.v > 0 ? (over / this.v) * 1000 : 0));
        this.d = this.route.length;
        this.v = 0;
        break;
      }
    }
  }

  #entries() {
    return [{ id: this.meId, name: 'You', me: true, d: this.d, v: this.v, p: this.power, fin: this.fin }, ...this.others()];
  }

  #render(now) {
    const counting = this.startAt != null && now < this.startAt;
    $('countdown').hidden = !counting;
    if (counting) $('cdNum').textContent = Math.ceil((this.startAt - now) / 1000);
    const avg = Math.round(this.p3.reduce((a, x) => a + x[1], 0) / this.p3.length);
    $('hPower').textContent = avg;
    $('hSpeed').textContent = (this.v * 3.6).toFixed(1);
    $('hDist').textContent = fmtKm(this.d);
    if (this.route.laps) $('hDistOf').textContent = `of ${(this.route.length / 1000).toFixed(1)} km · lap ${Math.min(this.route.laps, Math.floor(this.d / this.route.lapLength) + 1)} of ${this.route.laps}`;
    $('hTime').textContent = fmtTime(this.fin ?? (this.startAt == null ? 0 : now - this.startAt));
    const g = this.route.gradeAt(this.d) * 100;
    $('hGrade').textContent = `${g > 0.05 ? '+' : ''}${g.toFixed(1)}`;
    $('hCad').textContent = this.cadence ?? '–';
    $('hDraft').textContent = this.k < 0.97 ? `${Math.round((1 - this.k) * 100)} %` : '–';

    const ranked = rankEntries(this.#entries());
    const myPos = ranked.findIndex((e) => e.me) + 1;
    $('hPos').textContent = `${myPos} / ${ranked.length}`;
    this.#board(ranked);
    this.#profile(ranked);

    // One clear message about what to do now.
    const src = this.card.source;
    let text = '';
    let cls = 'callout';
    if (!src) [text, cls] = ["No power source connected, so you can't move. Connect one in the box below.", 'callout error'];
    else if (src.status !== 'connected') [text, cls] = ['Your device dropped out. Reconnecting… (see the box below)', 'callout error'];
    else if (counting) text = 'Get ready: the rideout starts when the countdown reaches zero.';
    else if (this.fin != null) {
      const allDone = ranked.every((e) => e.fin != null || e.gone || e.bot);
      text = `You finished in ${fmtTime(this.fin)}, ${ordinal(myPos)} of ${ranked.length}. `;
      text += this.isHost
        ? allDone
          ? 'Everyone has finished: press "End rideout" at the top to show the results to everyone.'
          : 'Waiting for the others to finish. Press "End rideout" at the top when you want to stop.'
        : 'Keep this tab open: the results appear when the host ends the rideout.';
      cls = 'callout good';
    } else if (this.power === 0 && this.v < 0.5) text = 'Pedal to start moving.';
    $('rideMsg').textContent = text;
    $('rideMsg').className = cls;
    $('rideMsg').hidden = !text;
  }

  #board(ranked) {
    const me = ranked.find((e) => e.me);
    const rows = ranked.map((e, i) => {
      const tr = document.createElement('tr');
      if (e.me) tr.className = 'me';
      let gap = '';
      if (!e.me) {
        if (e.fin != null && me.fin != null) gap = `${e.fin >= me.fin ? '+' : '−'}${fmtTime(Math.abs(e.fin - me.fin))}`;
        else {
          const dd = Math.round(e.d - me.d);
          gap = dd === 0 ? 'level' : dd > 0 ? `${dd} m ahead` : `${-dd} m behind`;
        }
      }
      const status = e.fin != null ? `✓ ${fmtTime(e.fin)}` : e.gone ? 'left' : '';
      tr.append(td(i + 1), td(e.name), td(`${fmtKm(e.d)} km`), td(gap, 'hint'), td(`${e.p ?? 0} W`), td(`${((e.v ?? 0) * 3.6).toFixed(1)} km/h`), td(status));
      return tr;
    });
    $('board').replaceChildren(...rows);
  }

  #profile(ranked) {
    const c = $('profile');
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const r = this.route;
    const pad = 10;
    const lo = r.minEle - 2;
    const hi = Math.max(r.maxEle, lo + 40); // flat routes stay flat on screen
    const X = (d) => pad + (d / r.length) * (w - 2 * pad);
    const Y = (e) => h - 6 - ((e - lo) / (hi - lo)) * (h - 34);
    g.beginPath();
    g.moveTo(X(0), h);
    for (let px = 0; px <= w - 2 * pad; px += 2) {
      const d = (px / (w - 2 * pad)) * r.length;
      g.lineTo(X(d), Y(r.eleAt(d)));
    }
    g.lineTo(X(r.length), Y(r.eleAt(r.length)));
    g.lineTo(X(r.length), h);
    g.closePath();
    g.fillStyle = 'rgba(128,128,128,0.22)';
    g.fill();
    g.strokeStyle = 'rgba(128,128,128,0.9)';
    g.setLineDash([4, 3]);
    g.beginPath();
    g.moveTo(X(r.length) - 1, 4);
    g.lineTo(X(r.length) - 1, h);
    g.stroke();
    g.setLineDash([]);
    const accent = this.isHost ? '#2f6fd6' : '#1d8049';
    for (const e of [...ranked].reverse()) {
      const x = X(e.d);
      const y = Y(r.eleAt(e.d)) - 6;
      g.beginPath();
      g.arc(x, y, e.me ? 6 : 4.5, 0, 2 * Math.PI);
      g.fillStyle = e.me ? accent : e.gone ? 'rgba(128,128,128,0.5)' : e.bot ? '#b0b6c0' : '#e08a00';
      g.fill();
      if (e.me) {
        g.fillStyle = accent;
        g.font = '600 12px system-ui, sans-serif';
        g.textAlign = x > w - 40 ? 'right' : 'center';
        g.fillText('You', x, y - 10);
      }
    }
  }

  /**
   * The 3D view (milestone M6), for circuits only. It loads in the background while the plain view already works,
   * and is skipped without WebGL2 or when the rider switched it off. Physics never waits for it.
   */
  #start3d(routeId) {
    const c = circuitInfo(routeId);
    const box = $('ride3d');
    const toggle = $('ride3dToggle');
    const cam = $('ride3dCam');
    box.hidden = true;
    toggle.hidden = !c;
    cam.hidden = true;
    if (!c) return;
    const off = () => localStorage.getItem('cw.ride3d') === 'off';
    const say = (t) => ($('ride3dStatus').textContent = t);
    const start = async () => {
      box.hidden = false;
      say('Loading the 3D world…');
      try {
        const m = await import('./world/rideworld.js');
        if (!m.webgl2Available()) throw new Error('this browser has no WebGL2');
        this.world3d = await m.startRideWorld({ box, packBase: c.pack, ride: this, status: say });
        if (this.ended) this.world3d.stop();
        say('');
        cam.hidden = false;
      } catch (e) {
        say(`The 3D view could not start (${e.message}). The ride goes on in the plain view.`);
        setTimeout(() => (box.hidden = true), 6000);
      }
    };
    toggle.textContent = off() ? 'Show 3D view' : 'Hide 3D view';
    toggle.onclick = () => {
      if (this.world3d) {
        this.world3d.stop();
        this.world3d = null;
        box.hidden = true;
        cam.hidden = true;
        localStorage.setItem('cw.ride3d', 'off');
        toggle.textContent = 'Show 3D view';
      } else {
        localStorage.removeItem('cw.ride3d');
        toggle.textContent = 'Hide 3D view';
        start();
      }
    };
    cam.onclick = () => this.world3d?.nextCamera();
    if (!off()) start();
  }

  /** The host ended the rideout: stop and show the results. */
  end(results) {
    this.world3d?.stop();
    this.world3d = null;
    $('ride3d').hidden = true;
    this.ended = true;
    this.clock.postMessage(0);
    this.clock.terminate();
    this.lock?.release?.().catch(() => {});
    $('countdown').hidden = true;
    $('rideLive').hidden = true;
    $('results').hidden = false;
    const rows = results.map((e, i) => {
      const tr = document.createElement('tr');
      if (e.id === this.meId) tr.className = 'me';
      const how = e.fin != null ? fmtTime(e.fin) : `did not finish (${fmtKm(e.d)} km)`;
      tr.append(td(i + 1), td(`${e.name}${e.id === this.meId ? ' (you)' : ''}`), td(how));
      return tr;
    });
    $('resultRows').replaceChildren(...rows);
  }

  async #keepAwake() {
    try {
      this.lock = await navigator.wakeLock?.request('screen');
    } catch {
      /* not allowed or not supported: fine */
    }
    if (!this.onVisible) {
      this.onVisible = () => document.visibilityState === 'visible' && !this.ended && this.#keepAwake();
      document.addEventListener('visibilitychange', this.onVisible);
    }
  }
}
