// What stands along the road (plan 03, §6.5, §6.6, §6.6b; milestone M3), built from a circuit pack's
// features.json (OpenStreetMap) and trees.bin (NFI vegetation height model):
//   - houses: OSM footprints. Small, roughly rectangular ones become a box with a gable roof (ridge along the long
//     side, as golden-hour-ride does, MIT); others are extruded with a flat roof. Merged per 1 km chunk.
//   - trees: real tree tops near the road (conifers and broadleaves, instanced per chunk), plus forest filled in
//     further out from the land cover. Hidden beyond ~700 m, where the aerial photo shows the canopy.
//   - roadside: railway (ballast, rails, masts), fences, hedges, walls and guard rails, street lamps, bus stop
//     signs, yellow zebra crossings, village entry and exit signs.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makePose } from './path.js';

const rand = (i, k = 0) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
};
const CHUNK = 1000;

/** Distance to the road up to ~600 m (coarse: road samples every ~10 m in 100 m cells). */
function routeDistance(path) {
  const cell = 100;
  const hash = new Map();
  const every = Math.max(1, Math.round(10 / path.step));
  for (let i = 0; i < path.n; i += every) {
    const k = `${Math.floor(path.xs[i] / cell)},${Math.floor(path.zs[i] / cell)}`;
    if (!hash.has(k)) hash.set(k, []);
    hash.get(k).push(i);
  }
  return (x, z) => {
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    let best = Infinity;
    for (let dx = -6; dx <= 6; dx++)
      for (let dz = -6; dz <= 6; dz++) {
        const arr = hash.get(`${cx + dx},${cz + dz}`);
        if (!arr) continue;
        for (const i of arr) best = Math.min(best, (path.xs[i] - x) ** 2 + (path.zs[i] - z) ** 2);
      }
    return Math.sqrt(best);
  };
}
const chunkKey = (x, z, size = CHUNK) => `${Math.floor(x / size)},${Math.floor(z / size)}`;

// ---- houses ------------------------------------------------------------------------------------
function wallTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#e9e5df'; // a little plaster texture
  for (let i = 0; i < 300; i++) g.fillRect(Math.random() * 128, Math.random() * 128, 2, 2);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 14, 14); // plain corner: roofs and gable ends sample here
  g.fillStyle = '#6b5a48'; // window frame
  g.fillRect(38, 34, 54, 60);
  g.fillStyle = '#2b3340'; // glass
  g.fillRect(42, 38, 46, 52);
  g.fillStyle = '#8a8f96';
  g.fillRect(64, 38, 2, 52);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}
const PLASTER = [0xf2ede3, 0xe9e1d0, 0xf5f2ec, 0xdcd6cb, 0xe8d9bf, 0xcfc6b8];
const WOOD = 0x8a6440;
const ROOFS = [0x8e3b22, 0x7a3420, 0x9c4a2a, 0x5b5b5e, 0x6e4a32];

/** Smallest rectangle around a footprint, trying each wall's direction (golden-hour-ride's best_box, MIT). */
function bestBox(p) {
  let best = null;
  for (let k = 0; k < p.length; k++) {
    const [x1, z1] = p[k];
    const [x2, z2] = p[(k + 1) % p.length];
    const L = Math.hypot(x2 - x1, z2 - z1);
    if (L < 0.5) continue;
    const ux = (x2 - x1) / L;
    const uz = (z2 - z1) / L;
    const us = p.map(([x, z]) => x * ux + z * uz);
    const vs = p.map(([x, z]) => -x * uz + z * ux);
    const w = Math.max(...us) - Math.min(...us);
    const d = Math.max(...vs) - Math.min(...vs);
    if (!best || w * d < best.area) {
      const cu = (Math.max(...us) + Math.min(...us)) / 2;
      const cv = (Math.max(...vs) + Math.min(...vs)) / 2;
      best = { area: w * d, cx: cu * ux - cv * uz, cz: cu * uz + cv * ux, w, d, ux, uz };
    }
  }
  if (best && best.w < best.d) best = { ...best, w: best.d, d: best.w, ux: -best.uz, uz: best.ux };
  return best;
}
const polyArea = (p) => {
  let a = 0;
  for (let k = 0; k < p.length; k++) a += p[k][0] * p[(k + 1) % p.length][1] - p[(k + 1) % p.length][0] * p[k][1];
  return Math.abs(a / 2);
};
function wallHeight(b, i) {
  if (b.h) return Math.max(2.5, b.h * 0.75);
  if (b.lv) return b.lv * 2.9 + 0.4;
  const t = b.t;
  if (['garage', 'garages', 'shed', 'hut', 'carport', 'roof', 'greenhouse', 'kiosk'].includes(t)) return 2.6;
  if (['barn', 'farm_auxiliary', 'stable', 'cowshed', 'agricultural'].includes(t)) return 5.5;
  if (['church', 'chapel'].includes(t)) return 11;
  if (['industrial', 'warehouse', 'commercial', 'retail', 'office'].includes(t)) return 8 + rand(i) * 4;
  if (['apartments', 'school', 'hotel', 'public'].includes(t)) return 9 + rand(i) * 4;
  return 5.4 + rand(i, 3) * 1.6; // houses: about two storeys
}

