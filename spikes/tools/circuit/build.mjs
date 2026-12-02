// Builds a circuit pack (plan 03, §6; milestone M1): the route, its road profile and the terrain around it,
// as small static files the viewer and the ride load. Run once per circuit:
//   npm run circuit -- aegerisee
//
// Sources:
//   route    OpenStreetMap, routed with OSRM (routing.openstreetmap.de, bike profile) through the config's waypoints
//   road     swissALTI3D (swisstopo), the 1 m level of the 0.5 m files, read only along the road
//   terrain  swissALTIRegio (swisstopo), 10 m around the loop and 40 m out to the horizon
// Only the windows needed are read from swisstopo's cloud-optimised GeoTIFFs (HTTP range requests). Everything
// downloaded is cached in tools/circuit/.cache, so a rebuild works offline.
// Methods adapted from golden-hour-ride (MIT, © Jamie Marsland): spur removal, flattest-across-road road heights,
// median + moving-average smoothing.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromUrl } from 'geotiff';
import { toLV95, toWGS84 } from './lv95.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const id = process.argv[2] ?? 'aegerisee';
const cfg = JSON.parse(readFileSync(join(here, `${id}.json`), 'utf8'));
const CACHE = join(here, '.cache', id);
const OUT = join(here, '..', '..', 'web', 'public', 'circuits', id);
mkdirSync(CACHE, { recursive: true });
mkdirSync(OUT, { recursive: true });
const UA = { 'User-Agent': 'circuit-builder/0.1' };
const STAC = 'https://data.geo.admin.ch/api/stac/v0.9';
const REGIO = 'https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/swissaltiregio_2056_5728.tif';
const log = (...a) => console.log(...a);
const t0 = performance.now();
const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)} s`;

async function cached(name, make) {
  const path = join(CACHE, name);
  if (existsSync(path)) return readFileSync(path);
  const buf = Buffer.from(await make());
  writeFileSync(path, buf);
  return buf;
}
async function getJson(url, name) {
  return JSON.parse(
    (
      await cached(name, async () => {
        for (let attempt = 0; ; attempt++) {
          const res = await fetch(url, { headers: UA });
          if (res.ok) return new Uint8Array(await res.arrayBuffer());
          if (attempt >= 4) throw new Error(`${res.status} ${url}`);
          await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        }
      })
    ).toString('utf8'),
  );
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

// ---- 1. route ------------------------------------------------------------------------------------
const wp = cfg.waypoints.map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join(';');
const osrm = await getJson(`https://routing.openstreetmap.de/routed-${cfg.profile}/route/v1/driving/${wp}?overview=full&geometries=geojson`, 'route.json');
const raw = osrm.routes[0].geometry.coordinates.map(([lon, lat]) => toLV95(lat, lon));
log(`route: ${raw.length} points, ${Math.round(osrm.routes[0].distance)} m from the router`);

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
// Cut out-and-back spurs: a point that comes back within 8 m of itself after more than 20 m.
const clean = [];
for (let i = 0; i < raw.length; ) {
  clean.push(raw[i]);
  let skip = -1;
  let run = 0;
  for (let j = i + 1; j < raw.length && run < 600; j++) {
    run += dist(raw[j - 1], raw[j]);
    if (run > 20 && dist(raw[i], raw[j]) < 8 && !(i === 0 && j === raw.length - 1)) skip = j;
  }
  i = skip > 0 ? skip + 1 : i + 1;
}
if (dist(clean[0], clean[clean.length - 1]) < 1) clean.pop(); // closed: the last point repeats the first
const gap = dist(clean[0], clean[clean.length - 1]);
let L = 0;
for (let i = 0; i < clean.length; i++) L += dist(clean[i], clean[(i + 1) % clean.length]);
log(`route: ${clean.length} points after spur cleaning, loop ${Math.round(L)} m, closing gap ${gap.toFixed(1)} m`);
if (gap > 60) throw new Error(`the loop does not close: ${gap.toFixed(0)} m between end and start`);

