// Many riders with one set of parts (milestone M4). A hidden "puppet" rider (rider.js) is posed for each rider in
// turn, and the world matrix of each of its parts goes into that part's InstancedMesh. About 33 draw calls for the
// whole group, whatever its size; every rider keeps its own wheel, crank and lean angles.
import * as THREE from 'three';
import { createRider } from './rider.js';

export function createCrowd(scene, { jerseyMap = null, max = 40 } = {}) {
  const puppet = createRider({ jerseyMap });
  const parts = [];
  puppet.object.traverse((o) => o.isMesh && parts.push(o));
  const meshes = parts.map((p) => {
    const m = new THREE.InstancedMesh(p.geometry, p.material, max);
    m.count = 0;
    m.castShadow = true;
    m.frustumCulled = false;
    scene.add(m);
    return m;
  });
  const states = new Map(); // id -> { wheel, crank, lean }
  const positions = [];
  return {
    /** riders: [{ id, pose, lane, v, cadence, curvature }]. Returns each rider's position (for name tags). */
    update(riders, dt) {
      const n = Math.min(max, riders.length);
      positions.length = 0;
      for (let i = 0; i < n; i++) {
        const r = riders[i];
        let st = states.get(r.id);
        if (!st) states.set(r.id, (st = { wheel: 0, crank: Math.random() * Math.PI * 2, lean: 0 }));
        puppet.update(r.pose, { lane: r.lane, v: r.v, cadence: r.cadence, curvature: r.curvature, dt, state: st });
        puppet.object.updateMatrixWorld(true);
        for (let k = 0; k < parts.length; k++) meshes[k].setMatrixAt(i, parts[k].matrixWorld);
        positions.push(puppet.object.position.clone());
      }
      for (const m of meshes) {
        m.count = n;
        m.instanceMatrix.needsUpdate = true;
      }
      return positions;
    },
    remove() {
      for (const m of meshes) scene.remove(m);
    },
  };
}
