# Phase 0 spikes (throwaway)

Quick experiments that test the risky parts of the plan before any app code. Results: [docs/02_phase0_spike_results.md](../docs/02_phase0_spike_results.md).

```
npm install
npm run relay-check            # public Nostr relays: accept / deliver / latency
npm run dev                    # http://localhost:5173/ (the rideouts app), this PC only
npm run dev:lan                # https://<PC address>:5443/ for phones/PCs on the same Wi-Fi (self-signed cert)
npm run build                  # static site in dist/ (what GitHub Pages serves)
npm run test:ride              # physics anchor, routes, Bluetooth data parsers
npm run circuit -- aegerisee   # build a circuit pack from swisstopo + OpenStreetMap (web/public/circuits/<id>/)
npm run circuit:check -- aegerisee  # compare its profile with swisstopo's profile service
npm run hidden-host            # opens two Chrome windows; add -- --long for a 6-minute minimized phase
npm run make-fit               # strava-fit/out/cyclowattt-spike-gps.fit   (-- --no-gps, -- --gpx file.gpx)
npm run check-fit -- strava-fit/out/*.fit
```

| Folder | What |
| --- | --- |
| `web/lib/nostr-signal.js` | Relay pool, code → topic + AES-GCM key, room messages |
| `web/lib/rtc.js` | Peer connection with negotiated `ctrl` / `state` channels, non-trickle ICE |
| `web/index.html`, `web/app.js` | The rideouts app: published list, my rideouts, plan, join; host and rider lobbies (with TURN settings, timing log, live Wi-Fi link + QR) |
| `web/lib/rideouts.js` | Publish, edit, cancel and list rideouts on the relays; live beacons |
| `web/ride.js` | The ride: power-source card, physics loop on a Worker clock, ride screen, results |
| `web/lib/power.js` | Power sources: Bluetooth smart trainer (FTMS), power meter (Cycling Power), simulated |
| `web/lib/physics.js`, `web/lib/routes.js` | Speed from power (plan §5.3) with drafting; four built-in routes |
| `web/lib/tick-worker.js` | The Worker clock (keeps 20 Hz in a hidden window) |
| `web/viewer.html`, `web/viewer.js` | 3D demo viewer: autoplay, scrub, speed, power, cameras, light, statistics (plan 03 §8) |
| `tools/circuit/` | Circuit pipeline: `build.mjs`, `check-profile.mjs`, `lv95.mjs`, one config per circuit (`aegerisee.json`); downloads cached in `.cache/` |
| `web/public/circuits/` | Built circuit packs (route, terrain, lake) |
| `web/world/` | Three.js world: `world.js` (renderer, sky, sun, fog), `path.js` (road line and poses), `terrain.js`, `road.js`, `rider.js`, `cameras.js`, `synthetic.js` (test route), `noise.js` |
| `tests/ride-core.test.mjs` | Checks for physics, routes and the Bluetooth parsers |
| `web/network.html` | Forwards old links to the app |
| `network/listing-check.mjs` | Relay survey for stored, editable, deletable listings |
| `lan-address-plugin.js`, `vite.local.config.js`, `vite.lan.config.js` | Dev servers; `/__cw/lan` reports this PC's current address and whether the Wi-Fi server runs |
| `web/hidden-host.*`, `hidden-host/run.mjs` | Relay-rate measurement with the host window visible, minimized or covered |
| `network/relay-check.mjs` | Relay survey |
| `strava-fit/` | FIT generator (with the plan's physics model) and checker |
| `results/` | Raw JSON from each run |
