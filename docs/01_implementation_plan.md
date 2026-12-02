# CycloWattt — Implementation Plan

v3.1 · 2026-12-02 · based on the [kickoff outline](00_kickoff_outline.md)
Status: reviewed (section 11). Hosting model decided: the ride runs in the host's browser tab, and public meeting points introduce the riders (section 12). The first Phase 0 spike results are folded in ([results](02_phase0_spike_results.md)). Remaining open questions are in section 10. Planned work that is not scheduled yet, starting with the FIT export, is in section 13.

## 1. Goal

A browser-only group ride. The host's Chrome tab is the ride server. Riders join it over WebRTC with a join code, ride a route on their own smart trainer (Web Bluetooth), and each keeps a FIT file at the end. There is no server of ours anywhere.

The MVP is Phase 1 (solo ride) plus Phase 2 (group ride). A short set of risk spikes (Phase 0) comes first, because four unknowns could sink the architecture.

## 2. Assumptions, and where this plan departs from the outline

Assumptions:

- The outline's roadmap block ("4 phases") did not survive the export. The phases in section 7 are inferred and need your confirmation.
- Up to 20 riders per ride for the MVP.
- The host rides in the same tab that hosts.
- Metric units. Desktop Chrome/Edge first, Android Chrome second.

Departures from the outline:

| Outline | This plan | Why |
| --- | --- | --- |
| PeerJS for connections | Own thin WebRTC layer; PeerJS only in the throwaway spike | PeerJS can't open a no-retransmit channel, gives each `connect()` its own peer connection, and has no ICE restart |
| PeerJS public server or a small endpoint | Public Nostr relays as meeting points: several at once, no account, nothing of ours to run (decided 2026-12-02) | Many independent relays instead of one server without an SLA; a host can reclaim its code after a reload because no id is registered |
| TURN as a fallback, added later | TURN inside Phase 2, tested in the first week, using a free service | About 20 % of sessions need a relay; phones on mobile data often do |
| Next.js static export | Vite + React, single page (recommended; your call) | Fully client-side app; reloads and route changes drop the trainer and peer connections |
| Bluetooth FTMS only | FTMS first; the trainer layer stays open for FE-C over BLE | Tacx NEO and some older Wahoo firmware don't use FTMS |

## 3. What we need and where it stands

### Checked on this PC (2026-12-02)

| Need | Status |
| --- | --- |
| Node.js ≥ 20 | v22.14.0 ✓ |
| npm | 11.16.0 ✓ (pnpm not installed; npm is fine) |
| git | 2.43 ✓ (no `gh` CLI; only needed for GitHub repo/PR work) |
| Chrome / Edge | 157 / 158 ✓ |
| Bluetooth LE adapter | Intel Wireless Bluetooth, service running ✓ |

### Still needed

| Need | Why | How to solve it |
| --- | --- | --- |
| Your trainer's model, and which protocol it speaks | Decides between FTMS and FE-C over BLE | Day 1: open `about://bluetooth-internals` in Chrome and check for service 0x1826 (FTMS) |
| A second device on another network | Real NAT and TURN test | Android phone with Chrome on mobile data, or a friend |
| A free TURN service account (Metered Open Relay) | Relay for riders behind strict routers | Created by you; its key goes into the app config. I never create accounts |
| A Strava account for one test upload | Check how Strava files our FIT | Your existing account; you upload by hand |
| HTTPS when testing on a phone over the LAN | Web Bluetooth only works in a secure context | Vite dev server with a local certificate, or preview deploys |
| Static hosting | Serve the app | Any static host (GitHub Pages, Vercel, Cloudflare Pages), free tier |
| Sample routes | Testing and demos | 2–3 bundled GPX files (own rides or openly licensed) |

## 4. Architecture at a glance

```
Rider tab (every rider, host included)             Host tab (one rider's tab)
┌───────────────────────────────────────┐          ┌───────────────────────────────┐
│ Trainer (FTMS / FE-C / CPS / HR)      │          │ Lobby, route, settings        │
│   └─ power, cadence ─► physics 20 Hz  │  state   │ Ride lifecycle, finish order  │
│        (own rider + drafting)         │ ───────► │ Relay: snapshot ≤ 10 Hz,      │
│ Route model (1D distance)             │ ◄─────── │ triggered by incoming states  │
│ Recorder 1 Hz ─► IndexedDB ─► FIT     │ snapshot │ (star: one link per rider)    │
│ HUD, elevation profile, minimap, 3D   │          │                               │
└───────────────────────────────────────┘          └───────────────────────────────┘
   join / reconnect only: public Nostr relays carry encrypted handshake notes
   ride traffic: direct WebRTC, or a free TURN relay when a router blocks it
```

## 5. Key design decisions

### 5.1 A route is one-dimensional

Every route is preprocessed into samples every 5 m: distance, lat, lon, smoothed elevation, grade and heading. A rider's position is a single number, `distance` along the route, plus a `lane` offset. Physics, drafting, gaps, finish detection and network messages all use this number. Lat/lon are only needed for the map and the export.

Route preparation: parse GPX → cumulative distance (haversine) → resample to 5 m → fill missing elevation (Phase 3: DEM) → smooth elevation (~60 m window) → grade, clamped to ±25 % → detect loops (start and end within 30 m → laps allowed).

