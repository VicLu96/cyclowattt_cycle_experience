// Builds a circuit pack (plan 03, §6; milestone M1): the route, its road profile and the terrain around it,
// as small static files the viewer and the ride load. Run once per circuit:
//   npm run circuit -- aegerisee
//
// Sources:
//   land     OpenStreetMap land use (Overpass), painted onto the 10 m grid
//   colour   SWISSIMAGE (swisstopo) aerial photos: 2 m around the loop, the 4 m level to the horizon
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
import jpeg from 'jpeg-js';
import { toLV95, toWGS84 } from './lv95.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const id = process.argv[2] ?? 'raten';
// Overpass servers, tried in turn when one is overloaded.
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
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
let lakeMask = null;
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
  lakeMask = mask;
  lake = { level, cells, areaKm2: Number(((cells * 100) / 1e6).toFixed(2)), file: 'lake.bin' };
  log(`lake: level ${level} m, ${lake.areaKm2} km² (${cells} cells)`);
}

// ---- 5. land cover from OpenStreetMap, painted onto the 10 m grid ---------------------------------
// One Overpass query for the area (cached). Polygons are filled with the even-odd rule, so the holes of
// multipolygons stay open; later classes paint over earlier ones.
const LAND_CLASSES = ['meadow', 'forest', 'farmland', 'built', 'water', 'wetland', 'rock', 'orchard', 'park'];
function classify(t) {
  if (t.natural === 'water' || ['reservoir', 'basin'].includes(t.landuse)) return 4;
  if (t.natural === 'bare_rock' || t.natural === 'scree') return 6;
  if (t.natural === 'wetland') return 5;
  if (t.landuse === 'forest' || t.natural === 'wood' || t.natural === 'scrub') return 1;
  if (['residential', 'commercial', 'industrial', 'retail', 'construction', 'garages', 'railway', 'religious', 'education', 'military'].includes(t.landuse)) return 3;
  if (t.leisure || t.landuse === 'cemetery' || t.landuse === 'recreation_ground' || t.landuse === 'village_green') return 8;
  if (['orchard', 'vineyard', 'allotments', 'plant_nursery'].includes(t.landuse)) return 7;
  if (t.landuse === 'farmland') return 2;
  if (['meadow', 'grass', 'farmyard'].includes(t.landuse)) return t.landuse === 'farmyard' ? 3 : 0;
  return null;
}
const PAINT_ORDER = [0, 2, 7, 8, 3, 1, 5, 6, 4]; // the more specific / more visible last

