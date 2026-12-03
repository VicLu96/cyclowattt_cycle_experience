// CycloWattt 3D viewer (plan 03, §8; milestone M0). Shows the ride graphics without a bike, a trainer or other
// riders: a rider rides the route on its own, and you can scrub, change speed, camera and light, and watch the numbers.
// The circuits come from circuit packs (tools/circuit/build.mjs): the Raten loop, the Ägerisee loop and the Zürichberg loop.
import { createWorld, TIMES } from './world/world.js';
import { buildTerrain, buildFarTerrain, buildWater } from './world/terrain.js';
import { loadCircuitPack } from './world/pack.js';
import { buildRoad } from './world/road.js';
import { buildBranding, loadLogo, jerseyTexture } from './world/branding.js';
import { groundMaterial } from './world/ground.js';
import { buildBuildings, buildTrees, buildRoadside, waterTest } from './world/objects.js';
import { createRider } from './world/rider.js';
import { createCameras, CAMERA_MODES } from './world/cameras.js';
import { makePose } from './world/path.js';
import { speedStep, draftFactor } from './lib/physics.js';
import { createCrowd } from './world/crowd.js';

const $ = (id) => document.getElementById(id);
// Let the loading text paint between steps; in a hidden window no frame comes, so go on after 100 ms anyway.
const frame = () => Promise.race([new Promise((r) => requestAnimationFrame(() => r())), new Promise((r) => setTimeout(r, 100))]);
const SPEEDS = [1, 2, 5, 20];
const CIRCUITS = [
  { id: 'raten', name: 'Raten loop', pack: './circuits/raten/' },
  { id: 'aegerisee', name: 'Ägerisee loop (over the hill)', pack: './circuits/aegerisee/' },
  { id: 'zuerich', name: 'Zürichberg loop (city)', pack: './circuits/zuerich/' },
];
const params = new URLSearchParams(location.search);
const known = (id) => CIRCUITS.some((c) => c.id === id);
const state = {
  route: known(params.get('route')) ? params.get('route') : CIRCUITS[0].id,
  d: Math.max(0, Number(params.get('d')) || 0),
  speed: SPEEDS.includes(Number(params.get('speed'))) ? Number(params.get('speed')) : 1,
  cam: CAMERA_MODES[params.get('cam')] ? params.get('cam') : 'chase',
  tod: TIMES[params.get('tod')] ? params.get('tod') : 'golden',
  playing: params.get('play') !== '0',
  watts: Math.min(450, Math.max(50, Number(params.get('w')) || 200)),
  bots: [0, 5, 10, 20].includes(Number(params.get('bots'))) ? Number(params.get('bots')) : 0,
};
const MASS = 83; // rider + bike, kg

// ---- controls ------------------------------------------------------------------------------------
const option = (value, label) => Object.assign(document.createElement('option'), { value, textContent: label });
$('route').append(
  ...CIRCUITS.map((c) => option(c.id, c.name)),
);
$('cam').append(...Object.entries(CAMERA_MODES).map(([k, v]) => option(k, v)));
$('tod').append(...Object.entries(TIMES).map(([k, v]) => option(k, v.label)));
$('route').value = state.route;
$('cam').value = state.cam;
$('tod').value = state.tod;
$('bots').value = String(state.bots);
$('watts').value = state.watts;
$('wattsV').textContent = state.watts;
$('speeds').append(
  ...SPEEDS.map((s) => {
    const b = Object.assign(document.createElement('button'), { textContent: `${s}×` });
    b.dataset.speed = s;
    b.onclick = () => setSpeed(s);
    return b;
  }),
);
function setSpeed(s) {
  state.speed = s;
  for (const b of $('speeds').children) b.classList.toggle('on', Number(b.dataset.speed) === s);
}
setSpeed(state.speed);
const setPlaying = (on) => {
  state.playing = on;
  $('play').textContent = on ? 'Pause' : 'Play';
};
setPlaying(state.playing);
$('play').onclick = () => setPlaying(!state.playing);
$('hide').onclick = () => document.body.classList.add('clean');
$('show').onclick = () => document.body.classList.remove('clean');
$('watts').oninput = () => {
  state.watts = Number($('watts').value);
  $('wattsV').textContent = state.watts;
};
// A new route rebuilds the world: simplest is a fresh page with the new address.
$('route').onchange = () => {
  state.route = $('route').value;
  state.d = 0;
  location.search = query();
};

