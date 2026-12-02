// Spike 4: build a small virtual-ride FIT file to see how Strava files it.
// Rides a GPX track (or a synthetic loop) at varying power with the plan's physics model, 1 Hz records.
//
// Usage: node strava-fit/make-fit.mjs [--gpx route.gpx] [--no-gps] [--minutes 20] [--start 2026-12-01T03:00:00Z] [--out file.fit]
//   --gpx      ride along a real route (use one of your own GPX exports to test segment matching)
//   --no-gps   leave out positions (the "export without GPS" option)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fitWriterPkg from '@markw65/fit-file-writer';

const { FitWriter } = fitWriterPkg;
const here = dirname(fileURLToPath(import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const NO_GPS = process.argv.includes('--no-gps');
const MINUTES = Number(arg('--minutes') ?? 20);
// Default start: yesterday 03:00 UTC, so it can't collide with a real activity.
const start = arg('--start') ? new Date(arg('--start')) : new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() - 1, 3, 0, 0));

// ---- route ----------------------------------------------------------------------
const R_EARTH = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;
function haversine(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

function loadGpx(path) {
  const xml = readFileSync(path, 'utf8');
  const pts = [];
  const re = /<(?:trkpt|rtept)\s+([^>]*?)\/?>([\s\S]*?)(?:<\/(?:trkpt|rtept)>|(?=<(?:trkpt|rtept)\s))/g;
  for (const m of xml.matchAll(re)) {
    const lat = Number(/lat="([^"]+)"/.exec(m[1])?.[1]);
    const lon = Number(/lon="([^"]+)"/.exec(m[1])?.[1]);
    const ele = Number(/<ele>([^<]+)<\/ele>/.exec(m[2] ?? '')?.[1] ?? NaN);
    if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push({ lat, lon, ele: Number.isFinite(ele) ? ele : null });
  }
  if (pts.length < 2) throw new Error(`no track points in ${path}`);
  return pts;
}

// Synthetic fallback: an 8 km loop with one 60 m hill. Not on a real road.
function syntheticLoop(center = { lat: 46.8, lon: 8.23 }, radiusM = 1273) {
  const pts = [];
  for (let i = 0; i <= 360; i++) {
    const a = rad(i);
    pts.push({
      lat: center.lat + ((radiusM * Math.cos(a)) / R_EARTH) * (180 / Math.PI),
      lon: center.lon + ((radiusM * Math.sin(a)) / (R_EARTH * Math.cos(rad(center.lat)))) * (180 / Math.PI),
      ele: 500 + 30 * (1 - Math.cos(a)),
    });
  }
  return pts;
}

const pts = arg('--gpx') ? loadGpx(arg('--gpx')) : syntheticLoop();
const cum = [0];
for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
const routeLen = cum[cum.length - 1];
const isLoop = haversine(pts[0], pts[pts.length - 1]) < 50;

function at(d) {
  d = isLoop ? d % routeLen : Math.min(d, routeLen);
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  const f = cum[hi] > cum[lo] ? (d - cum[lo]) / (cum[hi] - cum[lo]) : 0;
  const a = pts[lo];
  const b = pts[hi];
  const ele = a.ele != null && b.ele != null ? a.ele + f * (b.ele - a.ele) : 500;
  return { lat: a.lat + f * (b.lat - a.lat), lon: a.lon + f * (b.lon - a.lon), ele };
}

// ---- ride (plan section 5.3 physics) -----------------------------------------
const g = 9.81;
const m = 75 + 8; // rider + bike
const mEff = m + 1.4;
const CRR = 0.004;
const CDA = 0.32;
const ETA = 0.976;
const rho = (h) => 1.225 * Math.exp(-h / 8434);

