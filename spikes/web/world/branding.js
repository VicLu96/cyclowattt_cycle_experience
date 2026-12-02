// CYCLOWATT branding along the road (plan 03, §6.8; first prototype for milestone M5). Made from the wordmark in
// brand/ (white on transparent), placed by rules from the route:
//   - an inflatable arch over the road at the start/finish, with a chequered finish line
//   - an arch at the top of the biggest climb ("RATEN PASS" on the Raten loop)
//   - black roadside boards with the white wordmark, every ~350 m, alternating sides, never in bends, on steep
//     embankments, in the lake or in villages, and parallel to the road like race fences
//   - the CYCLOWATT jersey for the riders (jerseyTexture)
//   - "5 km to go" and "1 km to go" boards
import * as THREE from 'three';
import { makePose } from './path.js';

const LOGO = './brand/cyclowatt-wordmark-white-transparent.webp';

async function loadImage(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}
let logoPromise = null;
/** The white CYCLOWATT wordmark (loaded once). */
export const loadLogo = () => (logoPromise ??= loadImage(LOGO));

/**
 * The CYCLOWATT jersey, for the rider's torso (a cylinder: u runs around it from the chest, v from the waist up):
 * black, with the wordmark large across the back and small on the chest, and thin white side stripes.
 */
export function jerseyTexture(logo, maxAniso = 8) {
  return canvasTexture(
    1024,
    512,
    (g, w, h) => {
      g.fillStyle = '#0c0c0e';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#f2f2f2';
      for (const x of [0.25, 0.75]) g.fillRect(x * w - 6, 0, 12, h); // side stripes
      const draw = (cx, cy, width) => {
        const lh = (width * logo.height) / logo.width;
        g.drawImage(logo, cx - width / 2, cy - lh / 2, width, lh);
      };
      draw(0.5 * w, 0.45 * h, 0.34 * w); // back
      draw(0, 0.38 * h, 0.16 * w); // chest, across the seam at u = 0 …
      draw(w, 0.38 * h, 0.16 * w); // … and its other half
    },
    maxAniso,
  );
}

function canvasTexture(w, h, draw, maxAniso) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = maxAniso;
  return t;
}