const corners = [
  [mid.x0, mid.z0],
  [mid.x0 + (mid.nx - 1) * 10, mid.z0],
  [mid.x0, mid.z0 + (mid.nz - 1) * 10],
  [mid.x0 + (mid.nx - 1) * 10, mid.z0 + (mid.nz - 1) * 10],
].map(([x, z]) => toWGS84(x + origin.E, origin.N - z));
const S = Math.min(...corners.map((c) => c[0]));
const Nn = Math.max(...corners.map((c) => c[0]));
const Wl = Math.min(...corners.map((c) => c[1]));
const El = Math.max(...corners.map((c) => c[1]));
const bboxQ = `${S.toFixed(5)},${Wl.toFixed(5)},${Nn.toFixed(5)},${El.toFixed(5)}`;
const overpassQuery = `[out:json][timeout:180];(
way["landuse"](${bboxQ});relation["landuse"](${bboxQ});
way["natural"~"^(wood|water|wetland|scrub|bare_rock|scree)$"](${bboxQ});relation["natural"~"^(wood|water|wetland|scrub|bare_rock|scree)$"](${bboxQ});
way["leisure"~"^(park|pitch|golf_course|playground|sports_centre)$"](${bboxQ});
);out geom;`;
const osm = JSON.parse(
  (
    await cached('landcover-osm.json', async () => {
      for (let attempt = 0; ; attempt++) {
        // Retry on server errors and on network failures alike.
        const res = await fetch(OVERPASS[attempt % OVERPASS.length], { method: 'POST', body: `data=${encodeURIComponent(overpassQuery)}`, headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' } }).catch((e) => ({ ok: false, status: e.message }));
        if (res.ok) {
          const body = new Uint8Array(await res.arrayBuffer());
          if (body[0] === 0x7b) return body; // JSON; an overloaded server may answer 200 with an XML error page
          res.why = `no JSON: ${Buffer.from(body.slice(0, 160)).toString('utf8').replace(/\s+/g, ' ')}`;
        }
        log(`Overpass ${OVERPASS[attempt % OVERPASS.length]}: ${res.why ?? res.status}`);
        if (attempt >= 5) throw new Error(`Overpass ${res.status}`);
        await new Promise((r) => setTimeout(r, 15000 * (attempt + 1)));
      }
    })
  ).toString('utf8'),
);
const toLocal = (p) => {
  const [E, N] = toLV95(p.lat, p.lon);
  return [E - origin.E, -(N - origin.N)];
};
// Joins open member ways of a multipolygon into closed rings.
function rings(ways) {
  const out = [];
  const open = ways.map((w) => w.slice());
  const same = (a, b) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
  while (open.length) {
    let ring = open.pop();
    let grew = true;
    while (!same(ring[0], ring[ring.length - 1]) && grew) {
      grew = false;
      for (let k = 0; k < open.length; k++) {
        const w = open[k];
        const end = ring[ring.length - 1];
        if (same(end, w[0])) ring = ring.concat(w.slice(1));
        else if (same(end, w[w.length - 1])) ring = ring.concat(w.slice(0, -1).reverse());
        else continue;
        open.splice(k, 1);
        grew = true;
        break;
      }
    }
    if (ring.length >= 4) out.push(ring);
  }
  return out;
}
const land = new Uint8Array(mid.nx * mid.nz); // 0 = meadow
const shapes = PAINT_ORDER.map(() => []);
for (const e of osm.elements) {
  const cls = classify(e.tags ?? {});
  if (cls == null) continue;
  let rs = [];
  if (e.type === 'way' && e.geometry?.length >= 4) rs = [e.geometry.map(toLocal)];
  else if (e.type === 'relation') rs = rings((e.members ?? []).filter((m) => m.type === 'way' && m.geometry?.length >= 2).map((m) => m.geometry.map(toLocal)));
  if (rs.length) shapes[PAINT_ORDER.indexOf(cls)].push({ cls, rs });
}
function fill(rs, cls) {
  let zmin = Infinity;
  let zmax = -Infinity;
  for (const r of rs)
    for (const p of r) {
      zmin = Math.min(zmin, p[1]);
      zmax = Math.max(zmax, p[1]);
    }
  const j0 = Math.max(0, Math.ceil((zmin - mid.z0) / 10));
  const j1 = Math.min(mid.nz - 1, Math.floor((zmax - mid.z0) / 10));
  for (let j = j0; j <= j1; j++) {
    const z = mid.z0 + j * 10;
    const xs = [];
    for (const r of rs)
      for (let k = 0; k < r.length; k++) {
        const a = r[k];
        const b = r[(k + 1) % r.length];
        if (a[1] <= z !== b[1] <= z) xs.push(a[0] + ((z - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - mid.x0) / 10));
      const i1 = Math.min(mid.nx - 1, Math.floor((xs[k + 1] - mid.x0) / 10));
      for (let i = i0; i <= i1; i++) land[j * mid.nx + i] = cls;
    }
  }
}
for (const group of shapes) for (const s of group) fill(s.rs, s.cls);
if (lakeMask) for (let k = 0; k < land.length; k++) if (lakeMask[k]) land[k] = 4;
writeFileSync(join(OUT, 'landcover.bin'), land);
const landStats = Object.fromEntries(LAND_CLASSES.map((name, c) => [name, Number(((land.filter((v) => v === c).length * 100) / 1e6).toFixed(2))]));
log(`land cover: ${osm.elements.length} OSM areas; km² ${JSON.stringify(landStats)} (${secs()})`);

// ---- 6. aerial colour from SWISSIMAGE: 2 m around the loop, the 4 m level out to the horizon ---------
async function imageTiles(minX, minZ, maxX, maxZ, name) {
  const cs = [
    [minX, minZ],
    [maxX, minZ],
    [minX, maxZ],
    [maxX, maxZ],
  ].map(([x, z]) => toWGS84(x + origin.E, origin.N - z));
  const s = Math.min(...cs.map((c) => c[0]));
  const n = Math.max(...cs.map((c) => c[0]));
  const w = Math.min(...cs.map((c) => c[1]));
  const e = Math.max(...cs.map((c) => c[1]));
  const tiles = new Map();
  let url = `${STAC}/collections/ch.swisstopo.swissimage-dop10/items?bbox=${w},${s},${e},${n}&limit=100`;
  for (let page = 0; url; page++) {
    const d = await getJson(url, `${name}-items-${page}.json`);
    for (const f of d.features) {
      const m = /_(\d{4})_(\d{4})-(\d{4})$/.exec(f.id);
      const href = Object.values(f.assets).find((a) => a.href.endsWith('_2_2056.tif'))?.href;
      if (!m || !href) continue;
      const key = `${m[2]}-${m[3]}`;
      const prev = tiles.get(key);
      // The configured year wins (one season for the whole circuit); otherwise the newest flight.
      const want = String(cfg.imageYear ?? '');
      const better = !prev || (m[1] === want && prev.year !== want) || (prev.year !== want && prev.year < m[1]);
      if (better) tiles.set(key, { year: m[1], href, ek: Number(m[2]), nk: Number(m[3]) });
    }
    url = d.links?.find((l) => l.rel === 'next')?.href;
  }
  return [...tiles.values()];
}

/** Renders the aerial photo over a local rectangle into an RGB image of w × h pixels. level 0 = 2 m, 1 = 4 m. */
async function aerial(rect, w, h, level, name) {
  const px = rect.w / w;
  const rgb = new Uint8Array(w * h * 3);
  const tiles = await imageTiles(rect.x0, rect.z0, rect.x0 + rect.w, rect.z0 + rect.h, name);
  const size = level === 0 ? 500 : 250;
  const res = 1000 / size;
  let done = 0;
  await pool(tiles, 8, async (t) => {
    const buf = await cached(`${name}-${t.ek}-${t.nk}-${t.year}.rgb`, async () => {
      const tiff = await fromUrl(t.href);
      const img = await tiff.getImage(level);
      return new Uint8Array(await img.readRGB({ interleave: true })); // readRGB converts the JPEG's YCbCr to RGB
    });
    // Output pixels whose centre falls in this 1 km tile, sampled bilinearly.
    const e0 = t.ek * 1000 - origin.E;
    const n1 = t.nk * 1000 + 1000;
    const xa = Math.max(0, Math.floor((e0 - rect.x0) / px));
    const xb = Math.min(w - 1, Math.ceil((e0 + 1000 - rect.x0) / px));
    const zTop = -(n1 - origin.N); // local z of the tile's north edge
    const ya = Math.max(0, Math.floor((zTop - rect.z0) / px));
    const yb = Math.min(h - 1, Math.ceil((zTop + 1000 - rect.z0) / px));
    for (let y = ya; y <= yb; y++) {
      const z = rect.z0 + (y + 0.5) * px;
      const fy = (z - zTop) / res - 0.5;
      if (fy < -0.5 || fy > size - 0.5) continue;
      for (let x = xa; x <= xb; x++) {
        const xl = rect.x0 + (x + 0.5) * px;
        const fx = (xl - e0) / res - 0.5;
        if (fx < -0.5 || fx > size - 0.5) continue;
        const ix = Math.max(0, Math.min(size - 2, Math.floor(fx)));
        const iy = Math.max(0, Math.min(size - 2, Math.floor(fy)));
        const u = Math.max(0, Math.min(1, fx - ix));
        const v = Math.max(0, Math.min(1, fy - iy));
        const o = (y * w + x) * 3;
        for (let c = 0; c < 3; c++) {
          const a = buf[(iy * size + ix) * 3 + c];
          const b = buf[(iy * size + ix + 1) * 3 + c];
          const cc = buf[((iy + 1) * size + ix) * 3 + c];
          const d = buf[((iy + 1) * size + ix + 1) * 3 + c];
          rgb[o + c] = Math.round((a * (1 - u) + b * u) * (1 - v) + (cc * (1 - u) + d * u) * v);
        }
      }
    }
    done++;
  });
  return { rgb, tiles: tiles.length, done };
}
function writeJpeg(file, rgb, w, h, quality) {
  const rgba = new Uint8Array(w * h * 4);
  for (let k = 0, q = 0; k < rgb.length; k += 3, q += 4) {
    rgba[q] = rgb[k];
    rgba[q + 1] = rgb[k + 1];
    rgba[q + 2] = rgb[k + 2];
    rgba[q + 3] = 255;
  }
  writeFileSync(join(OUT, file), jpeg.encode({ data: rgba, width: w, height: h }, quality).data);
}
const midRect = { x0: mid.x0 - 5, z0: mid.z0 - 5, w: mid.nx * 10, h: mid.nz * 10 };
const MID_PX = Math.min(4096, Math.ceil(Math.max(midRect.w, midRect.h) / 2));
const midW = Math.round((MID_PX * midRect.w) / Math.max(midRect.w, midRect.h));
const midH = Math.round((MID_PX * midRect.h) / Math.max(midRect.w, midRect.h));
const am = await aerial(midRect, midW, midH, 0, 'img2');
writeJpeg('ground-mid.jpg', am.rgb, midW, midH, 82);
log(`aerial mid: ${am.tiles} tiles → ${midW} × ${midH} px (${(midRect.w / midW).toFixed(2)} m/px) (${secs()})`);
const farRect = { x0: far.x0 - 20, z0: far.z0 - 20, w: far.nx * 40, h: far.nz * 40 };
const farW = 2048;
const farH = Math.round((2048 * farRect.h) / farRect.w);
const af = await aerial(farRect, farW, farH, 1, 'img4');
writeJpeg('ground-far.jpg', af.rgb, farW, farH, 80);
log(`aerial far: ${af.tiles} tiles → ${farW} × ${farH} px (${(farRect.w / farW).toFixed(1)} m/px) (${secs()})`);

// ---- 7. what stands along the road (M3): OSM features and tree tops -----------------------------------
// One Overpass query for the corridor (cached): buildings, single trees, barriers, railways, lamps, bus stops,
// crossings and place names, kept only near the road. Tree tops come from the NFI vegetation height model.
const ROUTE_HASH = new Map();
const RCELL = 50;
for (let k = 0; k < n; k++) {
  const x = pts[k][0] - origin.E;
  const z = -(pts[k][1] - origin.N);
  const key = `${Math.floor(x / RCELL)},${Math.floor(z / RCELL)}`;
  if (!ROUTE_HASH.has(key)) ROUTE_HASH.set(key, []);
  ROUTE_HASH.get(key).push(k);
}
/** Distance from (x, z) to the nearest route sample, and that sample's index (searches ±r cells). */
function routeNear(x, z, reach = 450) {
  const r = Math.ceil(reach / RCELL);
  const cx = Math.floor(x / RCELL);
  const cz = Math.floor(z / RCELL);
  let best = Infinity;
  let bk = -1;
  for (let dx = -r; dx <= r; dx++)
    for (let dz = -r; dz <= r; dz++) {
      const arr = ROUTE_HASH.get(`${cx + dx},${cz + dz}`);
      if (!arr) continue;
      for (const k of arr) {
        const d2 = (pts[k][0] - origin.E - x) ** 2 + (-(pts[k][1] - origin.N) - z) ** 2;
        if (d2 < best) {
          best = d2;
          bk = k;
        }
      }
    }
  return { d: Math.sqrt(best), k: bk };
}
const cor = (() => {
  const M2 = 450;
  const xs = pts.map((p) => p[0] - origin.E);
  const zs = pts.map((p) => -(p[1] - origin.N));
  const c = [
    [Math.min(...xs) - M2, Math.min(...zs) - M2],
    [Math.max(...xs) + M2, Math.min(...zs) - M2],
    [Math.min(...xs) - M2, Math.max(...zs) + M2],
    [Math.max(...xs) + M2, Math.max(...zs) + M2],
  ].map(([x, z]) => toWGS84(x + origin.E, origin.N - z));
  return `${Math.min(...c.map((q) => q[0])).toFixed(5)},${Math.min(...c.map((q) => q[1])).toFixed(5)},${Math.max(...c.map((q) => q[0])).toFixed(5)},${Math.max(...c.map((q) => q[1])).toFixed(5)}`;
})();
const featureQuery = `[out:json][timeout:180];(
way["building"](${cor});relation["building"](${cor});
node["natural"="tree"](${cor});
way["barrier"~"^(fence|hedge|wall|retaining_wall|guard_rail)$"](${cor});
way["railway"="rail"](${cor});
node["highway"~"^(street_lamp|bus_stop|crossing)$"](${cor});
node["place"~"^(village|town|hamlet|suburb)$"](${cor});
);out geom;`;
const fosm = JSON.parse(
  (
    await cached('features-osm.json', async () => {
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(OVERPASS[attempt % OVERPASS.length], { method: 'POST', body: `data=${encodeURIComponent(featureQuery)}`, headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' } }).catch((e) => ({ ok: false, status: e.message }));
        if (res.ok) {
          const body = new Uint8Array(await res.arrayBuffer());
          if (body[0] === 0x7b) return body; // JSON; an overloaded server may answer 200 with an XML error page
          res.why = `no JSON: ${Buffer.from(body.slice(0, 160)).toString('utf8').replace(/\s+/g, ' ')}`;
        }
        log(`Overpass ${OVERPASS[attempt % OVERPASS.length]}: ${res.why ?? res.status}`);
        if (attempt >= 5) throw new Error(`Overpass ${res.status}`);
        await new Promise((r) => setTimeout(r, 15000 * (attempt + 1)));
      }
    })
  ).toString('utf8'),
);
const r1 = (v) => Math.round(v * 10) / 10;
const ringArea = (r) => {
  let a = 0;
  for (let k = 0; k < r.length; k++) a += r[k][0] * r[(k + 1) % r.length][1] - r[(k + 1) % r.length][0] * r[k][1];
  return a / 2;
};
const features = { buildings: [], trees: [], barriers: [], rail: [], lamps: [], busStops: [], crossings: [], places: [] };
const num = (v) => {
  const f = parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(f) ? f : null;
};
for (const e of fosm.elements) {
  const t = e.tags ?? {};
  if (e.type === 'node') {
    const [x, z] = toLocal(e);
    const near = routeNear(x, z, 1500);
    if (t.natural === 'tree' && near.d < 150) features.trees.push([r1(x), r1(z)]);
    else if (t.highway === 'street_lamp' && near.d < 40) features.lamps.push([r1(x), r1(z)]);
    else if (t.highway === 'bus_stop' && near.d < 40) features.busStops.push([r1(x), r1(z), String(t.name ?? '').slice(0, 40)]);
    else if (t.highway === 'crossing' && near.d < 4) features.crossings.push(Math.round(near.k * STEP * 10) / 10);
    else if (t.place && near.d < 1500 && t.name) features.places.push({ name: String(t.name).slice(0, 40), kind: t.place, x: r1(x), z: r1(z) });
    continue;
  }
  let ring = null;
  if (e.type === 'way' && e.geometry?.length >= 2) ring = e.geometry.map(toLocal);
  else if (e.type === 'relation') {
    const outer = rings((e.members ?? []).filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry?.length >= 2).map((m) => m.geometry.map(toLocal)));
    ring = outer.sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)))[0] ?? null;
  }
  if (!ring) continue;
  const minD = Math.min(...ring.map(([x, z]) => routeNear(x, z, 500).d));
  if (t.building) {
    if (minD > 400) continue;
    if (ring.length > 3 && Math.hypot(ring[0][0] - ring.at(-1)[0], ring[0][1] - ring.at(-1)[1]) < 0.01) ring = ring.slice(0, -1);
    const area = Math.abs(ringArea(ring));
    if (ring.length < 3 || area < 8 || area > 20000 || minD < 4.5) continue; // tiny, huge, or on the road
    if (ringArea(ring) < 0) ring.reverse(); // one winding for all
    features.buildings.push({ p: ring.map(([x, z]) => [r1(x), r1(z)]), h: num(t.height), lv: num(t['building:levels']), t: String(t.building).slice(0, 20), roof: t['roof:shape'] ?? null });
  } else if (t.barrier && minD < 60) features.barriers.push({ k: t.barrier, p: ring.map(([x, z]) => [r1(x), r1(z)]) });
  else if (t.railway === 'rail' && minD < 300) features.rail.push(ring.map(([x, z]) => [r1(x), r1(z)]));
}
features.crossings.sort((a, b) => a - b);
log(`features: ${features.buildings.length} buildings, ${features.trees.length} OSM trees, ${features.barriers.length} barriers, ${features.rail.length} rail ways, ${features.lamps.length} lamps, ${features.busStops.length} bus stops, ${features.crossings.length} crossings, ${features.places.length} places (${secs()})`);

