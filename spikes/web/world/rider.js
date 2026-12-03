// A rider on a road bike, built from simple shapes (as golden-hour-ride does for its ghost rider, MIT, adapted).
// Wheels turn with speed, cranks and legs turn with cadence (two-bone leg IK), and the bike leans into bends.
// Local frame: +z forward, +y up, +x to the rider's left (three.js lookAt points +z at the target).
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
const tmp = new THREE.Vector3();

/** Lays a unit-height cylinder mesh from a to b. */
function placeStick(mesh, a, b) {
  tmp.subVectors(b, a);
  const len = tmp.length();
  mesh.position.copy(a).addScaledVector(tmp, 0.5);
  mesh.scale.set(1, len || 1e-3, 1);
  mesh.quaternion.setFromUnitVectors(UP, tmp.divideScalar(len || 1));
}

/** jersey: colour; jerseyMap: a jersey texture for the torso (e.g. the CYCLOWATT jersey), sleeves then black. */
export function createRider({ jersey = 0xff6a00, jerseyMap = null } = {}) {
  const root = new THREE.Group(); // position + heading on the road
  const lean = new THREE.Group(); // leans into bends
  root.add(lean);
  const mat = (color, roughness = 0.7) => new THREE.MeshStandardMaterial({ color, roughness });
  const frameMat = mat(0x1d1f24, 0.45);
  const tyreMat = mat(0x111111, 0.85);
  const jerseyMat = jerseyMap ? new THREE.MeshStandardMaterial({ map: jerseyMap, roughness: 0.7 }) : mat(jersey, 0.75);
  const sleeveMat = jerseyMap ? mat(0x0c0c0e, 0.75) : jerseyMat;
  const shortsMat = mat(0x16161a, 0.8);
  const skinMat = mat(0xc99a7a, 0.8);
  const helmetMat = mat(0xf4f4f0, 0.4);
  const cyl = (r, m, seg = 8) => new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, seg), m);
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const stick = (a, b, r, m, seg = 8) => {
    const s = cyl(r, m, seg);
    placeStick(s, a, b);
    lean.add(s);
    return s;
  };

  // Wheels with three spokes each, so the rotation shows.
  const R = 0.335;
  const wheels = [];
  for (const z of [-0.5, 0.5]) {
    const w = new THREE.Group();
    w.position.set(0, R, z);
    const tyre = new THREE.Mesh(new THREE.TorusGeometry(R, 0.022, 8, 28), tyreMat);
    tyre.rotation.y = Math.PI / 2;
    w.add(tyre);
    for (let k = 0; k < 3; k++) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.01, 2 * R * 0.95, 0.015), frameMat);
      sp.rotation.x = (k * Math.PI) / 3;
      w.add(sp);
    }
    lean.add(w);
    wheels.push(w);
  }

  // Frame.
  const bb = V(0, 0.28, -0.02);
  const seatTop = V(0, 0.78, -0.2);
  const head = V(0, 0.76, 0.37);
  const rearAxle = V(0, R, -0.5);
  const frontAxle = V(0, R, 0.5);
  const saddle = V(0, 0.93, -0.25);
  const bars = V(0, 0.93, 0.44);
  for (const [a, b, r] of [
    [bb, seatTop, 0.017],
    [seatTop, head, 0.016],
    [bb, head, 0.02],
    [bb, rearAxle, 0.012],
    [seatTop, rearAxle, 0.011],
    [head, frontAxle, 0.014],
    [seatTop, saddle, 0.012],
    [head, bars, 0.014],
  ])
    stick(a, b, r, frameMat);
  stick(V(0.2, 0.93, 0.46), V(-0.2, 0.93, 0.46), 0.013, frameMat); // handlebar
  const saddleMesh = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.04, 0.27), frameMat);
  saddleMesh.position.copy(saddle).add(V(0, 0.02, 0));
  lean.add(saddleMesh);

  // Rider: torso bent over the bars, head, helmet, arms.
  const hip = V(0, 0.98, -0.23);
  const shoulder = V(0, 1.33, 0.25);
  stick(hip, shoulder, 0.135, jerseyMat, 24).scale.x = 1.15;
  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.1, 14, 10), skinMat);
  headMesh.position.set(0, 1.45, 0.38);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), helmetMat);
  helmet.position.set(0, 1.47, 0.36);
  helmet.scale.set(1, 0.85, 1.25);
  lean.add(headMesh, helmet);
  for (const sx of [-1, 1]) {
    const sh = V(sx * 0.17, 1.3, 0.24);
    const elbow = V(sx * 0.2, 1.12, 0.36);
    const hand = V(sx * 0.2, 0.95, 0.46);
    stick(sh, elbow, 0.045, sleeveMat);
    stick(elbow, hand, 0.035, skinMat);
  }

  // Cranks and legs (updated every frame).
  const CRANK = 0.17;
  const THIGH = 0.45;
  const SHIN = 0.45;
  const add = (mesh) => {
    lean.add(mesh);
    return mesh;
  };
  const legs = [-1, 1].map((sx) => ({
    sx,
    crank: add(cyl(0.012, frameMat)),
    thigh: add(cyl(0.065, shortsMat)),
    shin: add(cyl(0.045, skinMat)),
    foot: add(new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 0.22), shortsMat)),
  }));
  const hipL = new THREE.Vector3();
  const pedal = new THREE.Vector3();
  const knee = new THREE.Vector3();
  const axle = new THREE.Vector3();

  function poseLegs(angle) {
    for (const leg of legs) {
      const a = angle + (leg.sx > 0 ? 0 : Math.PI);
      const x = leg.sx * 0.09;
      axle.set(x, bb.y, bb.z);
      pedal.set(x, bb.y - Math.cos(a) * CRANK, bb.z + Math.sin(a) * CRANK);
      placeStick(leg.crank, axle, pedal);
      leg.foot.position.copy(pedal).add(tmp.set(0, 0.02, 0.03));
      hipL.set(x, hip.y, hip.z);
      // Two-bone IK in the bike's side plane (y, z): the knee points forward.
      const dy = pedal.y - hipL.y;
      const dz = pedal.z - hipL.z;
      const dist = Math.min(THIGH + SHIN - 1e-3, Math.hypot(dy, dz));
      const along = (THIGH * THIGH - SHIN * SHIN + dist * dist) / (2 * dist);
      const h = Math.sqrt(Math.max(0, THIGH * THIGH - along * along));
      const len = Math.hypot(dy, dz) || 1;
      const uy = dy / len;
      const uz = dz / len;
      // Of the two perpendiculars to hip→pedal, take the one pointing forward (+z): that's where the knee goes.
      let ny = -uz;
      let nz = uy;
      if (nz < 0) {
        ny = uz;
        nz = -uy;
      }
      knee.set(x, hipL.y + uy * along + ny * h, hipL.z + uz * along + nz * h);
      placeStick(leg.thigh, hipL, knee);
      placeStick(leg.shin, knee, pedal);
    }
  }

  root.traverse((o) => {
    if (o.isMesh) o.castShadow = true;
  });

  const own = { wheel: 0, crank: 0, lean: 0 }; // this rider's wheel, crank and lean angles
  const target = new THREE.Vector3();
  return {
    object: root,
    /**
     * pose: from Path.at(); lane: metres right of the centre line; v: m/s; cadence: rpm; curvature: 1/m (+ = bending
     * right). state: optional angles object, so one puppet can pose many riders (crowd.js).
     */
    update(pose, { lane = 1.4, v = 0, cadence = 0, curvature = 0, dt = 0, state = own }) {
      root.position.copy(pose.p).addScaledVector(pose.r, lane);
      target.copy(root.position).add(pose.t);
      root.lookAt(target);
      state.wheel += (v * dt) / R;
      for (const w of wheels) w.rotation.x = state.wheel;
      if (cadence > 0) state.crank += (cadence / 60) * 2 * Math.PI * dt;
      poseLegs(state.crank);
      const want = Math.max(-0.45, Math.min(0.45, Math.atan((v * v * curvature) / 9.81)));
      state.lean += (want - state.lean) * Math.min(1, dt * 4);
      lean.rotation.z = state.lean; // + rotates the top toward local −x, which is the rider's right
    },
  };
}
