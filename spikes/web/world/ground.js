// The ground's look (plan 03, §6.4; milestone M2). The colour comes from the SWISSIMAGE aerial photo of each spot,
// so fields, forest edges, villages and the lake shore are where they really are. Near the camera, a fine
// detail pattern (and rows in fields) keeps the photo from looking blurry, and along the road a verge covers the
// photo's own road: grass in the country, pavement in villages and the city. Vertex colours carry the relief shading (darker in hollows).
import * as THREE from 'three';
import { vnoise } from './noise.js';

let detailTex = null;
/** A tileable grey noise texture for close-up detail. */
function detailTexture() {
  if (detailTex) return detailTex;
  const N = 256;
  const data = new Uint8Array(N * N);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      // Tileable: blend the noise with its wrapped copies.
      const f = (x, y) => vnoise(x / 8, y / 8) * 0.55 + vnoise(x / 3, y / 3) * 0.3 + vnoise(x, y) * 0.15;
      const u = i / N;
      const v = j / N;
      const a = f(i, j) * (1 - u) * (1 - v) + f(i - N, j) * u * (1 - v) + f(i, j - N) * (1 - u) * v + f(i - N, j - N) * u * v;
      data[j * N + i] = Math.round(a * 255);
    }
  detailTex = new THREE.DataTexture(data, N, N, THREE.RedFormat, THREE.UnsignedByteType);
  detailTex.wrapS = detailTex.wrapT = THREE.RepeatWrapping;
  detailTex.magFilter = THREE.LinearFilter;
  detailTex.minFilter = THREE.LinearMipmapLinearFilter;
  detailTex.generateMipmaps = true;
  detailTex.anisotropy = 8; // sharp at grazing angles (steep slopes beside the road)
  detailTex.needsUpdate = true;
  return detailTex;
}

/**
 * photo: { texture, x0, z0, w, h } (north up); land: optional { texture, x0, z0, w, h } with one class per texel
 * (0 meadow, 1 forest, 2 farmland, …); verge: true if the geometry has an aRoad attribute (distance to the road).
 */
export function groundMaterial({ photo, land = null, verge = false }) {
  // Purely diffuse (Lambert): ground has no sky reflection, which at grazing angles turned slopes whitish-lilac.
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.defines = { USE_GROUND: '' };
  if (land) m.defines.USE_LAND = '';
  if (verge) m.defines.USE_VERGE = '';
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPhoto = { value: photo.texture };
    sh.uniforms.uPhotoRect = { value: new THREE.Vector4(photo.x0, photo.z0, photo.w, photo.h) };
    sh.uniforms.uDetail = { value: detailTexture() };
    if (land) {
      sh.uniforms.uLand = { value: land.texture };
      sh.uniforms.uLandRect = { value: new THREE.Vector4(land.x0, land.z0, land.w, land.h) };
    }
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\n#ifdef USE_VERGE\nattribute float aRoad;\nvarying float vRoad;\n#endif')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n#ifdef USE_VERGE\nvRoad = aRoad;\n#endif');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWPos;
uniform sampler2D uPhoto;
uniform vec4 uPhotoRect;
uniform sampler2D uDetail;
#ifdef USE_LAND
uniform sampler2D uLand;
uniform vec4 uLandRect;
#endif
#ifdef USE_VERGE
varying float vRoad;
#endif`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
vec2 guv = vec2((vWPos.x - uPhotoRect.x) / uPhotoRect.z, 1.0 - (vWPos.z - uPhotoRect.y) / uPhotoRect.w);
vec3 photo = texture2D(uPhoto, guv).rgb;
// On steep faces the photo, taken from straight above, would stretch into streaks: use its blurred average colour.
float upness = abs(normalize(cross(dFdx(vWPos), dFdy(vWPos))).y);
float steep = 1.0 - smoothstep(0.8, 0.97, upness);
photo = mix(photo, texture2D(uPhoto, guv, 5.0).rgb * 0.85, steep);
float camD = distance(vWPos, cameraPosition);
float nearW = 1.0 - smoothstep(40.0, 420.0, camD);
float n1 = texture2D(uDetail, vWPos.xz / 5.0).r;
float n2 = texture2D(uDetail, vWPos.xz / 31.0).r;
float det = 0.8 + 0.42 * n1 * (0.55 + 0.9 * n2);
#ifdef USE_LAND
vec2 luv = vec2((vWPos.x - uLandRect.x) / uLandRect.z, (vWPos.z - uLandRect.y) / uLandRect.w);
float cls = floor(texture2D(uLand, luv).r * 255.0 + 0.5);
if (cls == 1.0) det *= 0.86 + 0.2 * n2;
if (cls == 2.0) det *= 0.9 + 0.1 * sin((vWPos.x * 0.6 + vWPos.z * 0.8) * 2.6);
#endif
// Aerial photos are hazy and flat; a little more saturation brings back the summer greens. Only where green
// dominates: boosting greys (roads, gravel, roofs) would push them toward violet.
float lum = dot(photo, vec3(0.2126, 0.7152, 0.0722));
float greenish = smoothstep(0.0, 0.03, photo.g - max(photo.r, photo.b));
photo = max(vec3(0.0), mix(vec3(lum), photo, mix(1.0, 1.35, greenish)));
// SWISSIMAGE greys (gravel, ballast, roofs) carry a slight blue cast; neutralise it outside the greens.
photo.b *= mix(0.9, 1.0, greenish);
vec3 groundCol = photo * mix(1.0, det, nearW);
#ifdef USE_VERGE
// Grass where the photo around the spot is green, pavement where it isn't (streets, squares, quays) and in
// built-up areas: so no grass strip runs along city streets or over a wider real road.
vec3 around = texture2D(uPhoto, guv, 3.0).rgb;
float grassy = smoothstep(0.004, 0.03, around.g - max(around.r, around.b));
#ifdef USE_LAND
if (cls == 3.0) grassy *= 0.25;
#endif
vec3 vergeCol = mix(vec3(0.24, 0.235, 0.225) * (0.9 + 0.15 * n1), vec3(0.12, 0.19, 0.055) * (0.85 + 0.3 * n1), grassy);
groundCol = mix(vergeCol, groundCol, smoothstep(5.0, 13.0, vRoad));
#endif
diffuseColor.rgb = groundCol;`,
      );
  };
  m.customProgramCacheKey = () => `ground${land ? '-land' : ''}${verge ? '-verge' : ''}`;
  return m;
}