// Tree tops from the NFI vegetation height model (BAFU, lidar): the 1 m level, read in 512 m blocks along the
// corridor (±150 m). Each block takes the newest lidar year that has data there.
const vhmYears = [];
{
  const d = await getJson(`${STAC}/collections/ch.bafu.landesforstinventar-vegetationshoehenmodell_lidar/items?limit=100`, 'vhm-items.json');
  for (const f of d.features) {
    const href = Object.values(f.assets).find((a) => a.href.endsWith('.tif'))?.href;
    const y = /_(\d{4})$/.exec(f.id)?.[1];
    if (href && y) vhmYears.push({ year: y, href });
  }
  vhmYears.sort((a, b) => b.year.localeCompare(a.year));
}
const VHM_BLOCK = 512;
const vhmBlocks = new Set();
for (let k = 0; k < n; k += 4)
  for (const [dx, dz] of [
    [0, 0],
    [150, 0],
    [-150, 0],
    [0, 150],
    [0, -150],
  ]) {
    const E = pts[k][0] + dx;
    const N = pts[k][1] + dz;
    vhmBlocks.add(`${Math.floor(E / VHM_BLOCK)},${Math.floor(N / VHM_BLOCK)}`);
  }
const vhmImgs = new Map();
const vhmImage = (y) => {
  if (!vhmImgs.has(y.year)) vhmImgs.set(y.year, fromUrl(y.href).then(async (tf) => ({ img: await tf.getImage(1), base: await tf.getImage(0) })));
  return vhmImgs.get(y.year);
};
const treeTops = [];
let vhmUsed = {};
await pool([...vhmBlocks], 4, async (key) => {
  const [bx, by] = key.split(',').map(Number);
  const PAD = 4;
  const W = VHM_BLOCK + 2 * PAD;
  let grid = null;
  for (const y of vhmYears) {
    const buf = await cached(`vhm-${y.year}-${bx}-${by}.f32`, async () => {
      const { img, base } = await vhmImage(y);
      const [ox, oy] = base.getOrigin(); // the 1 m level shares the origin; pixels are 1 m
      const c0 = Math.round(bx * VHM_BLOCK - ox) - PAD;
      const r0 = Math.round(oy - (by + 1) * VHM_BLOCK) - PAD;
      const [data] = await img.readRasters({ window: [c0, r0, c0 + W, r0 + W] });
      return new Uint8Array(new Float32Array(data).buffer);
    });
    const f = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    let valid = 0;
    for (let q = 0; q < f.length; q += 97) if (f[q] > -1 && f[q] < 100) valid++;
    if (valid > (f.length / 97) * 0.5) {
      grid = f;
      vhmUsed[y.year] = (vhmUsed[y.year] ?? 0) + 1;
      break;
    }
  }
  if (!grid) return;
  const at = (i, j) => {
    const v = grid[j * W + i];
    return v > -1 && v < 100 ? v : 0;
  };
  for (let j = PAD; j < PAD + VHM_BLOCK; j++)
    for (let i = PAD; i < PAD + VHM_BLOCK; i++) {
      const h = at(i, j);
      if (h < 4) continue;
      const rad = h > 15 ? 3 : 2; // bigger trees have bigger crowns
      let top = true;
      for (let dj = -rad; dj <= rad && top; dj++)
        for (let di = -rad; di <= rad; di++) {
          if (!di && !dj) continue;
          const o = at(i + di, j + dj);
          if (o > h || (o === h && (dj < 0 || (dj === 0 && di < 0)))) {
            top = false;
            break;
          }
        }
      if (!top) continue;
      const E = bx * VHM_BLOCK + (i - PAD) + 0.5;
      const N = (by + 1) * VHM_BLOCK - (j - PAD) - 0.5;
      const x = E - origin.E;
      const z = -(N - origin.N);
      const near = routeNear(x, z, 200);
      if (near.d < 4.5 || near.d > 150) continue;
      treeTops.push([x, z, h]);
    }
});
{
  const arr = new Int16Array(treeTops.length * 3);
  treeTops.forEach(([x, z, h], q) => {
    arr[q * 3] = Math.round(x * 2);
    arr[q * 3 + 1] = Math.round(z * 2);
    arr[q * 3 + 2] = Math.round(h * 4);
  });
  writeFileSync(join(OUT, 'trees.bin'), new Uint8Array(arr.buffer));
}
writeFileSync(join(OUT, 'features.json'), JSON.stringify(features));
log(`tree tops: ${treeTops.length} within 150 m of the road (${vhmBlocks.size} blocks of 512 m; lidar years used ${JSON.stringify(vhmUsed)}) (${secs()})`);

