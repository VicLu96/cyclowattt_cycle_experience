// Power sources (plan §5.4). One interface for:
//   - a Bluetooth smart trainer (Fitness Machine Service, FTMS): power + cadence, and resistance that follows the road
//   - a Bluetooth power meter (Cycling Power Service): power, and cadence if it reports crank revolutions
//   - simulated power: a slider, for trying things out without a device
// Every source has { kind, label, status, controllable, note } and read() → { power, cadence }, plus listeners that
// are called on every change. Bluetooth sources reconnect by themselves after a dropout.
const FTMS = 0x1826;
const INDOOR_BIKE_DATA = 0x2ad2;
const FTMS_CONTROL = 0x2ad9;
const FTMS_STATUS = 0x2ada;
const CPS = 0x1818;
const CP_MEASUREMENT = 0x2a63;

const STALE_MS = 3000; // no data for this long counts as 0 W (most devices stop sending when you stop pedalling)
const DIFFICULTY = 0.5; // share of the road's grade sent to the trainer (Zwift's default is 50 %)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 'ok', 'missing' (browser has no Web Bluetooth) or 'off' (no adapter, or switched off). */
export async function bluetoothSupport() {
  if (!navigator.bluetooth) return 'missing';
  try {
    return (await navigator.bluetooth.getAvailability()) ? 'ok' : 'off';
  } catch {
    return 'ok';
  }
}

class Source {
  constructor() {
    this.power = 0;
    this.cadence = null;
    this.status = 'connected'; // connected | reconnecting | lost
    this.controllable = false;
    this.note = '';
    this.lastAt = 0;
    this.listeners = new Set();
  }
  read() {
    if (this.kind !== 'sim' && performance.now() - this.lastAt > STALE_MS) return { power: 0, cadence: this.cadence == null ? null : 0 };
    return { power: this.power, cadence: this.cadence };
  }
  emit() {
    for (const fn of this.listeners) fn(this);
  }
  disconnect() {}
}

export class SimPower extends Source {
  constructor(watts = 150) {
    super();
    this.kind = 'sim';
    this.label = 'Simulated power';
    this.set(watts);
  }
  set(watts) {
    this.power = Math.max(0, Math.min(1500, Math.round(watts)));
    this.cadence = this.power > 0 ? 85 : 0;
    this.emit();
  }
}

/** Opens the browser's device chooser (needs a click), connects and starts reading. */
export async function connectBluetooth() {
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: [FTMS] }, { services: [CPS] }],
    optionalServices: [FTMS, CPS],
  });
  const src = new BleSource(device);
  await src.connect();
  return src;
}

class BleSource extends Source {
  constructor(device) {
    super();
    this.device = device;
    this.label = device.name || 'Bluetooth device';
    this.kind = null; // 'trainer' (FTMS) or 'powermeter' (CPS)
    this.closed = false;
    this.queue = Promise.resolve();
    this.pending = null;
    this.gradeSent = NaN;
    this.gradeAt = 0;
    this.gradeBusy = false;
    this.crank = null;
    this.crankSeenAt = 0;
    device.addEventListener('gattserverdisconnected', () => this.#onDisconnect());
  }

  async connect() {
    const server = await this.device.gatt.connect();
    let ftms = null;
    try {
      ftms = await server.getPrimaryService(FTMS);
    } catch {
      /* not a smart trainer */
    }
    if (ftms) {
      this.kind = 'trainer';
      await this.#setupFtms(ftms);
    } else {
      this.kind = 'powermeter';
      await this.#setupCps(await server.getPrimaryService(CPS));
    }
    this.status = 'connected';
    this.lastAt = performance.now();
    this.emit();
  }

  disconnect() {
    this.closed = true;
    try {
      this.device.gatt.disconnect();
    } catch {
      /* already gone */
    }
  }

  async #onDisconnect() {
    if (this.closed) return;
    this.status = 'reconnecting';
    this.controllable = false;
    this.emit();
    for (let i = 0; i < 6 && !this.closed; i++) {
      await sleep(1000 * (i + 1));
      try {
        await this.connect();
        return;
      } catch {
        /* try again */
      }
    }
    if (!this.closed) {
      this.status = 'lost';
      this.emit();
    }
  }

  // ---- smart trainer (FTMS) ----
  async #setupFtms(svc) {
    const data = await svc.getCharacteristic(INDOOR_BIKE_DATA);
    data.addEventListener('characteristicvaluechanged', (e) => {
      const m = parseIndoorBikeData(e.target.value);
      if (m.power != null) this.power = m.power;
      if (m.cadence != null) this.cadence = Math.round(m.cadence);
      this.lastAt = performance.now();
      this.emit();
    });
    await data.startNotifications();

    this.controllable = false;
    this.note = '';
    try {
      this.cp = await svc.getCharacteristic(FTMS_CONTROL);
      this.cp.addEventListener('characteristicvaluechanged', (e) => this.#onControlResponse(e.target.value));
      await this.cp.startNotifications();
      const r = await this.#control([0x00]); // Request Control
      if (r === 0x05) this.note = 'Another app is controlling this trainer (Zwift, Wahoo, TrainerRoad…). Close it to get road feel; power still works.';
      else if (r !== 0x01) this.note = `The trainer refused control (code ${r}); power still works.`;
      else {
        await this.#control([0x07]).catch(() => {}); // Start/Resume; "not supported" is fine
        this.controllable = true;
        this.gradeSent = NaN;
      }
    } catch (e) {
      this.note = `Resistance control is not available (${e.message}); power still works.`;
    }
    try {
      const st = await svc.getCharacteristic(FTMS_STATUS);
      st.addEventListener('characteristicvaluechanged', (e) => {
        // 0xFF: control permission lost (another app took over). Ask again.
        if (e.target.value.getUint8(0) === 0xff) this.#control([0x00]).then((r) => (this.controllable = r === 0x01)).catch(() => {});
      });
      await st.startNotifications();
    } catch {
      /* optional */
    }
  }

