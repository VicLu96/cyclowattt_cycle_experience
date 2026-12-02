// Spike 2b: host and rider find each other through public Nostr relays, then connect over WebRTC.
// URL: ?host=CODE starts (or resumes) hosting with that code; ?join=CODE joins. Old form ?role=host|rider&code= still works.
import { RelayPool, Room, makeKeys, keysFromHex, toHex } from './lib/nostr-signal.js';
import { createPeer, makeOffer, acceptOffer, acceptAnswer, connectionInfo, candidateSummary } from './lib/rtc.js';
import QRCode from 'qrcode';

const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

// Picked from the relay check on 2026-12-02 (all delivered 3/3, well-known operators).
const DEFAULT_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.snort.social', 'wss://nostr.mom', 'wss://relay.nostr.net'];
const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

const $ = (id) => document.getElementById(id);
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

// ---- mode banner and checklists -------------------------------------------------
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
$('leave').onclick = () => {
  leaving = true;
  location.href = location.pathname;
};
function enterMode(mode, code) {
  $('start').hidden = true;
  $(mode === 'host' ? 'hostView' : 'joinView').hidden = false;
  $('advanced').open = false;
  history.replaceState(null, '', `${location.pathname}?${mode}=${code}`);
  document.title = `${mode === 'host' ? 'Hosting' : 'Joining'} ${code} · CycloWattt test`;
  Object.assign(result, { role: mode === 'host' ? 'host' : 'rider', code });
}

function pathLabel(p) {
  if (!p) return '—';
  if (p.local === 'relay' || p.remote === 'relay') return 'via TURN relay';
  if (p.local === 'host' && p.remote === 'host') return 'direct, same network';
  return 'direct, through routers';
}

function reachNote() {
  const h = location.hostname;
  if (isLocalhost) return 'This link only works on this computer, for example for a second tab.';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.endsWith('.local'))
    return 'Phones and computers on the same Wi-Fi can open this link (accept the certificate warning once). Devices outside your network, such as a phone on mobile data, cannot.';
  return 'Anyone with this link can open the page.';
}
$('whereNow').textContent = `You opened this page at ${location.origin}. ${reachNote()}`;
// Public site (e.g. GitHub Pages): show the "nothing to install" setup instead of the developer steps.
const isPublicSite = !isLocalhost && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);
$('setupPublic').hidden = !isPublicSite;
$('setupLocal').hidden = isPublicSite;
if (isPublicSite) $('whereNow').textContent = '';

// ---- live Wi-Fi address ---------------------------------------------------------------
// The spike dev servers answer /__cw/lan with this PC's current addresses and whether the Wi-Fi server
// (npm run dev:lan) is running. Polled every 5 s, so the Wi-Fi link follows the PC's address.
// On a plain static host the endpoint doesn't exist and the page falls back to its own address.
const lanListeners = new Set();
let lan = { state: 'checking' };
let lastWifiOrigin = null;
let addressChangedAt = null;
const clock = (d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

async function pollLan() {
  let info = null;
  try {
    const res = await fetch('/__cw/lan', { cache: 'no-store' });
    if (res.ok && (res.headers.get('content-type') ?? '').includes('json')) info = await res.json();
  } catch {
    /* not served by a spike dev server */
  }
  if (!info) {
    lan = { state: 'none' };
    clearInterval(lanTimer); // not one of our dev servers (e.g. GitHub Pages): stop asking
  }
  else if (!info.addresses.length) lan = { state: 'offline', checkedAt: new Date(info.checkedAt) };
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
  const el = $('wifiStart');
  el.hidden = l.state === 'none' || l.state === 'checking';
  if (l.state === 'offline') el.textContent = 'This PC is not connected to a network right now, so other devices cannot reach it.';
  else if (l.state === 'stopped')
    el.textContent = `This PC's Wi-Fi address is ${l.address}. Other devices can open this page once the Wi-Fi server runs: start it with "npm run dev:lan".`;
  else if (l.state === 'ok') el.textContent = `Other phones and computers on your Wi-Fi open: ${l.origin}${location.pathname}`;
});
const lanTimer = setInterval(pollLan, 5000);
pollLan();

