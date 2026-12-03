// Builds a circuit's whole 3D world from a loaded circuit pack: terrain with aerial colour, the far ring, the lake,
// the road, houses, trees, the roadside and the CYCLOWATT branding. Used by the ride (rideworld.js); the viewer
// still has its own copy of these steps (viewer.js) and can move onto this later.
import { buildTerrain, buildFarTerrain, buildWater } from './terrain.js';
import { groundMaterial } from './ground.js';
import { buildRoad } from './road.js';
import { buildBuildings, buildTrees, buildRoadside, waterTest } from './objects.js';
import { buildBranding } from './branding.js';

export async function buildCircuitScene(world, pack, { status = () => {}, frame = async () => {} } = {}) {
  const { mid, far, lake, path, route } = pack;
  const aniso = world.renderer.capabilities.getMaxAnisotropy();
  await status('Building the landscape…');
  await frame();
  const area = { minX: mid.minX, maxX: mid.maxX, minZ: mid.minZ, maxZ: mid.maxZ };
  const base = lake ? (x, z) => (lake.at(x, z) ? lake.level - 2.5 : mid.at(x, z)) : mid.at;
  if (pack.ground) for (const g of [pack.ground.mid, pack.ground.far]) g.texture.anisotropy = aniso;
  const midMat = pack.ground ? groundMaterial({ photo: pack.ground.mid, land: pack.land, verge: true }) : null;
  const farMat = pack.ground ? groundMaterial({ photo: pack.ground.far }) : null;
  const landAt = pack.land?.at ?? null;
  const terrain = buildTerrain(world.scene, path, { base, area, isWater: lake?.at, floorY: far.min - 60, material: midMat });
  const ring = buildFarTerrain(world.scene, far, area, { material: farMat });
  if (lake) buildWater(world.scene, mid, lake);
  world.scene.fog.density = 0.00011;
  buildRoad(world.scene, path, { maxAniso: aniso, skipPost: landAt ? (x, z) => landAt(x, z) === 3 : null });
  let trees = null;
  if (pack.features) {
    await status('Building houses, trees and the roadside…');
    await frame();
    const wet = waterTest({ lake, landAt, heightAt: terrain.heightAt });
    buildBuildings(world.scene, pack.features.buildings, { heightAt: terrain.heightAt, wet });
    trees = buildTrees(world.scene, pack.trees ?? new Int16Array(0), { heightAt: terrain.heightAt, landAt, path, area, wet });
    buildRoadside(world.scene, pack.features, { path, heightAt: terrain.heightAt, landAt });
  }
  await buildBranding(world.scene, { path, route, heightAt: terrain.heightAt, lake, landAt, maxAniso: aniso });
  return {
    terrain,
    path,
    route,
    /** Detail by distance; call every few frames with the camera position. */
    update(cam) {
      terrain.update(cam);
      ring.update(cam);
      trees?.update(cam);
    },
  };
}
