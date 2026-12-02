// CycloWattt rideouts (Phase 0 prototype).
// Start screen: published rideouts (live list from public Nostr relays), my rideouts, plan a rideout, join with a code.
// Lobby: the host's tab is the ride server; riders find it through the relays and connect over WebRTC.
// URLs: ?host=CODE opens (or reopens) the lobby of one of my rideouts; ?join=CODE joins a rideout.
import { RelayPool, Room, makeKeys, keysFromHex, toHex, nowSec } from './lib/nostr-signal.js';
import { createPeer, makeOffer, acceptOffer, acceptAnswer, connectionInfo, candidateSummary } from './lib/rtc.js';
import { Directory, newRideout, loadMine, upsertMine, removeMine, findMine, isOver, rideoutKeys, publicInfo, sanitizeInfo, publishListing, cancelListing, beaconEvent, LIMITS } from './lib/rideouts.js';
import QRCode from 'qrcode';

const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const isPrivateIp = (h) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.endsWith('.local');
const isPublicSite = !isLocalhost && !isPrivateIp(location.hostname);

// Relays that passed both checks on 2026-12-02: live messages 3/3, and stored listings with edit + delete.
// (relay.damus.io was dropped: it refused connections twice that day.)
const DEFAULT_RELAYS = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.snort.social', 'wss://nostr.mom', 'wss://relay.nostr.net', 'wss://offchain.pub'];
const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];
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
function enterMode(mode, code) {
  stopDirectory();
  $('start').hidden = true;
  $(mode === 'host' ? 'hostView' : 'joinView').hidden = false;
  $('advanced').open = false;
  history.replaceState(null, '', `${location.pathname}?${mode}=${code}`);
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
    head.append(el('span', `badge${r.live ? ' live' : ''}`, r.live ? `Live now · ${r.riders} rider${r.riders === 1 ? '' : 's'}` : fmtWhen(r.startsAt)));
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
      const go = el('button', 'primary join-btn', r.live ? 'Join' : 'Join and wait for the host');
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

async function host(code, rideout = findMine(code)) {
  enterMode('host', code);
  const hostName = rideout?.hostName || myName();
  sessionStorage.setItem('cw.name', hostName);
  const keys = rideout ? rideoutKeys(rideout) : hostKeys(code);
  const hostStartedAt = Date.now(); // lets riders prefer the newest host page for this code
  let info = rideout ? publicInfo(rideout) : sanitizeInfo({ name: `Rideout ${code}`, hostName });
  const isPublic = rideout?.visibility === 'public';
  const upcoming = () => (rideout?.startsAt ?? 0) > nowSec() + 60;

  function renderInfo() {
    $('hostTitle').textContent = info.name;
    $('hostDesc').textContent = info.description || 'No description yet.';
    $('hostDesc').className = `desc${info.description ? '' : ' empty'}`;
    const where = isPublic ? 'Published in the rideout list' : 'Private: only people with the code or link can join';
    $('hostWhen').textContent = `${where} · ${rideout?.startsAt && upcoming() ? `starts ${fmtWhen(rideout.startsAt)}` : 'happening now'}`;
    document.title = `Hosting: ${info.name} · CycloWattt`;
    $('modeLabel').textContent = `HOSTING · ${info.name}`;
  }
  setBanner('host', `HOSTING · ${info.name}`, `Code ${code} · This computer is the ride server. Getting ready…`);
  renderInfo();
  $('leave').textContent = upcoming() ? 'Close lobby' : 'End rideout';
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

  const pool = startPool();
  const riders = new Map();
  const connectedCount = () => [...riders.values()].filter((r) => r.status === 'connected').length;
  const toRiders = (msg) => {
    for (const r of riders.values()) if (r.peer.ctrl.readyState === 'open') r.peer.ctrl.send(JSON.stringify(msg));
  };
  window.addEventListener('beforeunload', (e) => {
    if (!leaving && connectedCount() > 0) e.preventDefault();
  });

  // Close the lobby (planned rideout stays) or end the rideout (unpublished, removed from my rideouts).
  $('leave').onclick = () => {
    if (upcoming()) {
      if (connectedCount() && !confirm('Close the lobby? Connected riders are disconnected. The rideout stays planned.')) return;
    } else {
      if (!confirm(`End "${info.name}" for everyone?${isPublic ? ' It is also removed from the list.' : ''}`)) return;
      toRiders({ t: 'end' });
      if (isPublic) cancelListing(pool, rideout);
      else if (rideout) removeMine(rideout.id);
    }
    setTimeout(goHome, 400); // give the last messages a moment to go out
  };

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
      pool.publish(beaconEvent(rideout, connectedCount()));
    }
    toRiders({ t: 'info', info });
    announce();
    $('editForm').hidden = true;
    $('editInfo').hidden = false;
    log('rideout details updated');
  };

  function renderRiders() {
    const rows = [...riders.values()].map(
      (r) =>
        `<tr><td>${esc(r.name || `Rider ${r.id.slice(0, 4)}`)}</td><td>${r.status}</td><td>${pathLabel(r.pair)}</td><td>${r.pair?.rttMs != null ? `${r.pair.rttMs} ms` : '—'}</td><td>${r.openAt ? `${((r.openAt - r.offerAt) / 1000).toFixed(1)} s` : '—'}</td></tr>`,
    );
    $('riderRows').innerHTML = rows.join('') || '<tr><td colspan="5" class="hint">No riders yet. Send them the code or the link above.</td></tr>';
    const n = connectedCount();
    if (n > 0) {
      step('hs-wait', 'done', `${n} rider${n > 1 ? 's' : ''} connected. More can still join.`);
      setSub(`Code ${code} · This computer is the ride server · ${n} rider${n > 1 ? 's' : ''} connected`);
    }
  }

  let room = null; // set once the room key is derived; announce() waits for it
  room = await Room.open(
    code,
    pool,
    async (msg, { from, via }) => {
      if (msg.t !== 'offer') return;
      const existing = riders.get(msg.riderId);
      if (existing?.offerId === msg.offerId) {
        if (existing.answer) await room.send({ t: 'answer', to: from, riderId: msg.riderId, offerId: msg.offerId, sdp: existing.answer, hostName, info });
        return;
      }
      existing?.peer.pc.close();
      log(`offer from rider ${msg.riderId} (${msg.name || 'no name'}) via ${via} (candidates ${JSON.stringify(candidateSummary(msg.sdp))})`);
      const peer = createPeer(iceList(), $('forceRelay').checked);
      const r = { id: msg.riderId, name: String(msg.name ?? '').slice(0, LIMITS.hostName), offerId: msg.offerId, peer, answer: null, status: 'connecting', offerAt: since(), openAt: null, pair: null };
      riders.set(msg.riderId, r);
      result.riders[msg.riderId] = r;
      renderRiders();
      peer.state.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'ping') peer.state.send(JSON.stringify({ t: 'pong', id: m.id, ts: m.ts }));
      };
      peer.ctrl.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'name') {
          r.name = String(m.name ?? '').trim().slice(0, LIMITS.hostName);
          renderRiders();
        }
      };
      peer.ctrl.onopen = () => {
        r.openAt = since();
        r.status = 'connected';
        log(`rider ${msg.riderId} connected`);
        peer.ctrl.send(JSON.stringify({ t: 'info', info }));
        renderRiders();
      };
      peer.pc.onconnectionstatechange = () => {
        const s = peer.pc.connectionState;
        log(`rider ${msg.riderId}: ${s}`);
        if (['disconnected', 'failed', 'closed'].includes(s) && riders.get(msg.riderId) === r) {
          r.status = s === 'failed' ? 'could not connect' : 'left';
          renderRiders();
        }
      };
      r.answer = await acceptOffer(peer, msg.sdp);
      await room.send({ t: 'answer', to: from, riderId: msg.riderId, offerId: msg.offerId, sdp: r.answer, hostName, info });
      log(`answer sent to ${msg.riderId}`);
    },
    keys,
  );
  log(`room kind ${room.kind}, topic ${room.topic.slice(0, 12)}…`);

  let announced = false;
  async function announce() {
    if (!room) return;
    const sent = await room.send({ t: 'presence', hostName, info, startedAt: hostStartedAt, iceServers: iceList(), forceRelay: $('forceRelay').checked });
    if (sent > 0 && !announced) {
      announced = true;
      mark('announced');
      if (isPublic) {
        publishListing(pool, rideout);
        pool.publish(beaconEvent(rideout, connectedCount()));
      }
      step('hs-announce', 'done', isPublic ? 'Lobby open and shown as "Live now" in the rideout list.' : 'Lobby open. Riders with the code or link can join now.');
      step('hs-wait', 'active', 'Waiting for riders to join…');
      if (connectedCount() === 0) setSub(`Code ${code} · This computer is the ride server · waiting for riders`);
    }
  }
  setInterval(announce, 3000);
  if (isPublic) setInterval(() => announced && pool.publish(beaconEvent(rideout, connectedCount())), 10000);
  setInterval(async () => {
    const n = openRelays(pool);
    step('hs-relays', n ? 'done' : 'active', n ? `Connected to ${n} of ${relayList().length} meeting points` : 'Connecting to meeting points…');
    if (n && !announced) announce();
    for (const r of riders.values()) if (r.status === 'connected') r.pair = await connectionInfo(r.peer.pc);
    renderRiders();
    showResult();
  }, 1000);
}