// Resample every ~5 m (the step is adjusted so the loop divides evenly).
const n = Math.round(L / 5);
const STEP = L / n;
const pts = [];
{
  let seg = 0;
  let segStart = 0;
  let segLen = dist(clean[0], clean[1]);
  for (let k = 0; k < n; k++) {
    const s = k * STEP;
    while (s > segStart + segLen) {
      segStart += segLen;
      seg++;
      segLen = dist(clean[seg % clean.length], clean[(seg + 1) % clean.length]);
    }
    const a = clean[seg % clean.length];
    const b = clean[(seg + 1) % clean.length];
    const f = segLen ? (s - segStart) / segLen : 0;
    pts.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
}
log(`route: ${n} samples every ${STEP.toFixed(3)} m`);

// ---- 2. road heights from swissALTI3D (1 m level) -------------------------------------------------
const Es = pts.map((p) => p[0]);
const Ns = pts.map((p) => p[1]);
const bb = { minE: Math.min(...Es), maxE: Math.max(...Es), minN: Math.min(...Ns), maxN: Math.max(...Ns) };
const [lat0, lon0] = toWGS84(bb.minE - 50, bb.minN - 50);
const [lat1, lon1] = toWGS84(bb.maxE + 50, bb.maxN + 50);
const alti = new Map(); // "E-N" km tile -> href of the 0.5 m GeoTIFF (latest year)
{
  let url = `${STAC}/collections/ch.swisstopo.swissalti3d/items?bbox=${lon0},${lat0},${lon1},${lat1}&limit=100`;
  for (let page = 0; url; page++) {
    const d = await getJson(url, `alti-items-${page}.json`);
    for (const f of d.features) {
      const m = /_(\d{4})_(\d{4}-\d{4})$/.exec(f.id);
      const href = Object.values(f.assets).find((a) => a.href.endsWith('_0.5_2056_5728.tif'))?.href;
      if (!m || !href) continue;
      const prev = alti.get(m[2]);
      if (!prev || prev.year < m[1]) alti.set(m[2], { year: m[1], href });
    }
    url = d.links?.find((l) => l.rel === 'next')?.href;
  }
}
log(`swissALTI3D: ${alti.size} tiles of 1 km around the road`);

const BLOCK = 128; // internal tile size of the files
const blocks = new Map(); // `${tile}:${bx}:${by}` -> { w, data }
const blockKey = (ix, iy) => {
  const ek = Math.floor(ix / 1000);
  const nk = Math.floor(iy / 1000);
  const col = ix - ek * 1000;
  const row = nk * 1000 + 999 - iy;
  return { tile: `${ek}-${nk}`, bx: Math.floor(col / BLOCK), by: Math.floor(row / BLOCK), col, row };
};
const needed = new Set();
for (let k = 0; k < n; k++) {
  for (let dx = -10; dx <= 10; dx += 2)
    for (let dy = -10; dy <= 10; dy += 2) {
      const b = blockKey(Math.floor(pts[k][0] + dx), Math.floor(pts[k][1] + dy));
      needed.add(`${b.tile}:${b.bx}:${b.by}`);
    }
}
const tiffs = new Map();
async function tiffFor(tile) {
  if (!tiffs.has(tile)) {
    const t = alti.get(tile);
    if (!t) throw new Error(`no swissALTI3D tile ${tile}`);
    tiffs.set(tile, fromUrl(t.href).then((tf) => tf.getImage(1))); // image 1 = the 1 m level
  }
  return tiffs.get(tile);
}
await pool([...needed], 6, async (key) => {
  const [tile, bx, by] = key.split(':');
  const buf = await cached(`alti-${tile}-${bx}-${by}.f32`, async () => {
    const img = await tiffFor(tile);
    const x0 = Number(bx) * BLOCK;
    const y0 = Number(by) * BLOCK;
    const [data] = await img.readRasters({ window: [x0, y0, Math.min(1000, x0 + BLOCK), Math.min(1000, y0 + BLOCK)] });
    return new Uint8Array(new Float32Array(data).buffer);
  });
  const data = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const w = Math.min(1000, Number(bx) * BLOCK + BLOCK) - Number(bx) * BLOCK;
  blocks.set(key, { w, data });
});
log(`swissALTI3D: ${blocks.size} blocks of 128 × 128 m read (${secs()})`);

function pix(ix, iy) {
  const b = blockKey(ix, iy);
  const blk = blocks.get(`${b.tile}:${b.bx}:${b.by}`);
  if (!blk) return null;
  const v = blk.data[(b.row - b.by * BLOCK) * blk.w + (b.col - b.bx * BLOCK)];
  return v > -1000 && v < 5000 ? v : null;
}
function altiAt(E, N) {
  const fx = E - 0.5;
  const fy = N - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const u = fx - x0;
  const v = fy - y0;
  const q = [pix(x0, y0), pix(x0 + 1, y0), pix(x0, y0 + 1), pix(x0 + 1, y0 + 1)];
  if (q.some((h) => h == null)) return null;
  return (q[0] * (1 - u) + q[1] * u) * (1 - v) + (q[2] * (1 - u) + q[3] * u) * v;
}

// The road surface: across the road, the flattest spot (not the ditch, the wall or the embankment).
let hts = new Array(n).fill(null);
let missing = 0;
for (let k = 0; k < n; k++) {
  const a = pts[(k - 1 + n) % n];
  const b = pts[(k + 1) % n];
  const len = dist(a, b) || 1;
  const pe = -(b[1] - a[1]) / len;
  const pn = (b[0] - a[0]) / len;
  let best = null;
  for (let off = -6; off <= 6; off++) {
    const at = (o) => altiAt(pts[k][0] + pe * o, pts[k][1] + pn * o);
    const h0 = at(off - 1.5);
    const h1 = at(off);
    const h2 = at(off + 1.5);
    if (h0 == null || h1 == null || h2 == null) continue;
    const flat = Math.abs(h2 - h0) + Math.abs(off) * 0.02;
    if (!best || flat < best[0]) best = [flat, h1];
  }
  if (best) hts[k] = best[1];
  else missing++;
}
for (let k = 0; k < n; k++) if (hts[k] == null) hts[k] = hts[(k - 1 + n) % n] ?? hts.find((h) => h != null);
// Smoothing on the closed loop: median of 5 (25 m), then two passes of a 35 m moving average.
const wrapAt = (arr, k) => arr[((k % n) + n) % n];
hts = hts.map((_, k) => [-2, -1, 0, 1, 2].map((o) => wrapAt(hts, k + o)).sort((x, y) => x - y)[2]);
for (let pass = 0; pass < 2; pass++) {
  const prev = hts;
  hts = prev.map((_, k) => {
    let s = 0;
    for (let o = -3; o <= 3; o++) s += wrapAt(prev, k + o);
    return s / 7;
  });
}
let gain = 0;
let maxGrade = 0;
let minGrade = 0;
for (let k = 0; k < n; k++) {
  const dh = wrapAt(hts, k + 1) - hts[k];
  if (dh > 0) gain += dh;
  const g = (wrapAt(hts, k + 4) - hts[k]) / (4 * STEP);
  maxGrade = Math.max(maxGrade, g);
  minGrade = Math.min(minGrade, g);
}
log(`road: ${missing} samples without data; elevation ${Math.min(...hts).toFixed(1)}–${Math.max(...hts).toFixed(1)} m; climbing ${gain.toFixed(0)} m; steepest +${(maxGrade * 100).toFixed(1)} % / ${(minGrade * 100).toFixed(1)} % (over 20 m)`);

// ---- 3. terrain from swissALTIRegio (10 m around the loop, 40 m to the horizon) --------------------
const regio = await fromUrl(REGIO);
const regio0 = await regio.getImage(0);
const [RX, RY] = regio0.getOrigin(); // top-left corner, 10 m pixels
const origin = { E: Math.round((bb.minE + bb.maxE) / 20) * 10, N: Math.round((bb.minN + bb.maxN) / 20) * 10 };

async function regioGrid(level, cell, E0, N1, E1, N0, name) {
  // Pixel window covering [E0, E1] × [N0, N1] on the image of this level (10 m × 4^level).
  const img = level === 0 ? regio0 : await regio.getImage(level);
  const c0 = Math.floor((E0 - RX) / cell);
  const r0 = Math.floor((RY - N1) / cell);
  const c1 = Math.ceil((E1 - RX) / cell);
  const r1 = Math.ceil((RY - N0) / cell);
  const nx = c1 - c0;
  const nz = r1 - r0;
  const buf = await cached(`${name}-${c0}-${r0}-${nx}-${nz}.f32`, async () => {
    const [data] = await img.readRasters({ window: [c0, r0, c1, r1] });
    return new Uint8Array(new Float32Array(data).buffer);
  });
  const data = Float32Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4));
  // No-data (outside the model): take the neighbour's value.
  let holes = 0;
  for (let k = 0; k < data.length; k++)
    if (!(data[k] > -1000 && data[k] < 5000)) {
      data[k] = k > 0 ? data[k - 1] : 0;
      holes++;
    }
  // Pixel centres in local metres: x east, z south.
  const x0 = RX + (c0 + 0.5) * cell - origin.E;
  const z0 = -(RY - (r0 + 0.5) * cell - origin.N);
  return { cell, nx, nz, x0, z0, data, holes };
}

