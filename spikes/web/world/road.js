// The road: ribbons along the path (golden-hour-ride's strip(), MIT, adapted): asphalt with Swiss-style markings
// (white edge lines, dashed centre line), gravel shoulders that step down to the ground, and white delineator posts
// with a black band every 50 m, as along Swiss country roads.
import * as THREE from 'three';

/** A ribbon from offset A to offset B (metres right of the centre line), each with its own height offset. */
function strip(path, offA, dyA, offB, dyB, metresPerV) {
  const n = path.n;
  const segs = path.closed ? n : n - 1;
  const count = segs + 1;
  const pos = new Float32Array(count * 6);
  const uv = new Float32Array(count * 4);
  const idx = new Uint32Array(segs * 6);
  for (let i = 0; i < count; i++) {
    const j = i % n;
    const x = path.xs[j];
    const y = path.ys[j];
    const z = path.zs[j];
    const rx = -path.tz[j];
    const rz = path.tx[j];
    pos.set([x + rx * offA, y + dyA, z + rz * offA, x + rx * offB, y + dyB, z + rz * offB], i * 6);
    const v = (i * path.step) / metresPerV;
    uv.set([0, v, 1, v], i * 4);
    if (i < segs) idx.set([2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2], i * 6); // faces up
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  return g;
}

/** Asphalt with markings, drawn once on a canvas. u: across the road (0 = left edge), v: along it (one dash period). */
function asphaltTexture(width, period, maxAniso) {
  const W = 256;
  const H = 1024;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#3d3d40';
  g.fillRect(0, 0, W, H);
  // Speckle: aggregate in the asphalt.
  for (let i = 0; i < 9000; i++) {
    const v = 40 + Math.floor(Math.random() * 60);
    g.fillStyle = `rgb(${v},${v},${v + 3})`;
    g.fillRect(Math.random() * W, Math.random() * H, 1 + Math.random() * 1.5, 1 + Math.random() * 1.5);
  }
  // Slightly darker wheel tracks.
  g.fillStyle = 'rgba(20,20,22,0.18)';
  for (const m of [0.95, 1.95, width - 1.95, width - 0.95]) g.fillRect(((m - 0.35) / width) * W, 0, (0.7 / width) * W, H);
  const px = (m) => (m / width) * W;
  g.fillStyle = '#e8e8e4';
  // Edge lines, 12 cm wide, 25 cm in from each edge.
  g.fillRect(px(0.25), 0, px(0.12), H);
  g.fillRect(px(width - 0.37), 0, px(0.12), H);
  // Dashed centre line: 3 m dash per period.
  g.fillRect(px(width / 2 - 0.06), 0, px(0.12), (3 / period) * H);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = maxAniso;
  return t;
}

export function buildRoad(scene, path, { width = 6, maxAniso = 8, skipPost = null } = {}) {
  const group = new THREE.Group();
  const half = width / 2;
  const period = 9; // m: 3 m dash, 6 m gap
  const asphalt = new THREE.Mesh(strip(path, -half, 0.02, half, 0.02, period), new THREE.MeshStandardMaterial({ map: asphaltTexture(width, period, maxAniso), roughness: 0.92 }));
  asphalt.receiveShadow = true;
  const gravel = new THREE.MeshStandardMaterial({ color: 0x8a8270, roughness: 1 });
  const left = new THREE.Mesh(strip(path, -half - 1.4, -0.42, -half, 0.0, 10), gravel);
  const right = new THREE.Mesh(strip(path, half, 0.0, half + 1.4, -0.42, 10), gravel);
  for (const m of [left, right]) m.receiveShadow = true;
  group.add(asphalt, left, right);

  // Delineator posts every 50 m on both sides.
  const every = 50;
  const count = Math.floor(path.length / every) * 2;
  const postGeo = new THREE.BoxGeometry(0.12, 1.0, 0.12).translate(0, 0.5, 0);
  const bandGeo = new THREE.BoxGeometry(0.125, 0.25, 0.125).translate(0, 0.78, 0);
  const posts = new THREE.InstancedMesh(postGeo, new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.6 }), count);
  const bands = new THREE.InstancedMesh(bandGeo, new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.6 }), count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  let k = 0;
  for (let d = every / 2; d < path.length && k < count; d += every) {
    const i = Math.min(path.n - 1, Math.round(d / path.step));
    for (const side of [-1, 1]) {
      const off = side * (half + 1.6);
      const x = path.xs[i] - path.tz[i] * off;
      const z = path.zs[i] + path.tx[i] * off;
      if (skipPost && skipPost(x, z)) continue; // e.g. no delineator posts in villages
      q.setFromAxisAngle(up, Math.atan2(path.tx[i], path.tz[i]));
      m.compose(new THREE.Vector3(x, path.ys[i] - 0.4, z), q, new THREE.Vector3(1, 1, 1));
      posts.setMatrixAt(k, m);
      bands.setMatrixAt(k, m);
      k++;
    }
  }
  posts.count = bands.count = k;
  posts.castShadow = true;
  group.add(posts, bands);
  scene.add(group);
  return { group };
}