// ---- build the world ---------------------------------------------------------------------------
const status = (t) => ($('loading').textContent = t);
await frame();
const t0 = performance.now();
const world = createWorld($('c'));
world.setTimeOfDay(state.tod);
const packDef = CIRCUITS.find((c) => c.id === state.route);
let circuit;
let terrain;
let terrainMs;
let extraTris = '';
let ring = null;
let lake = null;
let landAt = null;
let packData = null;
if (packDef) {
  const pack = await loadCircuitPack(packDef.pack, async (t) => {
    status(t);
    await frame();
  });
  status('Building the landscape…');
  await frame();
  const tTerrain = performance.now();
  const { mid, far } = pack;
  lake = pack.lake;
  const area = { minX: mid.minX, maxX: mid.maxX, minZ: mid.minZ, maxZ: mid.maxZ };
  // Under the lake the ground is lowered, so the water surface sits cleanly on top.
  const base = lake ? (x, z) => (lake.at(x, z) ? lake.level - 2.5 : mid.at(x, z)) : mid.at;
  // Ground colour from the aerial photos where the pack has them (M2); otherwise the plain colours of M1.
  const aniso = world.renderer.capabilities.getMaxAnisotropy();
  if (pack.ground) for (const g of [pack.ground.mid, pack.ground.far]) g.texture.anisotropy = aniso;
  const midMat = pack.ground ? groundMaterial({ photo: pack.ground.mid, land: pack.land, verge: true }) : null;
  const farMat = pack.ground ? groundMaterial({ photo: pack.ground.far }) : null;
  landAt = pack.land?.at ?? null;
  packData = pack;
  terrain = buildTerrain(world.scene, pack.path, { base, area, isWater: lake?.at, floorY: far.min - 60, material: midMat });
  ring = buildFarTerrain(world.scene, far, area, { material: farMat });
  const water = lake ? buildWater(world.scene, mid, lake) : null;
  terrainMs = performance.now() - tTerrain;
  world.scene.fog.density = 0.00011; // real mountains on the horizon: much thinner haze than the test routes
  extraTris = `far ring ${ring.chunks} chunks${water ? `, lake ${water.quads} quads` : ''}`;
  circuit = { name: pack.meta.name, about: pack.meta.about, route: pack.route, path: pack.path, credits: pack.meta.credits };
}
const path = circuit.path;
buildRoad(world.scene, path, { maxAniso: world.renderer.capabilities.getMaxAnisotropy(), skipPost: landAt ? (x, z) => landAt(x, z) === 3 : null });
// Houses, trees and everything next to the road (M3), when the pack has them.
let treesObj = null;
let objStats = '';
if (packData?.features) {
  status('Building houses, trees and the roadside…');
  await frame();
  const tObj = performance.now();
  const wet = waterTest({ lake, landAt, heightAt: terrain.heightAt });
  const houses = buildBuildings(world.scene, packData.features.buildings, { heightAt: terrain.heightAt, wet });
  const mid = packData.mid;
  treesObj = buildTrees(world.scene, packData.trees ?? new Int16Array(0), { heightAt: terrain.heightAt, landAt, path, area: { minX: mid.minX, maxX: mid.maxX, minZ: mid.minZ, maxZ: mid.maxZ }, wet });
  const side = buildRoadside(world.scene, packData.features, { path, heightAt: terrain.heightAt, landAt });
  objStats = `${houses.count} houses (${houses.gables} gabled), ${treesObj.real} + ${treesObj.count - treesObj.real} trees, ${side.counts.lamps} lamps, ${side.counts.villageSigns} village signs, ${side.counts.crossings} crossings, ${side.counts.railWays} rail ways · ${((performance.now() - tObj) / 1000).toFixed(1)} s`;
}
status('Putting up the CYCLOWATT boards…');
await frame();
const brand = await buildBranding(world.scene, { path, route: circuit.route, heightAt: terrain.heightAt, lake, landAt, maxAniso: world.renderer.capabilities.getMaxAnisotropy() });
const jersey = jerseyTexture(await loadLogo(), world.renderer.capabilities.getMaxAnisotropy()); // the CYCLOWATT jersey
const rider = createRider({ jerseyMap: jersey });
// Bot riders (M4): a group around you with the same physics and drafting, drawn as one crowd (crowd.js).
const crowd = createCrowd(world.scene, { jerseyMap: jersey });
let bots = [];
function placeBots() {
  const lanes = [0.5, 2.1, 0.9, 1.7, 1.3];
  bots = Array.from({ length: state.bots }, (_, i) => ({
    id: `bot${i}`,
    d: path.wrap(state.d + 25 - i * 6 - Math.random() * 3),
    v: 8,
    base: 165 + Math.random() * 110, // each bot's own strength
    phase: Math.random() * 6.3,
    lane: lanes[i % lanes.length],
    pose: makePose(),
  }));
}
world.scene.add(rider.object);
const cams = createCameras(world.camera, $('c'), path, terrain.heightAt);
window.cwViewer = { world, terrain, ring, path }; // for inspection in the console
cams.set(state.cam);
const buildMs = performance.now() - t0;
$('about').textContent = `${circuit.name}: ${(path.length / 1000).toFixed(1)} km, ${circuit.route.gain} m climbing.${circuit.about ? ` ${circuit.about}` : ''}`;
$('credits').textContent = circuit.credits;
state.d = Math.min(state.d, path.length);
$('scrub').max = Math.floor(path.length);
$('loading').hidden = true;