/** Black panel with the wordmark (and optional text above it). */
function panelTexture(logo, { text = null, w = 1024, h = 354, maxAniso }) {
  return canvasTexture(
    w,
    h,
    (g) => {
      g.fillStyle = '#0b0b0c';
      g.fillRect(0, 0, w, h);
      g.strokeStyle = '#ffffff';
      g.lineWidth = 6;
      g.strokeRect(10, 10, w - 20, h - 20);
      if (text) {
        g.fillStyle = '#ffffff';
        g.font = `800 ${Math.round(h * 0.3)}px system-ui, "Segoe UI", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(text, w / 2, h * 0.34);
        const lw = w * 0.5;
        const lh = (lw * logo.height) / logo.width;
        g.drawImage(logo, (w - lw) / 2, h * 0.62, lw, lh);
      } else {
        const lw = w * 0.86;
        const lh = (lw * logo.height) / logo.width;
        g.drawImage(logo, (w - lw) / 2, (h - lh) / 2, lw, lh);
      }
    },
    maxAniso,
  );
}

function checkerTexture(maxAniso) {
  return canvasTexture(
    512,
    64,
    (g) => {
      for (let i = 0; i < 16; i++)
        for (let j = 0; j < 2; j++) {
          g.fillStyle = (i + j) % 2 ? '#111111' : '#f4f4f4';
          g.fillRect(i * 32, j * 32, 32, 32);
        }
    },
    maxAniso,
  );
}

/** An inflatable arch over the road with a banner across the top. */
function makeArch(pose, roadHalf, bannerTex) {
  const group = new THREE.Group();
  const span = roadHalf + 1.6; // arch feet stand beside the road
  const black = new THREE.MeshStandardMaterial({ color: 0x0d0d0f, roughness: 0.55 });
  const torus = new THREE.Mesh(new THREE.TorusGeometry(span, 0.55, 14, 48, Math.PI), black);
  torus.scale.set(1, 1.15, 1); // a little taller than wide, like the real ones
  const bw = span * 1.5;
  const bannerMat = new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.6 });
  const banner = new THREE.Mesh(new THREE.BoxGeometry(bw, bw * 0.3, 0.25), [black, black, black, black, bannerMat, bannerMat]);
  banner.position.y = span * 1.15 + 0.1;
  group.add(torus, banner);
  for (const m of [torus, banner]) m.castShadow = true;
  group.position.copy(pose.p);
  group.rotation.y = Math.atan2(-pose.r.z, pose.r.x); // the arch's plane contains the road's right vector and up
  return group;
}

/**
 * Adds the branding to the scene. path: the road; route: its profile (for the climb); heightAt: ground height;
 * lake: optional, to keep boards out of the water. Returns counts for the statistics.
 */
export async function buildBranding(scene, { path, route, heightAt, lake = null, landAt = null, roadHalf = 3, maxAniso = 8 }) {
  const logo = await loadLogo();
  const group = new THREE.Group();
  const pose = makePose();
  const pa = makePose();
  const pb = makePose();
  const L = path.length;

  // ---- start/finish arch and line ----
  path.at(0, pose);
  group.add(makeArch(pose, roadHalf, panelTexture(logo, { maxAniso })));
  const line = new THREE.Mesh(new THREE.PlaneGeometry(roadHalf * 2, 0.7).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: checkerTexture(maxAniso), roughness: 0.8 }));
  line.position.copy(pose.p).add(new THREE.Vector3(0, 0.04, 0));
  line.rotation.y = Math.atan2(-pose.r.z, pose.r.x);
  line.receiveShadow = true;
  group.add(line);

  // ---- arch at the top of the biggest climb ----
  let top = 0;
  for (let d = 0; d < L; d += 10) if (route.eleAt(d) > route.eleAt(top)) top = d;
  const climbStart = route.eleAt(Math.max(0, top - 3000));
  let arches = 1;
  if (route.eleAt(top) - climbStart > 80) {
    path.at(top, pose);
    const name = route.id === 'raten' ? 'RATEN PASS' : 'SUMMIT';
    group.add(makeArch(pose, roadHalf, panelTexture(logo, { text: name, maxAniso })));
    arches++;
  }

  // ---- roadside boards ----
  const boardGeo = new THREE.BoxGeometry(2.6, 0.9, 0.06);
  const black = new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.6 });
  const plain = new THREE.MeshStandardMaterial({ map: panelTexture(logo, { maxAniso }), roughness: 0.55 });
  const spots = [];
  const bend = (d) => {
    path.at(d - 30, pa);
    path.at(d + 30, pb);
    return Math.acos(Math.max(-1, Math.min(1, pa.t.x * pb.t.x + pa.t.z * pb.t.z)));
  };
  let side = 1;
  for (let d = 180; d < L - 150; d += 350) {
    side = -side;
    let placed = false;
    for (const shift of [0, 60, -60, 120]) {
      const dd = d + shift;
      if (bend(dd) > (25 * Math.PI) / 180) continue;
      path.at(dd, pose);
      const off = side * (roadHalf + 2.9);
      const x = pose.p.x + pose.r.x * off;
      const z = pose.p.z + pose.r.z * off;
      const ground = heightAt(x, z);
      if (Math.abs(ground - pose.p.y) > 2.2 || lake?.at(x, z)) continue;
      if (landAt && landAt(x, z) === 3) continue; // not in villages (built-up land)
      spots.push({ x, z, y: ground, face: -side, r: pose.r.clone() });
      placed = true;
      break;
    }
    if (!placed) side = -side; // keep alternating among the boards actually placed
  }
  const boards = new THREE.InstancedMesh(boardGeo, [black, black, black, black, plain, plain], spots.length);
  const legs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.07, 0.62, 0.07), black, spots.length * 2);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);
  spots.forEach((s, i) => {
    // The board's front (+z) faces the road; it runs parallel to it.
    q.setFromAxisAngle(up, Math.atan2(s.r.x * s.face, s.r.z * s.face));
    m.compose(new THREE.Vector3(s.x, s.y + 1.05, s.z), q, one);
    boards.setMatrixAt(i, m);
    for (const k of [-1, 1]) {
      const along = new THREE.Vector3(-s.r.z, 0, s.r.x).multiplyScalar(k * 1.05);
      m.compose(new THREE.Vector3(s.x + along.x, s.y + 0.31, s.z + along.z), q, one);
      legs.setMatrixAt(i * 2 + (k > 0 ? 1 : 0), m);
    }
  });
  boards.castShadow = true;
  legs.castShadow = true;
  group.add(boards, legs);

  // ---- distance boards ----
  let distance = 0;
  for (const km of [5, 1]) {
    const d = L - km * 1000;
    if (d < 500) continue;
    path.at(d, pose);
    const off = roadHalf + 2.4;
    const x = pose.p.x + pose.r.x * off;
    const z = pose.p.z + pose.r.z * off;
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 0.05), [black, black, black, black, new THREE.MeshStandardMaterial({ map: panelTexture(logo, { text: `${km} KM TO GO`, w: 768, h: 264, maxAniso }) }), black]);
    // Angled toward oncoming riders, like a road sign.
    board.position.set(x, heightAt(x, z) + 1.6, z);
    board.rotation.y = Math.atan2(-pose.t.x, -pose.t.z) + 0.35;
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.4, 0.08), black);
    post.position.set(x, heightAt(x, z) + 0.7, z);
    board.castShadow = post.castShadow = true;
    group.add(board, post);
    distance++;
  }
  scene.add(group);
  return { group, boards: spots.length, arches, distance };
}