// ---- rider -------------------------------------------------------------------------------------
async function join(code, knownInfo = null) {
  enterMode('join', code);
  sessionStorage.setItem('cw.name', myName());
  localStorage.setItem('cw.name', myName());
  const joinStartedAt = since();
  let hostStartedAt = 0;
  let info = knownInfo;
  $('joinCodeShown').textContent = code;
  $('leave').textContent = 'Leave rideout';
  // Riders who arrive by link never see the start screen, so the lobby has its own name field.
  $('joinName').value = myName();
  $('joinName').addEventListener('change', () => {
    $('name').value = $('joinName').value;
    localStorage.setItem('cw.name', myName());
    sessionStorage.setItem('cw.name', myName());
    if (peer?.ctrl.readyState === 'open') peer.ctrl.send(JSON.stringify({ t: 'name', name: myName() }));
  });

  function renderInfo() {
    $('joinTitle').textContent = info?.name ?? `Rideout ${code}`;
    $('joinDesc').textContent = info?.description || (info ? 'No description.' : '');
    $('joinDesc').className = `desc${info?.description ? '' : ' empty'}`;
    $('joinWhen').textContent = info ? `Hosted by ${info.hostName || 'someone'}${info.startsAt && info.startsAt > nowSec() + 60 ? ` · starts ${fmtWhen(info.startsAt)}` : ''}` : '';
    document.title = `Joining: ${info?.name ?? code} · CycloWattt`;
    $('modeLabel').textContent = `JOINING · ${info?.name ?? `code ${code}`}`;
  }
  setBanner('join', `JOINING · ${info?.name ?? `code ${code}`}`, `Code ${code} · Looking for the host…`);
  renderInfo();
  const updateInfo = (i) => {
    if (!i) return;
    info = sanitizeInfo(i);
    renderInfo();
  };

  const pool = startPool();
  const riderId = sessionStorage.getItem('cw.riderId') ?? randomId();
  sessionStorage.setItem('cw.riderId', riderId);
  const offerId = randomId();
  let hostPk = null;
  let hostName = '';
  let peer = null;
  let offerSdp = null;
  let answered = false;
  let connected = false;
  let ended = false;
  const rtts = [];
  let waitingLong = false;
  const problem = (text, kind = 'error') => {
    $('joinProblem').hidden = !text;
    $('joinProblem').textContent = text || '';
    $('joinProblem').className = `callout${kind === 'error' ? ' error' : ''}`;
  };

  // Joined by code or link: look the code up in the published list, to show the name and start time while waiting.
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
    showResult();
  }, 500);

  const room = await Room.open(code, pool, async (msg, { from, via }) => {
    if (msg.t === 'presence' && !hostPk) {
      hostPk = from;
      hostName = String(msg.hostName ?? '').slice(0, LIMITS.hostName);
      hostStartedAt = msg.startedAt ?? 0;
      updateInfo(msg.info);
      lookup?.stop();
      mark('presenceSeen');
      log(`host found via ${via}`);
      problem('');
      step('js-relays', 'done', `Connected to ${Math.max(1, openRelays(pool))} of ${relayList().length} meeting points`);
      step('js-host', 'done', `Found the host${hostName ? ` (${hostName})` : ''}`);
      step('js-connect', 'active', 'Connecting directly to the host…');
      setSub(`Code ${code} · Host found${hostName ? `: ${hostName}` : ''} · connecting…`);
      const ice = msg.iceServers?.length ? msg.iceServers : iceList();
      peer = createPeer(ice, msg.forceRelay || $('forceRelay').checked);
      peer.pc.onconnectionstatechange = () => {
        const s = peer.pc.connectionState;
        log(`connection: ${s}`);
        if (s === 'failed') {
          step('js-connect', 'error', 'Could not connect to the host directly');
          problem("Couldn't reach the host. If you or the host are on mobile data or a strict network, the host can add a TURN relay under Advanced, then you join again.");
          setBanner('warn', `JOINING · ${info?.name ?? `code ${code}`}`, 'Could not connect to the host');
        }
        if (connected && !ended && ['disconnected', 'closed'].includes(s)) {
          step('js-done', 'error', 'The host left or lost its connection');
          setBanner('warn', `JOINING · ${info?.name ?? `code ${code}`}`, 'The host left. Waiting in case the lobby opens again…');
        }
      };
      peer.ctrl.onopen = onOpen;
      peer.ctrl.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'info') updateInfo(m.info);
        if (m.t === 'end') {
          ended = true;
          step('js-done', 'done', 'The host ended the rideout.');
          setBanner('warn', `ENDED · ${info?.name ?? `code ${code}`}`, 'The host ended the rideout. Thanks for riding!');
        }
      };
      peer.state.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'pong') rtts.push(Math.round(performance.now() - m.ts));
      };
      offerSdp = await makeOffer(peer);
      mark('offerReady');
      result.offerCandidates = candidateSummary(offerSdp);
      log(`offer ready ${JSON.stringify(result.offerCandidates)}`);
      sendOffer();
    } else if (msg.t === 'answer' && msg.offerId === offerId && !answered) {
      answered = true;
      mark('answerReceived');
      updateInfo(msg.info);
      log(`answer via ${via}`);
      await acceptAnswer(peer, msg.sdp);
    } else if (msg.t === 'presence') {
      if (from === hostPk) updateInfo(msg.info);
      // The host announces itself every 3 s. Two cases need action:
      if (connected && !ended && peer.pc.connectionState !== 'connected') {
        // We were connected, the link dropped, and the host is announcing again (e.g. it reloaded): rejoin.
        log('host is back after a drop — rejoining');
        location.reload();
      } else if (!connected && from !== hostPk && (msg.startedAt ?? 0) > hostStartedAt) {
        // A newer host page for this code (the one we saw first was older, e.g. just before a reload): send the offer there.
        hostPk = from;
        hostName = String(msg.hostName ?? hostName).slice(0, LIMITS.hostName);
        hostStartedAt = msg.startedAt;
        updateInfo(msg.info);
        log(`newer host announcement via ${via} — sending the offer there`);
        if (offerSdp && !answered) await room.send({ t: 'offer', to: hostPk, riderId, offerId, name: myName(), sdp: offerSdp });
      }
    }
  });
  log(`room kind ${room.kind}, waiting for host…`);

  async function sendOffer() {
    if (answered) return;
    await room.send({ t: 'offer', to: hostPk, riderId, offerId, name: myName(), sdp: offerSdp });
    setTimeout(sendOffer, 4000);
  }

  async function onOpen() {
    connected = true;
    mark('channelOpen');
    clearInterval(relayWatch);
    result.joinMs = result.events.channelOpen - joinStartedAt; // from clicking Join (or opening the link)
    log(`connected — join took ${result.joinMs} ms`);
    step('js-connect', 'done', 'Connected directly to the host');
    let id = 0;
    setInterval(() => {
      if (peer.state.readyState === 'open') peer.state.send(JSON.stringify({ t: 'ping', id: id++, ts: performance.now() }));
    }, 500);
    setInterval(async () => {
      if (!connected || ended || peer.pc.connectionState !== 'connected') return;
      result.rtt = rttStats(rtts.slice(-200));
      result.pair = await connectionInfo(peer.pc);
      const ping = result.rtt ? `ping ${result.rtt.median} ms` : 'measuring ping…';
      const how = waitingLong ? 'connected as soon as the host opened the lobby' : `joined in ${(result.joinMs / 1000).toFixed(1)} s`;
      step('js-done', 'done', `In the lobby · ${how} · ${pathLabel(result.pair)} · ${ping}`);
      setSub(`Code ${code} · In the lobby with ${hostName || 'the host'} · ${pathLabel(result.pair)} · ${ping}`);
      showResult();
    }, 1000);
  }

  setTimeout(() => {
    if (hostPk) return;
    waitingLong = true;
    step('js-host', 'active', 'Waiting for the host to open the lobby…');
    if (info?.startsAt && info.startsAt > nowSec() + 60)
      problem(`The host hasn't opened the lobby yet; the rideout starts ${fmtWhen(info.startsAt)}. Keep this page open: it connects by itself as soon as the host opens the lobby.`, 'info');
    else if (info) problem(`The host hasn't opened the lobby yet. Keep this page open: it connects by itself as soon as the host opens the lobby.`, 'info');
    else problem(`Nobody has the lobby for code ${code} open right now, and no published rideout has this code. Check the code; this page keeps waiting and connects as soon as a host opens the lobby.`);
    setSub(`Code ${code} · Waiting for the host to open the lobby`);
  }, 15000);
}

// ---- start ----------------------------------------------------------------------------------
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
if (hostParam !== null) host(hostParam.toUpperCase() || newCode());
else if (joinParam) join(joinParam.toUpperCase());
else {
  setBanner('', 'Not in a rideout', "Join a published rideout, plan your own, or join a friend's with a code.");
  startDirectory();
  renderMine();
}
