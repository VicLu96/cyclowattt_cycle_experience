// Terrain for the stand-in circuit: a height field around the road, built in 1 km chunks (only chunks near the
// road exist; each is culled when out of view). The road blend is golden-hour-ride's idea (MIT, adapted): near the
// road the ground sits just below the road surface, and it eases into the open landscape over ~50 m, so the road
// never floats and never digs in. With a circuit pack the landscape is real (swissALTIRegio, 10 m), plus a far
// ring (40 m) and the lake.
import * as THREE from 'three';
import { fbm, smooth } from './noise.js';

const COARSE = 100; // m, grid for the regional height and the rough distance to the road

/**
 * Height and distance fields around a path. base(x, z): real ground height (a circuit pack); without it an
 * invented landscape is made around the road (the M0 test routes).
 */
export function terrainField(path, margin, base = null) {
  const b = path.bbox;
  const x0 = b.minX - margin - COARSE;
  const z0 = b.minZ - margin - COARSE;
  const nx = Math.ceil((b.maxX - b.minX + 2 * margin + 2 * COARSE) / COARSE) + 1;
  const nz = Math.ceil((b.maxZ - b.minZ + 2 * margin + 2 * COARSE) / COARSE) + 1;
  // Coarse road samples every ~24 m.
  const every = Math.max(1, Math.round(24 / path.step));
  const sx = [];
  const sy = [];
  const sz = [];
  for (let i = 0; i < path.n; i += every) {
    sx.push(path.xs[i]);
    sy.push(path.ys[i]);
    sz.push(path.zs[i]);
  }
  // Regional height: the road's height averaged over ~350 m (smooth, so the land has no creases where different
  // parts of the road are closest), and the rough distance to the road.
  const regional = new Float32Array(nx * nz);
  const dist = new Float32Array(nx * nz);
  const S2 = 2 * 350 * 350;
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * COARSE;
      const z = z0 + j * COARSE;
      let w = 0;
      let wy = 0;
      let best = Infinity;
      let bestY = 0;
      for (let k = 0; k < sx.length; k++) {
        const d2 = (x - sx[k]) ** 2 + (z - sz[k]) ** 2;
        if (d2 < best) {
          best = d2;
          bestY = sy[k];
        }
        if (!base && d2 < 9 * S2) {
          const e = Math.exp(-d2 / S2);
          w += e;
          wy += e * sy[k];
        }
      }
      regional[j * nx + i] = w > 1e-6 ? wy / w : bestY;
      dist[j * nx + i] = Math.sqrt(best);
    }
  const bilinear = (grid, x, z) => {
    const fx = Math.min(nx - 1.001, Math.max(0, (x - x0) / COARSE));
    const fz = Math.min(nz - 1.001, Math.max(0, (z - z0) / COARSE));
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const u = fx - i;
    const v = fz - j;
    const a = grid[j * nx + i];
    const c = grid[j * nx + i + 1];
    const d = grid[(j + 1) * nx + i];
    const e = grid[(j + 1) * nx + i + 1];
    return (a * (1 - u) + c * u) * (1 - v) + (d * (1 - u) + e * u) * v;
  };

  // Real ground keeps its shape closer to the road than the invented one (golden-hour-ride uses 6–34 m on lidar).
  const [b0, b1, drop] = base ? [4, 24, 0.35] : [7, 55, 0.45];

  /** Ground height and distance to the road at (x, z). */
  function sample(x, z, out) {
    let d = bilinear(dist, x, z);
    let roadY = null;
    if (d < 170) {
      const n = path.nearest(x, z);
      if (n) {
        d = n.dist;
        roadY = n.y;
      }
    }
    let far;
    if (base) far = base(x, z);
    else {
      const reg = bilinear(regional, x, z);
      const hills = (fbm(x / 1500 + 11, z / 1500 + 3, 4) - 0.5) * 2; // broad hills, −1..1
      const bumps = (fbm(x / 240 + 5, z / 240 + 9, 3) - 0.5) * 2; // small undulation
      far = reg + hills * 75 * smooth(120, 1400, d) + 24 * smooth(60, 900, d) + bumps * 4.5 * smooth(15, 160, d);
    }
    if (roadY == null) out.h = far;
    else {
      const near = roadY - drop;
      out.h = near + (far - near) * smooth(b0, b1, d);
    }
    out.d = d;
    return out;
  }
  return { sample, roughDist: (x, z) => bilinear(dist, x, z) };
}

