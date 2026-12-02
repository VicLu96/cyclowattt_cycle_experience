// Spike 2e: can public Nostr relays hold a published rideout listing?
// A listing is an addressable app-data event (NIP-78, kind 30078) with a `d` tag (rideout id), a `t` tag (app
// directory) and a NIP-40 `expiration`. Per relay this checks: stored (a fresh connection gets it back),
// replaced (an edit with the same `d` replaces it), deleted (a NIP-09 deletion removes it).
// Test events use their own directory tag, expire after 10 minutes, and are deleted at the end.
// Usage: node network/listing-check.mjs [--relays url1,url2]
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { finalizeEvent } from 'nostr-tools/pure';
import { CANDIDATES } from './relays.mjs';
import { makeKeys, toHex, nowSec } from '../web/lib/nostr-signal.js';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const relays = arg('--relays')?.split(',') ?? CANDIDATES;
const TAG = 'cyclowattt-rideouts-test';
const KIND = 30078;
const keys = makeKeys();
const d = `cyclowattt-test-${toHex(crypto.getRandomValues(new Uint8Array(4)))}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const listing = (version) =>
  finalizeEvent(
    {
      kind: KIND,
      created_at: nowSec() + version, // strictly newer for the replacement
      tags: [['d', d], ['t', TAG], ['expiration', String(nowSec() + 600)]],
      content: JSON.stringify({ test: true, note: 'CycloWattt relay test listing, deleted after the test', version }),
    },
    keys.sk,
  );

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const t = setTimeout(() => {
      ws.close();
      reject(new Error('connect timeout'));
    }, 8000);
    ws.onopen = () => {
      clearTimeout(t);
      resolve(ws);
    };
    ws.onerror = () => {
      clearTimeout(t);
      reject(new Error('connect error'));
    };
  });
}

function publish(ws, ev) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ ok: false, msg: 'no OK within 6 s' }), 6000);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg[0] === 'OK' && msg[1] === ev.id) {
        clearTimeout(t);
        resolve({ ok: msg[2], msg: msg[3] ?? '' });
      }
    };
    ws.send(JSON.stringify(['EVENT', ev]));
  });
}

async function query(url) {
  const ws = await connect(url);
  const subId = toHex(crypto.getRandomValues(new Uint8Array(6)));
  const events = [];
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 6000);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg[0] === 'EVENT' && msg[1] === subId) events.push(msg[2]);
      if ((msg[0] === 'EOSE' || msg[0] === 'CLOSED') && msg[1] === subId) {
        clearTimeout(t);
        resolve();
      }
    };
    ws.send(JSON.stringify(['REQ', subId, { kinds: [KIND], authors: [keys.pk], '#t': [TAG] }]));
  });
  ws.close();
  return events.map((e) => JSON.parse(e.content).version);
}

async function check(url) {
  const r = { url, accepted: null, stored: false, replaced: false, deleted: false, notes: [] };
  try {
    const ws = await connect(url);
    const v1 = listing(1);
    const p1 = await publish(ws, v1);
    r.accepted = p1.ok;
    if (!p1.ok) r.notes.push(`reject: ${p1.msg.replace(/Country [A-Z]{2}/, 'this country')}`);
    await sleep(800);
    const q1 = await query(url);
    r.stored = q1.includes(1);

    const p2 = await publish(ws, listing(2));
    if (!p2.ok) r.notes.push(`edit reject: ${p2.msg}`);
    await sleep(800);
    const q2 = await query(url);
    r.replaced = q2.length === 1 && q2[0] === 2;
    if (!r.replaced && q2.length) r.notes.push(`after edit: versions ${q2.join(',')}`);

    const del = finalizeEvent({ kind: 5, created_at: nowSec() + 3, tags: [['a', `${KIND}:${keys.pk}:${d}`], ['k', String(KIND)]], content: 'test listing removed' }, keys.sk);
    const p3 = await publish(ws, del);
    if (!p3.ok) r.notes.push(`delete reject: ${p3.msg}`);
    await sleep(800);
    const q3 = await query(url);
    r.deleted = q3.length === 0;
    ws.close();
  } catch (e) {
    r.notes.push(e.message);
  }
  return r;
}

console.log(`Test listing d=${d}, kind ${KIND}, tag ${TAG}. Checking ${relays.length} relays…\n`);
const results = await Promise.all(relays.map(check));
const order = (x) => Number(x.stored) * 4 + Number(x.replaced) * 2 + Number(x.deleted);
results.sort((a, b) => order(b) - order(a));
const pad = (s, n) => String(s).padEnd(n);
const yn = (b) => (b ? 'yes' : 'no');
console.log(pad('relay', 36) + pad('stored', 8) + pad('edit', 6) + pad('delete', 8) + 'notes');
for (const r of results) console.log(pad(r.url.replace('wss://', ''), 36) + pad(yn(r.stored), 8) + pad(yn(r.replaced), 6) + pad(yn(r.deleted), 8) + r.notes.join(' | ').slice(0, 80));
const full = results.filter((r) => r.stored && r.replaced && r.deleted).length;
console.log(`\n${results.filter((r) => r.stored).length}/${results.length} stored the listing, ${full} handled store + edit + delete.`);

const out = join(here, '..', 'results', `listing-check-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), kind: KIND, tag: TAG, results }, null, 2));
console.log(`Saved ${out}`);