/** Collects triangles with position, normal, uv and colour for one merged mesh. */
class Batch {
  constructor() {
    this.p = [];
    this.n = [];
    this.uv = [];
    this.c = [];
  }
  tri(a, b, c, ua, ub, uc, col) {
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let nx = e1[1] * e2[2] - e1[2] * e2[1];
    let ny = e1[2] * e2[0] - e1[0] * e2[2];
    let nz = e1[0] * e2[1] - e1[1] * e2[0];
    const L = Math.hypot(nx, ny, nz) || 1;
    nx /= L;
    ny /= L;
    nz /= L;
    for (const [v, u] of [
      [a, ua],
      [b, ub],
      [c, uc],
    ]) {
      this.p.push(v[0], v[1], v[2]);
      this.n.push(nx, ny, nz);
      this.uv.push(u[0], u[1]);
      this.c.push(col.r, col.g, col.b);
    }
  }
  quad(a, b, c, d, ua, ub, uc, ud, col) {
    this.tri(a, b, c, ua, ub, uc, col);
    this.tri(a, c, d, ua, uc, ud, col);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.computeBoundingSphere();
    return g;
  }
}
const PLAIN = [0.04, 0.96]; // the texture's plain corner

/** Walls along a closed ring from base to top (outward faces for a counter-clockwise ring in x/z). */
function addWalls(batch, ring, base, top, col, windows) {
  let run = 0;
  for (let k = 0; k < ring.length; k++) {
    const [x1, z1] = ring[k];
    const [x2, z2] = ring[(k + 1) % ring.length];
    const L = Math.hypot(x2 - x1, z2 - z1);
    if (L < 0.05) continue;
    const u0 = run / 3;
    const u1 = (run + L) / 3;
    const v1 = (top - base) / 2.9;
    const uv = windows ? [[u0, 0], [u1, 0], [u1, v1], [u0, v1]] : [PLAIN, PLAIN, PLAIN, PLAIN];
    batch.quad([x1, base, z1], [x1, top, z1], [x2, top, z2], [x2, base, z2], uv[0], uv[3], uv[2], uv[1], col);
    run += L;
  }
}

/**
 * Is (x, z) in the water? On the lake (its 10 m cells), on the lake shore where the drawn ground lies below the
 * water surface, or (with rivers) in an OpenStreetMap water area such as a river or pond.
 */
export function waterTest({ lake = null, landAt = null, heightAt }) {
  const nearLake = (x, z) => {
    for (let dx = -20; dx <= 20; dx += 10) for (let dz = -20; dz <= 20; dz += 10) if (lake.at(x + dx, z + dz)) return true;
    return false;
  };
  return (x, z) => (lake != null && (lake.at(x, z) || (nearLake(x, z) && heightAt(x, z) < lake.level + 0.1))) || landAt?.(x, z) === 4;
}

