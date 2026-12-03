# CycloWattt — status and how to continue

Last updated: 2026-12-03, after the Zürichberg loop, the ground-under-road and water fixes, and the solo ride. This file is the hand-over point: read it first when picking the work up again.

## Live

- **Rideouts app:** https://viclu96.github.io/cyclowattt_cycle_experience/ (solo ride; plan, publish, join, power source, host start, ride with drafting and bots, results)
- **3D viewer:** https://viclu96.github.io/cyclowattt_cycle_experience/viewer.html (Raten loop, Ägerisee loop, Zürichberg loop)
- **Repo:** https://github.com/VicLu96/cyclowattt_cycle_experience. Every push to `main` deploys via `.github/workflows/pages.yml`.
  - Sometimes the push doesn't start the workflow. Check `gh run list`; if no run started, use `gh workflow run pages.yml --ref main`.

## Done

| Milestone | What | Where |
| --- | --- | --- |
| Rideouts + first ride | Lobby steps, power sources (FTMS, Cycling Power, simulated), host start, physics, drafting, results | `spikes/web/index.html`, `app.js`, `ride.js`, `lib/` |
| M0 | 3D viewer skeleton: sky, light, road, rider, cameras, controls, statistics | `spikes/web/viewer.*`, `spikes/web/world/` |
| M1 | Circuit data pipeline: OSM route, swissALTI3D road profile, swissALTIRegio terrain, lake | `spikes/tools/circuit/build.mjs`, configs `raten.json`, `aegerisee.json` |
| Circuit choice | **Raten loop** first (28.7 km, 540 m); **Ägerisee loop over the hill** kept as second | `spikes/web/public/circuits/<id>/` |
| Terrain level of detail | Chunks with 3 detail levels + skirts, horizon ring chunked | `world/terrain.js` |
| Branding prototype | CYCLOWATT arches (start/finish, Raten pass), 76 roadside boards, km-to-go boards, **jersey** | `world/branding.js`, logos in `brand/` and `spikes/web/public/brand/` |
| M2 | Ground from SWISSIMAGE (year 2019) + OSM land cover; Lambert ground shader | `world/ground.js`, pipeline stages 5–6 |
| M3 (first version) | 2,268 houses with gable or flat roofs, 16,755 measured trees + 23k forest fill, railway, fences, lamps, bus stops, zebra crossings, village signs | `world/objects.js`, pipeline stage 7 (OSM features + NFI vegetation height model) |
| M6 (first version) | The 3D world in the real ride: circuits in the host's route list (Raten default), route profile from the pack drives physics + trainer, world built in the lobby, 3D view above the numbers with all riders and name tags, plain-view fallback | `lib/circuits.js`, `world/rideworld.js`, `world/scene.js`, `ride.js` (#start3d), `app.js` (prepareWorld) |
| M4 + laps | Laps (1–5) on circuits; all other riders drawn as one instanced crowd (~33 draw calls for any group size); bots in the viewer with drafting; side and cinematic cameras; only the two Ägerisee circuits in the lists | `world/crowd.js`, `world/cameras.js`, `lib/routes.js` (`withLaps`), `viewer.js` |
| Bots in the ride | Host picks riding bots (0/2/5/10) and rivals (0–3) in the lobby; the host simulates them and sends them to everyone. Rivals overtake, hold 15–35 m ahead, tire when chased, drop back and attack again | `lib/bots.js`, `app.js` (`stepBots`), results §13 |
| Zürich, ground, water, solo | Zürichberg loop (9.3 km, 216 m, through the city); ground can no longer rise through the road (checked every metre on all loops); no trees or houses in the water; verge is pavement in towns; solo ride without relays; late joiners and blocked pages catch up | `tools/circuit/zuerich.json`, `check-road.mjs`, `world/terrain.js`, `world/ground.js`, `world/objects.js` (`waterTest`), `app.js` (`solo`), results §14 |

Results and numbers: `docs/02_phase0_spike_results.md` §§5–14. Plans: `docs/01_implementation_plan.md` (decision log §12, backlog §13), `docs/03_ride_graphics_plan.md` (graphics; milestones §10).

