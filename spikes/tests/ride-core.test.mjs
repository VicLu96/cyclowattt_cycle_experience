// Checks for the ride core: physics anchor, routes, Bluetooth parsers. Run: npm run test:ride
import assert from 'node:assert/strict';
import { speedStep, draftFactor } from '../web/lib/physics.js';
import { getRoute, ROUTES } from '../web/lib/routes.js';
import { parseCyclingPower, parseIndoorBikeData } from '../web/lib/power.js';

// Physics anchor from the plan: 250 W, 83 kg system, flat, sea level -> 36.9 km/h
let v = 0;
for (let t = 0; t < 300; t += 0.05) v = speedStep(v, { power: 250, grade: 0, massKg: 83, altM: 0 }, 0.05);
const kmh = v * 3.6;
console.log(`250 W flat: ${kmh.toFixed(2)} km/h`);
assert.ok(Math.abs(kmh - 36.9) < 0.2);

// Drafting at 1 m should be clearly faster
let vd = 0;
for (let t = 0; t < 300; t += 0.05) vd = speedStep(vd, { power: 250, grade: 0, massKg: 83, kDraft: draftFactor(1) }, 0.05);
console.log(`250 W drafting at 1 m: ${(vd * 3.6).toFixed(2)} km/h`);
assert.ok(vd > v * 1.08);
assert.equal(draftFactor(null), 1);
assert.equal(draftFactor(20), 1);
assert.ok(Math.abs(draftFactor(2.5) - 0.79) < 1e-9);

// 6 % climb at 250 W, 83 kg: ~ 14 km/h
let vc = 0;
for (let t = 0; t < 300; t += 0.05) vc = speedStep(vc, { power: 250, grade: 0.06, massKg: 83 }, 0.05);
console.log(`250 W at 6 %: ${(vc * 3.6).toFixed(2)} km/h`);
assert.ok(vc * 3.6 > 12 && vc * 3.6 < 16);

// Stopped on a descent: rolls away; stopped on the flat with 0 W: stays put
let vr = 0;
for (let t = 0; t < 5; t += 0.05) vr = speedStep(vr, { power: 0, grade: -0.05, massKg: 83 }, 0.05);
assert.ok(vr > 1);
assert.equal(speedStep(0, { power: 0, grade: 0, massKg: 83 }, 0.05), 0);

// Routes: identical on every build, sane grades
for (const r of ROUTES) {
  const a = getRoute(r.id);
  assert.equal(a.length, r.length);
  assert.ok(a.grade.every((g) => Math.abs(g) <= 0.25));
  console.log(`${a.name}: ${a.length} m, +${a.gain} m, grade ${(Math.min(...a.grade) * 100).toFixed(1)}..${(Math.max(...a.grade) * 100).toFixed(1)} %`);
}
assert.ok(Math.abs(getRoute('climb').gradeAt(3000) - 0.06) < 0.04);

// Cycling Power Measurement: flags 0x20 (crank data), 215 W, 1234 revs, time 2048
{
  const b = new DataView(new ArrayBuffer(8));
  b.setUint16(0, 0x20, true); b.setInt16(2, 215, true); b.setUint16(4, 1234, true); b.setUint16(6, 2048, true);
  assert.deepEqual(parseCyclingPower(b), { power: 215, crankRevs: 1234, crankTime: 2048 });
}
// with pedal balance (0x01) + wheel data (0x10) before the crank data
{
  const b = new DataView(new ArrayBuffer(15));
  b.setUint16(0, 0x31, true); b.setInt16(2, 300, true); b.setUint8(4, 100); b.setUint32(5, 999, true); b.setUint16(9, 1, true);
  b.setUint16(11, 77, true); b.setUint16(13, 4096, true);
  assert.deepEqual(parseCyclingPower(b), { power: 300, crankRevs: 77, crankTime: 4096 });
}
// Indoor Bike Data: speed (bit0 = 0), cadence (bit2), power (bit6)
{
  const b = new DataView(new ArrayBuffer(8));
  b.setUint16(0, 0x44, true); b.setUint16(2, 3215, true); b.setUint16(4, 180, true); b.setInt16(6, 250, true);
  assert.deepEqual(parseIndoorBikeData(b), { speed: 32.15, cadence: 90, power: 250 });
}
// split notification: More Data set (no speed), resistance (bit5) + power (bit6) + HR (bit9)
{
  const b = new DataView(new ArrayBuffer(7));
  b.setUint16(0, 0x261, true); b.setInt16(2, 12, true); b.setInt16(4, 180, true); b.setUint8(6, 141);
  assert.deepEqual(parseIndoorBikeData(b), { power: 180, hr: 141 });
}
console.log('ride core: all checks passed');
