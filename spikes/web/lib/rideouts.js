// Rideouts: plan, publish, edit, cancel and list group rides, with no server of ours.
//
// - A published rideout is a stored, addressable Nostr event (NIP-78 app data, kind 30078) tagged with the app's
//   directory tag. Relays keep it while the host's tab is closed, replace it when the host edits it, and drop it
//   after its NIP-40 expiration (6 h after the start). Tested on 36 public relays: see docs/02_phase0_spike_results.md.
// - While the host's lobby is open, the host also sends a short-lived "live" beacon every 10 s with the rider count.
// - Each rideout has its own signing key, kept in this browser, so only this browser can edit or cancel it. The same
//   key is the host's identity in the ride's room, so riders find the right host.
// Everything read from relays is untrusted: it is validated here and shown as plain text only.
import { finalizeEvent } from 'nostr-tools/pure';
import { makeKeys, keysFromHex, toHex, nowSec, topicToKind, verifyEvent } from './nostr-signal.js';

export const LISTING_KIND = 30078;
export const DIRECTORY_TAG = 'cyclowattt-rideouts-v1';
export const LIVE_TOPIC = 'cyclowattt-rideouts-v1-live';
export const LIVE_KIND = topicToKind(LIVE_TOPIC);
export const LIMITS = { name: 60, description: 500, hostName: 24 };
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const HOUR = 3600;
const LIVE_FOR_MS = 25000; // a beacon older than this means the lobby is closed

// ---- validation --------------------------------------------------------------------------
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export function sanitizeInfo(i = {}) {
  return {
    name: str(i.name, LIMITS.name) || 'Unnamed rideout',
    description: str(i.description, LIMITS.description),
    startsAt: Number.isFinite(i.startsAt) ? Math.floor(i.startsAt) : null,
    hostName: str(i.hostName, LIMITS.hostName),
  };
}
function parseContent(json) {
  try {
    const c = JSON.parse(json);
    if (c?.v !== 1 || !CODE_RE.test(c.code ?? '')) return null;
    return { ...sanitizeInfo(c), code: c.code, status: c.status === 'cancelled' ? 'cancelled' : 'planned', riders: Number.isFinite(c.riders) ? c.riders : 0, phase: c.phase === 'riding' ? 'riding' : 'lobby', id: str(c.id, 32) };
  } catch {
    return null;
  }
}

// ---- my rideouts (this browser only) ---------------------------------------------------------
const STORE = 'cw.myRideouts';
export function loadMine() {
  try {
    return JSON.parse(localStorage.getItem(STORE) || '[]');
  } catch {
    return [];
  }
}
const saveMine = (list) => localStorage.setItem(STORE, JSON.stringify(list));
export const findMine = (code) => loadMine().find((r) => r.code === code && !r.cancelled) ?? null;
export function upsertMine(r) {
  saveMine([...loadMine().filter((x) => x.id !== r.id), r]);
}
export function removeMine(id) {
  saveMine(loadMine().filter((x) => x.id !== id));
}
// A rideout is over 6 h after its start (or after it was created, for "start now").
export const isOver = (r) => (r.startsAt ?? r.createdAt) + 6 * HOUR < nowSec();

export function newRideout({ code, name, description, startsAt, visibility, hostName, keys = makeKeys() }) {
  return {
    id: toHex(crypto.getRandomValues(new Uint8Array(8))),
    code,
    ...sanitizeInfo({ name, description, startsAt, hostName }),
    visibility: visibility === 'public' ? 'public' : 'private',
    createdAt: nowSec(),
    skHex: toHex(keys.sk),
  };
}
export const rideoutKeys = (r) => keysFromHex(r.skHex);
export const publicInfo = (r) => sanitizeInfo(r);

// ---- publishing ------------------------------------------------------------------------------
function listingEvent(r, status) {
  const created = Math.max(nowSec(), (r.lastPublishedAt ?? 0) + 1); // an edit must be newer than the last version
  r.lastPublishedAt = created;
  return finalizeEvent(
    {
      kind: LISTING_KIND,
      created_at: created,
      tags: [
        ['d', `cyclowattt:${r.id}`],
        ['t', DIRECTORY_TAG],
        ['expiration', String(Math.max(r.startsAt ?? 0, nowSec()) + 6 * HOUR)],
      ],
      content: JSON.stringify({ v: 1, status, code: r.code, ...publicInfo(r) }),
    },
    rideoutKeys(r).sk,
  );
}