$('bots').onchange = () => {
  state.bots = Number($('bots').value);
  placeBots();
};
placeBots();
$('cam').onchange = () => {
  state.cam = $('cam').value;
  cams.set(state.cam);
};
$('tod').onchange = () => {
  state.tod = $('tod').value;
  world.setTimeOfDay(state.tod);
};
$('scrub').oninput = () => (state.d = Number($('scrub').value));

// Jump targets from the route's profile.
const route = circuit.route;
function findJump(kind) {
  if (kind === 'start') return 0;
  let best = 0;
  let bestVal = -Infinity;
  for (let d = 0; d < route.length; d += 10) {
    const val = kind === 'top' ? route.eleAt(d) : route.eleAt(Math.min(route.length, d + 300)) - route.eleAt(d);
    if (val > bestVal) {
      bestVal = val;
      best = d;
    }
  }
  return kind === 'top' ? Math.max(0, best - 150) : best;
}
for (const b of document.querySelectorAll('[data-jump]')) b.onclick = () => (state.d = findJump(b.dataset.jump));

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
  if (e.key === ' ') {
    e.preventDefault();
    setPlaying(!state.playing);
  } else if (e.key === 'ArrowRight') state.d = Math.min(path.length, state.d + 250);
  else if (e.key === 'ArrowLeft') state.d = Math.max(0, state.d - 250);
  else if (e.key === 'h' || e.key === 'H') document.body.classList.toggle('clean');
  else if (e.key === 'c' || e.key === 'C') {
    const keys = Object.keys(CAMERA_MODES);
    state.cam = keys[(keys.indexOf(state.cam) + 1) % keys.length];
    $('cam').value = state.cam;
    cams.set(state.cam);
  }
});

