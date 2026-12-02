// Spike 2a: which public Nostr relays pass our ephemeral signalling events, and how fast?
// For each relay: a subscriber connection (REQ on kind+topic) and a publisher connection (3 events, 1 s apart,
// ~2.5 KB encrypted content like a real SDP offer). Measures connect time, OK/reject, delivery latency.
// Usage: node network/relay-check.mjs [--relays url1,url2] [--out file.json]
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CANDIDATES } from './relays.mjs';
import { deriveRoom, encryptJson, makeKeys, signEvent, toHex, nowSec } from '../web/lib/nostr-signal.js';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const relays = arg('--relays')?.split(',') ?? CANDIDATES;
const EVENTS = 3;
const TIMEOUT_MS = 20000;

const code = toHex(crypto.getRandomValues(new Uint8Array(4))).toUpperCase();
const room = await deriveRoom(code);
// ~1.8 KB of JSON before encryption, like a gathered SDP offer with a handful of candidates.
const fakeSdp = 'v=0\r\n' + 'a=candidate:1 1 udp 2122260223 0.0.0.0 50000 typ host\r\n'.repeat(32);

function openWs(url) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('connect timeout'));
    }, 8000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve({ ws, ms: Math.round(performance.now() - t0) });
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('connect error'));
    };
  });
}

async function checkRelay(url) {
  const res = { url, connectMs: null, eose: false, accepted: 0, rejected: 0, delivered: 0, latencyMs: [], notes: [] };
  let sub, pub;
  try {
    const [s, p] = await Promise.all([openWs(url), openWs(url)]);
    sub = s.ws;
    pub = p.ws;
    res.connectMs = Math.max(s.ms, p.ms);
  } catch (e) {
    res.notes.push(e.message);
    sub?.close();
    pub?.close();
    return res;
  }

  const sentAt = new Map();
  const subId = toHex(crypto.getRandomValues(new Uint8Array(8)));
  const done = new Promise((resolve) => {
    const finish = setTimeout(resolve, TIMEOUT_MS);
    sub.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg[0] === 'EOSE') res.eose = true;
      else if (msg[0] === 'EVENT' && sentAt.has(msg[2]?.id)) {
        res.delivered++;
        res.latencyMs.push(Math.round(performance.now() - sentAt.get(msg[2].id)));
        if (res.delivered === EVENTS) {
          clearTimeout(finish);
          resolve();
        }
      } else if (msg[0] === 'CLOSED' || msg[0] === 'NOTICE') res.notes.push(`sub ${msg[0]}: ${msg[msg.length - 1]}`);
    };
    pub.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg[0] === 'OK') {
        if (msg[2]) res.accepted++;
        else {
          res.rejected++;
          res.notes.push(`reject: ${msg[3]}`);
        }
      } else if (msg[0] === 'NOTICE' || msg[0] === 'AUTH') res.notes.push(`pub ${msg[0]}: ${String(msg[1]).slice(0, 80)}`);
    };
  });

  sub.send(JSON.stringify(['REQ', subId, { kinds: [room.kind], '#x': [room.topic], since: nowSec() - 60 }]));
  await new Promise((r) => setTimeout(r, 1500)); // give the REQ time to register

  const keys = makeKeys();
  for (let i = 0; i < EVENTS; i++) {
    const content = await encryptJson(room.key, { t: 'offer', i, sdp: fakeSdp });
    const ev = signEvent(keys.sk, { kind: room.kind, topic: room.topic, content });
    sentAt.set(ev.id, performance.now());
    pub.send(JSON.stringify(['EVENT', ev]));
    await new Promise((r) => setTimeout(r, 1000));
  }
  await done;
  sub.close();
  pub.close();
  res.notes = [...new Set(res.notes)];
  return res;
}

console.log(`Room code ${code} → kind ${room.kind}, topic ${room.topic.slice(0, 12)}…  Checking ${relays.length} relays…\n`);
const results = await Promise.all(relays.map(checkRelay));
results.sort((a, b) => b.delivered - a.delivered || (median(a.latencyMs) ?? 1e9) - (median(b.latencyMs) ?? 1e9));

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

const pad = (s, n) => String(s).padEnd(n);
console.log(pad('relay', 38) + pad('conn', 7) + pad('ok/rej', 8) + pad('deliv', 7) + pad('med ms', 8) + 'notes');
for (const r of results) {
  console.log(
    pad(r.url.replace('wss://', ''), 38) +
      pad(r.connectMs ?? '-', 7) +
      pad(`${r.accepted}/${r.rejected}`, 8) +
      pad(`${r.delivered}/${EVENTS}`, 7) +
      pad(median(r.latencyMs) ?? '-', 8) +
      r.notes.join(' | ').slice(0, 90),
  );
}
const full = results.filter((r) => r.delivered === EVENTS);
console.log(`\n${full.length}/${results.length} relays delivered all ${EVENTS} events.`);

const out = arg('--out') ?? join(here, '..', 'results', `relay-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), kind: room.kind, events: EVENTS, results }, null, 2));
console.log(`Saved ${out}`);
