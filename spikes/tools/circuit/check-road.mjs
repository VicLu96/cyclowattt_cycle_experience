// Checks a circuit pack in 3D terms, as the ride draws it:
//  - ground above the road: walks the road every metre (centre and both edges of the asphalt) and compares the
//    road surface with the ground mesh as drawn (the 10 m grid's triangles, full detail), so grass never shows
//    through the road;
//  - objects in the water: trees and houses on the lake, or where the ground sits below the water surface.
// Usage (from spikes/): node tools/circuit/check-road.mjs <circuit id>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '../../web');
const id = process.argv[2] ?? 'raten';
globalThis.fetch = async (url) => {
  const buf = fs.readFileSync(path.join(web, String(url)));
  return { ok: true, json: async () => JSON.parse(buf.toString('utf8')), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) };
};
const imp = (p) => import(pathToFileURL(path.join(web, p)).href);
const { loadCircuitRoute, makeGrid } = await imp('world/pack.js');
const { terrainField } = await imp('world/terrain.js');
const { waterTest } = await imp('world/objects.js');

const base = `public/circuits/${id}/`;
const { meta, path: road } = await loadCircuitRoute(base);
const bin = (f) => new Uint8Array(fs.readFileSync(path.join(web, base, f)));
const mid = makeGrid(meta.mid, bin(meta.mid.file));
let lake = null;
if (meta.lake) {
  const bytes = bin(meta.lake.file);
  const { nx, nz, x0, z0, cell } = meta.mid;
  const isLake = (i, j) => i >= 0 && j >= 0 && i < nx && j < nz && (bytes[(j * nx + i) >> 3] >> ((j * nx + i) & 7)) & 1;
  lake = { level: meta.lake.level, isLake, at: (x, z) => isLake(Math.round((x - x0) / cell), Math.round((z - z0) / cell)) };
}
const groundBase = lake ? (x, z) => (lake.at(x, z) ? lake.level - 2.5 : mid.at(x, z)) : mid.at;
const field = terrainField(road, 200, groundBase);
const CELL = 10;
const s = { h: 0, d: 0 };
// The ground mesh height at (x, z): the chunk grids are aligned to multiples of 10 m; each cell is split into the
// triangles (i,j)-(i,j+1)-(i+1,j) and (i,j+1)-(i+1,j+1)-(i+1,j), as lodIndices() does.
const vcache = new Map();
const vh = (i, j) => {
  const k = `${i},${j}`;
  let h = vcache.get(k);
  if (h == null) {
    h = field.vertexHeight(i * CELL, j * CELL, CELL, s).h;
    vcache.set(k, h);
  }
  return h;
};
function meshHeight(x, z) {
  const fx = x / CELL;
  const fz = z / CELL;
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const u = fx - i;
  const v = fz - j;
  if (u + v <= 1) return vh(i, j) + u * (vh(i + 1, j) - vh(i, j)) + v * (vh(i, j + 1) - vh(i, j));
  return vh(i + 1, j + 1) + (1 - u) * (vh(i, j + 1) - vh(i + 1, j + 1)) + (1 - v) * (vh(i + 1, j) - vh(i + 1, j + 1));
}

// ---- ground above the road ----
const HALF = 3; // asphalt half width (road.js)
let checked = 0;
let above = 0;
let worst = 0;
const spots = new Map(); // 100 m bucket -> worst
for (let d = 0; d < road.length; d += 1) {
  const i = Math.min(road.n - 1, Math.round(d / road.step));
  const surface = road.ys[i] + 0.02;
  for (const off of [-HALF, 0, HALF]) {
    const x = road.xs[i] - road.tz[i] * off;
    const z = road.zs[i] + road.tx[i] * off;
    const over = meshHeight(x, z) - surface;
    checked++;
    if (over > 0) {
      above++;
      worst = Math.max(worst, over);
      const b = Math.floor(d / 100);
      spots.set(b, Math.max(spots.get(b) ?? 0, over));
    }
  }
}
console.log(`${id}: ${(road.length / 1000).toFixed(1)} km, ${checked} points on the road`);
console.log(`  ground above the road: ${above} points (${((100 * above) / checked).toFixed(2)} %), worst ${worst.toFixed(2)} m, in ${spots.size} stretches of 100 m`);
const top = [...spots.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
if (top.length) console.log(`  worst stretches: ${top.map(([b, w]) => `km ${(b / 10).toFixed(1)} (+${w.toFixed(2)} m)`).join(', ')}`);

// ---- objects in the water ----
if (meta.features) {
  const features = JSON.parse(fs.readFileSync(path.join(web, base, meta.features.file), 'utf8'));
  const tb = meta.trees ? bin(meta.trees.file) : new Uint8Array(0);
  const trees = new Int16Array(tb.buffer, tb.byteOffset, tb.byteLength / 2);
  let landAt = null;
  if (meta.landcover) {
    const lb = bin(meta.landcover.file);
    const { nx, nz, x0, z0, cell } = meta.mid;
    landAt = (x, z) => {
      const i = Math.round((x - x0) / cell);
      const j = Math.round((z - z0) / cell);
      return i < 0 || j < 0 || i >= nx || j >= nz ? 0 : lb[j * nx + i];
    };
  }
  const heightAt = (x, z) => meshHeight(x, z);
  const wet = waterTest ? waterTest({ lake, landAt, heightAt }) : (x, z) => (lake ? lake.at(x, z) || heightAt(x, z) < lake.level + 0.3 : false) || landAt?.(x, z) === 4;
  let wetTrees = 0;
  for (let k = 0; k < trees.length; k += 3) if (wet(trees[k] / 2, trees[k + 1] / 2)) wetTrees++;
  let wetHouses = 0;
  const why = { 'on the lake': 0, 'OSM water': 0, 'shore below the water': 0 };
  for (const b of features.buildings) {
    const cx = b.p.reduce((a, q) => a + q[0], 0) / b.p.length;
    const cz = b.p.reduce((a, q) => a + q[1], 0) / b.p.length;
    if (wet(cx, cz)) {
      wetHouses++;
      why[lake?.at(cx, cz) ? 'on the lake' : landAt?.(cx, cz) === 4 ? 'OSM water' : 'shore below the water'] += 1;
    }
  }
  console.log(`  houses: ${Object.entries(why).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  console.log(`  left out as standing in the water: ${wetTrees} of ${trees.length / 3} measured trees, ${wetHouses} of ${features.buildings.length} houses`);
}