/** Houses; wet(x, z) (optional) leaves out those standing in the water. */
export function buildBuildings(scene, buildings, { heightAt, wet = null }) {
  const tex = wallTexture();
  const mat = new THREE.MeshLambertMaterial({ map: tex, vertexColors: true, side: THREE.DoubleSide });
  const batches = new Map();
  const col = new THREE.Color();
  const roofCol = new THREE.Color();
  let gables = 0;
  let skipped = 0;
  buildings.forEach((b, i) => {
    let ring = b.p;
    const area = polyArea(ring);
    const cx = ring.reduce((s, q) => s + q[0], 0) / ring.length;
    const cz = ring.reduce((s, q) => s + q[1], 0) / ring.length;
    if (wet && wet(cx, cz)) {
      skipped++;
      return;
    }
    const ground = Math.min(...ring.map(([x, z]) => heightAt(x, z)));
    const base = ground - 0.4;
    const wallH = wallHeight(b, i);
    const top = ground + wallH;
    const key = chunkKey(cx, cz);
    if (!batches.has(key)) batches.set(key, new Batch());
    const batch = batches.get(key);
    const wooden = ['barn', 'farm_auxiliary', 'stable', 'shed', 'hut', 'cowshed'].includes(b.t) || rand(i, 9) < 0.08;
    col.set(wooden ? WOOD : PLASTER[Math.floor(rand(i, 1) * PLASTER.length)]);
    roofCol.set(ROOFS[Math.floor(rand(i, 2) * ROOFS.length)]);
    const box = bestBox(ring);
    const rectangular = box && area / box.area > 0.78;
    const flatTag = b.roof === 'flat';
    const gable = !flatTag && box && rectangular && area < 900 && wallH < 14 && !['industrial', 'warehouse', 'commercial', 'retail', 'garages'].includes(b.t);
    if (gable) {
      gables++;
      // Box walls on the best-fit rectangle, a gable roof with 0.5 m overhang, ridge along the long side.
      const { w, d, ux, uz } = box;
      const vx = -uz;
      const vz = ux;
      const corner = (su, sv, ext = 0) => [box.cx + ux * su * (w / 2 + ext) + vx * sv * (d / 2 + ext), box.cz + uz * su * (w / 2 + ext) + vz * sv * (d / 2 + ext)];
      const rect = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
      addWalls(batch, rect, base, top, col, !wooden);
      const pitch = Math.tan(((32 + rand(i, 4) * 12) * Math.PI) / 180);
      const ridgeY = top + (d / 2 + 0.5) * pitch;
      const e = 0.5;
      const [a1, a2, a3, a4] = [corner(-1, -1, e), corner(1, -1, e), corner(1, 1, e), corner(-1, 1, e)];
      const r1 = [box.cx - ux * (w / 2 + e), ridgeY, box.cz - uz * (w / 2 + e)];
      const r2 = [box.cx + ux * (w / 2 + e), ridgeY, box.cz + uz * (w / 2 + e)];
      const eave = top - 0.25;
      // two roof planes
      batch.quad([a1[0], eave, a1[1]], [a2[0], eave, a2[1]], r2, r1, PLAIN, PLAIN, PLAIN, PLAIN, roofCol);
      batch.quad([a3[0], eave, a3[1]], [a4[0], eave, a4[1]], r1, r2, PLAIN, PLAIN, PLAIN, PLAIN, roofCol);
      // gable ends (wall colour)
      const g1 = corner(-1, -1);
      const g2 = corner(-1, 1);
      const g3 = corner(1, 1);
      const g4 = corner(1, -1);
      batch.tri([g1[0], top, g1[1]], [g2[0], top, g2[1]], [box.cx - ux * (w / 2), ridgeY - 0.5 * pitch, box.cz - uz * (w / 2)], PLAIN, PLAIN, PLAIN, col);
      batch.tri([g3[0], top, g3[1]], [g4[0], top, g4[1]], [box.cx + ux * (w / 2), ridgeY - 0.5 * pitch, box.cz + uz * (w / 2)], PLAIN, PLAIN, PLAIN, col);
    } else {
      addWalls(batch, ring, base, top, col, !wooden && wallH > 3);
      // Flat roof: triangulate the footprint.
      const pts2 = ring.map(([x, z]) => new THREE.Vector2(x, z));
      const tris = THREE.ShapeUtils.triangulateShape(pts2, []);
      const roofGrey = new THREE.Color(0x6d6a66);
      for (const [a, bb, c] of tris) batch.tri([ring[a][0], top, ring[a][1]], [ring[c][0], top, ring[c][1]], [ring[bb][0], top, ring[bb][1]], PLAIN, PLAIN, PLAIN, roofGrey);
    }
  });
  const group = new THREE.Group();
  for (const batch of batches.values()) {
    const m = new THREE.Mesh(batch.geometry(), mat);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
  }
  scene.add(group);
  return { group, count: buildings.length - skipped, skipped, gables, chunks: batches.size };
}

