// Loads a circuit pack built by tools/circuit/build.mjs (plan 03, §6.9): the route as a smooth closed road line,
// the terrain grids (10 m around the loop, 40 m to the horizon) and the lake.
import * as THREE from 'three';
import { Path } from './path.js';

const STEP = 1.5; // m between road samples for drawing

async function fetchBin(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** A height grid: 16-bit values between min and max, cell centres from (x0, z0), x east, z south. */
export function makeGrid(meta, bytes) {
  const q = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  const h = new Float32Array(q.length);
  const span = meta.max - meta.min;
  for (let k = 0; k < q.length; k++) h[k] = meta.min + (q[k] / 65535) * span;
  const { nx, nz, x0, z0, cell } = meta;
  return {
    ...meta,
    h,
    minX: x0,
    maxX: x0 + (nx - 1) * cell,
    minZ: z0,
    maxZ: z0 + (nz - 1) * cell,
    /** Bilinear height; clamped at the edges. */
    at(x, z) {
      const fx = Math.min(nx - 1.0001, Math.max(0, (x - x0) / cell));
      const fz = Math.min(nz - 1.0001, Math.max(0, (z - z0) / cell));
      const i = Math.floor(fx);
      const j = Math.floor(fz);
      const u = fx - i;
      const v = fz - j;
      const a = h[j * nx + i];
      const b = h[j * nx + i + 1];
      const c = h[(j + 1) * nx + i];
      const d = h[(j + 1) * nx + i + 1];
      return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
    },
    inside: (x, z) => x >= x0 && z >= z0 && x <= x0 + (nx - 1) * cell && z <= z0 + (nz - 1) * cell,
  };
}

/** The route for the physics: the same interface as lib/routes.js, read from the drawn road line. */
function routeFromPath(path, meta) {
  let minEle = Infinity;
  let maxEle = -Infinity;
  let gain = 0;
  for (let i = 0; i < path.n; i++) {
    minEle = Math.min(minEle, path.ys[i]);
    maxEle = Math.max(maxEle, path.ys[i]);
    const dh = path.ys[(i + 1) % path.n] - path.ys[i];
    if (dh > 0) gain += dh;
  }
  const idx = (d) => path.wrap(d) / path.step;
  return {
    id: meta.id,
    name: meta.name,
    about: meta.about,
    length: path.length,
    closed: true,
    gain: Math.round(gain),
    minEle,
    maxEle,
    gradeAt: (d) => Math.max(-0.25, Math.min(0.25, path.grade[Math.floor(idx(d)) % path.n])),
    eleAt(d) {
      const f = idx(d);
      const i = Math.floor(f) % path.n;
      const j = (i + 1) % path.n;
      return path.ys[i] + (f - Math.floor(f)) * (path.ys[j] - path.ys[i]);
    },
  };
}

const routeCache = new Map();
/**
 * Just the route of a circuit (circuit.json, ~100 KB): the smooth closed road line and the profile for the physics.
 * Cached per pack, so the ride and the 3D world share one copy.
 */
export function loadCircuitRoute(base) {
  if (!routeCache.has(base))
    routeCache.set(
      base,
      (async () => {
        const meta = await (await fetch(`${base}circuit.json`)).json();
        // The road line: a smooth closed curve through the 5 m samples, resampled every ~1.5 m by arc length.
        const r = meta.route;
        const ctrl = r.x.map((x, i) => new THREE.Vector3(x, r.y[i], r.z[i]));
        const curve = new THREE.CatmullRomCurve3(ctrl, true, 'centripetal');
        curve.arcLengthDivisions = ctrl.length * 8;
        const total = curve.getLength();
        const n = Math.round(total / STEP);
        const pts = curve.getSpacedPoints(n).slice(0, n);
        const path = new Path(
          Float64Array.from(pts, (p) => p.x),
          Float64Array.from(pts, (p) => p.y),
          Float64Array.from(pts, (p) => p.z),
          total / n,
          true,
        );
        return { meta, path, route: routeFromPath(path, meta) };
      })(),
    );
  return routeCache.get(base);
}

export async function loadCircuitPack(base, onProgress = () => {}) {
  onProgress('Loading the circuit…');
  const { meta, path, route } = await loadCircuitRoute(base);
  onProgress('Loading the terrain…');
  const [midBytes, farBytes, lakeBytes] = await Promise.all([fetchBin(base + meta.mid.file), fetchBin(base + meta.far.file), meta.lake ? fetchBin(base + meta.lake.file) : null]);
  const mid = makeGrid(meta.mid, midBytes);
  const far = makeGrid(meta.far, farBytes);

  // Land cover (one class per 10 m cell) and the aerial colour images, if the pack has them.
  let land = null;
  if (meta.landcover) {
    onProgress('Loading the land cover…');
    const bytes = await fetchBin(base + meta.landcover.file);
    const { nx, nz, x0, z0, cell } = meta.mid;
    const texture = new THREE.DataTexture(bytes, nx, nz, THREE.RedFormat, THREE.UnsignedByteType);
    texture.unpackAlignment = 1;
    texture.magFilter = texture.minFilter = THREE.NearestFilter;
    texture.needsUpdate = true;
    land = {
      classes: meta.landcover.classes,
      texture,
      x0: x0 - cell / 2,
      z0: z0 - cell / 2,
      w: nx * cell,
      h: nz * cell,
      /** Land class at (x, z): 0 meadow, 1 forest, 2 farmland, 3 built-up, 4 water, … */
      at(x, z) {
        const i = Math.round((x - x0) / cell);
        const j = Math.round((z - z0) / cell);
        return i < 0 || j < 0 || i >= nx || j >= nz ? 0 : bytes[j * nx + i];
      },
    };
  }
  let ground = null;
  if (meta.ground) {
    onProgress('Loading the aerial photos…');
    const load = (file) => new Promise((res, rej) => new THREE.TextureLoader().load(base + file, res, undefined, rej));
    const [midTex, farTex] = await Promise.all([load(meta.ground.mid.file), load(meta.ground.far.file)]);
    for (const t of [midTex, farTex]) {
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    }
    ground = { mid: { ...meta.ground.mid, texture: midTex }, far: { ...meta.ground.far, texture: farTex } };
  }

  // What stands along the road (M3).
  let features = null;
  let trees = null;
  if (meta.features) {
    onProgress('Loading houses and trees…');
    const [f, t] = await Promise.all([fetch(base + meta.features.file).then((r) => r.json()), meta.trees ? fetchBin(base + meta.trees.file) : null]);
    features = f;
    trees = t ? new Int16Array(t.buffer, t.byteOffset, t.byteLength / 2) : null;
  }

  let lake = null;
  if (meta.lake) {
    const { nx, nz, x0, z0, cell } = meta.mid;
    const isLake = (i, j) => i >= 0 && j >= 0 && i < nx && j < nz && (lakeBytes[(j * nx + i) >> 3] >> ((j * nx + i) & 7)) & 1;
    lake = {
      level: meta.lake.level,
      isLake,
      /** Is (x, z) over the lake (nearest mid-grid cell)? */
      at: (x, z) => isLake(Math.round((x - x0) / cell), Math.round((z - z0) / cell)),
    };
  }
  return { meta, path, route, mid, far, lake, land, ground, features, trees };
}
