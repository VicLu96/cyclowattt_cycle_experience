// Built-in routes for the prototype. Each route is one-dimensional (plan §5.1): elevation and grade every 5 m.
// They are generated from formulas, so every rider's tab builds an identical route without downloading anything.
// Real GPX routes come later; they will produce the same structure.
const STEP = 5; // metres between samples
const BASE = 120; // start elevation, m
const TAU = 2 * Math.PI;

const DEFS = [
  {
    id: 'quick',
    name: 'Quick test',
    length: 2000,
    about: 'Two gently rolling kilometres. Good for a first try.',
    ele: (x) => 6 * Math.sin((TAU * x) / 1000) + 0.8 * Math.sin((TAU * x) / 370 + 1),
  },
  {
    id: 'rolling',
    name: 'Rolling hills',
    length: 12000,
    about: 'Short climbs and descents all the way. A group stays together on the flatter parts.',
    ele: (x) => 20 * Math.sin((TAU * x) / 3000) + 6 * Math.sin((TAU * x) / 1300 + 0.7) + 1.5 * Math.sin((TAU * x) / 500 + 2),
  },
  {
    id: 'climb',
    name: 'The climb',
    length: 6000,
    about: '1 km flat, 4 km climbing at about 6 %, then 1 km flat on top.',
    ele: (x) => (x < 1000 ? 0 : x < 5000 ? (x - 1000) * 0.06 + 4 * Math.sin((TAU * (x - 1000)) / 800) : 240),
  },
  {
    id: 'flat',
    name: 'Flat and fast',
    length: 20000,
    about: 'Almost flat for 20 km. Drafting behind other riders makes the biggest difference here.',
    ele: (x) => 2.5 * Math.sin((TAU * x) / 2500) + Math.sin((TAU * x) / 700),
  },
];

function build(def) {
  const n = Math.round(def.length / STEP) + 1;
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) raw[i] = BASE + def.ele(i * STEP);
  // Smooth over ~60 m, as the plan does for real routes, so the grade doesn't jump.
  const W = 6;
  const ele = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(0, i - W); j <= Math.min(n - 1, i + W); j++) {
      sum += raw[j];
      cnt++;
    }
    ele[i] = sum / cnt;
  }
  const grade = new Float64Array(n);
  let gain = 0;
  for (let i = 0; i < n - 1; i++) {
    const dh = ele[i + 1] - ele[i];
    grade[i] = Math.max(-0.25, Math.min(0.25, dh / STEP));
    if (dh > 0) gain += dh;
  }
  grade[n - 1] = grade[n - 2];
  const idx = (d) => Math.max(0, Math.min(n - 1, d / STEP));
  return {
    id: def.id,
    name: def.name,
    about: def.about,
    length: def.length,
    step: STEP,
    ele,
    grade,
    gain: Math.round(gain),
    minEle: Math.min(...ele),
    maxEle: Math.max(...ele),
    gradeAt: (d) => grade[Math.floor(idx(d))],
    eleAt(d) {
      const f = idx(d);
      const i = Math.floor(f);
      return i >= n - 1 ? ele[n - 1] : ele[i] + (f - i) * (ele[i + 1] - ele[i]);
    },
  };
}

const cache = new Map();
export const ROUTES = DEFS.map((d) => ({ id: d.id, name: d.name, length: d.length, about: d.about }));
export const DEFAULT_ROUTE = 'quick';
/** A loop ridden several times: the length is laps × the loop, and the profile repeats. */
export function withLaps(route, laps) {
  if (!laps || laps <= 1) return route;
  const L = route.length;
  const wrap = (d) => ((d % L) + L) % L;
  return {
    ...route,
    length: L * laps,
    laps,
    lapLength: L,
    gain: route.gain * laps,
    name: `${route.name}, ${laps} laps`,
    eleAt: (d) => route.eleAt(wrap(d)),
    gradeAt: (d) => route.gradeAt(wrap(d)),
  };
}

// Routes from circuit packs (lib/circuits.js) are registered here once loaded, so the physics can use them.
const registered = new Map();
export const registerRoute = (route) => registered.set(route.id, route);
export function getRoute(id) {
  if (registered.has(id)) return registered.get(id);
  const def = DEFS.find((d) => d.id === id) ?? DEFS[0];
  if (!cache.has(def.id)) cache.set(def.id, build(def));
  return cache.get(def.id);
}
export const routeSummary = (r) => `${(r.length / 1000).toFixed(r.length < 10000 ? 1 : 0)} km · ${r.gain} m climbing`;