const M = cfg.midMargin;
const mid = await regioGrid(0, 10, bb.minE - M, bb.maxN + M, bb.maxE + M, bb.minN - M, 'regio10');
log(`terrain mid: ${mid.nx} × ${mid.nz} at 10 m (${((mid.nx * mid.nz) / 1e6).toFixed(2)} M samples, ${mid.holes} no-data) (${secs()})`);
const R = cfg.farRadius;
const far = await regioGrid(1, 40, origin.E - R, origin.N + R, origin.E + R, origin.N - R, 'regio40');
log(`terrain far: ${far.nx} × ${far.nz} at 40 m (${((far.nx * far.nz) / 1e6).toFixed(2)} M samples, ${far.holes} no-data) (${secs()})`);

// ---- 4. lake: the flat water surface in the terrain model ----------------------------------------
const hist = new Map();
for (const v of mid.data) {
  const k = Math.round(v * 10);
  hist.set(k, (hist.get(k) ?? 0) + 1);
}
const [modeKey, modeCount] = [...hist.entries()].sort((a, b) => b[1] - a[1])[0];
let lake = null;
if (modeCount > 20000) {
  const level = modeKey / 10;
  // Flood fill from the cell nearest the loop's centre that sits at the lake level.
  const cx = Math.round((pts.reduce((s, p) => s + p[0], 0) / n - origin.E - mid.x0) / 10);
  const cz = Math.round((-(pts.reduce((s, p) => s + p[1], 0) / n - origin.N) - mid.z0) / 10);
  const isWater = (i, j) => i >= 0 && j >= 0 && i < mid.nx && j < mid.nz && Math.abs(mid.data[j * mid.nx + i] - level) < 0.06;
  let seed = null;
  for (let r = 0; r < 200 && !seed; r++)
    for (let dj = -r; dj <= r && !seed; dj++)
      for (let di = -r; di <= r && !seed; di++) if (Math.max(Math.abs(di), Math.abs(dj)) === r && isWater(cx + di, cz + dj)) seed = [cx + di, cz + dj];
  const mask = new Uint8Array(mid.nx * mid.nz);
  let cells = 0;
  if (seed) {
    const stack = [seed];
    while (stack.length) {
      const [i, j] = stack.pop();
      const k = j * mid.nx + i;
      if (mask[k] || !isWater(i, j)) continue;
      mask[k] = 1;
      cells++;
      stack.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
    }
  }
  const bits = new Uint8Array(Math.ceil(mask.length / 8));
  for (let k = 0; k < mask.length; k++) if (mask[k]) bits[k >> 3] |= 1 << (k & 7);
  writeFileSync(join(OUT, 'lake.bin'), bits);
  lake = { level, cells, areaKm2: Number(((cells * 100) / 1e6).toFixed(2)), file: 'lake.bin' };
  log(`lake: level ${level} m, ${lake.areaKm2} km² (${cells} cells)`);
}