// ---- trees -------------------------------------------------------------------------------------
function treeGeometry(kind) {
  const trunk = new THREE.CylinderGeometry(0.03, 0.045, 0.35, 5).translate(0, 0.175, 0);
  const crown = kind === 'conifer' ? new THREE.ConeGeometry(0.2, 0.8, 7).translate(0, 0.6, 0) : new THREE.IcosahedronGeometry(0.3, 0).scale(1, 1.15, 1).translate(0, 0.62, 0);
  const paint = (g, hex) => {
    const c = new THREE.Color(hex);
    const arr = new Float32Array(g.attributes.position.count * 3);
    for (let k = 0; k < arr.length; k += 3) arr.set([c.r, c.g, c.b], k);
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g.toNonIndexed();
  };
  return mergeGeometries([paint(trunk.toNonIndexed(), 0x5a4330), paint(crown.toNonIndexed(), kind === 'conifer' ? 0x2c4a26 : 0x3f6a2c)]);
}

/**
 * trees: Int16Array [x·2, z·2, h·4, …] of real tree tops near the road. Forest further out is filled from the
 * land cover (class 1) between 150 and 450 m from the road. update(camera) hides chunks beyond `far` metres.
 */
export function buildTrees(scene, trees, { heightAt, landAt, path, area, far = 600, wet = null }) {
  let list = [];
  for (let k = 0; k < trees.length; k += 3) list.push([trees[k] / 2, trees[k + 1] / 2, trees[k + 2] / 4]);
  if (wet) list = list.filter(([x, z]) => !wet(x, z)); // no trees standing in the water
  const real = list.length;
  // Forest beyond the measured corridor, from the land cover, so forests don't end abruptly at 150 m.
  if (landAt && area) {
    const dist = routeDistance(path);
    let i = 0;
    for (let x = area.minX; x < area.maxX; x += 13)
      for (let z = area.minZ; z < area.maxZ; z += 13) {
        i++;
        const jx = x + (rand(i, 5) - 0.5) * 11;
        const jz = z + (rand(i, 6) - 0.5) * 11;
        if (landAt(jx, jz) !== 1 || (wet && wet(jx, jz))) continue;
        const d = dist(jx, jz);
        if (d >= 150 && d < 450) list.push([jx, jz, 18 + rand(i, 7) * 14]);
      }
  }
  const geos = { conifer: treeGeometry('conifer'), broadleaf: treeGeometry('broadleaf') };
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const chunks = new Map();
  list.forEach((t, i) => {
    const kind = (landAt && landAt(t[0], t[1]) === 1 ? rand(i, 8) < 0.7 : rand(i, 8) < 0.3) ? 'conifer' : 'broadleaf';
    const key = `${chunkKey(t[0], t[1], 500)}|${kind}`;
    if (!chunks.has(key)) chunks.set(key, []);
    chunks.get(key).push(t);
  });
  const group = new THREE.Group();
  const meshes = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const col = new THREE.Color();
  for (const [key, ts] of chunks) {
    const kind = key.split('|')[1];
    const mesh = new THREE.InstancedMesh(geos[kind], mat, ts.length);
    let sx = 0;
    let sz = 0;
    ts.forEach(([x, z, h], i) => {
      q.setFromAxisAngle(up, rand(i + x, 11) * Math.PI * 2);
      const w = h * (kind === 'conifer' ? 0.9 + rand(i, 12) * 0.3 : 1 + rand(i, 12) * 0.4);
      m.compose(new THREE.Vector3(x, heightAt(x, z) - 0.2, z), q, new THREE.Vector3(w, h, w));
      mesh.setMatrixAt(i, m);
      col.setHSL(0.27 + rand(i, 13) * 0.06, 0.35 + rand(i, 14) * 0.2, 0.42 + rand(i, 15) * 0.2);
      mesh.setColorAt(i, col);
      sx += x;
      sz += z;
    });
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    meshes.push({ mesh, cx: sx / ts.length, cz: sz / ts.length });
    group.add(mesh);
  }
  scene.add(group);
  return {
    group,
    count: list.length,
    real,
    update(cam) {
      for (const c of meshes) c.mesh.visible = Math.hypot(cam.x - c.cx, cam.z - c.cz) < far + 360;
    },
  };
}

