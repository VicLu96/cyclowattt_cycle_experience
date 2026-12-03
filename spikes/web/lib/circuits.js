// The 3D circuits: circuit packs in public/circuits/<id>/ (built by tools/circuit/build.mjs). Their route profile
// comes from the pack and is registered with lib/routes.js, so the ride's physics and the trainer follow the real
// road. The 3D code is loaded only when a circuit is used.
import { registerRoute, getRoute } from './routes.js';

export const CIRCUITS = [
  { id: 'raten', name: 'Raten loop', pack: './circuits/raten/', summary: '28.7 km · 540 m climbing', about: 'From Oberägeri along Lake Ägeri to Morgarten, up to Sattel and Rothenthurm, across the Altmatt to Biberbrugg, over the Raten pass and down to Oberägeri.' },
  { id: 'aegerisee', name: 'Ägerisee loop (over the hill)', pack: './circuits/aegerisee/', summary: '15.9 km · 356 m climbing', about: 'Around Lake Ägeri from Unterägeri, then over the hill on a farm track with short steep pitches.' },
  { id: 'zuerich', name: 'Zürichberg loop (city)', pack: './circuits/zuerich/', summary: '9.3 km · 216 m climbing', about: 'Through Zürich: along the lake from Utoquai, up through Hottingen and the forest on Tobelhofstrasse to the Zoo, down past ETH and the University to Central, and along the Limmat through the old town back to the lake.' },
];
export const isCircuit = (id) => CIRCUITS.some((c) => c.id === id);
export const circuitInfo = (id) => CIRCUITS.find((c) => c.id === id) ?? null;

const loading = new Map();
/** Loads a circuit's route (circuit.json only, ~100 KB) and registers it for the physics. Resolves to the route. */
export function ensureCircuitRoute(id) {
  const c = circuitInfo(id);
  if (!c) return Promise.resolve(getRoute(id));
  if (!loading.has(id))
    loading.set(
      id,
      import('../world/pack.js')
        .then((m) => m.loadCircuitRoute(c.pack))
        .then(({ route }) => {
          registerRoute(route);
          return route;
        }),
    );
  return loading.get(id);
}