// ---- the elevation profile behind the scrub bar ---------------------------------------------------
const prof = $('profile');
function drawProfile() {
  const w = prof.clientWidth;
  const h = prof.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  if (prof.width !== Math.round(w * dpr)) {
    prof.width = Math.round(w * dpr);
    prof.height = Math.round(h * dpr);
  }
  const g = prof.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const lo = route.minEle - 2;
  const hi = Math.max(route.maxEle, lo + 40);
  const X = (d) => (d / route.length) * w;
  const Y = (e) => h - 4 - ((e - lo) / (hi - lo)) * (h - 10);
  g.beginPath();
  g.moveTo(0, h);
  for (let px = 0; px <= w; px += 2) g.lineTo(px, Y(route.eleAt((px / w) * route.length)));
  g.lineTo(w, h);
  g.closePath();
  g.fillStyle = 'rgba(255,255,255,0.16)';
  g.fill();
  g.fillStyle = 'rgba(255,255,255,0.28)';
  g.fillRect(0, 0, X(state.d), h);
  const x = X(state.d);
  g.fillStyle = '#ff8a2a';
  g.fillRect(x - 1.5, 0, 3, h);
  g.beginPath();
  g.arc(x, Y(route.eleAt(state.d)), 5, 0, 2 * Math.PI);
  g.fill();
}

// ---- simulation and frame loop -------------------------------------------------------------------
const pose = makePose();
const pa = makePose();
const pb = makePose();
let v = 0;
let lastDrawnD = state.d;
let lodTick = 0;
let landTris = 0;
let last = performance.now();
let frames = 0;
let frameSum = 0;
let statsAt = last;
let urlAt = last;

let simT = 0;
const ahead = (d, selfIdx) => {
  // Gap to the nearest rider ahead on the loop (you are index -1), for drafting.
  let best = null;
  const consider = (od) => {
    const dd = path.closed ? (((od - d) % path.length) + path.length) % path.length : od - d;
    if (dd > 0.5 && (best == null || dd < best)) best = dd;
  };
  if (selfIdx !== -1) consider(state.d);
  bots.forEach((b, i) => i !== selfIdx && consider(b.d));
  return best == null ? null : Math.max(0.3, best - 1.8);
};
let myK = 1;
function simulate(dt) {
  let rem = dt * state.speed;
  while (rem > 1e-6) {
    const h = Math.min(0.05, rem);
    rem -= h;
    simT += h;
    for (let i = 0; i < bots.length; i++) {
      const b = bots[i];
      const g = route.gradeAt(b.d);
      const power = b.base * (1 + 0.12 * Math.sin(simT * 0.07 + b.phase)) * (g > 0.04 ? 1.08 : 1);
      b.v = speedStep(b.v, { power, grade: g, massKg: MASS, kDraft: draftFactor(ahead(b.d, i)), altM: route.eleAt(b.d) }, h);
      b.d = path.wrap(b.d + b.v * h);
    }
    myK += (draftFactor(ahead(state.d, -1)) - myK) * Math.min(1, h / 0.8);
    v = speedStep(v, { power: state.watts, grade: route.gradeAt(state.d), massKg: MASS, kDraft: myK, altM: route.eleAt(state.d) }, h);
    state.d += v * h;
    if (state.d >= path.length) state.d = path.closed ? state.d - path.length : 0; // a loop: next lap; a test route: start again
  }
}

function query() {
  const q = new URLSearchParams({ route: state.route, d: String(Math.round(state.d / 10) * 10), cam: state.cam, tod: state.tod, speed: String(state.speed), w: String(state.watts), bots: String(state.bots) });
  if (!state.playing) q.set('play', '0');
  return q.toString();
}

