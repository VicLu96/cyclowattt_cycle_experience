// Camera modes (plan 03, §7.4): chase (default), first person (golden-hour-ride's look-ahead camera, MIT, adapted),
// side (beside the group, for watching a sprint), drone (free orbit around the rider) and cinematic (switches
// between chase, side, a high view and first person by itself).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { makePose } from './path.js';

export const CAMERA_MODES = { chase: 'Chase', first: 'First person', side: 'Side', drone: 'Drone (drag to look around)', cinematic: 'Cinematic (changes by itself)' };
const CINEMA = [
  ['chase', 12],
  ['side', 9],
  ['high', 9],
  ['first', 8],
];
const CINEMA_TOTAL = CINEMA.reduce((s, [, t]) => s + t, 0);

export function createCameras(camera, dom, path, heightAt) {
  const controls = new OrbitControls(camera, dom);
  controls.enabled = false;
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 3;
  controls.maxDistance = 600;
  let mode = 'chase';
  let shot = 'chase'; // what the cinematic camera shows right now
  let cineT = 0;
  const pos = new THREE.Vector3();
  const look = new THREE.Vector3();
  const want = new THREE.Vector3();
  const wantLook = new THREE.Vector3();
  const up = (h) => new THREE.Vector3(0, h, 0);
  const ahead = makePose();
  const lastRider = new THREE.Vector3();
  let fresh = true;
  const aboveGround = (v, m) => {
    const g = heightAt(v.x, v.z) + m;
    if (v.y < g) v.y = g;
  };

  return {
    get mode() {
      return mode;
    },
    /** What is shown right now (the cinematic camera's current shot, or the mode itself). */
    get shot() {
      return mode === 'cinematic' ? shot : mode;
    },
    set(m) {
      mode = CAMERA_MODES[m] ? m : 'chase';
      controls.enabled = mode === 'drone';
      if (mode === 'drone') {
        controls.target.copy(lastRider);
        camera.position.copy(lastRider).add(new THREE.Vector3(-25, 18, -25));
      }
      cineT = 0;
      fresh = true;
    },
    /** riderPos: the rider's position; pose: the road pose at the rider; d: distance; lean: rider's lean (rad). */
    update(dt, { riderPos, pose, d, lean = 0 }) {
      let m = mode;
      if (mode === 'cinematic') {
        cineT += dt;
        let t = cineT % CINEMA_TOTAL;
        let next = CINEMA[0][0];
        for (const [name, len] of CINEMA) {
          if (t < len) {
            next = name;
            break;
          }
          t -= len;
        }
        if (next !== shot) fresh = true;
        shot = next;
        m = shot;
      }
      const k = fresh ? 1 : 1 - Math.exp(-dt * 5);
      if (m === 'drone') {
        // Follow the rider: move the camera with it, keep the user's angle and zoom.
        camera.position.add(want.subVectors(riderPos, lastRider));
        controls.target.copy(riderPos);
        controls.update();
      } else if (m === 'first') {
        // Eye height, looking 9 m down the road, leaning with the bike.
        want.copy(riderPos).add(up(1.5)).addScaledVector(pose.t, 0.25);
        path.at(d + 9, ahead);
        wantLook.copy(ahead.p).addScaledVector(ahead.r, 1.2).add(up(1.25));
        pos.lerp(want, fresh ? 1 : 1 - Math.exp(-dt * 20));
        look.lerp(wantLook, fresh ? 1 : 1 - Math.exp(-dt * 8));
        camera.position.copy(pos);
        camera.up.set(0, 1, 0);
        camera.lookAt(look);
        camera.rotateZ(-lean * 0.6);
      } else {
        if (m === 'side') {
          // Across the road from the rider, a little ahead, looking back at the group.
          want.copy(riderPos).addScaledVector(pose.r, -9).addScaledVector(pose.t, 4).add(up(1.8));
          wantLook.copy(riderPos).addScaledVector(pose.t, -2).add(up(0.9));
        } else if (m === 'high') {
          want.copy(riderPos).addScaledVector(pose.t, -28).add(up(16));
          path.at(d + 25, ahead);
          wantLook.copy(ahead.p).add(up(1));
        } else {
          // Chase: behind and above, looking 14 m ahead.
          want.copy(riderPos).addScaledVector(pose.t, -6.5).add(up(2.4));
          path.at(d + 14, ahead);
          wantLook.copy(ahead.p).addScaledVector(ahead.r, 1.2).add(up(1.0));
        }
        pos.lerp(want, k);
        look.lerp(wantLook, k);
        aboveGround(pos, 1.2);
        camera.position.copy(pos);
        camera.up.set(0, 1, 0);
        camera.lookAt(look);
      }
      lastRider.copy(riderPos);
      fresh = false;
    },
  };
}
