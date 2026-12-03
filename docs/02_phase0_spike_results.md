# Phase 0 spike results

2026-12-02 · The code is in [`spikes/`](../spikes) (throwaway, not part of the app) and the raw numbers are in [`spikes/results/`](../spikes/results).

## Summary

| Spike | Status | Result | What changes in the plan |
| --- | --- | --- | --- |
| 1. Trainer | Not started | Waiting for your trainer model | — |
| 2. Network | Partly done; rideouts app built on it | Public Nostr relays work as meeting points: 32 of 36 relays passed our events, and a join on one PC took 2.7 s. The test from a phone on mobile data, with TURN, is still open | Default relay list; cap ICE gathering at about 1 s |
| 3. Hidden host | Done, except the 6-minute run | Hidden or covered window: main-thread timers drop to 1 Hz. A dedicated Worker clock keeps 10 Hz | Every periodic loop (physics, rider state, host relay) runs on a Worker clock |
| 4. Strava | Files ready | Two valid FIT files (with and without GPS) | Waiting for your upload |
| 5. First ride | Works with simulated power | Name → join → power source → host starts → countdown → ride → results, tested with three tabs | Real trainer still to try |

## 2. Network: meeting points on public Nostr relays

### 2a. Relay check

Script: `npm run relay-check`, run from this PC on 2026-12-02. It gives each relay two connections, a subscriber and a publisher. The publisher sends 3 encrypted ephemeral events of about 2.5 KB each (the size of a real offer), one second apart.

- **32 of 36** relays accepted and delivered all 3 events. One of them (relay.ditto.pub) delivered each event twice; the client drops duplicates. None rejected the event kind or asked for authentication.
- **4 relays** could not be reached at all: nostr-pub.wellorder.net, nostr.chaima.info, relay.masize.com and relay.nostr.band.
- **Delivery time** from publish to receipt: median 179 ms across relays, from 20 ms (relay.guggero.org) to 375 ms for most relays. Three relays took 1.5–2.5 s.
- **Connecting** took a median of 1.3 s per relay, and up to 2.6 s.
- This matches how Trystero 0.27 does it: kind from a hash of the topic (20000–29999), and the topic in an `x` tag.

**Default relay list** in the spike page: relay.damus.io, nos.lol, relay.primal.net, relay.snort.social, nostr.mom, relay.nostr.net. All are well-known operators, and all delivered 3/3.

### 2b. Join between two tabs on this PC

Page: `spikes/web/network.html`, served by `npm run dev`. The host and the rider ran in two tabs of the built-in browser, connected through the 6 default relays.

| Step | Time after the rider opened the page |
| --- | --- |
| Host announcement received (via nos.lol) | 189 ms |
| Offer ready (ICE gathering finished: 2 host + 2 srflx candidates) | 2,481 ms |
| Answer received (via nostr.mom) | 2,680 ms |
| Both data channels open | **2,711 ms** |

- **Connection path:** host ↔ host candidates over UDP (same PC); ping over the `state` channel had a median of 3 ms (p95 11 ms).
- **Where the time goes:** ICE gathering took about 2.3 s of the 2.7 s join. The relays themselves took well under 0.5 s.
  - **Change:** stop gathering once a server-reflexive candidate has arrived plus ~300 ms, or after 1 s at most. That should bring a join down to under 1 s.
- **Relay connects:** 3 of the 6 relays took 2.3 s to connect, but the first relay to connect was enough to find the host.

### 2c. Reloads, and the reworked test page

The test page now has three parts:

- A **start screen** with two separate choices, *Host a ride* and *Join a ride*, each with its own short steps.
- **Setup instructions** on the page itself.
- A **coloured banner** that always shows the mode: grey "Not connected", blue "HOSTING a ride · code …", green "JOINING a ride · code …", amber when something went wrong.

Each mode has its own checklist. The host sees meeting points → announced → riders, and a rider table. A rider sees meeting points → host found → connecting → connected, with join time, connection type and ping. The URLs are `?host=CODE` and `?join=CODE`.

Testing reloads found a real bug:

- **The bug.** When the host page reloaded, the rider had locked onto the old page's identity, and kept sending its offer to a host that no longer existed.
- **The fixes:**
  - A host keeps its identity across a reload of the same code (stored for that tab only).
  - Each announcement carries the host page's start time, and a rider switches to a newer host page.
  - A rider whose connection dropped rejoins as soon as the host announces itself again.
- **Measured after the fixes:**
  - Reloading both tabs: reconnected in 0.8 s.
  - Reloading only the host: the rider rejoined by itself about 7.5 s later. Most of that is WebRTC noticing the dropped connection.
- **For the real app:** the host's identity per ride code must survive a reload, and riders must follow the newest host announcement. Both now appear in plan section 5.5.

**Wi-Fi mode (`npm run dev:lan`).** This serves the page over HTTPS on this PC's network address (port 5443, self-signed certificate), so a phone or second computer on the same Wi-Fi can join.