function showStats(now) {
  const info = world.renderer.info;
  const fps = (frames * 1000) / (now - statsAt);
  const rows = [
    ['Frame rate', `${fps.toFixed(0)} fps`],
    ['Frame time', `${(frameSum / Math.max(1, frames)).toFixed(1)} ms`],
    ['Draw calls', info.render.calls],
    ['Triangles', `${(info.render.triangles / 1000).toFixed(0)} k`],
    ['Geometries', info.memory.geometries],
    ['Textures', info.memory.textures],
    performance.memory ? ['JS memory', `${(performance.memory.usedJSHeapSize / 1048576).toFixed(0)} MB`] : null,
    'sep',
    ['Distance', `${(state.d / 1000).toFixed(2)} km`],
    ['Elevation', `${route.eleAt(state.d).toFixed(0)} m`],
    ['Grade', `${(route.gradeAt(state.d) * 100).toFixed(1)} %`],
    ['Speed', `${(v * 3.6).toFixed(1)} km/h`],
    ['Draft', myK < 0.97 ? `${Math.round((1 - myK) * 100)} % less drag` : '–'],
    ['Riders', `you + ${bots.length} bots`],
    'sep',
    ['Terrain', `${terrain.stats.chunks} chunks, ${(terrain.stats.vertices / 1000).toFixed(0)} k vertices`],
    extraTris ? ['', extraTris] : null,
    ['Land drawn', `${(landTris / 1000).toFixed(0)} k tri (before culling)`],
    ['Branding', `${brand.arches} arches, ${brand.boards} boards, ${brand.distance} km boards`],
    objStats ? ['Objects', objStats] : null,
    ['Built in', `${(buildMs / 1000).toFixed(1)} s (land ${(terrainMs / 1000).toFixed(1)} s)`],
  ].filter(Boolean);
  $('stats').replaceChildren(
    ...rows.map((r) => {
      const div = document.createElement('div');
      if (r === 'sep') div.className = 'sep';
      else div.append(Object.assign(document.createElement('span'), { className: 'k', textContent: r[0] }), Object.assign(document.createElement('span'), { textContent: r[1] }));
      return div;
    }),
  );
  $('pos').textContent = `${(state.d / 1000).toFixed(2)} / ${(path.length / 1000).toFixed(1)} km · ${(v * 3.6).toFixed(0)} km/h`;
  window.cwViewerStats = { fps: Math.round(fps), frameMs: frameSum / Math.max(1, frames), calls: info.render.calls, triangles: info.render.triangles, buildMs: Math.round(buildMs) };
  frames = 0;
  frameSum = 0;
  statsAt = now;
}

function tick(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  frameSum += now - last;
  last = now;
  frames++;
  if (state.playing) simulate(dt);
  path.at(state.d, pose);
  path.at(state.d - 6, pa);
  path.at(state.d + 6, pb);
  const curvature = (pb.t.x - pa.t.x) * pose.r.x + (pb.t.z - pa.t.z) * pose.r.z;
  const cadence = state.playing && v > 0.5 ? 85 : 0;
  if (Math.abs(state.d - lastDrawnD) > 60 && !(path.closed && Math.abs(state.d - lastDrawnD) > path.length - 60)) placeBots(); // jumped: bring the group along
  lastDrawnD = state.d;
  crowd.update(
    bots.map((b) => {
      path.at(b.d - 6, pa);
      path.at(b.d + 6, pb);
      path.at(b.d, b.pose);
      const k = ((pb.t.x - pa.t.x) * b.pose.r.x + (pb.t.z - pa.t.z) * b.pose.r.z) / 12;
      return { id: b.id, pose: b.pose, lane: b.lane, v: state.playing ? b.v : 0, cadence: state.playing && b.v > 0.5 ? 85 : 0, curvature: k };
    }),
    dt,
  );
  path.at(state.d - 6, pa);
  path.at(state.d + 6, pb);
  path.at(state.d, pose);
  rider.update(pose, { lane: 1.4, v: state.playing ? v : 0, cadence, curvature: curvature / 12, dt });
  rider.object.visible = cams.shot !== 'first'; // in first person you are the rider: the camera would sit inside the helmet
  cams.update(dt, { riderPos: rider.object.position, pose, d: state.d, lean: Math.atan((v * v * (curvature / 12)) / 9.81) });
  world.follow(rider.object.position);
  if (++lodTick % 6 === 1) {
    landTris = terrain.update(world.camera.position) + (ring ? ring.update(world.camera.position) : 0); // detail by distance
    treesObj?.update(world.camera.position);
  }
  world.render();
  if (now - statsAt > 500) {
    showStats(now);
    drawProfile();
    if (document.activeElement !== $('scrub')) $('scrub').value = Math.round(state.d);
  }
  if (now - urlAt > 1500) {
    history.replaceState(null, '', `${location.pathname}?${query()}`);
    urlAt = now;
  }
  requestAnimationFrame(tick);
}
drawProfile();
requestAnimationFrame(tick);
window.addEventListener('resize', drawProfile);