for (const btn of document.querySelectorAll('[data-copy]')) {
  btn.addEventListener('click', async () => {
    const value = $(btn.dataset.copy).value;
    if (!value) return;
    await navigator.clipboard.writeText(value);
    const old = btn.textContent;
    btn.textContent = 'Copied';
    setTimeout(() => (btn.textContent = old), 1500);
  });
}

// ---- settings -----------------------------------------------------------------------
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
const myName = () => $('name').value.trim().slice(0, 24);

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

// ---- host -------------------------------------------------------------------------------
// Same identity after a reload of the same code, so riders' offers still reach this host.
function hostKeys(code) {
  const slot = `cw.hostKey.${code}`;
  const saved = sessionStorage.getItem(slot);
  if (saved) return keysFromHex(saved);
  const keys = makeKeys();
  sessionStorage.setItem(slot, toHex(keys.sk));
  return keys;
}

async function host(code) {
  enterMode('host', code);
  const hostName = myName();
  sessionStorage.setItem('cw.name', hostName);
  const hostStartedAt = Date.now(); // lets riders prefer the newest host page for this code
  setBanner('host', `HOSTING a ride · code ${code}`, 'This computer is the ride server. Getting ready…');
  $('hostCode').textContent = code;
  $('hostLink').value = `${location.origin}${location.pathname}?join=${code}`;
  $('reachNote').textContent = reachNote();

  let qrFor = null;
  const drawQr = (link) => {
    $('qrBox').hidden = !link;
    if (!link || link === qrFor) return;
    qrFor = link;
    QRCode.toCanvas($('qr'), link, { width: 168, margin: 1 }).catch((e) => log(`QR failed: ${e.message}`));
  };
  const showWifi = (on) => ['wifiLabel', 'wifiRow', 'wifiNote'].forEach((id) => ($(id).hidden = !on));

  lanListeners.add((l) => {
    if (l.state === 'checking') return;
    if (l.state === 'none') {
      // Served from somewhere other than the spike dev servers: the page's own address is the join link.
      showWifi(false);
      $('localLabel').textContent = 'Join link';
      drawQr(isLocalhost ? null : $('hostLink').value);
      return;
    }
    showWifi(true);
    // On this PC the localhost link is only useful for a second tab; when opened by its Wi-Fi address, hide it.
    for (const id of ['localLabel', 'localRow', 'reachNote']) $(id).hidden = !isLocalhost;
    $('localLabel').textContent = 'This computer';
    const note = $('wifiNote');
    if (l.state === 'ok') {
      const link = `${l.origin}${location.pathname}?join=${code}`;
      if ($('wifiLink').value !== link) $('wifiLink').value = link;
      drawQr(link);
      note.textContent = `For phones and computers on the same Wi-Fi. This PC's address is ${l.address} (${l.iface}), checked ${clock(l.checkedAt)}; the link updates by itself if it changes.`;
      if (addressChangedAt) {
        const warn = document.createElement('span');
        warn.className = 'changed';
        warn.textContent = ` The address changed at ${clock(addressChangedAt)}: send riders the new link.`;
        note.append(warn);
      }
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
  window.addEventListener('beforeunload', (e) => {
    if (!leaving && connectedCount() > 0) e.preventDefault();
  });

  function renderRiders() {
    const rows = [...riders.values()].map(
      (r) =>
        `<tr><td>${esc(r.name || `Rider ${r.id.slice(0, 4)}`)}</td><td>${r.status}</td><td>${pathLabel(r.pair)}</td><td>${r.pair?.rttMs != null ? `${r.pair.rttMs} ms` : '—'}</td><td>${r.openAt ? `${((r.openAt - r.offerAt) / 1000).toFixed(1)} s` : '—'}</td></tr>`,
    );
    $('riderRows').innerHTML = rows.join('') || '<tr><td colspan="5" class="hint">No riders yet. Send them the code or the link above.</td></tr>';
    const n = connectedCount();
    if (n > 0) {
      step('hs-wait', 'done', `${n} rider${n > 1 ? 's' : ''} connected. More can still join.`);
      setSub(`This computer is the ride server · ${n} rider${n > 1 ? 's' : ''} connected`);
    }
  }

  const room = await Room.open(code, pool, async (msg, { from, via }) => {
    if (msg.t !== 'offer') return;
    const existing = riders.get(msg.riderId);
    if (existing?.offerId === msg.offerId) {
      if (existing.answer) await room.send({ t: 'answer', to: from, riderId: msg.riderId, offerId: msg.offerId, sdp: existing.answer, hostName });
      return;
    }
    existing?.peer.pc.close();
    log(`offer from rider ${msg.riderId} (${msg.name || 'no name'}) via ${via} (candidates ${JSON.stringify(candidateSummary(msg.sdp))})`);
    const peer = createPeer(iceList(), $('forceRelay').checked);
    const r = { id: msg.riderId, name: msg.name, offerId: msg.offerId, peer, answer: null, status: 'connecting', offerAt: since(), openAt: null, pair: null };
    riders.set(msg.riderId, r);
    result.riders[msg.riderId] = r;
    renderRiders();
    peer.state.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'ping') peer.state.send(JSON.stringify({ t: 'pong', id: m.id, ts: m.ts }));
    };
    peer.ctrl.onopen = () => {
      r.openAt = since();
      r.status = 'connected';
      log(`rider ${msg.riderId} connected`);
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
    await room.send({ t: 'answer', to: from, riderId: msg.riderId, offerId: msg.offerId, sdp: r.answer, hostName });
    log(`answer sent to ${msg.riderId}`);
  }, hostKeys(code));
  log(`room kind ${room.kind}, topic ${room.topic.slice(0, 12)}…`);

  let announced = false;
  const announce = async () => {
    const sent = await room.send({ t: 'presence', hostName, startedAt: hostStartedAt, iceServers: iceList(), forceRelay: $('forceRelay').checked });
    if (sent > 0 && !announced) {
      announced = true;
      mark('announced');
      step('hs-announce', 'done', 'Ride announced. Riders can join now.');
      step('hs-wait', 'active', 'Waiting for riders to join…');
      if (connectedCount() === 0) setSub('This computer is the ride server · waiting for riders');
    }
  };
  setInterval(announce, 3000);
  setInterval(async () => {
    const n = openRelays(pool);
    step('hs-relays', n ? 'done' : 'active', n ? `Connected to ${n} of ${relayList().length} meeting points` : 'Connecting to meeting points…');
    if (n && !announced) announce();
    for (const r of riders.values()) if (r.status === 'connected') r.pair = await connectionInfo(r.peer.pc);
    renderRiders();
    showResult();
  }, 1000);
}

// ---- rider --------------------------------------------------------------------------------
async function join(code) {
  enterMode('join', code);
  sessionStorage.setItem('cw.name', myName());
  const joinStartedAt = since();
  let hostStartedAt = 0;
  $('joinCodeShown').textContent = code;
  setBanner('join', `JOINING a ride · code ${code}`, 'Looking for the host…');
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
  const rtts = [];
  const problem = (text) => {
    $('joinProblem').hidden = !text;
    $('joinProblem').textContent = text || '';
  };

  const relayWatch = setInterval(() => {
    const n = openRelays(pool);
    if (n) step('js-relays', 'done', `Connected to ${n} of ${relayList().length} meeting points`);
    if (n && !hostPk) step('js-host', 'active', `Looking for the host of ride ${code}…`);
    showResult();
  }, 500);

  const room = await Room.open(code, pool, async (msg, { from, via }) => {
    if (msg.t === 'presence' && !hostPk) {
      hostPk = from;
      hostName = msg.hostName || '';
      hostStartedAt = msg.startedAt ?? 0;
      mark('presenceSeen');
      log(`host found via ${via}`);
      problem('');
      step('js-relays', 'done', `Connected to ${Math.max(1, openRelays(pool))} of ${relayList().length} meeting points`);
      step('js-host', 'done', `Found the host${hostName ? ` (${hostName})` : ''}`);
      step('js-connect', 'active', 'Connecting directly to the host…');
      setSub(`Host found${hostName ? `: ${hostName}` : ''} · connecting…`);
      const ice = msg.iceServers?.length ? msg.iceServers : iceList();
      peer = createPeer(ice, msg.forceRelay || $('forceRelay').checked);
      peer.pc.onconnectionstatechange = () => {
        const s = peer.pc.connectionState;
        log(`connection: ${s}`);
        if (s === 'failed') {
          step('js-connect', 'error', 'Could not connect to the host directly');
          problem("Couldn't reach the host. If you or the host are on mobile data or a strict network, the host can add a TURN relay under Advanced, then you join again.");
          setBanner('warn', `JOINING a ride · code ${code}`, 'Could not connect to the host');
        }
        if (connected && ['disconnected', 'closed'].includes(s)) {
          step('js-done', 'error', 'The host left or lost its connection');
          setBanner('warn', `JOINING a ride · code ${code}`, 'The host left. The ride has ended.');
        }
      };
      peer.ctrl.onopen = onOpen;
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
      log(`answer via ${via}`);
      await acceptAnswer(peer, msg.sdp);
    } else if (msg.t === 'presence') {
      // The host announces itself every 3 s. Two cases need action:
      if (connected && peer.pc.connectionState !== 'connected') {
        // We were connected, the link dropped, and the host is announcing again (e.g. it reloaded): rejoin.
        log('host is back after a drop — rejoining');
        location.reload();
      } else if (!connected && from !== hostPk && (msg.startedAt ?? 0) > hostStartedAt) {
        // A newer host page for this code (the one we saw first was older, e.g. just before a reload): send the offer there.
        hostPk = from;
        hostName = msg.hostName || hostName;
        hostStartedAt = msg.startedAt;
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
      if (!connected || peer.pc.connectionState !== 'connected') return;
      result.rtt = rttStats(rtts.slice(-200));
      result.pair = await connectionInfo(peer.pc);
      const ping = result.rtt ? `ping ${result.rtt.median} ms` : 'measuring ping…';
      step('js-done', 'done', `Connected in ${(result.joinMs / 1000).toFixed(1)} s · ${pathLabel(result.pair)} · ${ping}`);
      setSub(`Connected to ${hostName || 'the host'} · ${pathLabel(result.pair)} · ${ping}`);
      showResult();
    }, 1000);
  }

  setTimeout(() => {
    if (!hostPk) {
      step('js-host', 'error', `No host found yet for code ${code}. Still looking…`);
      problem(`Nobody is hosting code ${code} right now. Check the code, and that the host's page shows "HOSTING a ride". This page keeps looking, so it connects as soon as the host appears.`);
      setSub('No host found yet · still looking');
    }
  }, 20000);
}

// ---- start ----------------------------------------------------------------------------
$('host').onclick = () => host(newCode());
function tryJoin() {
  const code = $('joinCode').value.trim().toUpperCase();
  if (!CODE_RE.test(code)) {
    $('joinHint').textContent = 'Enter the 6-character code from the host: letters and digits, without 0, O, 1 and I.';
    $('joinHint').className = 'hint bad';
    return;
  }
  join(code);
}
$('join').onclick = tryJoin;
$('joinCode').addEventListener('keydown', (e) => e.key === 'Enter' && tryJoin());

const hostParam = params.get('host') ?? (params.get('role') === 'host' ? params.get('code') ?? '' : null);
const joinParam = params.get('join') ?? (params.get('role') === 'rider' ? params.get('code') : null);
if (hostParam !== null) host(hostParam.toUpperCase() || newCode());
else if (joinParam) join(joinParam.toUpperCase());
else setBanner('', 'Not connected', 'Choose below: host a ride, or join one.');