// ---- roadside ----------------------------------------------------------------------------------
/** A ribbon along a polyline at height offsets above the ground (both sides, so it shows from anywhere). */
function polyRibbon(batch, line, heightAt, offA, offB, yA, yB, col, step = 2) {
  const pts = [];
  for (let k = 0; k < line.length - 1; k++) {
    const [x1, z1] = line[k];
    const [x2, z2] = line[k + 1];
    const L = Math.hypot(x2 - x1, z2 - z1);
    const n = Math.max(1, Math.ceil(L / step));
    for (let s = 0; s < n; s++) pts.push([x1 + ((x2 - x1) * s) / n, z1 + ((z2 - z1) * s) / n]);
  }
  pts.push(line.at(-1));
  for (let k = 0; k < pts.length - 1; k++) {
    const [x1, z1] = pts[k];
    const [x2, z2] = pts[k + 1];
    const L = Math.hypot(x2 - x1, z2 - z1) || 1;
    const rx = -(z2 - z1) / L;
    const rz = (x2 - x1) / L;
    const g1 = heightAt(x1, z1);
    const g2 = heightAt(x2, z2);
    const A = (x, z, g, o, y) => [x + rx * o, g + y, z + rz * o];
    const a = A(x1, z1, g1, offA, yA);
    const b = A(x2, z2, g2, offA, yA);
    const c = A(x2, z2, g2, offB, yB);
    const d = A(x1, z1, g1, offB, yB);
    batch.quad(a, b, c, d, PLAIN, PLAIN, PLAIN, PLAIN, col);
    batch.quad(a, d, c, b, PLAIN, PLAIN, PLAIN, PLAIN, col);
  }
  return pts;
}