// ---- 5. write the pack -----------------------------------------------------------------------------
function writeGrid(g, file) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of g.data) {
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  const q = new Uint16Array(g.data.length);
  for (let k = 0; k < q.length; k++) q[k] = Math.round(((g.data[k] - min) / (max - min)) * 65535);
  writeFileSync(join(OUT, file), new Uint8Array(q.buffer));
  return { file, cell: g.cell, nx: g.nx, nz: g.nz, x0: g.x0, z0: g.z0, min: Number(min.toFixed(2)), max: Number(max.toFixed(2)) };
}
const r2 = (v) => Math.round(v * 100) / 100;
const pack = {
  format: 1,
  id: cfg.id,
  name: cfg.name,
  about: cfg.about,
  built: new Date().toISOString().slice(0, 10),
  credits: 'Heights: swissALTI3D and swissALTIRegio © swisstopo. Route: © OpenStreetMap contributors (ODbL), routed with OSRM.',
  origin,
  closed: true,
  length: Number(L.toFixed(2)),
  step: Number(STEP.toFixed(5)),
  stats: { gain: Math.round(gain), minEle: r2(Math.min(...hts)), maxEle: r2(Math.max(...hts)), maxGrade: r2(maxGrade * 100), minGrade: r2(minGrade * 100) },
  route: {
    x: pts.map((p) => r2(p[0] - origin.E)),
    z: pts.map((p) => r2(-(p[1] - origin.N))),
    y: hts.map(r2),
  },
  mid: writeGrid(mid, 'mid.bin'),
  far: writeGrid(far, 'far.bin'),
  lake,
};
writeFileSync(join(OUT, 'circuit.json'), JSON.stringify(pack));
writeFileSync(
  join(OUT, 'README.md'),
  `# ${cfg.name}: circuit pack\n\nBuilt ${pack.built} by \`tools/circuit/build.mjs\` from \`tools/circuit/${id}.json\`.\n\n` +
    `- \`circuit.json\`: the route (samples every ${STEP.toFixed(2)} m, local metres around LV95 E ${origin.E} / N ${origin.N}, x east, z south, y = height above sea level), grid descriptions, lake level\n` +
    `- \`mid.bin\`, \`far.bin\`: terrain heights as 16-bit values between each grid's min and max (10 m and 40 m)\n` +
    `- \`lake.bin\`: one bit per mid-grid cell that is lake surface\n\n` +
    `Sources and licences:\n\n` +
    `- Heights: swissALTI3D and swissALTIRegio, © swisstopo (free geodata, source must be named).\n` +
    `- Route: © OpenStreetMap contributors. The route geometry is derived from OpenStreetMap and is available under the Open Database Licence (ODbL) 1.0.\n`,
);
const sizes = ['circuit.json', 'mid.bin', 'far.bin', 'lake.bin'].filter((f) => existsSync(join(OUT, f))).map((f) => [f, readFileSync(join(OUT, f)).length]);
log(`pack: ${sizes.map(([f, s]) => `${f} ${(s / 1024).toFixed(0)} KB`).join(', ')}; total ${(sizes.reduce((a, [, s]) => a + s, 0) / 1048576).toFixed(2)} MB (${secs()})`);
