// Spike 3 runner: launches the installed Chrome with a fresh profile, opens host and rider in two separate
// windows, connects them over WebRTC, then measures relay rates while the host window is visible,
// minimized, and fully covered by the rider window.
//
// Drives Chrome over the raw DevTools protocol on purpose: Playwright enables focus emulation on every page
// it controls, which keeps pages "visible" even when minimized and hides exactly the effect we measure.
//
// Usage: node hidden-host/run.mjs [--seconds 30] [--long]   (--long adds a 6-minute minimized phase)
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const PHASE_S = Number(arg('--seconds') ?? 30);
const CHROME = arg('--chrome') ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- minimal CDP client ------------------------------------------------------
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      const p = msg.id != null && this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
    };
    // If Chrome goes away (window closed, crash), fail instead of waiting forever.
    ws.onclose = () => {
      for (const p of this.pending.values()) p.reject(new Error(`${p.method}: Chrome closed the DevTools connection (were the test windows closed?)`));
      this.pending.clear();
    };
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error('CDP connect failed'));
    });
    return new Cdp(ws);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    if (this.ws.readyState !== 1) return Promise.reject(new Error(`${method}: DevTools connection is closed`));
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: no answer from Chrome within 30 s`));
      }, 30000);
      this.pending.set(id, { resolve, reject, method, timer });
    });
  }
  async eval(sessionId, expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
}

// ---- start page server and Chrome ---------------------------------------------
const server = await createServer({ root: join(here, '..', 'web'), logLevel: 'warn', server: { port: 5199, strictPort: true } });
await server.listen();
const url = 'http://localhost:5199/hidden-host.html';

const profile = mkdtempSync(join(tmpdir(), 'cw-hidden-host-'));
// --no-occlusion: keep covered windows "visible" (Chrome's own switch) to get a clean visible baseline.
const extraFlags = process.argv.includes('--no-occlusion') ? ['--disable-backgrounding-occluded-windows'] : [];
const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...extraFlags, 'about:blank'], { stdio: 'ignore' });

let version;
for (let i = 0; i < 50 && !version; i++) {
  await sleep(200);
  version = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null);
}
if (!version) throw new Error('Chrome did not start with remote debugging');
const cdp = await Cdp.connect(version.webSocketDebuggerUrl);
const results = { date: new Date().toISOString(), chrome: version.Browser, flags: extraFlags, phaseSeconds: PHASE_S, phases: [] };

try {
  const before = (await cdp.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page');
  const open = async (role) => {
    const { targetId } = await cdp.send('Target.createTarget', { url: `${url}?role=${role}`, newWindow: true });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId });
    return { targetId, sessionId, windowId };
  };
  const host = await open('host');
  const rider = await open('rider');
  for (const t of before) await cdp.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {});

  for (const p of [host, rider]) {
    for (let i = 0; i < 50; i++) {
      if (await cdp.eval(p.sessionId, 'typeof window.hh === "object"').catch(() => false)) break;
      await sleep(200);
    }
  }
  const offer = await cdp.eval(rider.sessionId, 'window.hh.offer()');
  const answer = await cdp.eval(host.sessionId, `window.hh.answer(${JSON.stringify(offer)})`);
  await cdp.eval(rider.sessionId, `window.hh.accept(${JSON.stringify(answer)})`);
  for (let i = 0; i < 75 && !(await cdp.eval(rider.sessionId, 'window.hh.connected()')); i++) await sleep(200);
  if (!(await cdp.eval(rider.sessionId, 'window.hh.connected()'))) throw new Error('peers did not connect');
  console.log(`Connected (${results.chrome}). Each phase: 5 s settle + ${PHASE_S} s measurement.\n`);

  const setBounds = (windowId, bounds) => cdp.send('Browser.setWindowBounds', { windowId, bounds });
  const place = async (windowId, b) => {
    await setBounds(windowId, { windowState: 'normal' });
    await setBounds(windowId, b);
  };
  const front = (p) => cdp.send('Target.activateTarget', { targetId: p.targetId });

  const phases = [
    {
      name: 'visible',
      setup: async () => {
        await place(host.windowId, { left: 0, top: 0, width: 640, height: 520 });
        await place(rider.windowId, { left: 660, top: 0, width: 640, height: 520 });
        await front(host);
        await front(rider);
      },
    },
    { name: 'minimized', setup: () => setBounds(host.windowId, { windowState: 'minimized' }) },
    {
      name: 'covered',
      setup: async () => {
        await place(host.windowId, { left: 120, top: 120, width: 640, height: 480 });
        await place(rider.windowId, { left: 60, top: 60, width: 800, height: 620 });
        await front(rider);
      },
    },
  ];
  if (process.argv.includes('--long')) {
    phases.push({ name: 'minimized-6min', seconds: 360, setup: () => setBounds(host.windowId, { windowState: 'minimized' }) });
  }

  const pad = (s, n) => String(s).padEnd(n);
  console.log(pad('phase', 16) + pad('host vis', 10) + pad('host timer', 12) + pad('worker', 9) + pad('states in', 11) + pad('rx timer', 10) + pad('rx msg', 9) + pad('rx worker', 10) + 'max gap t/m/w ms');
  for (const p of phases) {
    await p.setup();
    await sleep(5000);
    await cdp.eval(host.sessionId, 'window.hh.reset()');
    await cdp.eval(rider.sessionId, 'window.hh.reset()');
    await sleep((p.seconds ?? PHASE_S) * 1000);
    const h = await cdp.eval(host.sessionId, 'window.hh.stats()');
    const r = await cdp.eval(rider.sessionId, 'window.hh.stats()');
    results.phases.push({ name: p.name, host: h, rider: r });
    // Save after every phase, so a later failure doesn't lose earlier results.
    mkdirSync(join(here, '..', 'results'), { recursive: true });
    writeFileSync(join(here, '..', 'results', `hidden-host-${results.date.replace(/[:.]/g, '-')}.json`), JSON.stringify(results, null, 2));
    console.log(
      pad(p.name, 16) +
        pad(h.visibility, 10) +
        pad(h.timerHz, 12) +
        pad(h.workerHz, 9) +
        pad(h.statesInHz, 11) +
        pad(r.timer.hz, 10) +
        pad(r.msg.hz, 9) +
        pad(r.worker.hz, 10) +
        `${r.timer.maxGapMs}/${r.msg.maxGapMs}/${r.worker.maxGapMs}`,
    );
  }
} finally {
  await cdp.send('Browser.close').catch(() => {});
  chrome.kill();
  await server.close();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

const out = join(here, '..', 'results', `hidden-host-${results.date.replace(/[:.]/g, '-')}.json`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(results, null, 2));
console.log(`\nSaved ${out}`);