function signTexture(lines, { bg, fg, stripe = null, w = 512, h = 192 }) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.strokeStyle = fg;
  g.lineWidth = 8;
  g.strokeRect(10, 10, w - 20, h - 20);
  g.fillStyle = fg;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `700 ${Math.round(h * 0.38)}px system-ui, "Segoe UI", sans-serif`;
  g.fillText(lines[0], w / 2, h / 2, w - 50);
  if (stripe) {
    g.strokeStyle = stripe;
    g.lineWidth = 16;
    g.beginPath();
    g.moveTo(30, h - 25);
    g.lineTo(w - 30, 25);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function buildRoadside(scene, features, { path, heightAt, landAt, roadHalf = 3 }) {
  const group = new THREE.Group();
  const flat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const batch = new Batch();
  const C = (hex) => new THREE.Color(hex);
  const pose = makePose();
  const counts = {};

  // Railway: ballast, two rails, a mast every ~50 m.
  const masts = [];
  for (const line of features.rail ?? []) {
    polyRibbon(batch, line, heightAt, -1.7, 1.7, 0.12, 0.12, C(0x7a746c));
    for (const o of [-0.72, 0.72]) polyRibbon(batch, line, heightAt, o - 0.04, o + 0.04, 0.3, 0.3, C(0x3a3633), 4);
    let run = 0;
    for (let k = 0; k < line.length - 1; k++) {
      const L = Math.hypot(line[k + 1][0] - line[k][0], line[k + 1][1] - line[k][1]);
      for (let s = (50 - run) % 50; s < L; s += 50) {
        const f = s / L;
        const x = line[k][0] + (line[k + 1][0] - line[k][0]) * f;
        const z = line[k][1] + (line[k + 1][1] - line[k][1]) * f;
        const rx = -(line[k + 1][1] - line[k][1]) / L;
        const rz = (line[k + 1][0] - line[k][0]) / L;
        masts.push([x + rx * 2.6, z + rz * 2.6]);
      }
      run = (run + L) % 50;
    }
  }
  counts.railWays = features.rail?.length ?? 0;

  // Barriers: fences (posts + two rails), hedges, walls, guard rails.
  const posts = [];
  for (const b of features.barriers ?? []) {
    if (b.k === 'hedge') polyRibbon(batch, b.p, heightAt, 0, 0, 0, 1.6, C(0x2f4a22), 2);
    else if (b.k === 'wall' || b.k === 'retaining_wall') polyRibbon(batch, b.p, heightAt, 0, 0, -0.3, 1.0, C(0x9a958c), 2);
    else if (b.k === 'guard_rail') {
      polyRibbon(batch, b.p, heightAt, 0, 0, 0.45, 0.75, C(0xb8bcc0), 2);
      b.p.forEach(([x, z]) => posts.push([x, z, 0.75]));
    } else {
      polyRibbon(batch, b.p, heightAt, 0, 0, 0.55, 0.62, C(0x7b5b3d), 2);
      polyRibbon(batch, b.p, heightAt, 0, 0, 0.95, 1.02, C(0x7b5b3d), 2);
      for (let k = 0; k < b.p.length - 1; k++) {
        const L = Math.hypot(b.p[k + 1][0] - b.p[k][0], b.p[k + 1][1] - b.p[k][1]);
        const n = Math.max(1, Math.round(L / 3));
        for (let s = 0; s < n; s++) posts.push([b.p[k][0] + ((b.p[k + 1][0] - b.p[k][0]) * s) / n, b.p[k][1] + ((b.p[k + 1][1] - b.p[k][1]) * s) / n, 1.1]);
      }
    }
  }
  counts.barriers = features.barriers?.length ?? 0;

  // Street lamps: mapped ones, plus one every ~35 m in villages where none are mapped.
  const lamps = (features.lamps ?? []).map(([x, z]) => [x, z]);
  if (landAt)
    for (let d = 0; d < path.length; d += 35) {
      path.at(d, pose);
      if (landAt(pose.p.x, pose.p.z) !== 3) continue;
      const x = pose.p.x + pose.r.x * (roadHalf + 1.6);
      const z = pose.p.z + pose.r.z * (roadHalf + 1.6);
      if (lamps.some(([lx, lz]) => Math.hypot(lx - x, lz - z) < 25)) continue;
      lamps.push([x, z, true]);
    }
  counts.lamps = lamps.length;

  // Yellow zebra crossings (Swiss: yellow stripes).
  const zebra = document.createElement('canvas');
  zebra.width = 256;
  zebra.height = 64;
  const zg = zebra.getContext('2d');
  for (let i = 0; i < 256; i += 32) {
    zg.fillStyle = i % 64 === 0 ? '#f2c500' : 'rgba(0,0,0,0)';
    zg.fillRect(i, 0, 32, 64);
  }
  const zebraTex = new THREE.CanvasTexture(zebra);
  zebraTex.colorSpace = THREE.SRGBColorSpace;
  const zebraMat = new THREE.MeshLambertMaterial({ map: zebraTex, transparent: true, depthWrite: false });
  for (const d of features.crossings ?? []) {
    path.at(d, pose);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(roadHalf * 2 - 0.6, 3.2).rotateX(-Math.PI / 2), zebraMat);
    m.position.copy(pose.p).add(new THREE.Vector3(0, 0.045, 0));
    m.rotation.y = Math.atan2(-pose.r.z, pose.r.x);
    group.add(m);
  }
  counts.crossings = features.crossings?.length ?? 0;

  // Instanced small things: masts, fence posts, lamps, bus stop signs.
  const inst = (geo, mat, list, place) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    const m = new THREE.Matrix4();
    list.forEach((it, i) => {
      place(it, m);
      mesh.setMatrixAt(i, m);
    });
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    group.add(mesh);
  };
  const steel = new THREE.MeshLambertMaterial({ color: 0x6f7378 });
  const wood = new THREE.MeshLambertMaterial({ color: 0x6b4e33 });
  const v = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  const q0 = new THREE.Quaternion();
  inst(new THREE.BoxGeometry(0.25, 7.5, 0.25).translate(0, 3.75, 0), steel, masts, ([x, z], m) => m.compose(v.set(x, heightAt(x, z), z), q0, one));
  inst(new THREE.BoxGeometry(0.09, 1, 0.09).translate(0, 0.5, 0), wood, posts, ([x, z, h], m) => m.compose(v.set(x, heightAt(x, z), z), q0, new THREE.Vector3(1, h, 1)));
  const lampGeo = mergeGeometries([new THREE.CylinderGeometry(0.06, 0.08, 6, 6).translate(0, 3, 0), new THREE.BoxGeometry(0.25, 0.12, 1.2).translate(0, 6, -0.5)]);
  inst(lampGeo, steel, lamps, ([x, z], m) => {
    const n = path.nearest(x, z);
    const yaw = n ? Math.atan2(path.xs[n.i] - x, path.zs[n.i] - z) : 0; // the head leans over the road
    m.compose(v.set(x, heightAt(x, z), z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + Math.PI), one);
  });
  const stopMat = new THREE.MeshLambertMaterial({ color: 0xf2c500 });
  inst(mergeGeometries([new THREE.CylinderGeometry(0.04, 0.04, 2.6, 6).translate(0, 1.3, 0), new THREE.BoxGeometry(0.06, 0.45, 0.55).translate(0, 2.35, 0)]), stopMat, features.busStops ?? [], ([x, z], m) => m.compose(v.set(x, heightAt(x, z), z), q0, one));
  counts.busStops = features.busStops?.length ?? 0;

  // Village entry and exit signs where the road enters or leaves built-up land, named after the nearest place.
  let signs = 0;
  if (landAt && features.places?.length) {
    const builtAt = (d) => {
      path.at(d, pose);
      return landAt(pose.p.x, pose.p.z) === 3;
    };
    const runs = [];
    let inside = false;
    let start = 0;
    for (let d = 0; d < path.length; d += 10) {
      const b = builtAt(d);
      if (b && !inside) start = d;
      if (!b && inside) runs.push([start, d]);
      inside = b;
    }
    for (const [a, b] of runs) {
      if (b - a < 120) continue;
      path.at((a + b) / 2, pose);
      const place = features.places.reduce((best, p) => {
        const dd = Math.hypot(p.x - pose.p.x, p.z - pose.p.z);
        return !best || dd < best.dd ? { ...p, dd } : best;
      }, null);
      if (!place || place.dd > 2000) continue;
      for (const [d, exit] of [
        [a - 15, false],
        [b + 15, true],
      ]) {
        path.at(d, pose);
        const x = pose.p.x + pose.r.x * (roadHalf + 1.4);
        const z = pose.p.z + pose.r.z * (roadHalf + 1.4);
        const tex = signTexture([place.name], { bg: '#1f4fa0', fg: '#ffffff', stripe: exit ? '#d52b1e' : null });
        const board = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.56, 0.05), [steel, steel, steel, steel, new THREE.MeshLambertMaterial({ map: tex }), steel]);
        board.position.set(x, heightAt(x, z) + 1.9, z);
        board.rotation.y = Math.atan2(-pose.t.x, -pose.t.z); // faces the riders coming in
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.9, 6), steel);
        pole.position.set(x, heightAt(x, z) + 0.95, z);
        group.add(board, pole);
        signs++;
      }
    }
  }
  counts.villageSigns = signs;

  const mesh = new THREE.Mesh(batch.geometry(), flat);
  mesh.castShadow = mesh.receiveShadow = true;
  group.add(mesh);
  scene.add(group);
  return { group, counts };
}