/** Publish the latest version of the listing (planned, or cancelled). Returns how many relays got it right away. */
export function publishListing(pool, r) {
  const ev = listingEvent(r, r.cancelled ? 'cancelled' : 'planned');
  if (loadMine().some((x) => x.id === r.id)) upsertMine(r);
  return pool.publish(ev);
}

/**
 * Take a rideout down by replacing its listing with a "cancelled" version.
 * Deliberately no NIP-09 deletion: in testing, one relay missed the edit and the cancel, and once the other relays
 * had deleted every version, its stale copy was the only one left and reappeared in the list. A cancelled version
 * stays newer than any stale copy, and this browser keeps it as a marker and re-sends it until it expires.
 */
export function cancelListing(pool, r) {
  r.cancelled = true;
  upsertMine(r);
  return publishListing(pool, r);
}

/** Short-lived "the lobby is open" beacon, sent every 10 s by the host of a published rideout.
 *  riders: everyone in it, host included; phase: 'lobby' or 'riding'. */
export function beaconEvent(r, riders, phase = 'lobby') {
  return finalizeEvent(
    { kind: LIVE_KIND, created_at: nowSec(), tags: [['x', LIVE_TOPIC]], content: JSON.stringify({ v: 1, id: r.id, code: r.code, riders, phase, ...publicInfo(r) }) },
    rideoutKeys(r).sk,
  );
}

// ---- the list of published rideouts -----------------------------------------------------------
export class Directory {
  constructor(pool, onChange) {
    this.onChange = onChange;
    this.listings = new Map(); // `${pubkey}:${id}` -> newest version
    this.beacons = new Map(); // `${pubkey}:${id}` -> last beacon
    this.unsubs = [
      pool.subscribe({ kinds: [LISTING_KIND], '#t': [DIRECTORY_TAG], since: nowSec() - 14 * 24 * HOUR }, (ev) => this.#onListing(ev)),
      pool.subscribe({ kinds: [LIVE_KIND], '#x': [LIVE_TOPIC] }, (ev) => this.#onBeacon(ev)),
    ];
    this.timer = setInterval(() => this.onChange(this.list()), 5000); // lobbies go quiet when beacons stop
  }

  #onListing(ev) {
    const d = ev.tags.find((t) => t[0] === 'd')?.[1] ?? '';
    if (!d.startsWith('cyclowattt:') || !verifyEvent(ev)) return;
    const key = `${ev.pubkey}:${d.slice('cyclowattt:'.length)}`;
    const prev = this.listings.get(key);
    if (prev && prev.createdAt >= ev.created_at) return;
    const c = parseContent(ev.content);
    if (!c) return;
    const expiresAt = Number(ev.tags.find((t) => t[0] === 'expiration')?.[1]) || null;
    this.listings.set(key, { ...c, key, id: d.slice('cyclowattt:'.length), pubkey: ev.pubkey, createdAt: ev.created_at, expiresAt });
    this.onChange(this.list());
  }

  #onBeacon(ev) {
    if (!verifyEvent(ev)) return;
    const c = parseContent(ev.content);
    if (!c?.id) return;
    this.beacons.set(`${ev.pubkey}:${c.id}`, { ...c, pubkey: ev.pubkey, seenAt: Date.now() });
    this.onChange(this.list());
  }

  /** Live lobbies first, then upcoming rideouts by start time. Cancelled, expired and long-past ones are left out. */
  list() {
    const now = nowSec();
    const out = new Map();
    const cancelled = new Set();
    for (const [key, l] of this.listings) {
      if (l.status === 'cancelled') cancelled.add(key);
      else if (!(l.expiresAt && l.expiresAt < now)) out.set(key, { ...l, live: false, riders: 0 });
    }
    for (const [key, b] of this.beacons) {
      if (Date.now() - b.seenAt > LIVE_FOR_MS || cancelled.has(key)) continue;
      out.set(key, { ...(out.get(key) ?? {}), ...b, key, live: true });
    }
    return [...out.values()]
      .filter((r) => r.live || !r.startsAt || r.startsAt + 30 * 60 > now) // planned but never opened: hide 30 min after start
      .sort((a, b) => Number(b.live) - Number(a.live) || (a.startsAt ?? 0) - (b.startsAt ?? 0));
  }

  stop() {
    this.unsubs.forEach((u) => u());
    clearInterval(this.timer);
  }
}