/**
 * Builds the terrain chunks around the path and adds them to the scene. Returns { group, heightAt(x, z), stats }.
 * cell: grid spacing (m); chunk: chunk size (m); margin: how far the land reaches from the road (m).
 * With a circuit pack: base(x, z) gives the real ground, area { minX, maxX, minZ, maxZ } the land to cover,
 * isWater(x, z) marks the lake bed (coloured as such), floorY the height of the far ground under everything.
 */
export function buildTerrain(scene, path, { cell = 10, chunk = 1000, margin = 1500, base = null, area = null, isWater = null, floorY = null } = {}) {
  const field = terrainField(path, area ? 200 : margin, base);
  const b = path.bbox;
  const ext = area ?? { minX: b.minX - margin, maxX: b.maxX + margin, minZ: b.minZ - margin, maxZ: b.maxZ + margin };
  const cx0 = Math.floor(ext.minX / chunk);
  const cx1 = Math.floor((ext.maxX - 1) / chunk);
  const cz0 = Math.floor(ext.minZ / chunk);
  const cz1 = Math.floor((ext.maxZ - 1) / chunk);
  const per = Math.round(chunk / cell); // cells per chunk side
  const W = per + 3; // vertices incl. a one-cell border on each side, for seamless normals
  const group = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 });
  const s = { h: 0, d: 0 };
  const grass1 = new THREE.Color(0x4f7a2a);
  const grass2 = new THREE.Color(0x7d9a3a);
  const dry = new THREE.Color(0xa59a55);
  const rock = new THREE.Color(0x8a8070);
  const verge = new THREE.Color(0x6f8a3c);
  const col = new THREE.Color();
  let chunks = 0;
  let verts = 0;
  let minH = Infinity;

  for (let cz = cz0; cz <= cz1; cz++)
    for (let cx = cx0; cx <= cx1; cx++) {
      const ox = cx * chunk;
      const oz = cz * chunk;
      if (!area && field.roughDist(ox + chunk / 2, oz + chunk / 2) > margin + chunk * 0.72) continue;
      // Heights on the bordered grid.
      const H = new Float32Array(W * W);
      const D = new Float32Array(W * W);
      for (let j = 0; j < W; j++)
        for (let i = 0; i < W; i++) {
          field.sample(ox + (i - 1) * cell, oz + (j - 1) * cell, s);
          H[j * W + i] = s.h;
          D[j * W + i] = s.d;
        }
      const V = per + 1;
      const pos = new Float32Array(V * V * 3);
      const nrm = new Float32Array(V * V * 3);
      const clr = new Float32Array(V * V * 3);
      for (let j = 0; j < V; j++)
        for (let i = 0; i < V; i++) {
          const gi = i + 1;
          const gj = j + 1;
          const h = H[gj * W + gi];
          const k = j * V + i;
          const x = ox + i * cell;
          const z = oz + j * cell;
          pos.set([x, h, z], k * 3);
          minH = Math.min(minH, h);
          // Normal from neighbours (one cell each way).
          const hl = H[gj * W + gi - 1];
          const hr = H[gj * W + gi + 1];
          const hu = H[(gj - 1) * W + gi];
          const hd = H[(gj + 1) * W + gi];
          const nx = hl - hr;
          const nz = hu - hd;
          const ny = 2 * cell;
          const L = Math.hypot(nx, ny, nz);
          nrm.set([nx / L, ny / L, nz / L], k * 3);
          // Colour: two greens and dry patches from noise, rock on steep ground, darker in hollows, a verge by the road.
          col.copy(grass1).lerp(grass2, smooth(0.35, 0.7, fbm(x / 180, z / 180, 3)));
          col.lerp(dry, smooth(0.62, 0.78, fbm(x / 420 + 40, z / 420 + 7, 3)) * 0.6);
          col.lerp(rock, smooth(0.86, 0.7, ny / L));
          const cav = Math.max(0.78, Math.min(1.12, 1 - (hl + hr + hu + hd - 4 * h) * 0.03));
          col.multiplyScalar(cav);
          const d = D[gj * W + gi];
          if (d < 12) col.lerp(verge, 1 - smooth(5, 12, d));
          if (isWater && isWater(x, z)) col.setRGB(0.32, 0.3, 0.22);
          clr.set([col.r, col.g, col.b], k * 3);
        }
      const idx = new Uint32Array(per * per * 6);
      for (let j = 0, q = 0; j < per; j++)
        for (let i = 0; i < per; i++) {
          const a = j * V + i;
          const c = a + V;
          idx.set([a, c, a + 1, c, c + 1, a + 1], q);
          q += 6;
        }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(clr, 3));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = true;
      group.add(mesh);
      chunks++;
      verts += V * V;
    }

  // Far ground under everything, so the edge of the land never shows against the sky (the fog hides the join).
  const far = new THREE.Mesh(new THREE.CircleGeometry(40000, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x4a6a2a, roughness: 1 }));
  far.position.set((b.minX + b.maxX) / 2, floorY ?? minH - 40, (b.minZ + b.maxZ) / 2);
  group.add(far);
  scene.add(group);
  return {
    group,
    heightAt: (x, z) => field.sample(x, z, s).h,
    stats: { chunks, vertices: verts },
  };
}

