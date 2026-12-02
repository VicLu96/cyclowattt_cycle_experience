// Checks a circuit pack's road profile against swisstopo's own profile service (api3.geo.admin.ch, DTM2) along the
// same line, and prints both climbing figures. Usage: npm run circuit:check -- aegerisee
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const id = process.argv[2] ?? 'raten';
const p = JSON.parse(readFileSync(join(here, '..', '..', 'web', 'public', 'circuits', id, 'circuit.json'), 'utf8'));
const { x, z, y } = p.route;
const n = x.length;
const every = 10; // ~50 m
const coords = [];
for (let k = 0; k <= n; k += every) coords.push([x[k % n] + p.origin.E, p.origin.N - z[k % n]]);
const query = new URLSearchParams({ sr: '2056', nb_points: String(Math.min(4999, Math.round(p.length / 5))), distinct_points: 'true' });
const res = await fetch(`https://api3.geo.admin.ch/rest/services/profile.json?${query}`, {
  method: 'POST',
  body: JSON.stringify({ type: 'LineString', coordinates: coords }),
  headers: { 'Content-Type': 'application/json', 'User-Agent': 'circuit-builder/0.1' },
});
if (!res.ok) throw new Error(`profile service: ${res.status} ${await res.text()}`);
const prof = await res.json();
const alts = prof.map((q) => q.alts.DTM2 ?? q.alts.COMB);
const climb = (arr) => arr.reduce((s, h, i) => (i && h > arr[i - 1] ? s + h - arr[i - 1] : s), 0);
// The same smoothing as the pipeline (median of 5, two moving averages of 7), so both are compared alike.
const med = alts.map((_, i) => alts.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b)[Math.min(2, Math.floor(alts.slice(Math.max(0, i - 2), i + 3).length / 2))]);
let sm = med;
for (let pass = 0; pass < 2; pass++) sm = sm.map((_, i) => sm.slice(Math.max(0, i - 3), i + 4).reduce((a, b) => a + b, 0) / sm.slice(Math.max(0, i - 3), i + 4).length);
const ours = climb([...y, y[0]]);
const theirsRaw = climb(alts);
const theirs = climb(sm);
console.log(`${p.name}: ${(p.length / 1000).toFixed(2)} km`);
console.log(`  pack (road, flattest across the road, smoothed): climbing ${ours.toFixed(0)} m, ${Math.min(...y).toFixed(1)}–${Math.max(...y).toFixed(1)} m`);
console.log(`  swisstopo profile service, DTM2, ${alts.length} points: climbing ${theirsRaw.toFixed(0)} m raw, ${theirs.toFixed(0)} m smoothed alike, ${Math.min(...alts).toFixed(1)}–${Math.max(...alts).toFixed(1)} m`);
console.log(`  difference: ${(((ours - theirs) / theirs) * 100).toFixed(1)} % (smoothed alike)`);