## M3 notes (done as a first version; kept for reference)

Asked for by Victor: "add the houses, trees and everything that is next to the street, so it looks realistic". The list is in plan 03 §6.6b.

**Plan for M3, in this order:**
1. **Pipeline:** one Overpass query along the route corridor (±400 m). It brings buildings, `natural=tree`, barriers (fence, hedge, wall, retaining_wall, guard_rail), `railway=rail`, `highway=street_lamp|bus_stop|crossing`, and `place` names. Written as `features.json` in the pack, in local coordinates.
2. **Trees:** the NFI vegetation height model (BAFU).
   - It's one national COG per lidar year (`ch.bafu.landesforstinventar-vegetationshoehenmodell_lidar`, 2017–2025), 0.5 m, 12 levels, 512 px internal tiles. Coverage depends on the year.
   - Read the 1 m level (image 1) in windows along the corridor (±150 m). Take the newest year that has data in each window.
   - Local maxima > 4 m in a 5 × 5 m window are tree tops, with their heights.
   - Beyond the corridor, scatter trees in the forest land cover.
3. **Viewer, houses:** extruded footprints.
   - Gable roof for small, roughly rectangular footprints (ridge along the long side); flat roof otherwise.
   - Heights from OSM `height` / `building:levels`, else ~3 m per storey by type (golden-hour-ride's fallback).
   - Plaster colours, red-brown or grey roofs, merged per chunk.
4. **Viewer, trees:** instanced conifers and broadleaves by chunk, hidden beyond ~600 m.
5. **Viewer, roadside:**
   - railway (ballast strip, two rails, masts)
   - fences, hedges and walls
   - street lamps (OSM, or generated every ~35 m in built-up areas)
   - bus stop signs
   - zebra crossings on the road
   - village entry and exit signs (from land-cover transitions + nearest `place` name)
   - delineator posts only outside villages
6. Test the views (km 1.2 lake road, 12.5 Rothenthurm with the railway, 17 moor, 21.5 forest on the Raten climb), keep 60 fps, then write up results §10, commit, deploy.

**Known while starting M3:**
- From the road, the ground photo looks soft close up.
- Railway ballast and parking areas show as grey patches beside the road. That's real, and M3 objects should cover it.
- Building heights from swissSURFACE3D − swissALTI3D are planned (§6.5) but deferred: OSM tags + fallbacks first.

## Next

- Victor's review of M2 + M3 in the viewer. Good spots: km 0.2 Oberägeri (drone), 1.2 lake road, 12.3 Rothenthurm village, 21.5 forest on the Raten climb.
- M3 polish if wanted:
  - building heights from swissSURFACE3D minus swissALTI3D
  - better tree models (billboards beyond ~200 m)
  - hedges and fences beyond OSM, benches and fountains, kerbs and pavements in villages
- Follow-ups: a host reload mid-ride still sends everyone back to the lobby; the viewer could use `world/scene.js` too; bots: tune the rivals after a real ride on a trainer (strength, gaps, how fast they tire).
- M7: quality presets, mobile check, screenshot test bench.

## Open questions for Victor

- App name spelling: the logo says **CYCLOWATT**, the app says **CycloWattt**.
- Brand colours and an SVG logo (sharper arches).
- Default light: golden hour or midday.
- His review of M2 (the ground look).
- Not started, planned in the backlog: FIT export (plan 01 §13.1); real trainer test (needs his trainer model); phone on mobile data with TURN.

## How to run and rebuild

```
cd spikes
npm install
npm run dev                      # http://localhost:5173/ (app) and /viewer.html
npm run circuit -- raten         # rebuild a circuit pack (downloads cached in tools/circuit/.cache)
npm run circuit:check -- raten   # compare the road profile with swisstopo's profile service
npm run circuit:road -- raten    # ground never above the road; trees and houses left out of the water
npm run test:ride                # physics, routes, Bluetooth parsers
npm run build                    # static site into spikes/dist (what Pages serves)
```