// ---- 8. write the pack -----------------------------------------------------------------------------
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
  credits: 'Heights and aerial photos: swissALTI3D, swissALTIRegio, SWISSIMAGE © swisstopo. Tree heights: NFI vegetation height model © BAFU/WSL. Route, land use, buildings: © OpenStreetMap contributors (ODbL), routed with OSRM.',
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
  landcover: { file: 'landcover.bin', classes: LAND_CLASSES, areaKm2: landStats },
  features: { file: 'features.json', counts: Object.fromEntries(Object.entries(features).map(([k, v]) => [k, v.length])) },
  trees: { file: 'trees.bin', count: treeTops.length, format: 'Int16 x·2, z·2, height·4 per tree', lidarYears: vhmUsed },
  ground: {
    mid: { file: 'ground-mid.jpg', x0: midRect.x0, z0: midRect.z0, w: midRect.w, h: midRect.h, px: [midW, midH] },
    far: { file: 'ground-far.jpg', x0: farRect.x0, z0: farRect.z0, w: farRect.w, h: farRect.h, px: [farW, farH] },
  },
};
writeFileSync(join(OUT, 'circuit.json'), JSON.stringify(pack));
writeFileSync(
  join(OUT, 'README.md'),
  `# ${cfg.name}: circuit pack\n\nBuilt ${pack.built} by \`tools/circuit/build.mjs\` from \`tools/circuit/${id}.json\`.\n\n` +
    `- \`circuit.json\`: the route (samples every ${STEP.toFixed(2)} m, local metres around LV95 E ${origin.E} / N ${origin.N}, x east, z south, y = height above sea level), grid descriptions, lake level\n` +
    `- \`mid.bin\`, \`far.bin\`: terrain heights as 16-bit values between each grid's min and max (10 m and 40 m)\n` +
    `- \`lake.bin\`: one bit per mid-grid cell that is lake surface\n` +
    `- \`landcover.bin\`: one land-use class per mid-grid cell (${LAND_CLASSES.join(', ')})\n` +
    `- \`ground-mid.jpg\`, \`ground-far.jpg\`: aerial colour (SWISSIMAGE), north up\n` +
    `- \`features.json\`: buildings, single trees, barriers, railways, lamps, bus stops, crossings and places near the road (OSM)\n` +
    `- \`trees.bin\`: tree tops within 150 m of the road from the NFI vegetation height model (BAFU)\n\n` +
    `Sources and licences:\n\n` +
    `- Heights and aerial photos: swissALTI3D, swissALTIRegio, SWISSIMAGE, © swisstopo (free geodata, source must be named).\n` +
    `- Tree heights: NFI vegetation height model, © BAFU / WSL (Swiss National Forest Inventory), free geodata.\n` +
    `- Route and land use: © OpenStreetMap contributors. The route geometry and the land-cover grid are derived from OpenStreetMap and are available under the Open Database Licence (ODbL) 1.0.\n`,
);
const sizes = ['circuit.json', 'mid.bin', 'far.bin', 'lake.bin', 'landcover.bin', 'ground-mid.jpg', 'ground-far.jpg', 'features.json', 'trees.bin'].filter((f) => existsSync(join(OUT, f))).map((f) => [f, readFileSync(join(OUT, f)).length]);
log(`pack: ${sizes.map(([f, s]) => `${f} ${(s / 1024).toFixed(0)} KB`).join(', ')}; total ${(sizes.reduce((a, [, s]) => a + s, 0) / 1048576).toFixed(2)} MB (${secs()})`);
