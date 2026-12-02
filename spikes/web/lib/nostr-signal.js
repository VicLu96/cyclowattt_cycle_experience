// Spike: signalling over public Nostr relays (works in the browser and in Node 22+).
// A room = topic (published, hashed from the join code) + AES-GCM key (secret, from the same code).
// Events are ephemeral (kind 20000-29999), tagged ["x", topic], signed with a throwaway key.
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from 'nostr-tools/pure';

const te = new TextEncoder();
const td = new TextDecoder();

export const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
export const toB64 = (u8) => {
  let s = '';
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s);
};
export const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const nowSec = () => Math.floor(Date.now() / 1000);

// Same idea as Trystero: spread rooms over the ephemeral kind range with an FNV-1a hash.
export function topicToKind(topic) {
  let h = 2166136261;
  for (let i = 0; i < topic.length; i++) h = Math.imul(h ^ topic.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) + 20000;
}

export async function deriveRoom(code, iterations = 300_000) {
  const base = await crypto.subtle.importKey('raw', te.encode(code.trim().toUpperCase()), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('cyclowattt/room/v1'), iterations },
      base,
      512,
    ),
  );
  const topic = toHex(bits.slice(0, 32));
  const key = await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { topic, key, kind: topicToKind(topic) };
}

export async function encryptJson(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toB64(out);
}

export async function decryptJson(key, content) {
  const raw = fromB64(content);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12));
  return JSON.parse(td.decode(pt));
}

export function makeKeys() {
  const sk = generateSecretKey();
  return { sk, pk: getPublicKey(sk) };
}

// Lets a host keep the same identity across a page reload (stored in sessionStorage by the caller).
export function keysFromHex(hex) {
  const sk = Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
  return { sk, pk: getPublicKey(sk) };
}

export function signEvent(sk, { kind, topic, content }) {
  return finalizeEvent({ kind, created_at: nowSec(), tags: [['x', topic]], content }, sk);
}

export { verifyEvent };

const randomId = () => toHex(crypto.getRandomValues(new Uint8Array(8)));

// Talks to several relays at once, deduplicates events, reconnects with backoff.
export class RelayPool {
  constructor(urls, { log = () => {} } = {}) {
    this.log = log;
    this.relays = new Map(urls.map((url) => [url, { url, state: 'idle', backoffMs: 2000, ok: 0, rejected: 0, delivered: 0, lastMsg: '', connectMs: null }]));
    this.subs = new Map();
    this.seen = new Set();
    this.outbox = new Map(); // recent events, re-sent to relays that connect late
    this.stopped = false;
  }

  start() {
    for (const r of this.relays.values()) this.#connect(r);
    return this;
  }

  #connect(r) {
    if (this.stopped) return;
    r.state = 'connecting';
    const t0 = performance.now();
    let ws;
    try {
      ws = new WebSocket(r.url);
    } catch (e) {
      r.state = 'failed';
      r.lastMsg = String(e.message || e);
      return;
    }
    r.ws = ws;
    ws.onopen = () => {
      r.state = 'open';
      r.connectMs = Math.round(performance.now() - t0);
      r.backoffMs = 2000;
      for (const [subId, sub] of this.subs) this.#send(r, ['REQ', subId, { since: nowSec() - 60, ...sub.filter }]);
      for (const o of this.outbox.values()) {
        if (!o.sentTo.has(r.url) && Date.now() - o.at < 60000 && this.#send(r, ['EVENT', o.ev])) o.sentTo.add(r.url);
      }
      this.log(`relay open ${r.url} (${r.connectMs} ms)`);
    };
    ws.onmessage = (m) => this.#onMessage(r, m.data);
    ws.onerror = () => {
      r.lastMsg = r.lastMsg || 'socket error';
    };
    ws.onclose = () => {
      if (r.state === 'open') this.log(`relay closed ${r.url}`);
      r.state = 'closed';
      if (this.stopped) return;
      setTimeout(() => this.#connect(r), r.backoffMs);
      r.backoffMs = Math.min(r.backoffMs * 2, 60000);
    };
  }

  #send(r, msg) {
    if (r.ws && r.ws.readyState === 1) {
      r.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  #onMessage(r, data) {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    const [type] = msg;
    if (type === 'EVENT') {
      const [, subId, ev] = msg;
      if (!ev || this.seen.has(ev.id)) return;
      this.seen.add(ev.id);
      if (this.seen.size > 5000) this.seen.clear();
      r.delivered++;
      this.subs.get(subId)?.onEvent(ev, r.url);
    } else if (type === 'OK') {
      const [, , accepted, text] = msg;
      if (accepted) r.ok++;
      else {
        r.rejected++;
        r.lastMsg = text || 'rejected';
      }
    } else if (type === 'NOTICE' || type === 'CLOSED') {
      r.lastMsg = String(msg[msg.length - 1] || type);
    }
  }

  // `since` defaults to one minute ago (live messages only); pass your own `since` to get older stored events.
  subscribe(filter, onEvent) {
    const subId = randomId();
    this.subs.set(subId, { filter, onEvent });
    for (const r of this.relays.values()) this.#send(r, ['REQ', subId, { since: nowSec() - 60, ...filter }]);
    return () => {
      this.subs.delete(subId);
      for (const r of this.relays.values()) this.#send(r, ['CLOSE', subId]);
    };
  }

  // Sends to every open relay now, and to relays that open within the next minute.
  publish(ev) {
    const o = { ev, at: Date.now(), sentTo: new Set() };
    this.outbox.set(ev.id, o);
    for (const [id, old] of this.outbox) if (Date.now() - old.at > 60000) this.outbox.delete(id);
    for (const r of this.relays.values()) if (this.#send(r, ['EVENT', ev])) o.sentTo.add(r.url);
    return o.sentTo.size;
  }

  status() {
    return [...this.relays.values()].map(({ url, state, connectMs, ok, rejected, delivered, lastMsg }) => ({ url, state, connectMs, ok, rejected, delivered, lastMsg }));
  }

  stop() {
    this.stopped = true;
    for (const r of this.relays.values()) r.ws?.close();
  }
}

// One join code = one room. Everyone in the room receives every message; `to` addresses one peer.
export class Room {
  static async open(code, pool, onMessage, keys = makeKeys()) {
    const room = new Room();
    Object.assign(room, await deriveRoom(code));
    room.pool = pool;
    room.keys = keys;
    room.onMessage = onMessage;
    room.unsub = pool.subscribe({ kinds: [room.kind], '#x': [room.topic] }, (ev, via) => room.#onEvent(ev, via));
    return room;
  }

  get id() {
    return this.keys.pk;
  }

  async #onEvent(ev, via) {
    if (ev.pubkey === this.keys.pk || !verifyEvent(ev)) return;
    let msg;
    try {
      msg = await decryptJson(this.key, ev.content);
    } catch {
      return; // not for this room
    }
    if (msg.to && msg.to !== this.keys.pk) return;
    this.onMessage(msg, { from: ev.pubkey, via });
  }

  async send(msg) {
    const content = await encryptJson(this.key, msg);
    return this.pool.publish(signEvent(this.keys.sk, { kind: this.kind, topic: this.topic, content }));
  }

  close() {
    this.unsub?.();
  }
}
