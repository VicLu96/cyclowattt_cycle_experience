// The road as a line in 3D: samples every `step` metres (x east, y up, z south), with tangents and right vectors.
// at(d) gives the pose at a distance along the road (golden-hour-ride's at(), MIT, adapted);
// nearest(x, z) finds the closest road sample quickly (spatial hash).
import * as THREE from 'three';

export class Path {
  /** xs, ys, zs: Float64Arrays of equal length; closed: the last sample connects back to the first. */
  constructor(xs, ys, zs, step, closed = false) {
    Object.assign(this, { xs, ys, zs, step, closed });
    this.n = xs.length;
    this.length = closed ? this.n * step : (this.n - 1) * step;
    // Horizontal tangent and right vector per sample (central differences), plus the grade.
    const n = this.n;
    this.tx = new Float64Array(n);
    this.tz = new Float64Array(n);
    this.grade = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = this.#idx(i - 2);
      const b = this.#idx(i + 2);
      const dx = xs[b] - xs[a];
      const dz = zs[b] - zs[a];
      const L = Math.hypot(dx, dz) || 1;
      this.tx[i] = dx / L;
      this.tz[i] = dz / L;
      this.grade[i] = (ys[b] - ys[a]) / L;
    }
    // Spatial hash of the samples for nearest-point queries near the road.
    this.cell = 80;
    this.hash = new Map();
    for (let i = 0; i < n; i++) {
      const k = this.#key(Math.floor(xs[i] / this.cell), Math.floor(zs[i] / this.cell));
      let arr = this.hash.get(k);
      if (!arr) this.hash.set(k, (arr = []));
      arr.push(i);
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, xs[i]);
      maxX = Math.max(maxX, xs[i]);
      minZ = Math.min(minZ, zs[i]);
      maxZ = Math.max(maxZ, zs[i]);
      minY = Math.min(minY, ys[i]);
      maxY = Math.max(maxY, ys[i]);
    }
    this.bbox = { minX, maxX, minZ, maxZ, minY, maxY };
  }

  #idx(i) {
    if (this.closed) return ((i % this.n) + this.n) % this.n;
    return Math.max(0, Math.min(this.n - 1, i));
  }
  #key(cx, cz) {
    return cx * 100003 + cz;
  }

  /** Wraps (closed) or clamps (open) a distance. */
  wrap(d) {
    if (this.closed) return ((d % this.length) + this.length) % this.length;
    return Math.max(0, Math.min(this.length, d));
  }

  /** Pose at distance d: out.p (position on the centre line), out.t (unit tangent incl. slope), out.r (horizontal right). */
  at(d, out = makePose()) {
    const f = this.wrap(d) / this.step;
    const i = Math.min(Math.floor(f), this.closed ? this.n - 1 : this.n - 2);
    const j = this.#idx(i + 1);
    const k = f - i;
    out.p.set(this.xs[i] + (this.xs[j] - this.xs[i]) * k, this.ys[i] + (this.ys[j] - this.ys[i]) * k, this.zs[i] + (this.zs[j] - this.zs[i]) * k);
    const tx = this.tx[i] + (this.tx[j] - this.tx[i]) * k;
    const tz = this.tz[i] + (this.tz[j] - this.tz[i]) * k;
    const g = this.grade[i] + (this.grade[j] - this.grade[i]) * k;
    out.t.set(tx, g, tz).normalize();
    out.r.set(-tz, 0, tx).normalize();
    out.grade = g;
    return out;
  }

  /** Closest sample within ~160 m: { dist, y, i, side } (side > 0: right of the road), or null. */
  nearest(x, z) {
    const cx = Math.floor(x / this.cell);
    const cz = Math.floor(z / this.cell);
    let best = Infinity;
    let bi = -1;
    for (let dx = -2; dx <= 2; dx++)
      for (let dz = -2; dz <= 2; dz++) {
        const arr = this.hash.get(this.#key(cx + dx, cz + dz));
        if (!arr) continue;
        for (const i of arr) {
          const ex = x - this.xs[i];
          const ez = z - this.zs[i];
          const d2 = ex * ex + ez * ez;
          if (d2 < best) {
            best = d2;
            bi = i;
          }
        }
      }
    if (bi < 0) return null;
    const ex = x - this.xs[bi];
    const ez = z - this.zs[bi];
    return { dist: Math.sqrt(best), y: this.ys[bi], i: bi, side: ex * -this.tz[bi] + ez * this.tx[bi] };
  }
}

export const makePose = () => ({ p: new THREE.Vector3(), t: new THREE.Vector3(), r: new THREE.Vector3(), grade: 0 });
