// Renderer, scene, sky, sun, fog and time of day (plan 03, §7.5). Sky + environment light, and fog whose colour is
// sampled from the sky at the horizon so the haze melts into it, are golden-hour-ride's approach (MIT, adapted).
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

// Sun direction as a compass bearing (0 = north, 90 = east) and elevation above the horizon.
export const TIMES = {
  morning: { label: 'Morning', bearing: 105, elev: 14, exposure: 0.45, turbidity: 5, rayleigh: 1.6, sunColor: 0xffdcb0, sun: 5.5, hemi: 1.6 },
  midday: { label: 'Midday', bearing: 180, elev: 55, exposure: 0.36, turbidity: 3.5, rayleigh: 1.1, sunColor: 0xfff6ea, sun: 5, hemi: 1.8 },
  golden: { label: 'Golden hour', bearing: 255, elev: 9, exposure: 0.4, turbidity: 7, rayleigh: 2.2, sunColor: 0xffb070, sun: 7.5, hemi: 1.5 },
};

export function createWorld(canvas, { pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5) } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, canvas.clientWidth / canvas.clientHeight, 0.1, 30000);

  const sky = new Sky();
  sky.scale.setScalar(450000);
  const skyScene = new THREE.Scene();
  skyScene.add(sky);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT = null;

  const sun = new THREE.DirectionalLight(0xffffff, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 1, far: 600 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.5;
  // Sky light: blue-grey, not too saturated, so shaded slopes don't turn lilac.
  const hemi = new THREE.HemisphereLight(0xbac4dc, 0x5b4a30, 1.6);
  scene.add(sun, sun.target, hemi);
  scene.fog = new THREE.FogExp2(0xc8b89a, 0.00055);
  const sunDir = new THREE.Vector3();

  // The sky's own colour in one direction (linear, before tone mapping), to match the fog to the horizon.
  function sampleSky(dir) {
    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    const cam = new THREE.PerspectiveCamera(2, 1, 0.1, 10);
    cam.lookAt(dir);
    renderer.setRenderTarget(rt);
    renderer.render(skyScene, cam);
    const px = new Uint16Array(64);
    let color = new THREE.Color(0.75, 0.68, 0.6);
    try {
      renderer.readRenderTargetPixels(rt, 0, 0, 4, 4, px);
      const f = (h) => THREE.DataUtils.fromHalfFloat(h);
      const c = new THREE.Color(f(px[0]), f(px[1]), f(px[2]));
      if (Number.isFinite(c.r) && c.r + c.g + c.b > 0.01) color = c;
    } catch {
      /* keep the fallback */
    }
    renderer.setRenderTarget(null);
    rt.dispose();
    return color;
  }

  let time = 'golden';
  function setTimeOfDay(name) {
    time = TIMES[name] ? name : 'golden';
    const t = TIMES[time];
    // three.js: theta is measured from +z (south) toward +x (east); compass bearings run from north.
    const theta = THREE.MathUtils.degToRad(180 - t.bearing);
    sunDir.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - t.elev), theta);
    const u = sky.material.uniforms;
    u.turbidity.value = t.turbidity;
    u.rayleigh.value = t.rayleigh;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.82;
    u.sunPosition.value.copy(sunDir);
    envRT?.dispose();
    envRT = pmrem.fromScene(skyScene);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.6;
    scene.background = null;
    const hazeDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(87), theta + THREE.MathUtils.degToRad(70));
    scene.fog.color.copy(sampleSky(hazeDir));
    sun.color.set(t.sunColor);
    sun.intensity = t.sun;
    hemi.intensity = t.hemi;
    renderer.toneMappingExposure = t.exposure;
  }
  setTimeOfDay('golden');
  skyScene.remove(sky);
  scene.add(sky);

  /** Keep the sun's shadow box centred on what the camera follows. */
  function follow(target) {
    sun.target.position.copy(target);
    sun.position.copy(target).addScaledVector(sunDir, 300);
  }

  function resize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    document.body.dataset.lost = '1';
  });

  return {
    renderer,
    scene,
    camera,
    follow,
    resize,
    setTimeOfDay(name) {
      // The sky must be in its own scene while the environment map and the haze colour are computed.
      scene.remove(sky);
      skyScene.add(sky);
      setTimeOfDay(name);
      skyScene.remove(sky);
      scene.add(sky);
    },
    get time() {
      return time;
    },
    render() {
      renderer.render(scene, camera);
    },
  };
}
