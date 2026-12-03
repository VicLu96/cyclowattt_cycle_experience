// CycloWattt rideouts (prototype).
// Start screen: published rideouts (live list from public Nostr relays), my rideouts, plan a rideout, join with a code.
// Lobby: the host's tab is the ride server; riders find it through the relays and connect over WebRTC.
// Ride: see ride.js. The host starts it for everyone; each tab simulates its own rider, the host relays positions.
// URLs: ?host=CODE opens (or reopens) the lobby of one of my rideouts; ?join=CODE joins a rideout.
import { RelayPool, Room, makeKeys, keysFromHex, toHex, nowSec } from './lib/nostr-signal.js';
import { createPeer, makeOffer, acceptOffer, acceptAnswer, connectionInfo, candidateSummary } from './lib/rtc.js';
import { Directory, newRideout, loadMine, upsertMine, removeMine, findMine, isOver, rideoutKeys, publicInfo, sanitizeInfo, publishListing, cancelListing, beaconEvent, LIMITS } from './lib/rideouts.js';
import QRCode from 'qrcode';
import { setupPowerCard, Ride, COUNTDOWN_MS, rankEntries, deviceLabel, sanitizeDevice, isReady, fmtTime } from './ride.js';
import { ROUTES, DEFAULT_ROUTE, getRoute } from './lib/routes.js';
import { CIRCUITS, isCircuit, circuitInfo, ensureCircuitRoute } from './lib/circuits.js';
import { createBots } from './lib/bots.js';

// Build a circuit's 3D world in the lobby, while everyone waits (it takes a few seconds and blocks the page), so the
// ride can switch it on at once at the start. Progress shows at the bottom of the power card.
let worldFor = null;
function prepareWorld(routeId) {
  const c = circuitInfo(routeId);
  const note = (t) => {
    $('world3dNote').hidden = !t;
    $('world3dNote').textContent = t;
  };
  if (!c || worldFor === routeId || localStorage.getItem('cw.ride3d') === 'off') return;
  worldFor = routeId;
  note('3D world: preparing… (the page may pause for a few seconds)');
  import('./world/rideworld.js')
    .then((m) => m.prepareRideWorld(c.pack, (t) => note(`3D world: ${t.replace(/…$/, '')}…`)))
    .then(() => note(`3D world: ready ✓ (${c.name.replace(/ \(.*\)$/, '')})`))
    .catch((e) => note(`No 3D view on this computer (${e.message}); you'll ride in the plain view.`));
}

const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const isPrivateIp = (h) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.endsWith('.local');
const isPublicSite = !isLocalhost && !isPrivateIp(location.hostname);

// Relays that passed both checks on 2026-12-02: live messages 3/3, and stored listings with edit + delete.
// (relay.damus.io was dropped: it refused connections twice that day.)
const DEFAULT_RELAYS = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.snort.social', 'wss://nostr.mom', 'wss://relay.nostr.net', 'wss://offchain.pub'];
const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];
const APP_VERSION = 'ride-1'; // sent in hello; the host flags riders on an older page
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const params = new URLSearchParams(location.search);
const t0 = performance.now();
const since = () => Math.round(performance.now() - t0);
const result = (window.spikeResult = { role: null, code: null, events: {}, riders: {} });

function log(...a) {
  const line = `${String(since()).padStart(6)} ms  ${a.join(' ')}`;
  $('log').textContent += line + '\n';
  $('log').scrollTop = 1e9;
  console.log(line);
}
const mark = (name) => (result.events[name] ??= since());
const showResult = () => ($('result').textContent = JSON.stringify({ ...result, relays: undefined }, null, 2));

