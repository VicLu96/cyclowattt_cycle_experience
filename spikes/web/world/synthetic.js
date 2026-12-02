// A stand-in circuit for milestone M0: one of the built-in formula routes (lib/routes.js), laid out as a winding
// road in 3D. Its elevation is exactly the route's profile, so what you see matches the physics.
// M1 replaces this with the real Ägerisee loop from swisstopo + OpenStreetMap.
import { getRoute } from '../lib/routes.js';
import { Path } from './path.js';

const STEP = 1.5; // metres between road samples
const TAU = 2 * Math.PI;

export function syntheticCircuit(routeId) {
  const route = getRoute(routeId);
  const n = Math.floor(route.length / STEP) + 1;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const zs = new Float64Array(n);
  let x = 0;
  let z = 0;
  for (let i = 0; i < n; i++) {
    const s = i * STEP;
    // Heading wanders like a country road: long sweeps plus a few tighter bends (minimum radius ~100 m).
    const heading = 0.7 * Math.sin((TAU * s) / 2100) + 0.42 * Math.sin((TAU * s) / 760 + 1) + 0.2 * Math.sin((TAU * s) / 290 + 2);
    xs[i] = x;
    zs[i] = z;
    ys[i] = route.eleAt(s);
    x += Math.cos(heading) * STEP;
    z += Math.sin(heading) * STEP;
  }
  return {
    id: route.id,
    name: route.name,
    about: route.about,
    route,
    path: new Path(xs, ys, zs, STEP, false),
    credits: 'Test route generated from a formula (not a real place).',
  };
}
