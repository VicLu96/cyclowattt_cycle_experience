// Camera modes (plan 03, §7.4). M0: chase (default), first person (golden-hour-ride's look-ahead camera, MIT,
// adapted) and drone (free orbit around the rider). Side and cinematic come in M4.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { makePose } from './path.js';

export const CAMERA_MODES = { chase: 'Chase', first: 'First person', drone: 'Drone (drag to look around)' };

export function createCameras(camera, dom, path, heightAt) {
  const controls = new OrbitControls(camera, dom);
  controls.enabled = false;
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 3;
  controls.maxDistance = 600;
  let mode = 'chase';
  const pos = new THREE.Vector3();
  const look = new THREE.Vector3();
  const want = new THREE.Vector3();
  const wantLook = new THREE.Vector3();
  const ahead = makePose();
  const lastRider = new THREE.Vector3();
  let fresh = true;

  return {
    get mode() {
      return mode;
    },
    set(m) {
      mode = CAMERA_MODES[m] ? m : 'chase';
      controls.enabled = mode === 'drone';
      if (mode === 'drone') {
        controls.target.copy(lastRider);
        camera.position.copy(lastRider).add(new THREE.Vector3(-25, 18, -25));
      }
      fresh = true;
    },
    /** riderPos: the rider's position; pose: the road pose at the rider; d: distance; lean: rider's lean (rad). */
    update(dt, { riderPos, pose, d, lean = 0 }) {
      const k = fresh ? 1 : 1 - Math.exp(-dt * 5);
      if (mode === 'drone') {
        // Follow the rider: move the camera with it, keep the user's angle and zoom.
        camera.position.add(want.subVectors(riderPos, lastRider));
        controls.target.copy(riderPos);
        controls.update();
      } else if (mode === 'chase') {
        const t = pose.t;
        want.copy(riderPos).addScaledVector(t, -6.5).add(new THREE.Vector3(0, 2.4, 0));
        path.at(d + 14, ahead);
        wantLook.copy(ahead.p).addScaledVector(ahead.r, 1.2).add(new THREE.Vector3(0, 1.0, 0));
        pos.lerp(want, k);
        look.lerp(wantLook, k);
        const ground = heightAt(pos.x, pos.z) + 1.2;
        if (pos.y < ground) pos.y = ground;
        camera.position.copy(pos);
        camera.up.set(0, 1, 0);
        camera.lookAt(look);
      } else {
        // First person: eye height, looking 9 m down the road, leaning with the bike.
        want.copy(riderPos).add(new THREE.Vector3(0, 1.5, 0)).addScaledVector(pose.t, 0.25);
        path.at(d + 9, ahead);
        wantLook.copy(ahead.p).addScaledVector(ahead.r, 1.2).add(new THREE.Vector3(0, 1.25, 0));
        pos.lerp(want, fresh ? 1 : 1 - Math.exp(-dt * 20));
        look.lerp(wantLook, fresh ? 1 : 1 - Math.exp(-dt * 8));
        camera.position.copy(pos);
        camera.up.set(0, 1, 0);
        camera.lookAt(look);
        camera.rotateZ(-lean * 0.6);
      }
      lastRider.copy(riderPos);
      fresh = false;
    },
  };
}