Every client runs the same preparation code on the same input. A route is identified by a hash of its source file, so everyone rides an identical profile.

### 5.2 Each rider simulates themself; the host relays and referees

Each rider's tab runs the physics for its own rider (power → speed → distance), including drafting computed from the other riders' positions. The host collects the riders' states, broadcasts snapshots, and owns the ride lifecycle: lobby, countdown, start, finish order, end.

Why:

- No lag between pedalling and moving.
- If the host drops, every rider keeps riding and recording solo, so nobody loses their ride file.
- Reconnecting is simple, because the rider already holds their own state.

Trust: the host trusts each rider's tab. It flags implausible states (speed too high for the power and weight, distance jumps between ticks) in the results, but never rejects them.

### 5.3 Physics and drafting

Standard road-cycling model (Martin et al., 1998), with v_air = v + v_wind:

```
F = m·g·sin θ + Crr·m·g·cos θ + ½·ρ·CdA·k_draft·v_air·|v_air|
E_kin = max(0, E_kin + (η·P − F·v)·dt)        v = sqrt(2·E_kin / m_eff)
```

- Defaults: Crr 0.004, CdA 0.32 m² (hoods), η 0.976, ρ from altitude, bike 8 kg, m_eff = m + 1.4 kg (wheel inertia).
- Fixed 20 Hz step with substeps when dt is large. The step is driven by a dedicated Worker clock and also by every trainer notification. It never relies on `requestAnimationFrame` (stops in hidden tabs) or main-thread timers (1 Hz in hidden or covered windows, measured in the Phase 0 spike).
- Unit-test anchor, confirmed by the reviewer: 250 W, 83 kg system, flat road → 36.9 km/h.

Drafting, from a table of drag factor against the gap to the nearest rider ahead in the same lane band. These are starting values and stay tunable:

| Gap | 0.3 m | 1 m | 1.5 m | 2 m | 3 m | 5 m | 8 m | ≥ 10 m |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| k_draft | 0.62 | 0.68 | 0.72 | 0.76 | 0.82 | 0.90 | 0.96 | 1.00 |

- Sources: Kyle (38 % less drag at 0.3 m, 28 % at 1.4 m); Blocken's CFD gives smaller savings, 23–27 %.
- A bonus deeper inside a group is a deliberate gameplay choice, capped at k_draft ≥ 0.5. Real pelotons go down to 5–10 % of solo drag, which would feel unfair in a game.
- **Automatic lane steering:** a rider who closes to within ~5 m behind someone drifts into that rider's lane, as in Zwift. Without it, the ±1 m lane window makes drafting random.
- **Hysteresis** on `k_draft`, so network jitter doesn't flick drafting on and off.

Trainer feel in sim mode: the app sends `grade × trainer difficulty` (default 50 %, downhill scaled further) to the trainer. Speed always comes from our physics, never from the trainer. Drafting does not change trainer resistance. Zwift does the same, and FTMS has no draft parameter anyway.

### 5.4 Trainer layer

One interface, `PowerSource`, emits `power`, `cadence`, and optionally `hr`. It optionally accepts `setGrade(g)` and `setTargetPower(w)`.