- The PC's address changes with the network: it was 192.168.1.41 in the morning and 192.168.20.122 later the same day.
- **How the link stays current:** both spike servers answer `/__cw/lan` with this PC's current addresses and whether the Wi-Fi server is running. The host page asks every 5 s and shows:
  - a **Wi-Fi link** with a QR code (`https://<current address>:5443/network.html?join=CODE`), which updates by itself and warns "send riders the new link" when the address changes;
  - **"Wi-Fi server not running"** with the current address while `npm run dev:lan` is off; the link appears by itself once it starts;
  - a **"This computer" link** (localhost) for a second tab on the same PC.
- The start screen shows the current Wi-Fi address too.
- **Checked:**
  - With the Wi-Fi server off, the page showed the "not running" state. After starting the server, the link and QR code appeared within 5 s without a reload.
  - A simulated address change (to 10.0.0.57) updated the link and showed the warning.
  - The host and rider views fit a 375 px phone screen.
- **Not yet tried with a real phone.**

### 2d. Published rideouts (stored listings)

Script: `node network/listing-check.mjs`. It tests whether relays can hold a rideout listing while the host's browser is closed. The listing is a NIP-78 app-data event (kind 30078) with the rideout id as `d` tag, the directory tag `t`, and a NIP-40 expiration. Test listings used their own tag and a 10-minute expiry, and were deleted afterwards.

- **28 of 36** relays stored the listing.
- **16** handled the full cycle: stored it, replaced it when edited, and deleted it on request (NIP-09). This includes nos.lol, relay.primal.net, relay.snort.social, nostr.mom, relay.nostr.net and offchain.pub, now the default relays.
- relay.damus.io refused connections twice that day and was dropped from the defaults. One relay refuses writes from the country this PC is in.

**What the app does with this** (`spikes/web/index.html` + `app.js`, `lib/rideouts.js`):

- **Start screen:**
  - *Published rideouts*: live list from the relays. Live lobbies come first ("Live now · n riders"), then upcoming ones by start time.
  - *My rideouts*: rideouts planned in this browser, with Open lobby, Copy invite link and Cancel.
  - *Plan a rideout*: name, description, start now or later, published or private.
  - *Join with a code*.
- **Host lobby:** shows the name and description, with **Edit name and description**. Edits reach connected riders right away (over the data channel) and update the published listing. While the lobby is open, the host sends a "live" beacon every 10 s with the rider count.
- **Rider:** sees the name, description, host and start time, also when joining by code (looked up in the published list). Riders who join before the host waits in the lobby and connect by themselves when the host opens it.
- **Checked in the browser, with three tabs:**
  - published listing found on all 6 relays by a separate client
  - early rider waits, then connects by itself when the lobby opens
  - list shows "Live now · 1 rider"
  - edits reach the rider and the list within seconds
  - closing the lobby: the rider sees "host left" and the list drops "Live now"
  - cancel removes the rideout from the list

**A pitfall found while testing, and the fix:**

- **What happened:** one relay (offchain.pub) missed both the edit and the cancellation of a test rideout. The other five had deleted every version, so the stale original was the only copy left, and a fresh client would have listed it again.
- **The fix:** cancelling now publishes a *cancelled* version instead of a deletion, because the newest version always wins. The browser also keeps the cancelled marker, and re-sends the latest version of each of its rideouts whenever the app opens (and every 5 minutes on the start screen), so a relay that missed an update catches up.
- **Checked:** the second test rideout showed as *cancelled* on all 6 relays.

### 2e. Still open: a phone on mobile data, with TURN

This test needs two things from you:

1. **A static host for the spike page,** so a phone outside your home network can open it. `npm run build` isn't set up yet; the page is plain static files.
2. **A free Metered account.** The page has fields for the app name and API key; the key is stored only in that browser. A "force TURN relay" switch tests the relay path on purpose.

What to record: join time, the connection path (`relay` vs `srflx`/`host`), ping, and which Metered quota applies.

## 3. Hidden host

Runner: `npm run hidden-host`. It launches the installed Chrome 157 with a fresh profile and opens the host and the rider in two separate windows on this PC. The host relays snapshots three ways at once:

- `timer`: `setInterval(100 ms)` on the main thread
- `msg`: on each incoming rider state, at most every 75 ms
- `worker`: on each tick of a dedicated Worker's `setInterval(100 ms)`

The rider counts what arrives in each mode. Each phase: 5 s to settle, then 30 s of measurement.