let E = 0;
let dist = 0;
const recs = [];
for (let t = 0; t < MINUTES * 60; t++) {
  const power = Math.round(210 + 40 * Math.sin(t / 90) + 25 * Math.sin(t / 17));
  const here1 = at(dist);
  const ahead = at(dist + 10);
  const grade = (ahead.ele - here1.ele) / 10;
  const theta = Math.atan(grade);
  for (let k = 0; k < 10; k++) {
    const v = Math.sqrt((2 * E) / mEff);
    const F = m * g * Math.sin(theta) + CRR * m * g * Math.cos(theta) + 0.5 * rho(here1.ele) * CDA * v * Math.abs(v);
    E = Math.max(0, E + (ETA * power - F * v) * 0.1);
    dist += Math.sqrt((2 * E) / mEff) * 0.1;
  }
  const v = Math.sqrt((2 * E) / mEff);
  const p = at(dist);
  recs.push({ t, power, speed: v, dist, ...p, cadence: Math.round(88 + 6 * Math.sin(t / 40)), hr: Math.round(128 + 18 * (1 - Math.exp(-t / 300)) + 6 * Math.sin(t / 90)) });
}

// ---- FIT ----------------------------------------------------------------------
const w = new FitWriter();
const ts = (sec) => w.time(new Date(start.getTime() + sec * 1000));
const startTs = ts(0);
const endSec = recs.length - 1;
const endTs = ts(endSec);
const avg = (k) => recs.reduce((s, r) => s + r[k], 0) / recs.length;
const max = (k) => Math.max(...recs.map((r) => r[k]));
let ascent = 0;
for (let i = 1; i < recs.length; i++) ascent += Math.max(0, recs[i].ele - recs[i - 1].ele);
const pos = (r) => (NO_GPS ? {} : { position_lat: w.latlng(rad(r.lat)), position_long: w.latlng(rad(r.lon)) });
const sport = { sport: 'cycling', sub_sport: 'virtual_activity' };
const totals = {
  start_time: startTs,
  total_elapsed_time: endSec,
  total_timer_time: endSec,
  total_distance: recs[endSec].dist,
  avg_speed: recs[endSec].dist / endSec,
  max_speed: max('speed'),
  avg_power: Math.round(avg('power')),
  max_power: max('power'),
  avg_heart_rate: Math.round(avg('hr')),
  max_heart_rate: max('hr'),
  avg_cadence: Math.round(avg('cadence')),
  total_ascent: Math.round(ascent),
};

w.writeMessage('file_id', { type: 'activity', manufacturer: 'development', product: 0, serial_number: 0x43570001, time_created: startTs, product_name: 'CycloWattt spike' }, null, true);
w.writeMessage('event', { timestamp: startTs, event: 'timer', event_type: 'start' }, null, true);
recs.forEach((r, i) => {
  w.writeMessage(
    'record',
    { timestamp: ts(r.t), ...pos(r), altitude: r.ele, distance: r.dist, speed: r.speed, power: r.power, cadence: r.cadence, heart_rate: r.hr },
    null,
    i === recs.length - 1,
  );
});
w.writeMessage('event', { timestamp: endTs, event: 'timer', event_type: 'stop_all' }, null, true);
w.writeMessage('lap', { timestamp: endTs, event: 'lap', event_type: 'stop', ...sport, ...totals, ...(NO_GPS ? {} : { start_position_lat: w.latlng(rad(recs[0].lat)), start_position_long: w.latlng(rad(recs[0].lon)) }) }, null, true);
w.writeMessage('session', { timestamp: endTs, event: 'session', event_type: 'stop', trigger: 'activity_end', first_lap_index: 0, num_laps: 1, ...sport, ...totals }, null, true);
w.writeMessage('activity', { timestamp: endTs, total_timer_time: endSec, num_sessions: 1, type: 'manual', event: 'activity', event_type: 'stop', local_timestamp: endTs - start.getTimezoneOffset() * 60 }, null, true);

const view = w.finish();
const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
const out = arg('--out') ?? join(here, 'out', `cyclowattt-spike-${NO_GPS ? 'nogps' : 'gps'}.fit`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, bytes);
console.log(
  `${out}\n  ${recs.length} records, ${(recs[endSec].dist / 1000).toFixed(2)} km, avg ${totals.avg_power} W, avg ${((totals.avg_speed * 3600) / 1000).toFixed(1)} km/h, ` +
    `ascent ${totals.total_ascent} m, GPS ${NO_GPS ? 'no' : 'yes'}, route ${arg('--gpx') ?? 'synthetic loop'}, start ${start.toISOString()}`,
);
