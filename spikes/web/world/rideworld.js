// The 3D view in the ride (plan 03, §9; milestone M6). Draws the circuit and every rider from the ride's own state:
// your rider from the physics (smoothed between the 20 Hz ticks), the others from the host's snapshots. It only
// draws (requestAnimationFrame); physics and networking stay on the ride's Worker clock, so a hidden window or a
// slow graphics card never changes the ride itself.
import * as THREE from 'three';
import { createWorld } from './world.js';
import { loadCircuitPack } from './pack.js';
import { buildCircuitScene } from './scene.js';
import { createRider } from './rider.js';
import { createCrowd } from './crowd.js';
import { createCameras } from './cameras.js';
import { makePose } from './path.js';
import { loadLogo, jerseyTexture } from './branding.js';

export const webgl2Available = () => {
  try {
    return !!document.createElement('canvas').getContext('webgl2');
  } catch {
    return false;
  }
};

/** A name tag above a rider. */
function nameTag(text) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(12,12,14,0.72)';
  g.beginPath();
  g.roundRect(4, 8, 248, 48, 22);
  g.fill();
  g.fillStyle = '#ffffff';
  g.font = '600 28px system-ui, "Segoe UI", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 128, 33, 230);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(2.4, 0.6, 1);
  s.renderOrder = 10;
  return s;
}

const frame = () => Promise.race([new Promise((r) => requestAnimationFrame(() => r())), new Promise((r) => setTimeout(r, 100))]);
const prepared = new Map();
/**
 * Loads and builds a circuit's world once, on its own canvas, ahead of the ride: building takes a few seconds and
 * blocks the page, so it happens in the lobby while everyone waits, not at the start (where it would freeze the
 * physics while the race clock runs). Cached per pack.
 */
export function prepareRideWorld(packBase, status = () => {}) {
  if (!prepared.has(packBase))
    prepared.set(
      packBase,
      (async () => {
        if (!webgl2Available()) throw new Error('this browser has no WebGL2');
        const canvas = document.createElement('canvas');
        const world = createWorld(canvas);
        world.setTimeOfDay('golden');
        const pack = await loadCircuitPack(packBase, async (t) => {
          status(t);
          await frame();
        });
        const scene = await buildCircuitScene(world, pack, { status, frame });
        const jersey = jerseyTexture(await loadLogo(), world.renderer.capabilities.getMaxAnisotropy());
        return { canvas, world, scene, jersey };
      })(),
    );
  return prepared.get(packBase);
}

/**
 * box: the element to draw in; packBase: the circuit pack's folder; ride: the Ride (d, v, cadence, lastT, fin,
 * others()); status(text): progress if the world still has to be built. Resolves once it's drawing.
 */
export async function startRideWorld({ box, packBase, ride, status = () => {} }) {
  const { canvas, world, scene, jersey } = await prepareRideWorld(packBase, status);
  box.prepend(canvas);
  world.resize();
  const path = scene.path;
  const me = createRider({ jerseyMap: jersey });
  world.scene.add(me.object);
  const others = new Map(); // id -> { tag, lane, pose }
  const crowd = createCrowd(world.scene, { jerseyMap: jersey }); // all other riders: one set of parts (M4)
  const cams = createCameras(world.camera, canvas, path, scene.terrain.heightAt);
  const CAMS = ['chase', 'first', 'side'];
  cams.set(CAMS.includes(localStorage.getItem('cw.ride3dCam')) ? localStorage.getItem('cw.ride3dCam') : 'chase');

  const pose = makePose();
  const pa = makePose();
  const pb = makePose();
  let running = true;
  let last = performance.now();
  let tick = 0;
  const curvatureAt = (d) => {
    path.at(d - 6, pa);
    path.at(d + 6, pb);
    path.at(d, pose);
    return ((pb.t.x - pa.t.x) * pose.r.x + (pb.t.z - pa.t.z) * pose.r.z) / 12;
  };
  // Lanes: each rider keeps a slot on the right half of the road, by the order they first appear.
  const laneOf = (n) => [1.3, 0.5, 2.1, 0.9, 1.7][n % 5];

  function draw(now) {
    if (!running) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    // The others, drawn as one crowd; each keeps its lane and its name tag.
    const list = [];
    const seen = new Set();
    for (const o of ride.others()) {
      seen.add(o.id);
      let e = others.get(o.id);
      if (!e) {
        e = { tag: nameTag(o.name), lane: laneOf(others.size + 1), pose: makePose() };
        world.scene.add(e.tag);
        others.set(o.id, e);
      }
      const k = curvatureAt(o.d);
      e.pose.p.copy(pose.p);
      e.pose.t.copy(pose.t);
      e.pose.r.copy(pose.r);
      list.push({ id: o.id, pose: e.pose, lane: e.lane, v: o.v ?? 0, cadence: (o.v ?? 0) > 0.5 ? 85 : 0, curvature: k, e });
    }
    for (const [id, e] of others)
      if (!seen.has(id)) {
        world.scene.remove(e.tag);
        others.delete(id);
      }
    const at = crowd.update(list, dt);
    list.forEach((it, i) => {
      if (!at[i]) return;
      it.e.tag.position.copy(at[i]).add(new THREE.Vector3(0, 2.3, 0));
      it.e.tag.visible = at[i].distanceTo(world.camera.position) < 120;
    });
    // Me: the physics distance, carried forward to this frame (at most one tick) so motion stays smooth at 60 fps.
    const ahead = ride.fin == null && ride.lastT ? ride.v * Math.min(0.06, (now - ride.lastT) / 1000) : 0;
    const d = ride.d + ahead;
    const k = curvatureAt(d);
    me.update(pose, { lane: laneOf(0), v: ride.v, cadence: ride.cadence ?? (ride.v > 0.5 ? 85 : 0), curvature: k, dt });
    me.object.visible = cams.shot !== 'first';
    cams.update(dt, { riderPos: me.object.position, pose, d, lean: Math.atan((ride.v * ride.v * k) / 9.81) });
    world.follow(me.object.position);
    if (++tick % 6 === 1) scene.update(world.camera.position);
    world.render();
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
  const onResize = () => world.resize();
  window.addEventListener('resize', onResize);
  return {
    /** Toggle chase / first person. */
    nextCamera() {
      const mode = CAMS[(CAMS.indexOf(cams.mode) + 1) % CAMS.length];
      cams.set(mode);
      localStorage.setItem('cw.ride3dCam', mode);
      return mode;
    },
    stop() {
      running = false;
      window.removeEventListener('resize', onResize);
      world.scene.remove(me.object);
      crowd.remove();
      for (const e of others.values()) world.scene.remove(e.tag);
      canvas.remove(); // the built world stays prepared for the next ride on this circuit
    },
  };
}