// ---- time ----------------------------------------------------------------------------------
function fmtWhen(s) {
  if (!s) return 'now';
  const abs = new Date(s * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const diff = s - nowSec();
  if (diff > 60 && diff < 2 * 3600) return `${abs} (in ${Math.round(diff / 60)} min)`;
  if (diff <= 60 && diff > -2 * 3600) return `${abs} (started)`;
  return abs;
}
const toLocalInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const clock = (d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// ---- mode banner and checklists -------------------------------------------------------------
function setBanner(kind, label, sub) {
  $('banner').className = `banner ${kind}`;
  $('modeLabel').textContent = label;
  $('modeSub').textContent = sub;
  $('leave').hidden = kind === '';
}
const setSub = (sub) => ($('modeSub').textContent = sub);
function step(id, state, text) {
  const li = $(id);
  li.className = state;
  if (text) li.querySelector('.text').textContent = text;
}
let leaving = false;
const goHome = () => {
  leaving = true;
  location.href = location.pathname;
};
$('leave').onclick = goHome;
function enterMode(mode, code, query = `${mode}=${code}`) {
  stopDirectory();
  $('start').hidden = true;
  $(mode === 'host' ? 'hostView' : 'joinView').hidden = false;
  window.scrollTo(0, 0);
  $('advanced').open = false;
  history.replaceState(null, '', `${location.pathname}?${query}`);
  Object.assign(result, { role: mode === 'host' ? 'host' : 'rider', code });
}

function pathLabel(p) {
  if (!p) return '—';
  if (p.local === 'relay' || p.remote === 'relay') return 'via TURN relay';
  if (p.local === 'host' && p.remote === 'host') return 'direct, same network';
  return 'direct, through routers';
}

function reachNote() {
  if (isLocalhost) return 'This link only works on this computer, for example for a second tab.';
  if (isPrivateIp(location.hostname))
    return 'Phones and computers on the same Wi-Fi can open this link (accept the certificate warning once). Devices outside your network, such as a phone on mobile data, cannot.';
  return 'Anyone with this link can open the page, from any network.';
}
$('setupPublic').hidden = !isPublicSite;
$('setupLocal').hidden = isPublicSite;
$('whereNow').textContent = isPublicSite ? '' : `You opened this page at ${location.origin}. ${reachNote()}`;
const joinLink = (code) => `${location.origin}${location.pathname}?join=${code}`;

// ---- live Wi-Fi address (local dev servers only) ------------------------------------------------
// The spike dev servers answer /__cw/lan with this PC's current addresses and whether the Wi-Fi server
// (npm run dev:lan) runs. On a static host (GitHub Pages) the endpoint doesn't exist and polling stops.
const lanListeners = new Set();
let lan = { state: 'checking' };
let lastWifiOrigin = null;
let addressChangedAt = null;

async function pollLan() {
  let info = null;
  if (isPublicSite) {
    // GitHub Pages and other web hosts have no /__cw/lan: don't even ask.
    lan = { state: 'none' };
    clearInterval(lanTimer);
    for (const fn of lanListeners) fn(lan);
    return;
  }
  try {
    const res = await fetch('/__cw/lan', { cache: 'no-store' });
    if (res.ok && (res.headers.get('content-type') ?? '').includes('json')) info = await res.json();
  } catch {
    /* not served by a spike dev server */
  }
  if (!info) {
    lan = { state: 'none' };
    clearInterval(lanTimer);
  } else if (!info.addresses.length) lan = { state: 'offline', checkedAt: new Date(info.checkedAt) };
  else {
    const best = info.addresses.find((a) => !a.virtual) ?? info.addresses[0];
    const origin = `https://${best.address}:${info.lanPort}`;
    if (lastWifiOrigin && origin !== lastWifiOrigin) addressChangedAt = new Date();
    lastWifiOrigin = origin;
    lan = { state: info.lanRunning ? 'ok' : 'stopped', origin, address: best.address, iface: best.name, checkedAt: new Date(info.checkedAt) };
  }
  for (const fn of lanListeners) fn(lan);
}
lanListeners.add((l) => {
  const box = $('wifiStart');
  box.hidden = l.state === 'none' || l.state === 'checking';
  if (l.state === 'offline') box.textContent = 'This PC is not connected to a network right now, so other devices cannot reach it.';
  else if (l.state === 'stopped') box.textContent = `This PC's Wi-Fi address is ${l.address}. Other devices can open this page once the Wi-Fi server runs: start it with "npm run dev:lan".`;
  else if (l.state === 'ok') box.textContent = `Other phones and computers on your Wi-Fi open: ${l.origin}${location.pathname}`;
});
const lanTimer = setInterval(pollLan, 5000);
pollLan();

async function copyText(text, btn) {
  if (!text) return;
  await navigator.clipboard.writeText(text);
  const old = btn.textContent;
  btn.textContent = 'Copied';
  setTimeout(() => (btn.textContent = old), 1500);
}
for (const btn of document.querySelectorAll('[data-copy]')) btn.addEventListener('click', () => copyText($(btn.dataset.copy).value, btn));

// ---- settings ---------------------------------------------------------------------------------
$('relays').value = localStorage.getItem('cw.relays') ?? DEFAULT_RELAYS.join('\n');
$('ice').value = localStorage.getItem('cw.ice') ?? JSON.stringify(DEFAULT_ICE, null, 1);
$('meteredApp').value = localStorage.getItem('cw.meteredApp') ?? '';
$('meteredKey').value = localStorage.getItem('cw.meteredKey') ?? '';
// Name: per tab first (so a host and a rider tested in one browser keep their own names), last-used as default.
$('name').value = sessionStorage.getItem('cw.name') ?? localStorage.getItem('cw.name') ?? '';
$('forceRelay').checked = params.get('force') === 'relay';
for (const id of ['relays', 'ice', 'meteredApp', 'meteredKey', 'name']) $(id).addEventListener('change', () => localStorage.setItem(`cw.${id}`, $(id).value));
$('name').addEventListener('change', () => sessionStorage.setItem('cw.name', $('name').value));

$('fetchTurn').onclick = async () => {
  try {
    const app = $('meteredApp').value.trim();
    const key = $('meteredKey').value.trim();
    const res = await fetch(`https://${app}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(key)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const servers = await res.json();
    $('ice').value = JSON.stringify([...DEFAULT_ICE, ...servers], null, 1);
    localStorage.setItem('cw.ice', $('ice').value);
    log(`TURN credentials fetched: ${servers.length} entries`);
    alert(`Added ${servers.length} TURN entries.`);
  } catch (e) {
    log(`TURN fetch failed: ${e.message}`);
    alert(`Could not fetch TURN credentials: ${e.message}`);
  }
};

const relayList = () => $('relays').value.split(/\s+/).filter(Boolean);
const iceList = () => JSON.parse($('ice').value || '[]');
const myName = () => $('name').value.trim().slice(0, LIMITS.hostName);

function startPool() {
  const pool = new RelayPool(relayList(), { log }).start();
  setInterval(() => {
    result.relays = pool.status();
    $('relayTable').innerHTML =
      '<tr><th>relay</th><th>state</th><th>connect ms</th><th>accepted</th><th>rejected</th><th>received</th></tr>' +
      result.relays.map((r) => `<tr><td>${r.url.replace('wss://', '')}</td><td>${r.state}</td><td>${r.connectMs ?? ''}</td><td>${r.ok}</td><td>${r.rejected}</td><td>${r.delivered}</td></tr>`).join('');
  }, 1000);
  return pool;
}
const openRelays = (pool) => pool.status().filter((r) => r.state === 'open').length;

const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHABET[b % ALPHABET.length]).join('');
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function rttStats(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return { n: s.length, median: s[Math.floor(s.length / 2)], p95: s[Math.floor(s.length * 0.95)], max: s[s.length - 1] };
}

// ---- start screen: published rideouts, my rideouts, plan ------------------------------------------
let dirPool = null;
let directory = null;
let dirReady = false;

function startDirectory() {
  dirPool = new RelayPool(relayList(), { log }).start();
  directory = new Directory(dirPool, renderDirectory);
  // Re-send the latest version of each of my published rideouts (including cancelled ones), so a relay that missed
  // an edit or a cancellation catches up. Repeated every 5 minutes while the start screen is open.
  const refresh = () => {
    if (!dirPool) return;
    for (const r of loadMine()) if (r.visibility === 'public' && !isOver(r)) publishListing(dirPool, r);
  };
  refresh();
  const refreshTimer = setInterval(() => (dirPool ? refresh() : clearInterval(refreshTimer)), 5 * 60 * 1000);
  setTimeout(() => {
    dirReady = true;
    if (directory) renderDirectory(directory.list());
  }, 6000);
}
function stopDirectory() {
  directory?.stop();
  dirPool?.stop();
  directory = dirPool = null;
}

// Another tab of this browser planned, edited or cancelled a rideout: refresh both lists.
window.addEventListener('storage', (e) => {
  if (e.key === 'cw.myRideouts' && directory) {
    renderMine();
    renderDirectory(directory.list());
  }
});

let mineLive = '';
function renderDirectory(list) {
  // Keep "My rideouts" in step with which of my lobbies are live.
  const liveMine = list.filter((r) => r.live).map((r) => r.id).join();
  if (liveMine !== mineLive) {
    mineLive = liveMine;
    renderMine();
  }
  const box = $('rideoutList');
  box.replaceChildren();
  const mine = new Map(loadMine().map((r) => [r.id, r]));
  if (!list.length) {
    box.append(el('p', 'hint', dirReady ? "No published rideouts right now. Plan one below, or join a friend's rideout with a code." : 'Looking for published rideouts…'));
    return;
  }
  for (const r of list) {
    const own = mine.get(r.id);
    const card = el('div', `rideout${r.live ? ' live' : ''}`);
    const head = el('div', 'r-head');
    head.append(el('span', 'r-name', r.name));
    head.append(el('span', `badge${r.live ? ' live' : ''}`, r.live ? `${r.phase === 'riding' ? 'Riding now' : 'Lobby open'} · ${r.riders} rider${r.riders === 1 ? '' : 's'}` : fmtWhen(r.startsAt)));
    card.append(head);
    card.append(el('div', 'r-meta', `Hosted by ${r.hostName || 'someone'} · code ${r.code}${own ? ' · your rideout' : ''}`));
    if (r.description) card.append(el('p', 'r-desc', r.description));
    const actions = el('div', 'r-actions');
    if (own && r.live) {
      actions.append(el('span', 'hint', 'Your lobby is open in another tab or window.'));
    } else if (own) {
      const open = el('button', 'primary host-btn', 'Open lobby');
      open.onclick = () => host(own.code, own);
      actions.append(open);
    } else {
      const go = el('button', 'primary join-btn', r.live ? (r.phase === 'riding' ? 'Join (under way)' : 'Join') : 'Join and wait for the host');
      go.onclick = () => join(r.code, sanitizeInfo(r));
      actions.append(go);
    }
    card.append(actions);
    box.append(card);
  }
}

function renderMine() {
  const list = loadMine()
    .filter((r) => {
      if (!isOver(r)) return !r.cancelled; // cancelled ones stay stored as markers, but aren't shown
      removeMine(r.id);
      return false;
    })
    .sort((a, b) => (a.startsAt ?? 0) - (b.startsAt ?? 0));
  $('mineBox').hidden = !list.length;
  const box = $('mineList');
  box.replaceChildren();
  const liveIds = new Set((directory?.list() ?? []).filter((x) => x.live).map((x) => x.id));
  for (const r of list) {
    const live = liveIds.has(r.id);
    const card = el('div', 'rideout mine');
    const head = el('div', 'r-head');
    head.append(el('span', 'r-name', r.name), el('span', `badge${live ? ' live' : ''}`, live ? 'Lobby open' : fmtWhen(r.startsAt)));
    card.append(head);
    card.append(el('div', 'r-meta', `${r.visibility === 'public' ? 'Published in the list' : 'Private: only with the code or link'} · code ${r.code}`));
    if (r.description) card.append(el('p', 'r-desc', r.description));
    const actions = el('div', 'r-actions');
    const open = el('button', 'primary host-btn', 'Open lobby');
    open.onclick = () => host(r.code, r);
    if (live) {
      open.textContent = 'Lobby open elsewhere';
      open.disabled = true;
      open.title = 'The lobby of this rideout is open in another tab or window.';
    }
    const copy = el('button', 'plain', 'Copy invite link');
    copy.onclick = () => copyText(joinLink(r.code), copy);
    const cancel = el('button', 'danger', 'Cancel rideout');
    cancel.onclick = () => {
      if (!confirm(`Cancel "${r.name}"? It disappears from the list, and riders can no longer join it.`)) return;
      if (r.visibility === 'public' && dirPool) cancelListing(dirPool, r);
      else removeMine(r.id); // private: nothing was published
      renderMine();
      if (directory) renderDirectory(directory.list());
    };
    actions.append(open, copy, cancel);
    card.append(actions);
    box.append(card);
  }
}

function planMode() {
  const later = document.querySelector('input[name=when]:checked').value === 'later';
  $('planBtn').textContent = later ? ($('rPublic').checked ? 'Publish rideout' : 'Save rideout') : 'Start hosting now';
}
for (const radio of document.querySelectorAll('input[name=when]')) radio.addEventListener('change', planMode);
$('rPublic').addEventListener('change', planMode);
$('rTime').addEventListener('focus', () => {
  document.querySelector('input[name=when][value=later]').checked = true;
  planMode();
});
{
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  $('rTime').value = toLocalInput(d);
}

$('planBtn').onclick = () => {
  const hint = (text, cls = 'hint bad') => {
    $('planHint').textContent = text;
    $('planHint').className = cls;
  };
  const name = $('rName').value.trim();
  if (!name) {
    hint('Give the rideout a name.');
    $('rName').focus();
    return;
  }
  const later = document.querySelector('input[name=when]:checked').value === 'later';
  let startsAt = nowSec();
  if (later) {
    const t = Date.parse($('rTime').value);
    if (!Number.isFinite(t) || t / 1000 < nowSec() + 60) {
      hint('Pick a start time in the future.');
      return;
    }
    startsAt = Math.floor(t / 1000);
  }
  localStorage.setItem('cw.name', myName());
  const r = newRideout({ code: newCode(), name, description: $('rDesc').value, startsAt, visibility: $('rPublic').checked ? 'public' : 'private', hostName: myName() });
  upsertMine(r);
  if (!later) return host(r.code, r);
  if (r.visibility === 'public') publishListing(dirPool, r);
  $('rName').value = '';
  $('rDesc').value = '';
  hint(
    `${r.visibility === 'public' ? 'Published' : 'Saved'}: "${r.name}", ${fmtWhen(r.startsAt)}. Send riders the invite link under My rideouts, and open the lobby when it's time.`,
    'hint good',
  );
  renderMine();
  if (directory) renderDirectory(directory.list());
};

// ---- steps bar --------------------------------------------------------------------------------
// states: { stepName: 'done' | 'current' | '' }
function setSteps(id, states) {
  for (const li of $(id).children) li.className = states[li.dataset.step] ?? '';
}
const num = (x) => (Number.isFinite(x) ? x : 0);
// Where another rider is now: last known distance plus speed × age (at most 2 s ahead).
const extrapolate = (s, now) => (s.fin != null ? s.d : s.d + s.v * Math.min(2, Math.max(0, now - s.at) / 1000));
const parseMsg = (data) => {
  try {
    return JSON.parse(data);
  } catch {
    return {};
  }
};

// ---- host ------------------------------------------------------------------------------------
// Without a planned rideout (e.g. ?host=CODE from an old link): same identity after a reload of the same code.
function hostKeys(code) {
  const slot = `cw.hostKey.${code}`;
  const saved = sessionStorage.getItem(slot);
  if (saved) return keysFromHex(saved);
  const keys = makeKeys();
  sessionStorage.setItem(slot, toHex(keys.sk));
  return keys;
}

// solo: a ride on your own (with bots if you like): the same lobby and ride, but nothing is published, no meeting
// points are contacted and nobody can join.
async function host(code, rideout = findMine(code), { solo = false } = {}) {
  enterMode('host', code, solo ? 'solo=1' : undefined);
  if (solo) rideout = null;
  const hostName = rideout?.hostName || myName();
  const hostLabel = hostName || 'Host';
  sessionStorage.setItem('cw.name', hostName);
  const keys = rideout ? rideoutKeys(rideout) : hostKeys(code);
  const hostStartedAt = Date.now(); // lets riders prefer the newest host page for this code
  let info = rideout ? publicInfo(rideout) : sanitizeInfo({ name: solo ? 'Solo ride' : `Rideout ${code}`, hostName });
  const isPublic = rideout?.visibility === 'public';
  const upcoming = () => (rideout?.startsAt ?? 0) > nowSec() + 60;

  // Ride state: lobby → countdown → riding → ended
  let announced = false;
  let started = false;
  let startAt = null; // performance.now() of the start
  let ended = false;
  let ride = null;
  // The two Ägerisee circuits; the Raten loop is the default.
  const savedRoute = localStorage.getItem('cw.route');
  let routeId = isCircuit(savedRoute) ? savedRoute : CIRCUITS[0].id;
  let laps = Math.min(5, Math.max(1, Number(localStorage.getItem('cw.laps')) || 1)); // circuits only
  // Bots: this tab simulates them and sends them to everyone with the other riders.
  const pick = (key, allowed) => (allowed.includes(Number(localStorage.getItem(key))) ? Number(localStorage.getItem(key)) : 0);
  let botRiding = pick('cw.bots', [0, 2, 5, 10]);
  let botRivals = pick('cw.rivals', [0, 1, 2, 3]);
  let botSim = null; // { bots, step } once the ride starts
  let botT = null; // performance.now() of the last bot step
  const phaseNow = () => (ended ? 'ended' : !started ? 'lobby' : performance.now() < startAt ? 'countdown' : 'riding');

  function renderInfo() {
    $('hostTitle').textContent = info.name;
    $('hostDesc').textContent = info.description || 'No description yet.';
    $('hostDesc').className = `desc${info.description ? '' : ' empty'}`;
    const where = isPublic ? 'Published in the rideout list' : 'Private: only people with the code or link can join';
    $('hostWhen').textContent = `${where} · ${rideout?.startsAt && upcoming() ? `starts ${fmtWhen(rideout.startsAt)}` : 'happening now'}`;
    document.title = solo ? 'Solo ride · CycloWattt' : `Hosting: ${info.name} · CycloWattt`;
    if (!started && !solo) $('modeLabel').textContent = `HOSTING · ${info.name}`;
  }
  if (solo) setBanner('host', 'SOLO RIDE', 'Just you (and your bots, if you add some) on this computer. Nothing is published.');
  else setBanner('host', `HOSTING · ${info.name}`, `Code ${code} · This computer is the ride server. Getting ready…`);
  renderInfo();
  $('leave').textContent = solo ? 'End ride' : upcoming() ? 'Close lobby' : 'End rideout';
  // Solo: only the power source, the route with laps and bots, and the start.
  for (const id of ['hostInfo', 'inviteCard', 'ridersTable', 'hostCallout']) $(id).hidden = solo;
  for (const li of $('hostSteps').children) li.hidden = solo && ['open', 'invite'].includes(li.dataset.step);
  if (solo) {
    $('powerCard').querySelector('.num').textContent = '1';
    $('startTitle').innerHTML = '<span class="num">2</span>Route, bots and start';
    $('hostSteps').querySelector('[data-step="start"]').textContent = 'Start the ride';
    $('startBtn').textContent = 'Start the ride';
  }
  $('hostCode').textContent = code;
  $('hostLink').value = joinLink(code);
  $('reachNote').textContent = reachNote();

  let qrFor = null;
  const drawQr = (link, caption) => {
    $('qrBox').hidden = !link;
    if (caption) $('qrCaption').textContent = caption;
    if (!link || link === qrFor) return;
    qrFor = link;
    QRCode.toCanvas($('qr'), link, { width: 168, margin: 1 }).catch((e) => log(`QR failed: ${e.message}`));
  };
  const showWifi = (on) => ['wifiLabel', 'wifiRow', 'wifiNote'].forEach((id) => ($(id).hidden = !on));

  lanListeners.add((l) => {
    if (l.state === 'checking') return;
    if (l.state === 'none') {
      // Served from a normal web host: the page's own address is the join link.
      showWifi(false);
      $('localLabel').textContent = 'Join link';
      drawQr(isLocalhost ? null : $('hostLink').value, 'Scan with a phone to join');
      return;
    }
    showWifi(true);
    for (const id of ['localLabel', 'localRow', 'reachNote']) $(id).hidden = !isLocalhost;
    $('localLabel').textContent = 'This computer';
    const note = $('wifiNote');
    if (l.state === 'ok') {
      const link = `${l.origin}${location.pathname}?join=${code}`;
      if ($('wifiLink').value !== link) $('wifiLink').value = link;
      drawQr(link, 'Scan with a phone on the same Wi-Fi');
      note.textContent = `For phones and computers on the same Wi-Fi. This PC's address is ${l.address} (${l.iface}), checked ${clock(l.checkedAt)}; the link updates by itself if it changes.`;
      if (addressChangedAt) note.append(el('span', 'changed', ` The address changed at ${clock(addressChangedAt)}: send riders the new link.`));
    } else {
      $('wifiLink').value = '';
      drawQr(null);
      if (l.state === 'stopped') {
        $('wifiLink').placeholder = 'Wi-Fi server not running';
        note.textContent = `This PC's address is ${l.address}, but the Wi-Fi server isn't running. Start it in a terminal with "npm run dev:lan"; the link appears here by itself.`;
      } else {
        $('wifiLink').placeholder = 'no network';
        note.textContent = 'This PC is not connected to a network right now.';
      }
    }
  });
  pollLan();

  const pool = solo ? null : startPool();
  const riders = new Map();
  const connectedRiders = () => [...riders.values()].filter((r) => r.status === 'connected');
  const connectedCount = () => connectedRiders().length;
  const sendTo = (r, msg) => {
    if (r.peer.ctrl.readyState === 'open') r.peer.ctrl.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  };
  const toRiders = (msg) => {
    const text = JSON.stringify(msg);
    for (const r of riders.values()) sendTo(r, text);
  };
  window.addEventListener('beforeunload', (e) => {
    if (!leaving && !ended && (connectedCount() > 0 || started)) e.preventDefault();
  });

  // ---- step 3: the host's own power source (the host rides too) ----
  const card = setupPowerCard({
    onChange: () => {
      broadcastLobby();
      renderRiders();
      if (card.source && !started && isCircuit(routeId)) prepareWorld(routeId); // build the 3D world while waiting
    },
  });
  card.place($('hostPowerSlot'));

  // ---- route ----
  $('routeSel').replaceChildren(
    ...CIRCUITS.map((c) => {
      const o = el('option', null, `${c.name} · ${c.summary}`);
      o.value = c.id;
      return o;
    }),
  );
  $('routeSel').value = routeId;
  const showRoute = () => {
    const c = circuitInfo(routeId);
    $('lapsField').hidden = !c;
    $('lapsSel').value = String(laps);
    $('routeAbout').textContent = c ? `${c.about} Everyone sees it in 3D (a plain view where 3D isn't available).${laps > 1 ? ` ${laps} laps.` : ''}` : getRoute(routeId).about;
    if (c) ensureCircuitRoute(routeId).catch((e) => log(`circuit ${routeId}: ${e.message}`)); // load its route early
    if (c && card.source) prepareWorld(routeId); // and build its 3D world while waiting
  };
  showRoute();
  $('lapsSel').onchange = () => {
    laps = Number($('lapsSel').value) || 1;
    localStorage.setItem('cw.laps', String(laps));
    showRoute();
    broadcastLobby();
  };
  $('routeSel').onchange = () => {
    routeId = $('routeSel').value;
    localStorage.setItem('cw.route', routeId);
    showRoute();
    broadcastLobby();
  };
  const showBots = () => {
    $('botsSel').value = String(botRiding);
    $('rivalsSel').value = String(botRivals);
    $('botsSel').disabled = $('rivalsSel').disabled = started;
    $('botsAbout').textContent =
      'Riding bots ride at their own pace (150–270 W); you can draft behind them. ' +
      'A rival picks a rider, overtakes and stays 15–35 m in front. Chase it: ride harder than usual and it tires, the gap closes slowly and you get past. ' +
      'It drops back, recovers and attacks again a few minutes later. Everyone sees the same bots.';
  };
  showBots();
  $('botsSel').onchange = $('rivalsSel').onchange = () => {
    botRiding = Number($('botsSel').value) || 0;
    botRivals = Number($('rivalsSel').value) || 0;
    localStorage.setItem('cw.bots', String(botRiding));
    localStorage.setItem('cw.rivals', String(botRivals));
    broadcastLobby();
  };

  // What every rider's lobby shows: who's here, whose power source is connected, the route, and the phase.
  const lobbyMsg = () => ({
    t: 'lobby',
    phase: phaseNow(),
    route: routeId,
    laps: isCircuit(routeId) ? laps : 1,
    bots: { riding: botRiding, rivals: botRivals },
    elapsedMs: started ? Math.round(performance.now() - startAt) : null,
    riders: [{ id: 'host', name: hostLabel, host: true, device: card.describe() }, ...connectedRiders().map((r) => ({ id: r.id, name: r.name || 'Rider', device: r.device }))],
  });
  const broadcastLobby = () => toRiders(lobbyMsg());

  // ---- leave: close the lobby, end before the start, or end the ride and show the results ----
  $('leave').onclick = () => {
    if (ended) return goHome();
    if (!started && upcoming()) {
      if (connectedCount() && !confirm('Close the lobby? Connected riders are disconnected. The rideout stays planned.')) return;
      setTimeout(goHome, 400);
      return;
    }
    if (solo && !started) return goHome();
    if (!confirm(solo ? 'End the ride and show the results?' : `End "${info.name}" for everyone?${started ? ' Everyone sees the results.' : ''}${isPublic ? ' It is also removed from the list.' : ''}`)) return;
    ended = true;
    if (isPublic) cancelListing(pool, rideout);
    else if (rideout) removeMine(rideout.id);
    if (!started) {
      toRiders({ t: 'end', results: [] });
      setTimeout(goHome, 400); // give the last messages a moment to go out
      return;
    }
    const results = finalResults();
    toRiders({ t: 'end', results });
    ride.end(results);
    $('resultsNote').textContent = `${info.name} · ${getRoute(routeId).name}`;
    $('leave').textContent = 'Back to start';
    setBanner('host', `ENDED · ${info.name}`, solo ? 'Your ride is over.' : 'The rideout is over. Every rider sees these results too.');
  };
  $('backHome').onclick = goHome;

  // ---- edit name and description ----
  $('editInfo').onclick = () => {
    $('eName').value = info.name;
    $('eDesc').value = info.description;
    $('eHint').textContent = '';
    $('editForm').hidden = false;
    $('editInfo').hidden = true;
    $('eName').focus();
  };
  $('eCancel').onclick = () => {
    $('editForm').hidden = true;
    $('editInfo').hidden = false;
  };
  $('editForm').onsubmit = (e) => {
    e.preventDefault();
    const name = $('eName').value.trim();
    if (!name) {
      $('eHint').textContent = 'The rideout needs a name.';
      $('eHint').className = 'hint bad';
      return;
    }
    if (!rideout) {
      // A lobby opened from a bare code becomes a private rideout of mine, keeping the same host identity.
      rideout = newRideout({ code, name, description: '', startsAt: nowSec(), visibility: 'private', hostName, keys });
    }
    Object.assign(rideout, sanitizeInfo({ ...rideout, name, description: $('eDesc').value }));
    upsertMine(rideout);
    info = publicInfo(rideout);
    renderInfo();
    if (isPublic) {
      publishListing(pool, rideout);
      sendBeacon();
    }
    toRiders({ t: 'info', info });
    announce();
    $('editForm').hidden = true;
    $('editInfo').hidden = false;
    log('rideout details updated');
  };

  // ---- who's here ----
  function renderRiders() {
    const rows = [
      `<tr><td><b>${esc(hostLabel)}</b> (you, host)</td><td>${esc(deviceLabel(card.describe()))}</td><td>${card.source ? '<span class="ok">✓ ready</span>' : '<span class="wait">not yet</span>'}</td><td>this computer</td><td>—</td></tr>`,
      ...[...riders.values()].map((r) => {
        const ready = r.status !== 'connected' ? r.status : isReady(r.device) ? '<span class="ok">✓ ready</span>' : '<span class="wait">connecting a power source…</span>';
        const old = r.app && r.app !== APP_VERSION ? ' <span class="wait">(older app version: ask them to reload)</span>' : '';
        return `<tr><td><b>${esc(r.name || `Rider ${r.id.slice(0, 4)}`)}</b>${old}</td><td>${esc(r.status === 'connected' ? deviceLabel(r.device) : '—')}</td><td>${ready}</td><td>${r.status === 'connected' ? pathLabel(r.pair) : r.status}</td><td>${r.pair?.rttMs != null && r.status === 'connected' ? `${r.pair.rttMs} ms` : '—'}</td></tr>`;
      }),
    ];
    $('riderRows').innerHTML = rows.join('');
    const n = connectedCount();
    if (n > 0) {
      step('hs-wait', 'done', `${n} rider${n > 1 ? 's' : ''} joined. More can still join.`);
      if (!started) setSub(`Code ${code} · This computer is the ride server · ${n} rider${n > 1 ? 's' : ''} in the lobby`);
    } else if (announced) step('hs-wait', 'active', 'Waiting for riders to join…');
    renderStart();
  }

  // Who hasn't connected a power source yet: "you" (the host) first, then the riders.
  // Nobody has to wait for it: the host can always start. Whoever has no power source stays at the start line
  // until they connect one, which also works during the ride.
  const missingPower = () => [...(card.source ? [] : ['you']), ...connectedRiders().filter((r) => !isReady(r.device)).map((r) => r.name || 'a rider')];
  const nameList = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const missingText = (xs) => {
    const s = nameList(xs);
    return `${s.charAt(0).toUpperCase()}${s.slice(1)} ${xs.length === 1 && xs[0] !== 'you' ? "hasn't" : "haven't"} connected a power source yet.`;
  };
  const missingEffect = (xs) =>
    `${xs.length === 1 && xs[0] === 'you' ? 'you stay at the start line until you connect one' : 'whoever has none stays at the start line until they connect one'}, which also works during the ride.`;

  function renderStart() {
    const here = connectedRiders();
    const missing = missingPower();
    $('startBtn').disabled = started;
    let hint;
    if (started) hint = 'The rideout has started.';
    else if (solo) hint = card.source ? 'Ready when you are: a 5-second countdown, then you ride.' : 'Connect your power source above first (or start anyway and connect it during the ride).';
    else {
      const who = !here.length ? 'Nobody has joined yet: wait for riders, or start and ride alone (riders can still join after the start).' : missing.length ? '' : `Everyone is ready: ${here.length + 1} riders.`;
      const power = missing.length ? `${missingText(missing)} You can start anyway: ${missingEffect(missing)}` : '';
      hint = [who, power, 'Everyone gets a 5-second countdown.'].filter(Boolean).join(' ');
    }
    $('startHint').textContent = hint;
    const n = here.length;
    setSteps('hostSteps', {
      open: announced ? 'done' : 'current',
      invite: n ? 'done' : announced ? 'current' : '',
      power: card.source ? 'done' : 'current',
      start: started ? 'done' : announced ? 'current' : '',
      ride: started ? (ended ? 'done' : 'current') : '',
    });
    $('hostSteps').children[1].textContent = n ? `Invite riders (${n} joined)` : 'Invite riders';
  }

  // ---- step 4: start ----
  $('startBtn').onclick = async () => {
    if (started) return;
    const missing = missingPower();
    const effect = missingEffect(missing);
    if (missing.length && !confirm(`${missingText(missing)} ${effect.charAt(0).toUpperCase()}${effect.slice(1)}\n\nStart now?`)) return;
    if (isCircuit(routeId)) {
      // The circuit's route must be loaded before the physics starts (small: ~100 KB, usually already there).
      $('startBtn').disabled = true;
      $('startHint').textContent = 'Loading the circuit…';
      try {
        await ensureCircuitRoute(routeId);
      } catch (e) {
        $('startHint').textContent = `Could not load the circuit (${e.message}). Pick another route or try again.`;
        $('startBtn').disabled = false;
        return;
      }
      if (started) return;
    }
    started = true;
    startAt = performance.now() + COUNTDOWN_MS;
    toRiders({ t: 'start', inMs: COUNTDOWN_MS, route: routeId, laps: isCircuit(routeId) ? laps : 1 });
    broadcastLobby();
    sendBeacon();
    log(`rideout started: route ${routeId}, ${connectedCount()} riders`);
    renderStart();
    $('hostView').hidden = true;
    ride = new Ride({ routeId, laps: isCircuit(routeId) ? laps : 1, meId: 'host', card, isHost: true, others: hostOthers, onState: sendSnapshot });
    ride.start(startAt);
    if (botRiding + botRivals) botSim = createBots({ riding: botRiding, rivals: botRivals, route: ride.route });
    showBots();
    window.cwRide = ride; // for testing in the console
    window.cwBots = botSim;
    card.place($('ridePowerSlot'), { compact: true });
    $('leave').textContent = solo ? 'End ride' : 'End rideout';
    if (solo) setBanner('host', 'SOLO RIDE', `${circuitInfo(routeId)?.name ?? getRoute(routeId).name}${botRiding + botRivals ? ` with ${botRiding + botRivals} bot${botRiding + botRivals > 1 ? 's' : ''}` : ''}`);
    else setBanner('host', `RIDING · ${info.name}`, `Code ${code} · You are the host: keep this tab open. Riders can still join with the code.`);
  };

  // The other riders as the host sees them right now.
  const hostOthers = () => {
    const now = performance.now();
    const ahead = botT == null ? 0 : (now - botT) / 1000; // the bots move at 10 Hz; draw them in between
    return [
      ...[...riders.values()]
        .filter((r) => r.state)
        .map((r) => ({ id: r.id, name: r.name || 'Rider', d: extrapolate(r.state, now), v: r.state.v, p: r.state.p, fin: r.state.fin, gone: r.status !== 'connected' })),
      ...(botSim?.bots ?? []).map((b) => ({ id: b.id, name: b.name, d: b.fin != null ? b.d : b.d + b.v * ahead, v: b.v, p: b.p, fin: b.fin, bot: true })),
    ];
  };

  // Move the bots up to now (called with every snapshot, 10 Hz, once the clock has started).
  function stepBots(me, now) {
    if (!botSim || now < startAt) return;
    const dt = botT == null ? 0 : (now - botT) / 1000;
    botT = now;
    const humans = [{ id: 'host', d: me.d, v: me.v, p: me.p, fin: me.fin }];
    for (const r of connectedRiders()) if (r.state) humans.push({ id: r.id, d: extrapolate(r.state, now), v: r.state.v, p: r.state.p, fin: r.state.fin });
    botSim.step(dt, humans, now - startAt);
  }

  // 10 Hz, from the host's own ride clock (a Worker, so it keeps going in a hidden window): one snapshot of
  // everyone, serialized once and sent to every rider.
  function sendSnapshot(me) {
    const now = performance.now();
    stepBots(me, now);
    const list = [{ id: 'host', d: me.d, v: me.v, p: me.p, f: me.fin, a: 0 }];
    for (const r of connectedRiders()) if (r.state) list.push({ id: r.id, d: r.state.d, v: r.state.v, p: r.state.p, f: r.state.fin, a: Math.round(now - r.state.at) });
    for (const b of botSim?.bots ?? []) list.push({ id: b.id, d: Math.round(b.d * 10) / 10, v: Math.round(b.v * 100) / 100, p: b.p, f: b.fin, a: 0, n: b.name, b: 1 });
    const text = JSON.stringify({ t: 'snap', r: list });
    for (const r of riders.values()) {
      if (r.peer.state.readyState !== 'open') continue;
      try {
        r.peer.state.send(text);
      } catch {
        /* channel closing */
      }
    }
  }

  function finalResults() {
    const me = ride.state();
    return rankEntries([
      { id: 'host', name: hostLabel, d: me.d, fin: me.fin },
      ...[...riders.values()].filter((r) => r.state).map((r) => ({ id: r.id, name: r.name || 'Rider', d: r.state.d, fin: r.state.fin })),
      ...(botSim?.bots ?? []).map((b) => ({ id: b.id, name: b.name, d: b.d, fin: b.fin })),
    ]).map(({ id, name, d, fin }) => ({ id, name, d: Math.round(d), fin }));
  }

  let room = null; // set once the room key is derived; announce() waits for it
  if (!solo) room = await Room.open(
    code,
    pool,
    async (msg, { from, via }) => {
      if (msg.t !== 'offer' || ended) return;
      const existing = riders.get(msg.riderId);
      if (existing?.offerId === msg.offerId) {
        if (existing.answer) await room.send({ t: 'answer', to: from, riderId: msg.riderId, offerId: msg.offerId, sdp: existing.answer, hostName, info });
        return;
      }
      existing?.peer.pc.close();
      log(`offer from rider ${msg.riderId} (${msg.name || 'no name'}) via ${via} (candidates ${JSON.stringify(candidateSummary(msg.sdp))})`);
      const peer = createPeer(iceList(), $('forceRelay').checked);
      // A rider who reconnects keeps their name, power source and ride progress.
      const r = {
        id: msg.riderId,
        name: String(msg.name ?? existing?.name ?? '').slice(0, LIMITS.hostName),
        offerId: msg.offerId,
        peer,
        answer: null,
        status: 'connecting',
        offerAt: since(),
        openAt: null,
        pair: null,
        device: existing?.device ?? null,
        state: existing?.state ?? null,
        app: existing?.app ?? '',
      };
      riders.set(msg.riderId, r);
      result.riders[msg.riderId] = { name: r.name, offerAt: r.offerAt };
      renderRiders();
      peer.state.onmessage = (e) => {
        const m = parseMsg(e.data);
        if (m.t === 'ping') peer.state.send(JSON.stringify({ t: 'pong', id: m.id, ts: m.ts }));
        else if (m.t === 's') r.state = { d: Math.max(0, num(m.d)), v: Math.max(0, num(m.v)), p: Math.round(num(m.p)), fin: Number.isFinite(m.fin) ? m.fin : null, at: performance.now() };
      };
      peer.ctrl.onmessage = (e) => {
        const m = parseMsg(e.data);
        if (m.t === 'hello' || m.t === 'name') {
          const name = String(m.name ?? '').trim().slice(0, LIMITS.hostName);
          if (name) r.name = name;
        }
        if (m.t === 'hello') r.app = String(m.app ?? '').slice(0, 20);
        if (m.t === 'hello' || m.t === 'device') r.device = sanitizeDevice(m.device);
        renderRiders();
        broadcastLobby();
      };
      peer.ctrl.onopen = () => {
        r.openAt = since();
        r.status = 'connected';
        result.riders[msg.riderId].openAt = r.openAt;
        log(`rider ${msg.riderId} connected`);
        sendTo(r, { t: 'info', info });
        renderRiders();
        broadcastLobby();
      };
      peer.pc.onconnectionstatechange = () => {
        const s = peer.pc.connectionState;
        log(`rider ${msg.riderId}: ${s}`);
        if (['disconnected', 'failed', 'closed'].includes(s) && riders.get(msg.riderId) === r) {
          r.status = s === 'failed' && !r.openAt ? 'could not connect' : 'left';
          renderRiders();
          broadcastLobby();
        }
      };
      r.answer = await acceptOffer(peer, msg.sdp);
      await room.send({ t: 'answer', to: from, riderId: msg.riderId, offerId: msg.offerId, sdp: r.answer, hostName, info });
      log(`answer sent to ${msg.riderId}`);
    },
    keys,
  );
  if (room) log(`room kind ${room.kind}, topic ${room.topic.slice(0, 12)}…`);

  const sendBeacon = () => {
    if (isPublic && announced && !ended) pool.publish(beaconEvent(rideout, connectedCount() + 1, phaseNow() === 'lobby' ? 'lobby' : 'riding'));
  };
  async function announce() {
    if (!room || ended) return;
    const sent = await room.send({ t: 'presence', hostName, info, phase: phaseNow(), startedAt: hostStartedAt, iceServers: iceList(), forceRelay: $('forceRelay').checked });
    if (sent > 0 && !announced) {
      announced = true;
      mark('announced');
      if (isPublic) publishListing(pool, rideout);
      sendBeacon();
      step('hs-announce', 'done', isPublic ? 'Lobby open and shown as "Lobby open" in the rideout list.' : 'Lobby open. Riders with the code or link can join now.');
      step('hs-wait', 'active', 'Waiting for riders to join…');
      if (connectedCount() === 0) setSub(`Code ${code} · This computer is the ride server · waiting for riders`);
      renderRiders();
    }
  }
  setInterval(announce, 3000);
  if (isPublic) setInterval(sendBeacon, 10000);
  setInterval(async () => {
    const n = pool ? openRelays(pool) : 0;
    step('hs-relays', n ? 'done' : 'active', n ? `Connected to ${n} of ${relayList().length} meeting points` : 'Connecting to meeting points…');
    if (n && !announced) announce();
    for (const r of riders.values()) if (r.status === 'connected') r.pair = await connectionInfo(r.peer.pc);
    if (!started) renderRiders();
    showResult();
  }, 1000);
  renderRiders();
}

// ---- rider -------------------------------------------------------------------------------------
// Steps: 1 name → 2 join (connect to the host) → 3 power source → 4 wait for the start → 5 ride.
async function join(code, knownInfo = null) {
  enterMode('join', code);
  let info = knownInfo;
  $('joinCodeShown').textContent = code;
  $('leave').textContent = 'Leave';
  $('joinName').value = myName();

  function renderInfo() {
    $('joinTitle').textContent = info?.name ?? `Rideout ${code}`;
    $('joinDesc').textContent = info?.description || (info ? 'No description.' : '');
    $('joinDesc').className = `desc${info?.description ? '' : ' empty'}`;
    $('joinWhen').textContent = info ? `Hosted by ${info.hostName || 'someone'}${info.startsAt && info.startsAt > nowSec() + 60 ? ` · starts ${fmtWhen(info.startsAt)}` : ''} · code ${code}` : `Code ${code}`;
    document.title = `${info?.name ?? code} · CycloWattt`;
  }
  const label = () => info?.name ?? `code ${code}`;
  setBanner('join', `JOINING · ${label()}`, `Code ${code} · Enter your name and press Join rideout`);
  renderInfo();
  const updateInfo = (i) => {
    if (!i) return;
    info = sanitizeInfo(i);
    renderInfo();
    if (!ride && !ended) $('modeLabel').textContent = `${joinedOnce ? 'IN THE LOBBY' : 'JOINING'} · ${label()}`;
  };

  // Connect to the meeting points right away, so we can tell the rider whether the host is online.
  const pool = startPool();
  const riderId = sessionStorage.getItem('cw.riderId') ?? randomId();
  sessionStorage.setItem('cw.riderId', riderId);
  let hostPk = null;
  let hostName = '';
  let hostStartedAt = 0;
  let hostPresence = null;
  let joinRequested = false;
  let joinStartedAt = null;
  let peer = null;
  let offerId = null;
  let offerSdp = null;
  let answered = false;
  let connected = false; // the link to the host is up right now
  let joinedOnce = false;
  let ended = false;
  let waitingLong = false;
  let phase = null; // host's phase: lobby | countdown | riding | ended
  let lobby = [];
  let lobbyBots = { riding: 0, rivals: 0 }; // bots the host will bring along
  let routeId = DEFAULT_ROUTE;
  let rideStartLocal = null; // performance.now() of the ride's start, on this computer's clock
  let ride = null;
  const others = new Map(); // riderId -> { d, v, p, fin, at }
  const rtts = [];
  const sendCtrl = (m) => peer?.ctrl.readyState === 'open' && peer.ctrl.send(JSON.stringify(m));
  const problem = (text, kind = 'error') => {
    $('joinProblem').hidden = !text;
    $('joinProblem').textContent = text || '';
    $('joinProblem').className = `callout${kind === 'error' ? ' error' : ''}`;
  };
  const saveKey = `cw.ride.${code}`;
  const savedD = () => {
    try {
      const s = JSON.parse(sessionStorage.getItem(saveKey) || 'null');
      return s && Date.now() - s.at < 6 * 3600 * 1000 ? num(s.d) : 0;
    } catch {
      return 0;
    }
  };

  const card = setupPowerCard({
    onChange: (dev) => {
      sendCtrl({ t: 'device', device: dev });
      renderLobby();
      if (card.source && !ride && isCircuit(routeId)) prepareWorld(routeId); // build the 3D world while waiting
    },
  });
  card.place($('joinPowerSlot'));

  $('leave').onclick = () => {
    if (ride && !ended && !confirm('Leave the rideout? You stop riding, and the others see you as "left".')) return;
    goHome();
  };
  $('backHome').onclick = goHome;
  window.addEventListener('beforeunload', (e) => {
    if (!leaving && ride && !ended) e.preventDefault();
  });

  function renderSteps() {
    setSteps('joinSteps', {
      name: joinRequested ? 'done' : 'current',
      connect: joinedOnce ? 'done' : joinRequested ? 'current' : '',
      power: card.source ? 'done' : joinedOnce ? 'current' : '',
      ready: ride ? 'done' : joinedOnce && card.source ? 'current' : '',
      ride: ride ? (ended ? 'done' : 'current') : '',
    });
    $('jpName').hidden = joinRequested;
    $('jpConnect').hidden = !joinRequested || (connected && joinedOnce) || !!ride;
    $('jpLobby').hidden = !joinedOnce || !!ride;
  }

  // ---- step 1: name, and whether the host is online ----
  function showHostState() {
    const who = hostName ? `The host (${hostName})` : 'The host';
    const ph = hostPresence?.phase;
    $('jHostState').className = ph === 'ended' ? 'hint bad' : 'hint good';
    $('jHostState').textContent =
      ph === 'riding' || ph === 'countdown'
        ? `✓ ${who} is online, and the rideout is under way. You can still join.`
        : ph === 'ended'
          ? `${who}'s rideout has ended.`
          : `✓ ${who} has the lobby open.`;
  }
  setTimeout(() => {
    if (hostPresence) return;
    $('jHostState').className = 'hint';
    $('jHostState').textContent =
      info?.startsAt && info.startsAt > nowSec() + 60
        ? `The host hasn't opened the lobby yet; the rideout starts ${fmtWhen(info.startsAt)}. You can join now and wait: you're let in as soon as the host opens it.`
        : "The host hasn't opened the lobby yet. You can join now and wait: you're let in as soon as the host opens it.";
  }, 10000);

  $('joinForm').onsubmit = (e) => {
    e.preventDefault();
    const name = $('joinName').value.trim().slice(0, LIMITS.hostName);
    if (!name) {
      $('jNameHint').textContent = 'Enter your name first.';
      $('jNameHint').className = 'hint bad';
      $('joinName').focus();
      return;
    }
    $('name').value = name;
    localStorage.setItem('cw.name', name);
    sessionStorage.setItem('cw.name', name);
    joinRequested = true;
    joinStartedAt = since();
    setSub(`Code ${code} · Joining as ${name}…`);
    renderSteps();
    if (hostPresence) connect();
    setTimeout(() => {
      if (joinedOnce || hostPresence) return;
      waitingLong = true;
      step('js-host', 'active', 'Waiting for the host to open the lobby…');
      if (info) problem(`The host hasn't opened the lobby yet. Keep this page open: it connects by itself as soon as the host opens it.`, 'info');
      else problem(`Nobody has the lobby for code ${code} open right now, and no published rideout has this code. Check the code; this page keeps waiting and connects as soon as a host opens the lobby.`);
      setSub(`Code ${code} · Waiting for the host to open the lobby`);
    }, 15000);
  };

  // Joined by code or link: look the code up in the published list, to show the name and start time.
  const lookup = knownInfo
    ? null
    : new Directory(pool, (list) => {
        const hit = list.find((r) => r.code === code);
        if (hit && !hostPk) updateInfo(hit);
      });

  const relayWatch = setInterval(() => {
    const n = openRelays(pool);
    if (n) step('js-relays', 'done', `Connected to ${n} of ${relayList().length} meeting points`);
    if (n && !hostPk) step('js-host', 'active', waitingLong ? 'Waiting for the host to open the lobby…' : `Looking for the host of rideout ${code}…`);
    if (joinedOnce) clearInterval(relayWatch);
    showResult();
  }, 500);

  const room = await Room.open(code, pool, async (msg, { from, via }) => {
    if (msg.t === 'presence') {
      const newer = from !== hostPk && (msg.startedAt ?? 0) > hostStartedAt;
      if (!hostPk || (newer && !connected)) {
        // The first host page we see, or a newer one (e.g. the host reloaded) before we're connected.
        const retarget = !!hostPk;
        hostPk = from;
        hostName = String(msg.hostName ?? '').slice(0, LIMITS.hostName);
        hostStartedAt = msg.startedAt ?? 0;
        hostPresence = msg;
        updateInfo(msg.info);
        lookup?.stop();
        showHostState();
        log(`${retarget ? 'newer ' : ''}host announcement via ${via}`);
        if (joinRequested && (!peer || retarget)) connect();
        return;
      }
      if (from === hostPk) {
        hostPresence = msg;
        updateInfo(msg.info);
        showHostState();
        // We were connected, the link dropped, and the host is announcing again: reconnect in this page,
        // so the power source and the ride keep going.
        if (joinedOnce && !ended && peer && ['disconnected', 'failed', 'closed'].includes(peer.pc.connectionState)) {
          log('host is back after a drop: reconnecting');
          connect();
        }
      }
    } else if (msg.t === 'answer' && msg.offerId === offerId && !answered) {
      answered = true;
      mark('answerReceived');
      updateInfo(msg.info);
      log(`answer via ${via}`);
      await acceptAnswer(peer, msg.sdp);
    }
  });
  log(`room kind ${room.kind}, waiting for host…`);

  // ---- step 2: connect to the host (again after a drop) ----
  async function connect() {
    if (peer) {
      peer.pc.onconnectionstatechange = null;
      peer.pc.close();
    }
    mark('presenceSeen');
    problem('');
    step('js-relays', 'done', `Connected to ${Math.max(1, openRelays(pool))} of ${relayList().length} meeting points`);
    step('js-host', 'done', `Found the host${hostName ? ` (${hostName})` : ''}`);
    step('js-connect', 'active', 'Connecting directly to the host…');
    setSub(`Code ${code} · Host found${hostName ? `: ${hostName}` : ''} · connecting…`);
    const msg = hostPresence;
    const ice = msg.iceServers?.length ? msg.iceServers : iceList();
    const p = createPeer(ice, msg.forceRelay || $('forceRelay').checked);
    peer = p;
    offerId = randomId();
    answered = false;
    connected = false;
    p.pc.onconnectionstatechange = () => {
      if (peer !== p) return;
      const s = p.pc.connectionState;
      log(`connection: ${s}`);
      if (s === 'failed' && !joinedOnce) {
        step('js-connect', 'error', 'Could not connect to the host directly');
        problem("Couldn't reach the host. If you or the host are on mobile data or a strict network, the host can add a TURN relay under Advanced, then you join again.");
        setBanner('warn', `JOINING · ${label()}`, 'Could not connect to the host');
      }
      if (joinedOnce && !ended && ['disconnected', 'failed', 'closed'].includes(s)) {
        connected = false;
        step('js-done', 'error', 'Lost the connection to the host. Reconnecting as soon as the host is back…');
        setBanner('warn', `${ride ? 'RIDING' : 'IN THE LOBBY'} · ${label()}`, ride ? 'Lost the connection to the host. You keep riding; reconnecting…' : 'Lost the connection to the host. Waiting for it to come back…');
        renderSteps();
        renderLobby();
      }
    };
    p.ctrl.onopen = () => onOpen(p);
    p.ctrl.onmessage = (e) => onCtrl(parseMsg(e.data));
    p.state.onmessage = (e) => onState(parseMsg(e.data));
    offerSdp = await makeOffer(p);
    if (peer !== p) return;
    mark('offerReady');
    result.offerCandidates = candidateSummary(offerSdp);
    log(`offer ready ${JSON.stringify(result.offerCandidates)}`);
    sendOffer(p, offerId);
  }

  async function sendOffer(p, id) {
    if (peer !== p || answered || id !== offerId) return;
    await room.send({ t: 'offer', to: hostPk, riderId, offerId: id, name: myName(), sdp: offerSdp });
    setTimeout(() => sendOffer(p, id), 4000);
  }

  function onOpen(p) {
    if (peer !== p) return;
    connected = true;
    const first = !joinedOnce;
    joinedOnce = true;
    mark('channelOpen');
    if (first) {
      result.joinMs = result.events.channelOpen - joinStartedAt;
      log(`connected — join took ${result.joinMs} ms`);
    } else log('reconnected to the host');
    step('js-connect', 'done', 'Connected directly to the host');
    step('js-done', 'done', 'In the lobby');
    sendCtrl({ t: 'hello', name: myName(), app: APP_VERSION, device: card.describe() });
    if (ride) setBanner('join', `RIDING · ${label()}`, `Code ${code} · Hosted by ${hostName || 'someone'}`);
    else setBanner('join', `IN THE LOBBY · ${label()}`, `Code ${code} · Hosted by ${hostName || 'someone'}`);
    renderSteps();
    renderLobby();
  }

  // Ping, and the connection line in the lobby (once a second).
  let pingId = 0;
  setInterval(() => {
    if (connected && peer?.state.readyState === 'open') peer.state.send(JSON.stringify({ t: 'ping', id: pingId++, ts: performance.now() }));
  }, 500);
  setInterval(async () => {
    if (!connected || ended || peer?.pc.connectionState !== 'connected') return;
    result.rtt = rttStats(rtts.slice(-200));
    result.pair = await connectionInfo(peer.pc);
    const ping = result.rtt ? `ping ${result.rtt.median} ms` : 'measuring ping…';
    const how = waitingLong ? 'connected as soon as the host opened the lobby' : `joined in ${(result.joinMs / 1000).toFixed(1)} s`;
    $('jConnLine').textContent = `✓ Joined as ${myName()} · ${pathLabel(result.pair)} · ${ping} · ${how}`;
    if (!ride) setSub(`Code ${code} · Hosted by ${hostName || 'someone'} · ${pathLabel(result.pair)} · ${ping}`);
    showResult();
  }, 1000);

  function onCtrl(m) {
    if (m.t === 'info') updateInfo(m.info);
    else if (m.t === 'lobby') onLobby(m);
    else if (m.t === 'start') {
      if (ROUTES.some((r) => r.id === m.route) || isCircuit(m.route)) routeId = m.route;
      phase = 'countdown';
      rideStartLocal = performance.now() + num(m.inMs);
      rideLaps = Number.isInteger(m.laps) && m.laps >= 1 && m.laps <= 5 ? m.laps : 1;
      enterRide(0); // everyone in the lobby comes along
    } else if (m.t === 'end') onEnd(m.results);
  }

  function onLobby(m) {
    phase = ['lobby', 'countdown', 'riding', 'ended'].includes(m.phase) ? m.phase : 'lobby';
    if (ROUTES.some((r) => r.id === m.route) || isCircuit(m.route)) {
      routeId = m.route;
      if (isCircuit(routeId)) {
        ensureCircuitRoute(routeId).catch(() => {}); // load the circuit's route while waiting
        if (card.source) prepareWorld(routeId); // and build its 3D world
      }
    }
    lobbyBots = { riding: Math.min(10, Math.max(0, Math.round(num(m.bots?.riding)))), rivals: Math.min(3, Math.max(0, Math.round(num(m.bots?.rivals)))) };
    if (Array.isArray(m.riders))
      lobby = m.riders.slice(0, 200).map((r) => ({ id: String(r.id), name: String(r.name ?? '').slice(0, LIMITS.hostName) || 'Rider', host: !!r.host, device: sanitizeDevice(r.device) }));
    if (Number.isFinite(m.elapsedMs)) rideStartLocal = performance.now() - m.elapsedMs;
    rideLaps = Number.isInteger(m.laps) && m.laps >= 1 && m.laps <= 5 ? m.laps : 1;
    if (phase === 'countdown' && !ride) enterRide(0); // joined during the countdown: come along
    renderLobby();
  }

  function onState(m) {
    if (m.t === 'pong') rtts.push(Math.round(performance.now() - m.ts));
    else if (m.t === 'snap' && Array.isArray(m.r)) {
      const now = performance.now();
      others.clear();
      for (const e of m.r.slice(0, 200)) {
        if (String(e.id) === riderId) continue;
        others.set(String(e.id), {
          d: num(e.d),
          v: num(e.v),
          p: Math.round(num(e.p)),
          fin: Number.isFinite(e.f) ? e.f : null,
          at: now - num(e.a),
          name: typeof e.n === 'string' ? e.n.slice(0, LIMITS.hostName) : null, // bots carry their name
          bot: !!e.b,
        });
      }
    }
  }

  // ---- steps 3 and 4: power source, who's here, waiting for the start ----
  function renderLobby() {
    renderSteps();
    if (!joinedOnce || ride) return;
    $('lobbyList').replaceChildren(
      ...lobby.map((r) => {
        const li = el('li');
        const ready = isReady(r.device);
        li.append(
          el('span', 'who', `${r.name}${r.id === riderId ? ' (you)' : ''}${r.host ? ' (host)' : ''}`),
          el('span', ready ? 'ok' : 'wait', ready ? `✓ ready · ${deviceLabel(r.device)}` : 'connecting a power source…'),
        );
        return li;
      }),
    );
    const { riding: nb, rivals: nr } = lobbyBots;
    if (nb + nr) {
      const parts = [nb ? `${nb} riding bot${nb > 1 ? 's' : ''}` : '', nr ? `${nr} rival${nr > 1 ? 's' : ''} (they overtake and stay just ahead: chase them)` : ''].filter(Boolean);
      const li = el('li');
      li.append(el('span', 'who', `+ ${parts.join(' and ')}`), el('span', 'hint', 'simulated by the host'));
      $('lobbyList').append(li);
    }
    const hostLabel = lobby.find((r) => r.host)?.name || hostName || 'the host';
    const box = $('jWait');
    box.replaceChildren();
    if (!connected) {
      box.className = 'callout error';
      box.textContent = 'Lost the connection to the host. This page reconnects by itself as soon as the host is back.';
    } else if (phase === 'ended') {
      box.className = 'callout';
      box.textContent = 'This rideout has ended.';
    } else if (phase === 'riding') {
      const d0 = savedD();
      box.className = card.source ? 'callout good' : 'callout';
      box.append(
        el(
          'p',
          null,
          `The rideout is under way: it started ${fmtTime(performance.now() - rideStartLocal)} ago. ${d0 > 0 ? `You continue where you left off (${(d0 / 1000).toFixed(2)} km).` : 'You start from the start line.'}`,
        ),
      );
      const b = el('button', 'primary join-btn big', 'Start riding');
      b.disabled = !card.source;
      b.onclick = () => enterRide(savedD());
      box.append(b);
      if (!card.source) box.append(el('p', 'hint', 'Connect your power source above first.'));
    } else if (!card.source) {
      box.className = 'callout';
      box.textContent = `Connect your power source above (step 3). Then wait here until ${hostLabel} starts the rideout.`;
    } else {
      box.className = 'callout good';
      box.textContent = `✓ You're ready. Waiting for ${hostLabel} to start the rideout. You can pedal to warm up; your watts show above. When the host starts, everyone gets a 5-second countdown.`;
    }
  }

  // ---- step 5: ride ----
  let saveTick = 0;
  let entering = false;
  let rideLaps = 1;
  async function enterRide(d0) {
    if (ride || entering) return;
    entering = true;
    try {
      await ensureCircuitRoute(routeId); // circuits: the route comes from the pack
    } catch (e) {
      log(`circuit ${routeId}: ${e.message}`);
    }
    entering = false;
    if (ride) return;
    ride = new Ride({
      routeId,
      laps: rideLaps,
      meId: riderId,
      card,
      others: () => {
        const now = performance.now();
        const names = new Map(lobby.map((r) => [r.id, r.name]));
        return [...others.entries()].map(([id, s]) => ({ id, name: names.get(id) ?? s.name ?? 'Rider', d: extrapolate(s, now), v: s.v, p: s.p, fin: s.fin, bot: s.bot }));
      },
      onState: (s) => {
        if (connected && peer?.state.readyState === 'open') {
          try {
            peer.state.send(JSON.stringify({ t: 's', ...s }));
          } catch {
            /* channel closing */
          }
        }
        if (++saveTick % 20 === 0) sessionStorage.setItem(saveKey, JSON.stringify({ d: s.d, at: Date.now() }));
      },
    });
    ride.start(rideStartLocal ?? performance.now(), d0);
    window.cwRide = ride; // for testing in the console
    $('joinView').hidden = true;
    card.place($('ridePowerSlot'), { compact: true });
    $('leave').textContent = 'Leave rideout';
    setBanner('join', `RIDING · ${label()}`, `Code ${code} · Hosted by ${hostName || 'someone'}`);
    renderSteps();
  }

  function onEnd(results) {
    ended = true;
    phase = 'ended';
    sessionStorage.removeItem(saveKey);
    const list = Array.isArray(results)
      ? results.slice(0, 200).map((e) => ({ id: String(e.id), name: String(e.name ?? '').slice(0, LIMITS.hostName) || 'Rider', d: num(e.d), fin: Number.isFinite(e.fin) ? e.fin : null }))
      : [];
    $('leave').textContent = 'Back to start';
    setBanner('warn', `ENDED · ${label()}`, 'The host ended the rideout. Thanks for riding!');
    if (ride) {
      ride.end(list);
      $('resultsNote').textContent = `${label()} · ${getRoute(routeId).name}`;
    } else renderLobby();
  }

  renderSteps();
  $('joinName').focus();
}

// ---- start ----------------------------------------------------------------------------------
$('soloBtn').onclick = () => host(newCode(), null, { solo: true });
$('join').onclick = tryJoin;
$('joinCode').addEventListener('keydown', (e) => e.key === 'Enter' && tryJoin());
function tryJoin() {
  const code = $('joinCode').value.trim().toUpperCase();
  if (!CODE_RE.test(code)) {
    $('joinHint').textContent = 'Enter the 6-character code from the host: letters and digits, without 0, O, 1 and I.';
    $('joinHint').className = 'hint bad';
    return;
  }
  join(code);
}

const hostParam = params.get('host') ?? (params.get('role') === 'host' ? (params.get('code') ?? '') : null);
const joinParam = params.get('join') ?? (params.get('role') === 'rider' ? params.get('code') : null);
if (params.has('solo')) host(newCode(), null, { solo: true });
else if (hostParam !== null) host(hostParam.toUpperCase() || newCode());
else if (joinParam) join(joinParam.toUpperCase());
else {
  setBanner('', 'Not in a rideout', "Join a published rideout, plan your own, or join a friend's with a code.");
  startDirectory();
  renderMine();
}
