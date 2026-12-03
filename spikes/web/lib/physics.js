// Rider physics (plan §5.3): standard road-cycling model (Martin et al., 1998), no wind.
//   F = m·g·sin θ + Crr·m·g·cos θ + ½·ρ·CdA·k_draft·v²
//   E_kin += (η·P − F·v)·dt,   v = sqrt(2·E_kin / m_eff)
// Anchor (checked in the plan's review): 250 W, 83 kg system, flat road, sea level → 36.9 km/h.
export const BIKE_KG = 8;
const G = 9.81;
const CRR = 0.004;
const CDA = 0.32;
const ETA = 0.976;
const WHEEL_KG = 1.4; // rotating mass of the wheels, added to the inertia only

export const airDensity = (altM) => 1.225 * Math.exp(-altM / 8500);

// Drag factor against the gap to the rider ahead (plan §5.3). Starting values, tunable.
const DRAFT = [
  [0.3, 0.62],
  [1, 0.68],
  [1.5, 0.72],
  [2, 0.76],
  [3, 0.82],
  [5, 0.9],
  [8, 0.96],
  [10, 1],
];
export function draftFactor(gapM) {
  if (gapM == null || gapM >= 10) return 1;
  if (gapM <= DRAFT[0][0]) return DRAFT[0][1];
  for (let i = 1; i < DRAFT.length; i++) {
    const [g1, k1] = DRAFT[i];
    if (gapM <= g1) {
      const [g0, k0] = DRAFT[i - 1];
      return k0 + ((gapM - g0) / (g1 - g0)) * (k1 - k0);
    }
  }
  return 1;
}

/** One step of at most ~50 ms. Returns the new speed in m/s. massKg is rider + bike. */
export function speedStep(v, { power, grade, massKg, kDraft = 1, altM = 0 }, dt) {
  const theta = Math.atan(grade);
  const force = massKg * G * Math.sin(theta) + CRR * massKg * G * Math.cos(theta) + 0.5 * airDensity(altM) * CDA * kDraft * v * v;
  const mEff = massKg + WHEEL_KG;
  // max(v, 0.3): lets a stopped rider start rolling downhill, without letting resistance push anyone backwards.
  const eKin = 0.5 * mEff * v * v + (ETA * Math.max(0, power) - force * Math.max(v, 0.3)) * dt;
  return Math.sqrt((2 * Math.max(0, eKin)) / mEff);
}

/** Power needed to hold speed v (steady state), e.g. to show what a bot is pushing. */
export function powerFor(v, { grade, massKg, kDraft = 1, altM = 0 }) {
  const theta = Math.atan(grade);
  const force = massKg * G * Math.sin(theta) + CRR * massKg * G * Math.cos(theta) + 0.5 * airDensity(altM) * CDA * kDraft * v * v;
  return Math.max(0, Math.round((force * v) / ETA));
}