/**
 * The far ring (plan 03, §6.3): one mesh from a coarse grid out to the horizon, with a hole where the detailed
 * terrain is. Large flat areas (lakes in the terrain model) are coloured as water.
 */
export function buildFarTerrain(scene, grid, hole) {
  const { nx, nz, x0, z0, cell, h } = grid;
  const H = (i, j) => h[Math.min(nz - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  const pos = new Float32Array(nx * nz * 3);
  const nrm = new Float32Array(nx * nz * 3);
  const clr = new Float32Array(nx * nz * 3);
  const grass = new THREE.Color(0x587a36);
  const forest = new THREE.Color(0x34502a);
  const rock = new THREE.Color(0x8b857a);
  const snow = new THREE.Color(0xf2f4f7);
  const water = new THREE.Color(0x3d6680);
  const col = new THREE.Color();
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const x = x0 + i * cell;
      const z = z0 + j * cell;
      const y = H(i, j);
      const hl = H(i - 1, j);
      const hr = H(i + 1, j);
      const hu = H(i, j - 1);
      const hd = H(i, j + 1);
      pos.set([x, y, z], k * 3);
      const nX = hl - hr;
      const nZ = hu - hd;
      const nY = 2 * cell;
      const L = Math.hypot(nX, nY, nZ);
      nrm.set([nX / L, nY / L, nZ / L], k * 3);
      const flat = Math.max(Math.abs(hl - y), Math.abs(hr - y), Math.abs(hu - y), Math.abs(hd - y)) < 0.05;
      if (flat) col.copy(water);
      else {
        col.copy(grass).lerp(forest, smooth(0.45, 0.65, fbm(x / 900 + 2, z / 900 + 5, 3)));
        col.lerp(rock, smooth(0.82, 0.62, nY / L));
        col.lerp(snow, smooth(1900, 2300, y));
      }
      clr.set([col.r, col.g, col.b], k * 3);
    }
  const inHole = (i, j) => {
    const x = x0 + i * cell;
    const z = z0 + j * cell;
    return x > hole.minX + cell && x < hole.maxX - cell && z > hole.minZ + cell && z < hole.maxZ - cell;
  };
  const idx = [];
  for (let j = 0; j < nz - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      if (inHole(i, j) && inHole(i + 1, j) && inHole(i, j + 1) && inHole(i + 1, j + 1)) continue;
      const a = j * nx + i;
      const c = a + nx;
      idx.push(a, c, a + 1, c, c + 1, a + 1);
    }
  // Lower the ring a little where it runs under the detailed terrain, so the detailed one always wins.
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * cell;
      const z = z0 + j * cell;
      if (x > hole.minX - cell && x < hole.maxX + cell && z > hole.minZ - cell && z < hole.maxZ + cell) pos[(j * nx + i) * 3 + 1] -= 4;
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(clr, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
  scene.add(mesh);
  return { mesh, triangles: idx.length / 3 };
}

/** The lake: flat water at its level over the lake cells of the detailed grid (merged into row runs). */
export function buildWater(scene, grid, lake) {
  const { nx, nz, x0, z0, cell } = grid;
  const pos = [];
  const idx = [];
  const y = lake.level;
  const half = cell / 2 + 0.6; // a little overlap onto the shore, so no gap shows at the waterline
  for (let j = 0; j < nz; j++) {
    let i = 0;
    while (i < nx) {
      if (!lake.isLake(i, j)) {
        i++;
        continue;
      }
      const start = i;
      while (i < nx && lake.isLake(i, j)) i++;
      const xa = x0 + start * cell - half;
      const xb = x0 + (i - 1) * cell + half;
      const za = z0 + j * cell - half;
      const zb = z0 + j * cell + half;
      const k = pos.length / 3;
      pos.push(xa, y, za, xb, y, za, xa, y, zb, xb, y, zb);
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0x2c5b74, roughness: 0.07, metalness: 0.05, envMapIntensity: 1.3 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  scene.add(mesh);
  return { mesh, quads: idx.length / 6 };
}