  // One Control Point operation at a time; each waits for the trainer's indication (or 3 s).
  #control(bytes, timeoutMs = 3000) {
    const run = async () => {
      const token = {};
      const answer = new Promise((resolve, reject) => {
        this.pending = { op: bytes[0], resolve, token };
        setTimeout(() => {
          if (this.pending?.token === token) {
            this.pending = null;
            reject(new Error('no answer from the trainer'));
          }
        }, timeoutMs);
      });
      const buf = new Uint8Array(bytes);
      await (this.cp.writeValueWithResponse ? this.cp.writeValueWithResponse(buf) : this.cp.writeValue(buf));
      return answer;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  #onControlResponse(dv) {
    if (dv.byteLength < 3 || dv.getUint8(0) !== 0x80) return;
    if (this.pending?.op === dv.getUint8(1)) {
      const p = this.pending;
      this.pending = null;
      p.resolve(dv.getUint8(2));
    }
  }

  /** Road grade (0.05 = 5 %). Sent as a simulation parameter, scaled by the difficulty, at most once per second. */
  setGrade(grade) {
    if (!this.controllable || this.status !== 'connected' || this.gradeBusy) return;
    const target = grade >= 0 ? grade * DIFFICULTY : grade * DIFFICULTY * 0.5;
    const now = performance.now();
    if (now - this.gradeAt < 1000 || Math.abs(target - this.gradeSent) < 0.002) return;
    this.gradeBusy = true;
    this.gradeAt = now;
    this.gradeSent = target;
    const g = Math.round(target * 10000); // sint16 in 0.01 %
    // Set Indoor Bike Simulation Parameters: wind 0, grade, Crr 0.004, wind resistance 0.51 kg/m
    this.#control([0x11, 0, 0, g & 0xff, (g >> 8) & 0xff, 40, 51])
      .catch(() => {})
      .finally(() => (this.gradeBusy = false));
  }

  // ---- power meter (Cycling Power Service) ----
  async #setupCps(svc) {
    this.controllable = false;
    this.note = '';
    const ch = await svc.getCharacteristic(CP_MEASUREMENT);
    ch.addEventListener('characteristicvaluechanged', (e) => {
      const now = performance.now();
      const m = parseCyclingPower(e.target.value);
      this.power = m.power;
      this.lastAt = now;
      if (m.crankRevs != null) {
        const prev = this.crank;
        if (!prev || m.crankTime !== prev.time) {
          if (prev) {
            const revs = (m.crankRevs - prev.revs + 65536) % 65536;
            const dt = ((m.crankTime - prev.time + 65536) % 65536) / 1024;
            if (dt > 0 && revs < 20) {
              this.cadence = Math.round((revs / dt) * 60);
              this.crankSeenAt = now;
            }
          }
          this.crank = { revs: m.crankRevs, time: m.crankTime };
        }
        if (now - this.crankSeenAt > 3000) this.cadence = 0;
      }
      this.emit();
    });
    await ch.startNotifications();
  }
}

// ---- parsers (exported for tests) ----------------------------------------------------------------

/** Cycling Power Measurement (0x2A63): flags uint16, instantaneous power sint16, then optional fields. */
export function parseCyclingPower(dv) {
  const flags = dv.getUint16(0, true);
  const power = dv.getInt16(2, true);
  let o = 4;
  if (flags & 0x01) o += 1; // pedal power balance
  if (flags & 0x04) o += 2; // accumulated torque
  if (flags & 0x10) o += 6; // wheel revolutions uint32 + last wheel event time uint16
  let crankRevs = null;
  let crankTime = null;
  if (flags & 0x20 && dv.byteLength >= o + 4) {
    crankRevs = dv.getUint16(o, true);
    crankTime = dv.getUint16(o + 2, true); // 1/1024 s
  }
  return { power, crankRevs, crankTime };
}

/**
 * FTMS Indoor Bike Data (0x2AD2). The layout depends on the flags; bit 0 ("More Data") is inverted: 0 means the
 * instantaneous speed is present. Some trainers split the fields over several notifications.
 */
export function parseIndoorBikeData(dv) {
  const f = dv.getUint16(0, true);
  const has = (bit) => (f & (1 << bit)) !== 0;
  const fits = (n) => dv.byteLength >= o + n;
  let o = 2;
  const out = {};
  if (!has(0) && fits(2)) {
    out.speed = dv.getUint16(o, true) / 100; // km/h
    o += 2;
  }
  if (has(1)) o += 2; // average speed
  if (has(2) && fits(2)) {
    out.cadence = dv.getUint16(o, true) / 2; // rpm
    o += 2;
  }
  if (has(3)) o += 2; // average cadence
  if (has(4)) o += 3; // total distance (uint24)
  if (has(5)) o += 2; // resistance level
  if (has(6) && fits(2)) {
    out.power = dv.getInt16(o, true);
    o += 2;
  }
  if (has(7)) o += 2; // average power
  if (has(8)) o += 5; // expended energy
  if (has(9) && fits(1)) out.hr = dv.getUint8(o);
  return out;
}