**Baseline** (Chrome's occlusion tracking switched off, so a window counts as hidden only when minimized):

| Host window | Host visibility | Host main-thread timer | Worker tick | Rider receives: timer / msg / worker | Largest gap: timer / msg / worker |
| --- | --- | --- | --- | --- | --- |
| Visible | visible | 10 Hz | 10 Hz | 10 / 10 / 10 Hz | 112 / 115 / 114 ms |
| Minimized | **hidden** | **1 Hz** | 10 Hz | **1** / 9.9 / 9.9 Hz | **1,068** / 181 / 189 ms |
| Covered | visible (tracking off) | 10 Hz | 10 Hz | 10 / 10 / 10 Hz | 113 / 114 / 111 ms |

**Default Chrome, with both windows behind the Claude app:**

- Windows treats a fully covered Chrome window as hidden. Both test windows opened behind the app window, so both counted as hidden in every phase.
- Main-thread timers ran at 1 Hz in both the host and the rider.
- The Worker-driven relay still delivered 10 Hz, with the largest gap 147 ms.
- So a rider whose window is covered also drops to 1 Hz, unless their own loop runs on a Worker clock too.

**Long hidden phase (6 minutes minimized, to check the stricter throttling that starts after 5 minutes): not measured yet.**

- The first attempt lost its Chrome windows during the 6-minute phase, and the runner then waited forever.
- The runner now fails within 30 s when Chrome goes away, and saves results after every phase.
- To rerun, leaving the two test windows open for about 8 minutes:

```
npm run hidden-host -- --long
```

### What this changes

1. **One Worker clock for everything periodic.** This covers the host relay, the rider's physics step and the rider's state messages. A dedicated Worker's timer is not throttled in a hidden page, and messages from it arrive on the main thread on time. A message-driven relay also works, but only as long as the riders keep sending at 10 Hz, so the Worker clock is the simpler single source.
2. **If a message-driven relay is used, the threshold is 75 ms, not 100 ms.** States arrive every ~100 ms with jitter, and a 100 ms threshold skipped every other one (5.9 Hz in the first run).
3. **Covered counts as hidden on Windows**, not just minimized. The lobby can't rely on the host keeping the window in front, which is fine now that the relay doesn't depend on it.
4. **Tests that measure visibility can't use Playwright as-is.**
   - Playwright starts Chrome with throttling switched off.
   - It also enables focus emulation on every page, which keeps pages "visible" even when minimized. The first run was invalid for that reason.
   - The runner now drives Chrome over the raw DevTools protocol. Phase 2's multi-rider tests must do the same for any timing measurement.

## 4. Strava

Script: `npm run make-fit` (and `-- --no-gps`); checked with `npm run check-fit` using `fit-file-parser` (MIT, strict CRC check).

- **Encoder:** `@markw65/fit-file-writer` (MIT) works.
- **Garmin SDK dropped:** Garmin's own SDK makes whoever uses it agree to Garmin's licence terms, so it was removed. That decision is yours to make, not mine.
- **Ride simulation:** the test ride uses the plan's physics model: 20 minutes at ~210 W on a synthetic 8 km loop with a 60 m hill (not on a real road). Result: 10.4 km at 31.3 km/h.
- **Both files decode cleanly:** sport `cycling`, sub-sport `virtual_activity`, manufacturer `development`, 1,200 records with power, cadence and heart rate, plus lap, session and activity messages.

| File | GPS |
| --- | --- |
| `spikes/strava-fit/out/cyclowattt-spike-gps.fit` | yes (synthetic loop in central Switzerland) |
| `spikes/strava-fit/out/cyclowattt-spike-nogps.fit` | no |

**What you need to do:**

1. Upload both files at strava.com → Upload activity → File.
2. Set visibility to **Only you**.
3. Note for each upload: the activity type Strava shows (Virtual Ride or Ride), whether power, cadence and HR appear, and whether the map shows.
4. Delete both activities afterwards.

**To test segment matching**, make a file from one of your own GPX exports of a road with segments, then check whether segments show up on the uploaded activity:

```
npm run make-fit -- --gpx path\to\your-ride.gpx
```

The start time defaults to yesterday 03:00 UTC, so it can't collide with a real activity.

## 5. First ride (2026-12-02)

The app now runs a whole rideout. Steps, each shown in a step bar at the top:

- **Rider:** 1 name → 2 join (press **Join rideout**) → 3 power source → 4 wait for the start → 5 ride.
- **Host:** 1 open the lobby → 2 invite riders → 3 own power source (the host rides too; optional for starting) → 4 see who's here and who is ready, pick a route, **Start the rideout** → 5 ride.

How the ride works (plan §5.2–5.3):

- Every tab simulates its own rider: power → speed with the plan's physics model, 20 Hz on a Worker clock. The host relays everyone's positions 10 times a second.
- Drafting uses the gap to the nearest rider ahead (one lane for now).
- Four built-in routes (2 to 20 km), generated from formulas, so every tab has the identical profile.

Checked locally with three tabs of the built-in browser, using simulated power:

- The name step shows whether the host is online. Joining took 0.3–0.4 s.
- The host's "Who's here" list showed each rider's power source and "✓ ready". The host can start at any time, also without their own power source. A short note and a confirmation name whoever has none ("you" for the host); they stay at the start line until they connect one, which also works during the ride (checked: the host started without a device, then connected simulated power mid-ride and rode off).
- After the start, every tab counted down from 5 and the riders' positions and watts appeared on all screens. At 300 W against 150 W, the gap grew as expected.
- **Late join:** a third rider joined during the ride, saw "The rideout is under way", connected power and pressed **Start riding**. Their clock counts from the group start.
- **Finish and results:** finish times were interpolated at the line (1:10 and 1:13). When the host ended the rideout, all three tabs showed the same results, including "did not finish (0.27 km)".
- **Drafting:** host 4 m behind a rider, both at 250 W: the host's drag dropped 20 %, and it rode 35.8 km/h against the leader's 35.4.
- Physics anchor: 250 W, 83 kg, flat → 36.87 km/h (plan: 36.9). `npm run test:ride` also checks the routes and the Bluetooth data parsers against hand-built packets.

Not tried yet: a real Bluetooth trainer or power meter (the FTMS and Cycling Power code follows the specs, but no device has been connected), a phone on mobile data, and a host reload during a ride (the ride restarts in the lobby). The FIT export isn't wired into the ride yet.

## 6. 3D viewer, milestone M0 (2026-12-02)

Plan: [03_ride_graphics_plan.md](03_ride_graphics_plan.md), §8 and §10. Page: `viewer.html`, live at https://viclu96.github.io/cyclowattt_cycle_experience/viewer.html.

**What's in it:**
- Three.js r187 (MIT) from npm, bundled by Vite into the viewer page only. The rideouts app doesn't load it.
- A test route: one of the four built-in formula routes, laid out as a winding road. Its elevation is exactly the profile the physics uses.
- **Landscape:** a height field in 1 km chunks around the road, blended into the road over ~50 m (golden-hour-ride's approach). Vertex colours for grass, dry patches, steep ground and hollows.
- **Road:** asphalt with white edge lines and a dashed centre line, gravel shoulders, and white delineator posts with a black band every 50 m.
- **Light:** sky with environment light, fog matched to the horizon colour, and sun shadows around the rider. Three times of day: morning, midday, golden hour.
- **Rider:** built from simple shapes. Wheels turn with speed, legs pedal at 85 rpm (two-bone leg IK), and the bike leans into bends.
- **Cameras:** chase (default), first person and drone (free orbit).
- **Controls:**
  - play/pause, 1×/2×/5×/20×, a power slider (the plan's physics)
  - scrub along the elevation profile, and jumps to start, steepest climb and highest point
  - a statistics panel
  - the view's state in the address, e.g. `viewer.html?route=climb&d=2200&cam=drone&tod=golden`

**Measured** in the built-in browser on this PC, at 1280 × 720:

| Route | Camera | Frame rate | Draw calls | Triangles | Build time |
| --- | --- | --- | --- | --- | --- |
| Rolling hills (12 km) | Chase | 60 fps (the display's limit) | 125 | 1.09 M | 0.7–2.3 s |
| Rolling hills | First person, 20× | 60 fps | 51 | 0.93 M | 0.9 s |
| The climb (6 km) | Drone | 60 fps | 92 | 0.29 M | 0.5 s |

**Notes:**
- The terrain is the biggest cost (~1 M triangles, every chunk at 10 m). The near/mid/far rings in M1 cut this.
- In a hidden or minimised window the viewer draws at about 1 frame per second, because the browser throttles animation there. This is expected; in the ride, physics and networking run on the Worker clock.
- **Fixed during testing:**
  - The loading screen stayed on top, because CSS overrode the `hidden` attribute.
  - In first person, the camera sat inside the rider's own helmet. Your own rider is now hidden in that view, as in golden-hour-ride.

## 7. Circuit data, milestone M1 (2026-12-02)

Pipeline: `spikes/tools/circuit/build.mjs` (`npm run circuit -- aegerisee`), config `tools/circuit/aegerisee.json`. Output: `spikes/web/public/circuits/aegerisee/`. The viewer opens it by default.

**Steps and numbers:**
- **Route:** OSRM (routing.openstreetmap.de, bike profile) through 5 waypoints, each in the middle of its road so the router makes no detours. 15.86 km, closing gap 0.0 m, resampled every 4.999 m.
- **Road heights:** swissALTI3D, the 1 m level of the 0.5 m files.
  - 180 blocks of 128 × 128 m read with HTTP range requests, out of 30 tiles of 1 km.
  - Flattest point across the road, then median and moving averages (golden-hour-ride's method).
  - **Check:** against swisstopo's profile service (DTM2) along the same line, smoothed alike, climbing is 356 m against 357 m (−0.5 %). Against swissALTIRegio at the route points, the mean difference is 0.29 m.
- **Terrain:** swissALTIRegio, a single cloud-optimised GeoTIFF for all of Switzerland.
  - 804 × 706 at 10 m around the loop.
  - 601 × 601 at 40 m out to 12 km for the horizon.
- **Lake:** level 724.1 m and area 7.3 km², found from the flat water surface in the terrain model (Lake Ägeri's real area is 7.3 km²).
- **Pack:** 1.91 MB in total (circuit.json 71 KB, mid.bin 1.1 MB, far.bin 0.7 MB, lake.bin 69 KB), against the 25 MB budget. A fresh build takes 15 s; from the cache, 4 s.
- **Licence:** naming the source is the only condition, as "© swisstopo". Credits are shown in the viewer, and the pack's README carries the ODbL note for the OSM-derived route.

**In the viewer** (1280 × 720, this PC):
- The real valley loads in about 1 s. The shore road runs with the lake beside it, the hillsides are real, and hazy mountains sit on the horizon.
- 60 fps, 112–120 draw calls, 1.46–1.62 M triangles depending on the view: around the 1.5 M budget, sometimes a little over. The far ring alone is ~0.7 M; level of detail in M7 brings this down.
- The loop rides lap after lap.

**Finding:** there is no road along the southwest shore of Lake Ägeri. The bike router's loop climbs a farm track over the hill to 1045 m (over 40 %).
- The options measured with the same tools: A, the lake road there and back (13.5 km, 39 m); B, the Raten loop (34.6 km, 622 m). Details in [03 §3](03_ride_graphics_plan.md#3-the-circuit).
- Until you decide, the viewer shows the current version, labelled as a preview.

## 8. Raten loop, terrain level of detail, CYCLOWATT branding (2026-12-02)

**The Raten loop** (`tools/circuit/raten.json`, pack in `web/public/circuits/raten/`):
- **Shape:** 28.74 km, closing gap 0.0 m, no out-and-back after moving the waypoint near Raten.
- **Profile:** climbing 540 m, 725.3–1076.4 m, steepest +12.9 % / −11.0 % over 20 m.
  - **Check:** against swisstopo's profile service, 537 m smoothed alike (+0.5 %). The top of the Raten pass comes out at 1076.4 m; the official height is 1077 m.
- **Pack:** 3.24 MB (10 m terrain 1043 × 1028, 40 m horizon 701 × 701 out to 14 km), built in 43 s fresh.
- **Second circuit:** the Ägerisee loop over the hill, kept at your request.

**Terrain level of detail:**
- 1 km chunks show every 10 m within ~1.5 km of the camera, every 20 m to ~3.5 km and every 40 m beyond.
- The horizon ring is now in 2.56 km chunks at 40, 80 and 160 m.
- Each chunk has a 20 m skirt that hides cracks between detail levels, and the index buffers are shared across chunks.
- **Result on the Raten loop:** 925 k triangles of land before culling (about 3.5 M without level of detail), about 0.6 M drawn, 257 draw calls, 60 fps at 1280 × 720. It loads in 1.4 s.

**CYCLOWATT branding, first prototype** (`web/world/branding.js`, logos copied to `web/public/brand/`):
- **Start/finish:** an inflatable black arch over the road with the wordmark on a banner on both sides, and a chequered finish line.
- **Raten pass:** an arch at the highest point, banner "RATEN PASS" with the wordmark.
- **Roadside boards:** black, 2.6 × 0.9 m, white wordmark, on two legs, parallel to the road like race fences.
  - Spacing about every 350 m, alternating sides.
  - Never in bends (heading change over ±30 m below 25°), on embankments more than 2.2 m above or below the road, or in the lake.
  - 82 boards on the Raten loop.
- **"5 KM TO GO" and "1 KM TO GO"** boards, angled toward the riders.
- **Cost:** about 15 draw calls in all.

**Still open for the branding:** your brand colours and an SVG logo (sharper on the arches), which board spacing feels right, and whether boards should only stand outside villages (that needs land cover, M2).

## 9. Ground look (milestone M2) and the CYCLOWATT jersey (2026-12-02)

**Pipeline additions** (`tools/circuit/build.mjs`, stages 5 and 6):
- **Land cover:** one Overpass query for the mid area (639 OSM areas on the Raten loop), filled onto the 10 m grid with the even-odd rule, so multipolygon holes stay open.
  - Classes: meadow, forest, farmland, built-up, water, wetland, rock, orchard, park.
- **Aerial colour:** SWISSIMAGE 2 m tiles (132) around the loop, and the 4 m level of 883 tiles out to 14 km, resampled into two JPEGs.
  - **Year:** one flight year per circuit, 2019, after a check of each year's colours along the loop:

    | Year | Green | Snow-like |
    | --- | --- | --- |
    | 2019 | 60–85 % | 0–2 % |
    | 2022 | 45–69 % | up to 3 % |
    | 2025 | 10–58 % | up to 3 % (spring flight, yellow-grey) |

  - **Bug found and fixed:** the tiles are YCbCr JPEG, so the raw values gave pink and rainbow colours. geotiff's `readRGB` converts them.
- **Raten pack:** 10.9 MB (ground-mid.jpg 5.2 MB, ground-far.jpg 1.6 MB, landcover 1 MB, heights 3 MB), under the 25 MB budget. A fresh build takes about 3 min, then about 40 s from the cache. The Ägerisee pack is 8.2 MB.

**Viewer:**
- **Looks right:**
  - From above, the landscape is unmistakably the real one: forests, meadows, farmhouses, villages (Rothenthurm), side roads and the lake.
  - From the road, meadows, forest edges, the lake shore and the moor are where they belong. M3's 3D objects (trees, houses, rails) add the near detail.
- **Problems found and fixed:**
  - Pale lilac slopes, from three causes:
    - sky reflection on the ground at grazing angles
    - extra saturation applied to bluish greys
    - a real railway bank with grey ballast beside the road
  - Streaks on steep faces, where the photo from above is stretched.
- **Numbers:** 60 fps at 1280 × 720, 125–214 draw calls, 0.45–0.56 M triangles, built in about 1 s.

**CYCLOWATT jersey:**
- The rider's torso wears a black jersey with the white wordmark across the back (what the chase camera sees) and small on the chest, plus thin white side stripes. The sleeves are black.
- The texture direction was checked, so the wordmark reads correctly from behind and from the front.

**Boards and villages:** the roadside boards now skip built-up land, so 76 boards instead of 82.

## 10. Houses, trees and the roadside, milestone M3 (2026-12-02)

**Pipeline** (`tools/circuit/build.mjs`, stage 7):
- **OSM features:** one Overpass query along the corridor (±450 m), kept only near the road. On the Raten loop:
  - 2,268 buildings within 400 m (not overlapping the road)
  - 22 rail ways, 22 fences, hedges and walls, 13 mapped street lamps, 44 bus stops
  - 31 crossings on the route and 18 place names
- **Tree tops:** the NFI vegetation height model (BAFU/WSL, `ch.bafu.landesforstinventar-vegetationshoehenmodell_lidar`).
  - One national cloud-optimised GeoTIFF per lidar year, 0.5 m, 12 levels.
  - Read at 1 m in 93 blocks of 512 m along the road (±150 m), newest year with data first: 2025 covers all of them.
  - Local maxima above 4 m in a 5 × 5 m window (7 × 7 m for trees over 15 m) give 16,755 trees with real positions and heights.
- **Pack:** 11.3 MB (features.json 322 KB, trees.bin 98 KB). The Ägerisee pack: 2,041 buildings, 11,987 trees, no railway nearby, 8.6 MB. Fresh build ~2.5 min for this stage; Overpass and the lidar blocks are cached.

**Viewer** (`world/objects.js`):
- **Houses:**
  - Small, roughly rectangular footprints (2,002 of 2,268) get box walls and a gable roof. The ridge runs along the long side, pitch 32–44°, with a 0.5 m overhang; roofs are red-brown or grey.
  - The rest are extruded with a flat roof.
  - Plaster walls with a window every 3 m per storey; barns and sheds are wooden.
  - Height from OSM `height` or `building:levels`, otherwise by type (house ~2 storeys).
  - Merged per 1 km chunk.
- **Trees:**
  - The 16,755 measured trees, plus 23,324 placed in forest land cover 150–450 m from the road, so forests don't stop abruptly.
  - Conifers (70 % in forest) and broadleaves, instanced per 500 m chunk with colour variation, and hidden beyond ~1 km.
- **Roadside:**
  - railway (ballast, two rails, a mast every 50 m)
  - fences (posts + two rails), hedges, walls, guard rails
  - street lamps: the mapped ones, plus one every 35 m in villages, 113 in all
  - yellow bus stop signs
  - yellow zebra crossings (31)
  - blue village entry signs and exit signs with a red stripe, named after the nearest place (12)
  - delineator posts now only outside villages
- **Numbers** at 1280 × 720:

  | Where | Triangles | Draw calls | Frame rate |
  | --- | --- | --- | --- |
  | Village (Rothenthurm) | 0.71 M | 280 | 60 fps |
  | Forest on the Raten climb, first person | 0.98 M | 255 | 60 fps |

  The viewer builds in ~5 s (objects 3.7 s).
- **Looks:**
  - Oberägeri and Rothenthurm are recognisable from the road and from above.
  - The lake road has houses and trees between road and lake.
  - On the Raten climb the road runs along a real forest edge.

**Not yet:**
- Building heights from the surface model (they come from OSM tags and types).
- Real roof shapes (swissBUILDINGS3D).
- Hedges and fences beyond the 22 mapped ones.
- Benches, fountains, kerbs and pavements.
- Tree models are simple cones and blobs.
- The first build of the viewer takes ~5 s.

## 11. The 3D world in the ride, milestone M6 (2026-12-03)

**How it works:**
- **Route list:** the host's list now offers the 3D circuits first (Raten loop, the default, and the Ägerisee loop), then the plain test routes.
- **Physics:**
  - A circuit's route comes from its pack's small `circuit.json`. It's registered with `lib/routes.js`, so the physics and the trainer's gradient follow the real road.
  - It loads as soon as the circuit is chosen, and the start (and every rider's ride) waits for it. It's ~100 KB and usually already there.
- **Lobby:**
  - Once a rider (or the host) has a power source and the route is a circuit, the 3D world is **built in the lobby**: download ~11 MB, build ~5 s.
  - The power card shows "3D world: preparing… / ready ✓".
- **Ride screen:**
  - The 3D view sits above the numbers.
  - It shows your rider in the CYCLOWATT jersey, chase camera (a button switches to first person), and every other rider with a name tag.
  - Your rider moves smoothly between physics ticks; the others come from the host's snapshots.
  - "Hide 3D view" switches back to the plain view, and the choice is remembered.
- **Fallback:** without WebGL2, or if loading fails, the ride goes on in the plain view, with a short note.
- **Bundle:** the rideouts app stays at 111 KB; Three.js and the world load only for a circuit.

**Found and fixed during testing:**
- The first version built the world at the start. Building blocks the page for ~5 s, so the physics of that tab stood still while the race clock ran: the host was at 5 m while the rider was at 40 m.
- Building in the lobby fixed it. In the second run, host and rider stayed in step (host 23 m, rider 31–33 m, each seeing the other at the same place).

**Tested:** a host and a rider tab on this PC, both with simulated power.
- Both prepared the world in the lobby, started together, and saw each other on the road in Oberägeri.
- Ending the rideout showed the results.

**Not yet:**
- Laps on the circuits.
- Riders who join after the start build the world during their ride.
- Rider models are full meshes each (fine for a handful; instancing for big groups comes with M4).
- A narrow window gets a horizontal scrollbar on the ride page.

## 12. Laps, group riders, cameras, and only the two circuits (2026-12-03)

**Only the two Ägerisee circuits** (your request): the host's route list and the viewer offer just the Raten loop (the default) and the Ägerisee loop (over the hill).
- The four formula test routes are gone from the lists, and the viewer's test-route code (`world/synthetic.js`) is removed.
- The formulas stay in `lib/routes.js` only for the automated physics tests (`npm run test:ride`, still passing).

**Laps:**
- For a circuit the host picks 1–5 laps; the lobby and start messages carry them.
- The route becomes laps × the loop, with the profile repeating (`withLaps` in `lib/routes.js`).
- The ride shows "of 57.5 km · lap 2 of 2".
- **Checked on the Raten loop, 2 laps:** 57,523 m, lap 2 after the line at 28.7 km, no finish after the first lap.

**Group riders (`world/crowd.js`):**
- One hidden "puppet" rider is posed for each rider in turn. The world matrix of each of its ~33 parts goes into that part's `InstancedMesh`, so a group costs the same draw calls as one rider.
- Each rider keeps its own wheel, crank and lean angles (`state` in `rider.update`).
- The ride draws all other riders this way, with name tags; your own rider stays a full model.

**Bots in the viewer:**
- "Riders: just you / + 5 / + 10 / + 20 bots".
- Each bot has its own strength (165–275 W), slowly varying, a little more on climbs, with the same physics and drafting (nearest rider ahead, one lane), lanes 0.5–2.1 m right of the centre line.
- Your rider drafts behind them too (the statistics show "Draft 8 % less drag").
- A jump along the route brings the group along.
- **With 20 bots** on the lake road: 60 fps, 0.89 M triangles, 342 draw calls (the crowd's ~33 parts count twice with shadows).

**Cameras:** chase, first person, **side** (across the road, looking back at the group), drone, and **cinematic** (switches between chase, side, a high view and first person every 8–12 s). In the ride, the Camera button cycles chase → first person → side.

## 13. Bots in the ride: riding bots and rivals (2026-12-03)

Your request: some bots just ride, others are competitive. They overtake, stay in front so you can chase, the gap closes slowly, and you can overtake them again.

**In the lobby:** next to route and laps, the host picks **riding bots** (none / 2 / 5 / 10) and **rivals** (none / 1 / 2 / 3). The choice is remembered. Riders see "+ 2 riding bots and 1 rival" in their lobby list.

**How it works (`lib/bots.js`):**
- The host's tab simulates the bots at 10 Hz with every snapshot and sends them like riders (with their name). Everyone sees the same bots in 3D, in the rider table and in the results, and can draft behind them.
- The host's own view moves them smoothly between steps. A finished rider stops waiting for bots ("everyone has finished" ignores them).
- **Riding bots:** their own strength (150–270 W, slowly varying, +8 % on climbs), the same physics and drafting as everyone. Names like "Reto (bot)".
- **Rivals** ("Luca (rival)"): each picks a human rider and plays with them:

| State | What the rival does |
| --- | --- |
| wait | 20–35 s after the start (several rivals one after the other): rides a little slower than its rider |
| attack | comes up from behind 4–5 km/h faster and overtakes |
| hold | stays 15–35 m in front and answers every change of speed |
| drop | once passed (3 m), falls back 50 m |
| recover | 20–45 s just under its rider's speed, then attacks again |

- **Chasing:** the rival compares its rider's power over the last ~5 s with their usual power (~90 s average). While the rider pushes more than 6 % harder, the rival tires; the harder the push, the faster. As it tires it gives up its gap bit by bit.
  - At +25 % the gap closes in about a minute and you get past. Under 10 m you get its draft, which helps.
  - Ease off before you pass and it recovers and pulls the gap open again.
  - On climbs you naturally push harder, so climbs are where gaps close.
- The speed changes are limited (+0.4 / −0.6 m/s²), so the bots move like riders. Their shown power is what their speed needs (smoothed like a 3 s average).
- When its rider has finished or left, a rival rides on like a riding bot. Riders still waiting at the start line are not picked.

**Checked:**
- Node simulation on the Raten loop: a 220 W rider. The rival overtakes after ~25 s and holds 19 m for 20 minutes of steady riding, climbs included. At 275 W the gap closes from 24 m to −2 m in ~65 s; the rival drops back, recovers and attacks again ~3 minutes later.
- In the browser (host + one rider tab, 2 riding bots + 1 rival): both tabs show the bots by name in the table and in 3D. The rival attacked the host and held 18.5 m ahead. Raising the host from 150 to 190 W (+27 %): the rival tired within ~35 s, the gap went 19.7 → 0 m in 55 s, the host passed and the rival dropped back. The results on both tabs list the bots.

## 14. Zürich loop, ground under the road, nothing in the water, solo ride (2026-12-03)

**Zürichberg loop** (your request: up the hill and through the city), `tools/circuit/zuerich.json`:
- 9.3 km, 216 m of climbing, 407–610 m, steepest +14.6 % / −16.7 % over 20 m (short city ramps).
- Route: Utoquai along Lake Zürich (start/finish) → Seefeld → Kreuzplatz → Klosbachstrasse → Bergstrasse, Hofstrasse → the forest climb on Tobelhofstrasse → Dreiwiesenstrasse → Zoo (top) → Zürichbergstrasse → Fluntern → Hochstrasse → Universitätstrasse past ETH and the University → Central → Limmatquai through the old town → Bellevue → Utoquai.
- How the route was found:
  - The bike router alone wanders onto promenades and footpaths where you push. The car router uses the same streets twice because of one-way streets.
  - So it is the bike router with waypoints placed on the streets themselves (positions from OpenStreetMap). One extra point on Tobelhofstrasse keeps it off a footpath.
- Pack: 7.6 MB:
  - 5,787 buildings
  - 9,325 measured trees (lidar 2025)
  - Lake Zürich, 2.16 km²
  - aerial photos from 2022
- The build now tries other Overpass servers in turn and rejects their error pages (an overloaded server answered "200 OK" with an HTML page).

**Ground under the road** (your report: grass in places on the road):
- Cause: the ground is a 10 m grid of triangles, and it was only lowered within 4 m of the road's centre. A triangle that spans the road can rise through the asphalt between its corners when they sit up a slope.
- Fix (`terrain.js`):
  - Every road point (every metre, at five places across the asphalt) caps the three corners of the triangle it falls in at the road surface minus 12 cm.
  - So no triangle can rise above the road anywhere.
  - Each grid point's value depends only on the road, so neighbouring chunks agree on their shared edges.
- Objects now stand on the ground as drawn (the capped triangles).
- The green strip beside the road (the verge) is now grass only where the aerial photo around it is green, and pavement in villages and the city. Before, it painted grass along every street, also over a real road wider than the drawn 6 m.
- **New check** `npm run circuit:road -- <id>` walks the road every metre (centre and both edges) against the ground mesh as drawn:

| Loop | Ground above the road before | After |
| --- | --- | --- |
| Raten | 24 stretches of 100 m, worst +0.84 m (km 6.8) | none |
| Ägerisee | 34 stretches, worst +1.20 m (km 9.2) | none |
| Zürichberg | — | none |

**Nothing in the water** (your request): trees and houses are left out when they stand in the water:
- on a lake cell
- on the shore within 20 m of the lake, where the ground lies below the water surface
- in an OpenStreetMap water area (rivers, ponds)

| Loop | Trees left out | Houses left out (mostly boathouses on lake cells) |
| --- | --- | --- |
| Raten | 123 | 18 |
| Ägerisee | 269 | 38 |
| Zürichberg | 49 | 4 |

- Checked from above (drone camera) at Lake Ägeri and on Utoquai: nothing stands in the water.

**Solo ride** ("Ride solo" on the start screen, or `?solo=1`):
- The same lobby and ride without the invite part:
  1. your power source
  2. route, laps and bots
  3. start
- Nothing is published and no meeting points are contacted, so it also works when the public relays are down.
- The results show at the end.

**Group rides, joining later:**
- If a rider's page is blocked (for example while their 3D world is built, a few seconds), the ride now catches up the full time, up to 10 s, instead of losing all but 1 s of it. The host's bots catch up the same way.
- Before the start, nobody moves.
- Checked: a rider who joined 12 s after the start; then their page was blocked for 4 s on purpose. They covered 34.6 m in that time, against 34.7 m expected from their speed.

**Checked in the browser:**
- the solo ride on the Zürichberg loop with 2 riding bots and 1 rival, to the results
- a hosted group ride with a late joiner on the Zürichberg loop: results on both tabs
- the viewer at the Zürich start, Limmatquai and the Tobelhofstrasse forest: 48 fps with 257 draw calls at the start, in the small preview pane
