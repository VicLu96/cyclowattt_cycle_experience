// Bot riders for a rideout. The host simulates them and sends them to everyone in its snapshots, so all riders see
// the same bots, can draft behind them, and find them in the rider table and the results.
//
//  - Riding bots ride at their own strength (150–270 W, slowly varying, a little more on climbs) with the same
//    physics and drafting as everyone.
//  - Competitive bots ("rivals") each pick a human rider and play a game with them:
//      wait     ride a little slower than their rider at first, so the ride settles
//      attack   come up from behind, ~4–5 km/h faster, and overtake
//      hold     stay 15–35 m in front, answering every change of speed. While their rider pushes harder than
//               usual (power above their own longer average), the rival tires: the gap closes slowly and, if the
//               rider keeps at it, the rider gets past. Ease off and the rival recovers and pulls the gap open again
//      drop     once passed, fall back about 50 m
//      recover  ride just under their rider's speed for a while, then attack again
//    Their speed changes are limited (+0.4 / −0.6 m/s²), so they move like riders, not like rubber bands.
import { speedStep, draftFactor, powerFor, BIKE_KG } from './physics.js';

const NAMES = ['Reto', 'Nadia', 'Luca', 'Sina', 'Marco', 'Lea', 'Jonas', 'Mia', 'Fabio', 'Noemi', 'Urs', 'Lara', 'Beat', 'Anja'];
const MASS = 75 + BIKE_KG;
const BIKE_LEN = 1.8;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export function createBots({ riding = 0, rivals = 0, route }) {
  const bots = [];
  const base = () => ({ d: Math.random() * 4, v: 0, p: 0, fin: null, phase: Math.random() * 6.3 });
  for (let i = 0; i < riding; i++) bots.push({ id: `bot-r${i}`, name: `${NAMES[i % NAMES.length]} (bot)`, kind: 'riding', base: 150 + Math.random() * 120, ...base() });
  for (let i = 0; i < rivals; i++)
    bots.push({
      id: `bot-c${i}`,
      name: `${NAMES[(riding + i) % NAMES.length]} (rival)`,
      kind: 'rival',
      slot: i,
      base: 200 + Math.random() * 60, // how it rides when there's no rider to play with
      state: 'wait',
      timer: 20 + i * 25 + Math.random() * 15, // several rivals come one after the other
      energy: 1,
      holdGap: 15 + Math.random() * 20,
      rival: null, // the id of its rider
      pFast: 0, // its rider's power over the last ~5 s …
      pSlow: null, // … and over the last ~90 s (their usual effort)
      ...base(),
    });

  // Nearest rider ahead (humans and bots) for drafting, as the gap between wheels.
  function gapAhead(d, selfId, everyone) {
    let best = null;
    for (const o of everyone) {
      if (o.id === selfId || o.fin != null) continue;
      const dd = o.d - d;
      if (dd > 0.5 && (best == null || dd < best)) best = dd;
    }
    return best == null ? null : Math.max(0.3, best - BIKE_LEN);
  }

  function ride(b, power, kDraft, dt) {
    let rem = dt;
    while (rem > 1e-6) {
      const h = Math.min(0.05, rem);
      rem -= h;
      b.v = speedStep(b.v, { power, grade: route.gradeAt(b.d), massKg: MASS, kDraft, altM: route.eleAt(b.d) }, h);
      b.d += b.v * h;
    }
    b.p = Math.round(power);
  }

  function playRival(b, R, kDraft, dt) {
    const gap = b.d - R.d; // > 0: the bot is ahead
    const rv = R.v;
    // How much harder than usual its rider is pushing right now.
    const pR = R.p ?? 0;
    if (b.pSlow == null) b.pFast = b.pSlow = pR;
    b.pFast += (pR - b.pFast) * Math.min(1, dt / 5);
    const x = b.pSlow > 40 ? b.pFast / b.pSlow - 1 : 0;
    const pushing = x > 0.06;
    if (!(pushing && b.state === 'hold')) b.pSlow += (b.pFast - b.pSlow) * Math.min(1, dt / 90); // a chase doesn't become "usual"

    let target;
    if (b.state === 'wait') {
      target = rv - 0.5;
      b.timer -= dt;
      if (b.timer <= 0) b.state = 'attack';
    } else if (b.state === 'attack') {
      target = rv + (gap < -30 ? 1.4 : 1.0);
      if (gap > 8) b.state = 'hold';
    } else if (b.state === 'hold') {
      b.energy = clamp(b.energy + dt * (pushing ? -Math.min(0.08, (x - 0.04) / 6) : x < 0.03 ? 1 / 150 : 0), 0, 1);
      const e = b.energy;
      target = rv + clamp(0.08 * (b.holdGap - gap), -1, 1.2) * e - (1 - e) * 0.6;
      if (gap < -3) b.state = 'drop';
    } else if (b.state === 'drop') {
      target = rv - 1.0;
      if (gap < -50) {
        b.state = 'recover';
        b.timer = 20 + Math.random() * 25;
      }
    } else {
      // recover
      target = rv - 0.2;
      b.energy = clamp(b.energy + dt / 40, 0, 1);
      b.timer -= dt;
      if (b.timer <= 0 && b.energy > 0.9) {
        b.state = 'attack';
        b.holdGap = 15 + Math.random() * 20;
      }
    }
    b.v = Math.max(0, b.v + clamp(Math.max(0, target) - b.v, -0.6 * dt, 0.4 * dt));
    b.d += b.v * dt;
    const p = powerFor(b.v, { grade: route.gradeAt(b.d), massKg: MASS, kDraft, altM: route.eleAt(b.d) });
    b.p = Math.round(b.p + (p - b.p) * Math.min(1, dt / 2)); // smoothed like a power meter's 3 s average
  }

  /**
   * Advance the bots by dt seconds. humans: [{ id, d, v, p, fin }] (the host and the riders); elapsed: ms since the
   * start (for finish times).
   */
  function step(dt, humans, elapsed) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 10);
    if (dt > 0.5) {
      // A long gap (the host's page was blocked): catch up in short steps.
      const n = Math.ceil(dt / 0.5);
      for (let k = 0; k < n; k++) step(dt / n, humans, elapsed - ((n - 1 - k) * dt * 1000) / n);
      return;
    }
    const everyone = [...humans, ...bots];
    const t = elapsed / 1000;
    // Rivals play with riders who are riding (not those still waiting at the start line, nor those who finished).
    const live = humans.filter((h) => h.fin == null && (h.d > 10 || h.v > 2));
    for (const b of bots) {
      if (b.fin != null) continue;
      const kDraft = draftFactor(gapAhead(b.d, b.id, everyone));
      let R = null;
      if (b.kind === 'rival' && live.length) {
        R = live.find((h) => h.id === b.rival);
        if (!R) {
          R = live[b.slot % live.length];
          b.rival = R.id;
        }
      }
      if (R) playRival(b, R, kDraft, dt);
      else ride(b, b.base * (1 + 0.1 * Math.sin(t * 0.05 + b.phase)) * (route.gradeAt(b.d) > 0.04 ? 1.08 : 1), kDraft, dt);
      if (b.d >= route.length) {
        b.fin = Math.round(elapsed);
        b.d = route.length;
        b.v = 0;
      }
    }
  }

  return { bots, step };
}