| Implementation | Bluetooth | Use |
| --- | --- | --- |
| `FtmsTrainer` | Service 0x1826: Indoor Bike Data 0x2AD2 (notify), Control Point 0x2AD9 (write + indicate), Feature 0x2ACC, Status 0x2ADA | Main path |
| `FecBleTrainer` | Tacx FE-C over BLE | Only if your trainer (or a friend's) needs it; decided after the day-1 check |
| `CyclingPowerMeter` | 0x1818 / 0x2A63 | Power meter on a basic trainer, or a trainer that can't be controlled |
| `HeartRateMonitor` | 0x180D / 0x2A37 | Heart rate |
| `MockTrainer` | none | Slider/keyboard watts; all development, demos and multi-tab tests |

FTMS control sequence: subscribe to Control Point indications → Request Control (0x00) → Start/Resume (0x07) → Set Indoor Bike Simulation Parameters (0x11: wind sint16 in 0.001 m/s, grade sint16 in 0.01 %, Crr uint8 in 0.0001, Cw uint8 in 0.01 kg/m), or Set Target Power (0x05, sint16 W) for ERG.

Must-haves:

- **One GATT operation at a time.** A write queue waits for each Control Point indication, with a 2–3 s timeout. Concurrent operations throw "GATT operation already in progress".
- **Tolerate trainer differences.**
  - "Op Code Not Supported" on Start/Resume is not an error.
  - "Control Not Permitted" means another app (Zwift, Wahoo) holds the trainer; tell the rider to close it.
  - The Fitness Machine Status "control permission lost" message triggers a new control request.
- **Rate-limit grade writes:** only on a change of 0.2 % or more, at most once per second.
- **Parse Indoor Bike Data by its flags.** The layout is variable, bit 0 is an inverted "More Data" flag, and some trainers split fields across notifications.
- **Device chooser filters:** several filters (services 0x1826, 0x1818 and 0x180D, plus known name prefixes), with every service used listed in `optionalServices`. Filters only match services the device advertises.
- **Reconnect on `gattserverdisconnected`.** Re-connecting works without the chooser while the page stays open; control must be requested again afterwards.
- **No page reloads during a ride.** `getDevices()` is still behind a flag, so after a reload the rider has to pick the trainer again with a click. The app is one page with an in-memory state machine.
- Web Bluetooth works on Windows, macOS, Android and ChromeOS. Linux needs a Chrome flag.

### 5.5 Networking

**Transport:** our own small layer on the browser's RTCPeerConnection. There is one peer connection per rider (host ↔ rider), and it carries two pre-negotiated channels (`negotiated: true`, fixed ids):

| Channel | Settings | Carries |
| --- | --- | --- |
| `ctrl` (id 0) | reliable, ordered | hello/welcome, route transfer, lobby, countdown, finish, end |
| `state` (id 1) | `ordered: false, maxRetransmits: 0` | 10 Hz rider states and host snapshots |

When the connection reports `failed`, the layer restarts ICE, and the new handshake goes through the meeting points again.

**Meeting points (signalling) over public Nostr relays.** Nostr is an open network of hundreds of independent WebSocket relays that pass short signed messages for anyone, without an account. Trystero, an open-source library, uses the same approach by default. It talks to 5 relays at once and encrypts the handshake with AES-256-GCM. We don't use Trystero itself, because it connects every rider to every other rider (a full mesh), and this plan needs a star.

How joining works:

- **Join code and room topic.** The host gets a 6-character join code (unambiguous alphabet, no 0/O/1/I). A slow key derivation (PBKDF2) turns the code into a room topic and an AES-GCM key. Relays only see the hashed topic and ciphertext. The share link can carry a longer secret after `#`, which never reaches any server.
- **Throwaway keys.** Every tab makes a fresh Nostr key pair per session. No identity is reused.
- **Events.** Messages use an ephemeral event kind (20000–29999), which relays pass on but don't store. The exact kind is to be confirmed in the spike.
- **Host presence.** The host announces itself in the room every few seconds. The announcement carries its public key and the ICE/TURN settings riders should use.
- **Offer and answer.** The rider sends one offer with all its ICE candidates gathered in advance (no trickle), addressed to the host. The host answers the same way. That is two messages per join, which is gentle on rate limits.
  - Gathering stops ~300 ms after the first server-reflexive candidate, or after 1 s at most.
  - In the spike, waiting for gathering to finish took 2.3 s of a 2.7 s join.
- **Retry.** Ephemeral events reach only tabs listening at that moment, so the rider repeats its offer every few seconds until an answer arrives.
- **Relay pool.** Publish to and listen on about 6 relays in parallel, drop duplicates by event id, and back off from relays that rate-limit or fail.
  - The relay list lives in the app config and can be overridden in settings, for example with a self-hosted relay.
  - The spike default is relay.damus.io, nos.lol, relay.primal.net, relay.snort.social, nostr.mom and relay.nostr.net. 32 of 36 public relays tested passed our events.
- **Host reload.** No id is registered anywhere, so a reloaded host restores its ride state from IndexedDB and announces itself on the same code again. Riders re-run the join, and the host recognises them by rider id.
  - The host's signing key per ride code survives the reload (`sessionStorage`).
  - Each announcement carries the host page's start time, so riders follow the newest host page.
  - The spike found and fixed the failure mode: a rider locked onto the pre-reload page. After the fix, a rider rejoined about 7.5 s after a host reload.
- **After the join.** Once riders are connected, the relays are not involved until someone joins or reconnects.

Everything sits behind a `Signalling` interface. Other public networks Trystero supports (MQTT brokers, BitTorrent trackers) can be added as fallbacks if Nostr relays prove unreliable in testing. The Phase 0 spike may use PeerJS end to end, only to test NAT and TURN quickly; that code is thrown away.

**TURN without a server of ours:**

- Metered's Open Relay is a free TURN service. Its API key sits in the app config, and the app fetches short-lived TURN credentials with it.
- The key is visible to anyone who reads the page source. The worst case of abuse is that the monthly free quota runs out, and riders behind strict routers can't join until the next month.
- The host can enter their own TURN details in settings. They travel to riders inside the encrypted host announcement.
- Open Relay quotes 20 GB a month, while Metered's pricing page shows 500 MB for its trial. Which limit applies gets checked in the spike.
- **Usage:** a relayed rider uses about 12 KB/s, roughly 90 MB for a 2-hour ride. A relayed host with 20 riders uses about 250 KB/s, roughly 1.8 GB.
- So the lobby runs a connectivity check and tells the host whether their connection can host directly. A host should ride on a home or wired connection, not mobile data.

**Host relay, built to survive a hidden tab.** The Phase 0 spike measured this in Chrome 157 on Windows ([results](02_phase0_spike_results.md#3-hidden-host)).

- A minimized window, and also a window fully covered by another app, is hidden. Its main-thread timers then run at 1 Hz.
- A dedicated Worker's timer keeps 10 Hz, with the largest gap under 190 ms.
- So:
  - The host relay, the rider's physics step and the rider's state messages all run on one Worker clock at 10 Hz (20 Hz for physics).
  - The host serializes each snapshot once and sends the same bytes to every rider.
  - A message-driven relay also worked, but only while riders keep sending at 10 Hz. If it's used, its threshold must be ~75 ms, not 100 ms.
- The UI can still suggest keeping the window visible, but nothing depends on it.

**Messages:**

- rider → host: `state {seq, t, d, v, p, cad, hr, lane}` at 10 Hz.
- host → each rider: one batched `snap {tHost, riders: [{id, d, v, p, lane}]}`.
- Control: `hello {protocolVersion, appVersion, riderId, name, weight, color}`. A version mismatch, for example after a deploy during a session, is shown in the lobby.
- **Route transfer:** a bundled route is sent as its id and hash. A custom route is sent as gzipped GPX, split into chunks below `pc.sctp.maxMessageSize` (about 256 KiB in Chrome), and every client prepares it locally.

**Bandwidth:** 20 riders at ~60 B per rider means host upload ≈ 240 KB/s of payload, plus about 18 KB/s of packet overhead (≈ 2 Mbit/s). That fits a home connection; a binary encoding later cuts it 3–4×.

**Remote riders:**

- Drawn with dead reckoning (d + v·age) and smoothed corrections.
- Drafting uses the same extrapolated positions; 150 ms of latency at 40 km/h is 1.7 m.
- Clock offset comes from ping/pong (RTT/2).
- The host's own rider uses an in-process loopback connection.

**Rider reload:** the rider id is kept in `sessionStorage`. Rider state and recording are saved to IndexedDB every few seconds, so a reloaded rider picks the trainer again and resumes at their last distance.

**Privacy:** WebRTC reveals riders' IP addresses to the host. A rider who must not show theirs can use a TURN-only setting (later).

### 5.6 Ride lifecycle

`LOBBY → COUNTDOWN → RIDING → FINISHED (per rider) → ENDED`

The host picks the route and settings (laps, drafting on/off, trainer difficulty), sees each rider's trainer and ready status, and starts the countdown. Late joiners start at 0 m; starting next to the group comes later. The host records finish times by interpolating the crossing between two states, on its own clock. When the host ends the ride, or the host is gone for good, every rider moves to the export screen.

### 5.7 Recording and export

- Records at 1 Hz: time, lat, lon, altitude, distance, speed, power, cadence, HR, grade. Saved to IndexedDB, so a crash or reload doesn't lose the ride.
- FIT activity file: `file_id`, `record`, `lap`, `session`, `activity`; sport cycling, sub-sport `virtual_activity`.
- **Encoder:** `@markw65/fit-file-writer` (MIT), confirmed working in the Phase 0 spike. Round-trip checks use `fit-file-parser` (MIT). Garmin's `@garmin/fitsdk` is not used: its licence forbids distribution, and using it at all means accepting Garmin's terms.
- **Strava:**
  - Virtual rides with real coordinates still match real segments; Strava only keeps them off public leaderboards.
  - If Strava doesn't recognise our `sub_sport` and files the ride as a normal Ride, indoor times would reach real leaderboards.
  - So: the export screen has an "export without GPS" option and a short warning, and one hand-built FIT is uploaded in Phase 0 to see what Strava does.
- GPX fallback with Garmin TrackPointExtension (HR, cadence) and power.
- Upload to Strava by hand. Direct API upload needs OAuth with a client secret, so a backend; out of scope.

### 5.8 Views

- **MVP:**
  - HUD: 3 s power, speed, cadence, HR, grade, distance, time, gap ahead/behind, draft indicator.
  - Elevation profile with every rider as a dot (canvas).
  - Rider list sorted by distance, with time gaps.
  - Minimap of the route line: MapLibre with a free tile source that respects the OSM tile usage policy, or no basemap.
- **Phase 3:** react-three-fiber world: terrain from DEM, road ribbon from the route samples, low-poly riders, OSM buildings and trees. A simple 3D ribbon road with a chase camera can come earlier as a stretch goal.
- Physics and networking never run inside React rendering. React reads a store (zustand) at ≤ 10 Hz for the HUD; the 3D view reads refs in `useFrame`.
- Screen Wake Lock on every ride tab, re-acquired on `visibilitychange`.

### 5.9 Stack

- **Recommended:** Vite + React + TypeScript (strict), one page, the lobby/ride flow as an in-memory state machine. The static output deploys to any static host.
- **Alternative (as in the outline):** Next.js static export. It works, but brings pre-rendering, multiple routes and build-time restrictions this app doesn't need, and a hard navigation drops the trainer and peer connections.
- **Libraries:**
  - zustand (state)
  - a small Nostr client for signing and relay connections (`nostr-tools` or `@noble/curves`; licence checked before use)
  - maplibre-gl (minimap)
  - three / @react-three/fiber / drei (Phase 3)
  - `@markw65/fit-file-writer` (FIT)
  - Vitest (unit tests), Playwright (multi-tab tests)
- **No backend:** nothing of ours runs outside the riders' browsers.

## 6. Code layout

```
cyclowattt_cycle_experience/
  docs/                    outline, this plan, decisions, spike results
  app/                     the static web app (Vite)
    src/
      trainer/             types, gattQueue, ftms (parse + control), cps, hr, mock, (fec)
      physics/             model, drafting table, integrator     (pure TS)
      route/               gpx, resample, smooth, hash, routeModel (pure TS)
      net/                 rtc peer, channels, host, client, loopback, protocol
      net/signalling/      interface, nostr (relay pool, crypto), later: mqtt / torrent
      ride/                ride loop, store, lifecycle state machine
      record/              recorder, idb, fit, gpx writer
      ui/                  HUD, ElevationProfile, MiniMap, RiderList, Lobby, Export
      world/               (Phase 3) r3f scene, terrain, road, riders
    public/routes/         bundled GPX files
    tests/                 fixtures (GPX, captured trainer bytes), unit + e2e
  spikes/                  throwaway Phase 0 experiments
```

The pure modules (`physics`, `route`, FIT, FTMS parsers, protocol, signalling crypto) have no browser-only dependencies, so they are unit-tested in Node.

## 7. Phases (inferred; please confirm)

### Phase 0 — Risk spikes and foundation

The spikes test whatever could kill the architecture, before any polish:

1. **Trainer:** identify your trainer's services in `about://bluetooth-internals`; a minimal page reads power and sends one grade over FTMS (or shows that FE-C is needed).
2. **Network:** two devices, one on mobile data, find each other through public Nostr relays and connect over WebRTC, with Open Relay TURN when needed. Measure the time to join, how many relays accept our event kind, and which TURN quota applies.
3. **Hidden host:** measure message rates when the host tab is hidden, minimized or covered by another window; compare a timer-driven relay with a message-driven one.
4. **Strava:** hand-build a small FIT (`virtual_activity`, real coordinates), upload it, and see how Strava files it.

Foundation: git repo, Vite app, ESLint/Prettier, Vitest, CI build, preview deploys over HTTPS, rider profile (name, weight, bike weight, FTP) in `localStorage`.

**Done when:** all four spikes have a written result in `docs/`, and the empty app deploys over HTTPS and opens in desktop Chrome and Android Chrome.

### Phase 1 — Solo ride (MVP, part 1)

1. Route module: GPX parsing, resampling, smoothing, grade, hash, with tests.
2. Physics module with tests: flat, climb, stopping on a climb, descent terminal speed, drafting table.
3. Mock trainer, ride loop, HUD, elevation profile.
4. FTMS read and write on the real trainer: write queue, rate limiting, error codes, reconnect. FE-C if the spike said so.
5. Cycling Power and heart-rate sources.
6. Recorder, IndexedDB, FIT and GPX export with the "without GPS" option.

**Done when:** you ride a bundled GPX route solo on your trainer, feel the grade change, survive a page reload mid-ride, and the FIT is accepted by Strava with power, cadence and HR.

### Phase 2 — Group ride (MVP, part 2; key milestone)

1. `net/` layer: peer connection, two negotiated channels, ICE restart, loopback.
2. Nostr signalling: relay pool, code-derived topic and key, host presence, offer/answer with retry, host reload; TURN settings carried in the host announcement; connectivity check for the host.
3. Lobby: create ride (route, settings), code, link and QR code; join page; version check; route transfer.
4. Message-driven relay, dead reckoning, rider list with gaps, dots on the profile.
5. Drafting with lane steering and hysteresis; draft indicator.
6. Countdown, start, finish times on the host clock, end, export for everyone.
7. Robustness: rider and host reload, ICE restart, host close warning, wake lock.
8. Test ladder: 2 tabs on one PC → 2 PCs on one LAN → phone on mobile data (TURN) → hidden/covered host → 5–10 riders (Playwright, separate browser contexts, mock trainers); measure host CPU and upload.

**Done when:** 3 or more riders on different networks, at least one behind mobile data, finish a ride with drafting while the host window is in the background, and each gets a FIT file.

### Phase 3 — Worlds

Detailed plan, narrowed to one circuit with a demo viewer: [03_ride_graphics_plan.md](03_ride_graphics_plan.md).

- DEM elevation for routes without elevation.
- Offline preprocessing script per route producing static assets: terrain mesh, road ribbon, OSM buildings and trees (OSM2World or an own generator). Riders never call external APIs during a ride.
- Swiss pass showcase from swisstopo swissALTI3D (terrain) and SWISSIMAGE (textures).
- Low-poly riders, camera modes, level of detail.
- CycloWattt advertising along the road: banners, a start/finish arch, flags at the climbs (section 13.2).

### Phase 4 — Extras

Video mode (own GPS-tagged footage, playback rate = rider speed ÷ recorded speed), ERG workouts, host handover, binary protocol, more signalling fallbacks (MQTT, BitTorrent trackers), spectator mode, chat, ride results page.

## 8. Testing strategy

- **Unit (Vitest):** route preparation, physics, drafting, FTMS parsers (byte fixtures captured from real trainers), FIT encoder (round-trip decode with `fit-file-parser`), protocol encoding, signalling crypto.
- **Without hardware:** mock trainer, plus host-side bot riders at set watts for testing drafting and the UI without people. zwack (MIT) can simulate a BLE trainer from Node, but needs a compatible Bluetooth setup on Windows; optional.
- **Multi-rider end-to-end:** Playwright is fine for functional tests (join, start, finish, export). Any test that measures timing or visibility must drive Chrome over the raw DevTools protocol instead, as `spikes/hidden-host/run.mjs` does. Playwright starts Chrome with throttling disabled and turns on focus emulation, which keeps minimized pages "visible".
- **Signalling:** a local Nostr relay in tests, so the end-to-end suite doesn't depend on public relays; the public relays are checked by a separate smoke test.
- **Real world:** your trainer from the first spike; network tests over a phone on mobile data.
- **Trainer debug capture:** a hidden mode that logs raw Bluetooth notifications to a file, so friends with other trainers can send bug reports.

## 9. Risks and pitfalls (in addition to the outline's table)

| Pitfall | Effect | Plan |
| --- | --- | --- |
| Hidden or covered window (host or rider) | Main-thread timers drop to 1 Hz (measured) | Worker clock for relay, physics and state messages (5.5) |
| Mobile and strict NATs | Riders can't connect | Free TURN in Phase 2, tested in Phase 0 |
| Public relays down, rate-limited, or rejecting our event kind | Riders can't join | 4–5 relays in parallel, backoff, configurable list, fallback networks behind the interface, spike measures it |
| Ephemeral events only reach tabs listening at that moment | A rider's offer gets lost | Rider repeats its offer until answered; host re-announces every few seconds |
| Join code is short | Someone could guess it, or brute-force a relay message to see IP addresses | Slow key derivation; longer secret in the share link; low stakes among friends |
| TURN key visible in the page | Others could use up the free quota | Accept for a friends' app; host can enter own TURN details; check the quota in the spike |
| Relayed host | Burns ~1.8 GB per ride of TURN quota | Connectivity check; host on a home or wired connection |
| Trainer speaks FE-C, not FTMS | No control of resistance | Day-1 check, `FecBleTrainer` if needed |
| Another app holds the trainer | "Control Not Permitted" | Clear message to the rider; handle permission-lost status |
| Concurrent GATT writes | Exceptions, trainer stops responding | Write queue with timeout |
| Noisy GPX elevation | Grade spikes, jerky trainer | Resample + smooth + clamp |
| Network latency vs. a 1–2 m draft zone | Drafting flickers | Dead reckoning, lane steering, hysteresis |
| Page reload (rider or host) | Pairing lost, state lost | Single page, IndexedDB persistence, host re-announces on the same code |
| Large custom routes | Message over the SCTP size limit | Send id + hash, or chunked gzipped GPX |
| Host and riders on different deploys | Protocol mismatch | `protocolVersion` and `appVersion` in `hello` |
| Garmin FIT SDK licence | Can't ship it | MIT writer or own encoder |
| Strava segment matching | Indoor times on real leaderboards | `virtual_activity`, test upload, "export without GPS" |
| Reusing GPL/AGPL code (Auuki, bfree) | Forces our licence | Pick our licence first; implement FTMS from the spec |
| Open-data licences (OSM ODbL, Copernicus, swisstopo) | Attribution or share-alike duties | Attribution screen; keep derived data separate |

## 10. Open questions for you

1. Which smart trainer(s) do you have or can borrow? This decides FTMS vs FE-C.
2. Vite + React (recommended) or Next.js as in the outline?
3. ~~Hosting~~: decided 2026-12-02, GitHub Pages (section 12).
4. ~~Repository~~: decided 2026-12-02, public GitHub repo. Still open: which licence (MIT)? Without one, others may read the code but not reuse it.
5. Is 20 riders the right MVP target, and are the four inferred phases right?

## 11. Independent review (2026-12-02)

An independent reviewer read the outline and plan v1 and checked the claims the plan depends on against current sources. Plan v2 included every finding. In v3, the reviewer's suggestion of a Cloudflare Worker for signalling and TURN credentials was replaced by your decision (section 12).

| Severity | Finding | Change made |
| --- | --- | --- |
| Blocker | Timer-driven host relay drops to 1 Hz when the host tab is hidden or covered | Message-driven relay, Worker fallback, hidden-host test (5.5, Phase 0) |
| Blocker | TURN came after Phase 2's own done-criterion | TURN moved into Phase 2, spike in Phase 0 |
| High | PeerJS can't make a no-retransmit channel, uses one peer connection per `connect()`, and has no ICE restart | Own `net/` layer; PeerJS only in the spike |
| High | Some trainers (Tacx NEO, older Wahoo firmware) don't use FTMS | Day-1 protocol check; FE-C source if needed |
| High | Garmin's FIT JS SDK licence forbids distribution | MIT writer or own encoder; Garmin SDK as a test-only decoder |
| Medium | Strava virtual rides with real GPS do match segments | Test upload, "export without GPS", warning |
| Medium | Next.js adds routes and pre-rendering for no gain | Vite + React recommended |
| Medium | Sending the full route in `welcome` exceeds message size limits | Route id + hash, or chunked GPX; version check |
| Medium | Host reload orphans every rider | Host state in IndexedDB; with Nostr there is no id to reclaim, so the host re-announces on the same code |
| Medium | No way for riders to get into the ±1 m drafting lane | Automatic lane steering |
| Medium | Chooser filters and one-controller rule can hide or block trainers | Several filters, write-queue timeout, error-code handling |
| Low | Drafting curve, drag sign, stopping on a climb, wheel inertia, wake lock, Playwright tab throttling | Drafting table, `v·|v|`, `E_kin ≥ 0`, 1.4 kg, re-acquire wake lock, separate contexts |

Facts confirmed with sources:

- **PeerJS 1.5.5** (MIT, June 2025): `reliable: false` only sets `ordered: false`; the cloud server has no SLA. [releases](https://github.com/peers/peerjs/releases), [negotiator.ts](https://github.com/peers/peerjs/blob/master/lib/negotiator.ts), [cloud server](https://peerjs.com/server/cloud)
- **Web Bluetooth:** `getDevices()` is still behind a flag; Linux needs a flag. [implementation status](https://github.com/WebBluetoothCG/web-bluetooth/blob/main/implementation-status.md)
- **Background throttling:** hidden pages run timers once per second; an open WebRTC connection only exempts them from the stricter once-per-minute throttling. [Chrome 88 throttling](https://developer.chrome.com/blog/timer-throttling-in-chrome-88), [freezing](https://developer.chrome.com/blog/freezing-on-energy-saver), [Windows occlusion](https://chromium.googlesource.com/chromium/src/+/master/docs/windows_native_window_occlusion_tracking.md)
- **FIT:** `@garmin/fitsdk` 21.223.0 can encode, but its licence restricts distribution, and using it means accepting Garmin's terms. The spikes use `fit-file-parser` (MIT) for round-trip checks instead. [licence](https://github.com/garmin/fit-javascript-sdk/blob/main/LICENSE.txt), [@markw65/fit-file-writer](https://registry.npmjs.org/@markw65/fit-file-writer/latest)
- **Strava:** virtual activities with real GPS match segments, but are kept off public leaderboards. [support article](https://support.strava.com/hc/en-us/articles/216919587-Virtual-Trainer-Activities-on-Strava)
- **Next.js static export:** dynamic routes without `generateStaticParams`, headers, middleware and the like are not supported. [docs](https://nextjs.org/docs/app/guides/static-exports)
- **Reusable code:** Auuki is AGPL-3.0, bfree is GPL-3.0, zwack is MIT; there is no mature MIT web FTMS library. [Auuki](https://github.com/dvmarinoff/Auuki), [bfree](https://github.com/OlliV/bfree), [zwack](https://github.com/paixaop/zwack)
- **Drafting:** Zwift does not reduce trainer resistance when drafting. [Zwift support](https://support.zwift.com/en_us/drafting-in-zwift-B1ZB6Nxr)
- **Physics anchor:** 250 W, 83 kg system, flat road → 36.9 km/h, recomputed by the reviewer.

Checked for the v3 decision:

- **Trystero** signals over Nostr by default, using 5 relays in parallel. It encrypts SDPs with AES-256-GCM, backs off rate-limited relays, and offers MQTT and BitTorrent trackers as alternatives. Its rooms are a full mesh. [README](https://raw.githubusercontent.com/dmotz/trystero/main/README.md), [signalling docs](https://raw.githubusercontent.com/dmotz/trystero/main/docs/signaling.md)
- **Metered Open Relay** is free TURN with an API key from a free account. The Open Relay page says 20 GB/month; the pricing page shows 500 MB for the trial. [Open Relay](https://metered.ca/tools/openrelay/)

Not verified yet:

- The maximum rate at which trainers accept FTMS writes.
- Whether Strava honours `sub_sport` from an unknown app.
- Which Nostr event kind public relays accept for signalling, and which Metered quota applies.
- The licences of the Nostr helper libraries.

The Phase 0 spikes settle these.

## 12. Decision log

| Date | Decision | Notes |
| --- | --- | --- |
| 2026-12-02 | The ride runs in the host's browser tab; public Nostr relays introduce riders; a free TURN service relays for strict routers. No server of ours. | Chosen over a Cloudflare Worker and over a host-installed server app with a tunnel. A host app can still be added later behind the `Signalling` interface if TURN becomes a problem |
| 2026-12-02 | Code on GitHub as a public repository (VicLu96/cyclowattt_cycle_experience) with the whole project; the web pages are published on GitHub Pages by a GitHub Actions workflow | Answers open questions 3 and 4 (hosting, repository). Licence still open |
| 2026-12-02 | Rideouts: hosts plan and publish a rideout (name, description, now or later, published or private); anyone opening the app sees published rideouts and joins from the list or with a code | Published listings are stored Nostr events (NIP-78, kind 30078) with expiration; cancelling publishes a "cancelled" version instead of deleting (see results 2d). Built in the spike pages for now; moves into the real app with Phase 2 |
| 2026-12-02 | First ride built in the prototype: join step, power source (FTMS, Cycling Power, simulated), host start with countdown, physics with drafting, results. The FIT export is deferred | Plain graphics on purpose: the step-by-step experience first, visuals later. The FIT export is planned in section 13 |
| 2026-12-02 | The ride graphics will carry CycloWattt advertising along the road | Planned with the visuals (section 13.2). Own brand only; no ad network, no tracking |
| 2026-12-02 | Ride graphics planned in detail ([03](03_ride_graphics_plan.md)): one circuit first (Ägerisee loop proposed), an offline pipeline from swisstopo + OSM to a static circuit pack, a demo viewer first, then the ride integration | Proposed: plain Three.js modules bundled by Vite for the world view, instead of react-three-fiber (§5.9), since the prototype is plain JavaScript and golden-hour-ride shows it's enough. Look still to confirm |
| 2026-12-02 | First circuit: the Ägerisee loop (canton Zug) | Confirmed. Direction, start/finish point and the climb for the flags are settled in M1 |
| 2026-12-02 | M1 data sources: swissALTI3D (1 m level) for the road profile only; swissALTIRegio (10 m, and its 40 m level) for the terrain and the horizon; the 2 m near ring deferred | Much lighter than reading swissALTI3D for the whole area: the pack is 1.9 MB and builds in 15 s. The profile matches swisstopo's profile service within 0.5 % |
| 2026-12-02 | Which Ägerisee circuit: there is no road along the southwest shore | Options were A, the lake road there and back, and B, the Raten loop ([03 §3](03_ride_graphics_plan.md#3-the-circuit)) |
| 2026-12-02 | First circuit: B, the Raten loop (28.7 km, 540 m), lake road first. The Ägerisee version over the hill (15.9 km) is kept as a second circuit | Both are built as circuit packs and offered in the viewer. Terrain level of detail was brought forward for the larger area |

## 13. Backlog: planned for later

Nothing here is scheduled yet. The order is a suggestion.

### 13.1 FIT export from the ride (next when picked up)

Goal: every rider, host included, can download their own ride as a FIT file at the end and upload it to Strava by hand.

- **Recorder** (in `ride.js`): one sample per second from the ride's Worker clock (every 20th tick): time, distance, speed, power, cadence, heart rate when a source has it, altitude and grade.
  - Saved every 10 s, so a page reload doesn't lose the ride.
  - Resumes together with the distance when a rider rejoins.
- **Positions:** the built-in routes are generated and have no real coordinates, so their files go out without GPS: distance, speed, power, cadence and altitude only.
  - No made-up coordinates. They would land on real roads and match real Strava segments.
  - GPX routes (Phase 1) carry lat/lon and get the "export without GPS" option from section 5.7.
- **Encoder:** `@markw65/fit-file-writer` (MIT), already used in `spikes/strava-fit/make-fit.mjs`.
  - Move it from devDependencies to dependencies and bundle it into the page.
  - First check that it runs in the browser without Node APIs.
- **Messages:** `file_id`, `record` (1 Hz), `lap`, `session` and `activity`, with sport cycling and sub-sport `virtual_activity`.
- **Where:**
  - A **Download FIT file** button on the results screen.
  - The same offer when a rider leaves early (in the **Leave rideout** confirmation).
  - The file name carries the date and the rideout's name.
- **Checks:**
  - A Node test round-trips a recorded ride through `fit-file-parser`: record count, total distance, average power.
  - One manual Strava upload with visibility "Only you".
  - That upload also finishes the open Phase 0 Strava spike (section 4 of the results), so upload the two spike files first, or together with it.
- **Size:** small, about one working session.

### 13.2 CycloWattt advertising along the road (with the visuals)

Goal: when riders ride along the street in the ride view, CycloWattt advertising stands at the roadside, as at a real race: the brand is visible all the time without getting in the way.

- **What stands where.** Placement is generated from the route itself, so every route gets it automatically and every rider sees the same thing in the same place:
  - **Start and finish:** an inflatable arch with the CycloWattt logo, plus fences with banners on the last 200 m.
  - **Along the road:** low banners and fences every 300–500 m, alternating left and right, a few metres off the road edge.
  - **Climbs:** flags and a banner at the foot and the top of each climb (found from the grade profile), for example "CycloWattt · 1.2 km at 6 %".
  - **Distance boards:** "5 km to go", "1 km to go" in CycloWattt colours.
  - **No boards** in sharp bends or where they would hide the road ahead (checked against the route's heading change).
- **Content:** own brand only: the CycloWattt logo, colours and short slogans (placeholders for now, for example "Ride together"; the final wording is yours). No ad network, no tracking, nothing loaded from other sites, in line with the no-server setup.
  - **Later option:** the host can put the rideout's name or a club name on the start arch. Free text from a host is shown as text on the banner, never as a link or image from elsewhere.
- **Before the visuals exist:** the current plain view gets the logo on the start/finish lines in the route profile and a small mark on the results screen. Cheap, and it shows the brand from day one.
- **How it's built** (Phase 3, react-three-fiber):
  - one texture atlas with the logo and slogans
  - banners as instanced flat meshes placed from the route samples (distance + side + offset)
  - hidden beyond ~400 m (level of detail), so 20 riders and many boards stay smooth on a laptop
- **Video mode** (Phase 4, real footage): banners can't be placed into a recorded video convincingly, so there it's only a logo in a corner of the HUD.
- **Logo:** the CYCLOWATT wordmark was provided on 2026-12-02, white on transparent and white on black: see [`brand/`](../brand). Still wanted: an SVG version and the brand colours. The detailed placement and rendering are in [03_ride_graphics_plan.md §6.8](03_ride_graphics_plan.md#68-cyclowatt-branding-plan-section-132).
- **Checks:** the boards appear on all four built-in routes and on a GPX route; none in bends; frame rate stays the same with boards on and off.
- **Size:** medium, about two sessions once the 3D road exists (plus the logo work).

### 13.3 Other open items

- **Real trainer:** connect your trainer and a power meter. This needs your trainer model (FTMS or FE-C), plus a check of the FTMS grade feel and of reconnecting after a dropout.
- **Phone on mobile data:** a rider on mobile data joins a host on Wi-Fi, with a Metered TURN key if needed.
- **Host reload mid-ride:** the ride should resume instead of falling back to the lobby. The host keeps the start time and the riders' states in sessionStorage.
- **6-minute hidden-host rerun:** `npm run hidden-host -- --long`.
- **Visuals:** the 3D/2D ride view (Phase 3), once the step-by-step experience is settled. The CycloWattt advertising (13.2) comes with it.
- **Licence:** the repository has none yet.
