# CycloWattt — Ride graphics: implementation plan

v1 · 2026-12-02 · Detailed plan for Phase 3 of the [implementation plan](01_implementation_plan.md) (Worlds), narrowed to **one circuit**, plus a **demo viewer** that shows the graphics without riding. Builds on a study of [golden-hour-ride](https://github.com/jamiemarsland/golden-hour-ride) (MIT) and on swisstopo + OpenStreetMap data, as planned. Nothing here is built yet.

## 0. At a glance

- **One circuit:** the **Ägerisee loop** (canton Zug), roughly 13–15 km around the lake: villages, forest, open meadows, the lake, mountains behind. Confirmed by you on 2026-12-02. Swappable later: the pipeline takes any loop (section 3).
- **Two halves:**
  - An **offline pipeline** (Node scripts, run once per circuit) turns swisstopo and OpenStreetMap data into a small **circuit pack** of static files (target ≤ 25 MB).
  - A **renderer** (Three.js) draws the pack. Riders never call map services during a ride.
- **The look:** real terrain and real places, but a painted, game-like ground near the road rather than a draped aerial photo. Close up, aerial photos look blurry, with baked-in shadows and parked cars. They are used for colour in the middle distance and far away.
- **Demo viewer** (`viewer.html`): flies a rider (and optional bot riders) around the circuit on its own. You can scrub along the route, switch cameras and layers, and see frame rate and memory. It comes first and doubles as the test bench.
- **Ride integration last:** the host picks the circuit, its real elevation profile drives the physics, and the 3D view replaces the plain profile in the ride screen. The plain view stays as a fallback.
- **CYCLOWATT branding:** start/finish arch, roadside boards, flags at the climb, distance boards, all made from the logos in [`brand/`](../brand).
- **Size:** about 12–16 working sessions in 8 milestones (section 10). Each milestone ends with something you can open in the viewer.

## 1. What golden-hour-ride does, and what we take from it

Read on 2026-12-02 at commit `4ca39d8`.

The project is one `index.html` (~5,000 lines) using Three.js 0.160 from a CDN, with no build step. Course data is prepared offline by Python scripts in `tools/`. The code is MIT-licensed; its course data stays under its sources' licences.

| Area | How golden-hour-ride does it | What we take | What we do differently |
| --- | --- | --- | --- |
| **Route** | Waypoints → OSM routing service (OSRM, car profile) → full road geometry; removes the out-and-back spurs routers add at waypoints; resamples every 5 m | The same: waypoints, router, spur cleaning, 5 m resampling | Swiss coordinates (LV95) instead of British ones; also exported as our 1D route for the physics |
| **Road height** | From 1–2 m lidar: at each sample, looks across the road and takes the **flattest** point (the road surface, not the ditch or wall), then a median and two moving averages | The flattest-across-road trick and the smoothing | swissALTI3D at 0.5 m |
| **Terrain** | One 10 m height grid, stored as 16-bit values in base64 inside a JS file (~1 MB); one mesh. Near the road, the terrain is blended down to the road over 6–34 m, so the road never floats or digs in | The road-to-terrain blend and 16-bit quantised heights | Three rings (near 2 m, mid 10 m, far 50 m, out to the mountains on the horizon); binary files instead of base64 |
| **Ground look** | No aerial photo. Vertex colours from noise and slope (grass/rock), "cavity" darkening in hollows, ridge shadows **baked** by stepping toward the sun, plus tiled CC0 textures (Poly Haven) for asphalt and grass | Vertex-colour relief, cavity shading, baked far shadows, CC0 textures | Land-cover classes from OSM decide which texture goes where; far away, colour comes from SWISSIMAGE |
| **Road surface** | A `strip()` helper builds ribbons along the route (road ±3.5 m, verges, shoulders), with canvas-drawn and photo textures | The `strip()` ribbon approach | Width from the OSM road class; Swiss markings |
| **Buildings** | OSM footprints reduced to the best-fitting box, height from `height` / `building:levels` tags or the building type; skipped if > 700 m from the road or overlapping it | The distance filter and the type-based fallback heights | Real footprint polygons (extruded), heights measured from swissSURFACE3D minus swissALTI3D, Swiss roof shapes |
| **Vegetation** | Woodland as a bitmask on the terrain grid; OSM single trees; hedges and walls as short segments; grass tufts as instanced chunks drawn only near the camera | Bitmask idea, instancing, "only near chunks" grass | Real tree positions and heights near the road, from the canopy height (surface model minus terrain) |
| **Sky and light** | Three.js `Sky` + PMREM environment light; exponential fog whose colour is **sampled from the sky at the horizon**, so the haze melts into the sky; one sun with a 4096 shadow map that covers ±110 m around the rider; ACES tone mapping; bloom, god rays and a lens pass | Sky + environment, horizon-matched fog, shadows only around the rider, ACES | Fewer post effects, with quality presets (section 7.6) |
| **Camera** | First person at eye height, looking 9 m ahead along the road, leaning into bends, swaying with pedalling; handlebars and a head unit in view | Look-ahead, lean and sway | **Chase camera by default** (a group ride needs to see the group); first person as an option |
| **Other riders** | Ghost and pacer riders built from simple shapes (tubes, tori) | Building a rider from primitives first | Up to 20 riders from the network, instanced, with pedalling driven by cadence |
| **Demo mode** | `?scenery` drifts along on its own with nothing on screen; arrow keys skip ±250 m | The idea | A full viewer with scrubbing, cameras, layers and statistics (section 8) |
| **Robustness** | Handles WebGL context loss by reloading | The same handling | Falls back to the plain ride view instead of reloading mid-ride |

Their code is a single file with many themes (seasons, Christmas, coast). We take techniques, not code structure: our renderer is split into small modules (section 7). Where code is adapted, the file says so: "adapted from golden-hour-ride (MIT, © Jamie Marsland)".

## 2. Scope

**In:**
- one circuit with its data pipeline
- the 3D renderer
- the demo viewer
- the CYCLOWATT branding along the road
- the integration into the ride: route choice, real profile for the physics, 3D ride screen and fallback

**Later, not in this plan:**
- more circuits
- GPX upload by hosts
- swissBUILDINGS3D roof models
- weather and seasons
- sound
- video mode
- lane steering for drafting (plan §5.3)

## 3. The circuit

**What makes a good first circuit:**
- a closed loop of 10–20 km, so it can be ridden as laps
- some climbing
- a mix of village, forest, open land and water, to test every kind of scenery
- mountains on the horizon
- a small enough area to keep the data light

**Chosen: Ägerisee loop** (confirmed 2026-12-02), the road around Lake Ägeri: Unterägeri → Oberägeri → Morgarten → back along the other shore.

**Found in M1 (2026-12-02): there is no road along the southwest shore.** Cars can only go out and back. The bike router's loop leaves the lake after Morgarten and climbs a farm track over the hill to 1045 m, with pitches over 40 %. That's not rideable, so the circuit needs a decision. Measured with the M1 tools (OSM routing + swisstopo heights):

| Option | Length | Climbing | Height range | Steepest 200 m |
| --- | --- | --- | --- | --- |
| A: lake road there and back (Unterägeri → Oberägeri → Morgarten → back) | 13.5 km | 39 m | 725–735 m | 2.5 % |
| B: Raten loop (Oberägeri → Raten pass → Biberbrugg → Rothenthurm → Sattel → Morgarten → lake road) | 34.6 km | 622 m | 725–1106 m | 10.8 % |
| Current preview (over the hill on the southwest side) | 15.9 km | 356 m | 725–1045 m | > 40 % |

- **A** keeps the lake beside you all the time. It needs "there and back" support: a U-turn at each end, and the road drawn once.
- **B** is a real cycling loop with a pass climb. It covers about four times the area, so it needs terrain level of detail sooner (M7). A waypoint near Raten still makes a short out-and-back and has to be moved.

**Decided 2026-12-02: B, the Raten loop**, as the first circuit. It's built as 28.7 km, 540 m of climbing, 725–1076 m, steepest +12.9 % / −11.0 % over 20 m.
- After the waypoint near Raten was moved, it has no out-and-back.
- It runs from Oberägeri along the lake road to Morgarten (lake on your right), up to Sattel and Rothenthurm, across the Altmatt to Biberbrugg, over the Raten pass and down through Alosen.
- The Ägerisee version over the hill stays as a **second circuit**: you liked it. Both are in the viewer.
- **Third circuit (2026-12-03): the Zürichberg loop** through the city (9.3 km, 216 m, 407–610 m): Utoquai, Seefeld, Hottingen, the forest on Tobelhofstrasse to the Zoo, Fluntern, ETH and the University, Central, Limmatquai. See results §14.
- It fits all of the above, on public roads that are popular with cyclists.
- The data area is about 7 × 4 km, plus the horizon.
- The exact length and climbing come out of the first pipeline run.

**Alternatives, if you prefer another loop:**
- Hallwilersee (flat, about 20 km)
- Sihlsee (about 25 km)
- a pass loop: much more data and climbing, better as the second circuit
- your own regular training loop: send a GPX or the waypoints

**Swapping the circuit later:** a circuit is defined by a short config file:
- name
- waypoints
- riding direction
- start/finish point
- lake levels, if any
- which climb gets the flags

Everything else is derived.

## 4. Data and licences

All checked against swisstopo's download service (STAC API, `data.geo.admin.ch/api/stac/v0.9`) on 2026-12-02. Tiles are 1 × 1 km, in Swiss coordinates (LV95, EPSG:2056).

| Data | Source | Resolution / format | Used for |
| --- | --- | --- | --- |
| Terrain height | **swissALTI3D** (`ch.swisstopo.swissalti3d`) | 0.5 m and 2 m, cloud-optimised GeoTIFF; the 0.5 m files also hold 1, 2 and 4 m levels | Road heights (the 1 m level, read only along the road) |
| Terrain height, regional | **swissALTIRegio** (`ch.swisstopo.swissaltiregio`), found in M1 | 10 m, one cloud-optimised GeoTIFF for Switzerland and its surroundings, with 40, 80, 160 m … levels | Mid terrain (10 m) and the far ring (the 40 m level). Much lighter than swissALTI3D overviews |
| Vegetation height | NFI vegetation height model (BAFU, `ch.bafu.landesforstinventar-vegetationshoehenmodell_lidar`), found in M1 | Cloud-optimised GeoTIFF | Candidate for tree positions and heights in M3, instead of computing surface minus terrain ourselves |
| Aerial photo | **SWISSIMAGE 10 cm** (`ch.swisstopo.swissimage-dop10`) | 0.1 m and 2 m, cloud-optimised GeoTIFF | Ground colour in the middle distance and far away (2 m and overviews); not used close to the road |
| Surface height (incl. trees, buildings) | **swissSURFACE3D Raster** (`ch.swisstopo.swisssurface3d-raster`) | 0.5 m, cloud-optimised GeoTIFF | Minus the terrain = height above ground: building heights, and tree positions and heights near the road |
| 3D buildings with roofs | swissBUILDINGS3D 3.0 beta | Per 1:25,000 map sheet, DWG / FileGDB only | Later. Needs GDAL and heavy conversion; v1 extrudes OSM footprints |
| Topographic vectors | swissTLM3D | One file for all of Switzerland | Not in v1 (too big for one circuit); OSM covers it |
| Roads, buildings, land use, forest, water, single trees, hedges, fences | **OpenStreetMap** via the Overpass API (one query for the circuit's area, cached) | Vector | Route, road class and width, footprints, land cover, lake outline |
| Route geometry | OSRM routing service on OSM data (as golden-hour-ride), BRouter as a fallback | Vector | Following the real roads through the waypoints |
| Textures | Poly Haven (CC0) | 1–2k JPG | Asphalt, grass, forest floor, gravel, plaster, roof tiles, bark |

**Reading only what we need:**
- These GeoTIFFs are cloud-optimised: a program can fetch just one window, or a coarser built-in overview, with HTTP range requests.
- The pipeline uses the `geotiff` npm package (MIT) for this. So the far horizon at 50 m resolution costs a few kilobytes per tile, not the full 0.5 m file.
- This is confirmed in milestone M1, the first step.

**Licences and credits:**
- **swisstopo:** free geodata, also for commercial use; naming the source is the only condition, as "© swisstopo" or "Source: Federal Office of Topography swisstopo" (checked in M1 against swisstopo's [conditions](https://www.swisstopo.admin.ch/en/conditions-geodata) and [attribution FAQ](https://www.swisstopo.admin.ch/en/source-reference-ogd-swisstopo)).
- **OpenStreetMap:** "© OpenStreetMap contributors", under the ODbL.
  - The OSM-derived part of the circuit pack is a derived database. Since the repository is public, that part is marked as ODbL in the pack's README, as golden-hour-ride does.
  - The Overpass usage policy is respected: one query per circuit build, cached.
- **Poly Haven:** CC0, no obligation, credited anyway.
- **Where the credits show:** at the bottom of the viewer and the ride screen.

## 5. Architecture

```
offline, once per circuit (Node, tools/circuit/)                   in the browser
┌────────────────────────────────────────────────────┐            ┌───────────────────────────────────────────┐
│ circuit config (waypoints, start, direction)       │            │ world/ renderer (Three.js)                │
│   → route (OSRM) → LV95 → 5 m samples              │  circuit   │   terrain rings, road, buildings, trees,  │
│   → road heights   (swissALTI3D 0.5 m)             │  pack      │   water, boards, sky, riders, cameras     │
│   → terrain rings  (swissALTI3D 2 m + overviews)   │ ─────────► │                                           │
│   → ground colour  (SWISSIMAGE 2 m + overviews)    │  static    │ used by:                                  │
│   → land cover     (OSM → mask on the grid)        │  files     │   viewer.html  (demo, no bike, no network)│
│   → buildings      (OSM footprints + DSM heights)  │  ≤ 25 MB   │   ride screen  (pose from ride.js)        │
│   → trees          (canopy height maxima + OSM)    │            │                                           │
│   → boards         (branding placement)            │            │ routes.js: the circuit's 1D profile       │
└────────────────────────────────────────────────────┘            │   drives the physics (real gradients)     │
       downloads cached in tools/.cache (not in git)              └───────────────────────────────────────────┘
```

- The renderer reads only the pack. The pack is versioned, so a change to the pipeline gives a new version and browsers don't reuse a stale copy (golden-hour-ride's `?v=` trick).
- Positions: local metres around the circuit's centre (x east, z south, y up), as golden-hour-ride does.
  - LV95 is already a metric grid, so local coordinates are plain subtraction.
  - The only conversion needed is WGS84 → LV95 for the OSM data, with `proj4` (MIT) and the official EPSG:2056 definition.

## 6. The pipeline (`tools/circuit/`)

Command: `npm run circuit -- aegerisee`. Each stage writes its output and its own statistics, and is skipped if its inputs haven't changed.

### 6.1 Route

1. Waypoints from the circuit config → OSRM route (bicycle profile if available, otherwise car) → full geometry.
2. Remove the out-and-back spurs at waypoints (golden-hour-ride's method: a point that comes back within 8 m of itself after more than 20 m).
3. WGS84 → LV95 → local metres. Resample every 5 m for the physics and every 1.5 m for the road mesh.
4. Close the loop. The gap between start and end must be under 10 m, otherwise the build fails with a clear message.
5. Road class and width per sample, from the nearest OSM way:
   - main road ~6.5 m, minor ~5 m, lane ~3.5 m
   - an explicit `width` tag wins
   - also records whether there is a bike lane

**Checks:**
- the length matches the router's
- no sample further than 3 m from an OSM road
- the loop is closed

### 6.2 Road heights and profile

1. At each 5 m sample, read swissALTI3D 0.5 m across the road (−7 … +7 m) and take the flattest point (golden-hour-ride's method).
2. Median of 5, then two passes of a 35 m moving average. Grade clamped to ±25 % (plan §5.1).
3. Write the 1D route (distance, elevation, grade, heading) in the same structure `routes.js` uses today, so the physics rides the real profile.

**Checks:**
- total climbing and steepest grade are printed
- a plot of the profile is written as an image, to compare with the swisstopo map's profile tool

### 6.3 Terrain rings

| Ring | Area | Grid | Source |
| --- | --- | --- | --- |
| Near | Corridor ±250 m around the road | 2 m | swissALTI3D 2 m. **Deferred** (see below) |
| Mid | The circuit's box + 1.5 km | 10 m | swissALTIRegio |
| Far | 12 km radius (mountains on the horizon) | 40 m | swissALTIRegio's 40 m level |

**As built in M1:**
- A separate 2 m near ring isn't needed yet. The road profile comes from swissALTI3D at 1 m, and the terrain near the road is the 10 m grid blended into the road surface over 4–24 m. golden-hour-ride does the same on its lidar course, and from the road it looks right.
- The near ring can come back with M7's level of detail if close-up hillsides look too smooth.
- The lake is found in the terrain model itself: lake surfaces are flat at one height, the most common value in the mid grid (724.1 m for Lake Ägeri). A flood fill from the loop's centre marks the lake cells.
- The far ring has a hole under the mid grid, and is lowered 4 m where they overlap.

- Heights as 16-bit integers with a scale and offset, in binary files.
- Each ring is cut into chunks (e.g. 256 m near, 1 km mid, one far mesh). Edge skirts hide the cracks where rings of different resolution meet.
- **Road blend:** within ~25 m of the road, the terrain is pulled toward the road surface (−0.3 m) and eased back to the real ground (golden-hour-ride's 6–34 m blend, tightened for real hillsides). The road never floats and never digs in.
- **Lake:** inside the OSM lake outline, the terrain is lowered 1 m below the lake level, so the water plane (6.7) covers it cleanly. The level is the median of swissALTI3D inside the outline (Ägerisee ≈ 724 m).
- **Baked light:** relief shading (cavities darker, crests lighter), and the far shadows of ridges from stepping toward the sun, are computed in the pipeline and stored per vertex. That's cheaper than golden-hour-ride's computation at page load. They are baked for the default time of day.

### 6.4 Ground colour and land cover

- **Land-cover mask** on the near and mid grids, from OSM. Classes:
  - meadow/grass
  - farmland
  - forest
  - built-up
  - gravel/track
  - water
  - rock
- Stored as one 8-bit class per cell, plus a "forest edge" softening.
- **Colour map:** SWISSIMAGE at 2 m over the mid ring (one 4096² image, WebP) and from overviews over the far ring (about 1024²).
- **In the shader:**
  - **Near the camera:** tiled CC0 textures chosen by land cover, tinted toward the aerial photo's average colour of that spot, so a field is the right green or yellow without showing photo blur.
  - **Further away:** blends to the aerial colour.
  - **Far ring:** aerial colour only, plus fog.

**As built in M2 (2026-12-02):**
- **Colour:** SWISSIMAGE at 2.55 m/px around the loop (4096 px) and 13.7 m/px to the horizon (2048 px), both as JPEG in the pack.
  - **One flight year per circuit** (`imageYear`, 2019 here). Each tile has several flights, and the newest (2025) was a spring flight: yellow-grey meadows. 2019 is 81–85 % green along the loop.
  - The photos are stored in YCbCr; the pipeline must use geotiff's `readRGB`, not the raw values.
- **Land cover:** from OSM, painted onto the 10 m grid. On the Raten loop: forest 46.6 km², meadow 46.0, lake 7.0, wetland 4.4 (Rothenthurm moor), built-up 3.0.
  - It drives close-up detail (field rows, forest clumps) and keeps the CYCLOWATT boards out of villages.
- **Shader (`world/ground.js`, a Lambert material):**
  - photo colour, with a little more saturation only where the photo is green, and a neutral white balance elsewhere
  - fine detail noise within ~400 m
  - a blurred photo colour on steep faces, where the vertical photo would stretch into streaks
  - a grass verge within ~5–13 m of the road, so the photo's own road doesn't show twice
  - no sky reflection on the ground: it made grazing slopes look lilac
- **Deferred:** baked ridge shadows (the photo already carries the real light and shade), and textures for individual land-cover classes. Close up, a photo at 2.5 m/px stays soft; M3's 3D objects (trees, houses, rails) add the near detail.
- **Seen from the road:** railway ballast, parking areas and similar show as grey patches beside the road until M3 places the real objects there.

### 6.5 Buildings

- **Source:** OSM footprints within 400 m of the road. Golden-hour-ride's filter: skip anything overlapping the road, skip very large or tiny shapes.
- **Height:** median of swissSURFACE3D − swissALTI3D inside the footprint, so it's real even where OSM has no height tag. Falls back to the OSM tag, then the building type.
- **Roof:** a gable roof for small and medium houses, typical for the region (ridge along the long side, 35–45°), flat for large buildings. Church towers from OSM `building=church` and `tower`.
- **Materials:** a small palette of plaster colours, red-brown or grey roof tiles, and windows from one texture atlas. One merged mesh per chunk, so a village is a handful of draw calls.

### 6.6 Trees and forest

- **Near the road (±150 m):** real trees.
  - Canopy height = swissSURFACE3D − swissALTI3D, outside building footprints.
  - Local maxima above 3 m in a ~4 m window = tree tops, with their real height.
  - Golden-hour-ride had no surface model; this is a Swiss advantage.
- **Further away:** forest areas from the land-cover mask, filled by scattering at a realistic density. Height from the canopy model where read, otherwise 20–30 m.
- **Species:** OSM `leaf_type` on forests where present. Otherwise mostly spruce/fir with some beech, typical for the region. Two to three low-poly models per type, instanced, with random size and rotation.
- **Level of detail:** full meshes near the camera, simple crossed billboards in the middle distance. Far away, forest is only the ground colour plus the canopy relief.
- **Grass tufts and hedges** along the verge: golden-hour-ride's "only the near chunks" approach.

### 6.6b Everything next to the road (asked for on 2026-12-02)

So the road looks like a real Swiss road and not a ribbon through a lawn. Placed from OSM where it is mapped, and otherwise generated along the road with simple rules:

| Item | Source | How |
| --- | --- | --- |
| Fences, hedges, walls, garden walls, guard rails | OSM `barrier=*` (fence, hedge, wall, retaining_wall, guard_rail) | Instanced segments along the mapped lines; guard rails also generated on the valley side of steep drops |
| Street lamps | OSM `highway=street_lamp`; in villages every ~35 m if unmapped | Instanced poles with a lamp head |
| Bus stops | OSM `highway=bus_stop` / `public_transport=platform` | Yellow sign pole; a shelter where `shelter=yes` |
| Signs | OSM `traffic_sign`, place names (`place=*`) | Village entry/exit signs (white on blue for villages), speed limits, yellow bike-route signs |
| Crossings | OSM `highway=crossing` | Yellow zebra stripes painted on the road texture |
| Driveways and side roads | OSM ways joining the route | Short road stubs so junctions look like junctions |
| Railway (found in M2: the line beside the road near Rothenthurm and Biberbrugg) | OSM `railway=rail` | Ballast strip, sleepers and two rails; overhead-line masts every ~50 m |
| Benches, fountains, waste bins | OSM `amenity=bench`, `drinking_water`, `waste_basket` | Small instanced models (Swiss village fountains are a nice touch) |
| Mailboxes, field barns, stacked wood, hay bales | Generated near farm buildings and fields | Scattered sparsely, only within ~150 m of the road |
| Kerbs and pavements in villages | Road class + built-up land cover | Kerb strip and a pavement ribbon instead of the gravel shoulder |
| Delineator posts | Already in M0 | Only outside villages |

All of it is instanced, hidden beyond ~250 m, and placed only within ~150 m of the road, so it costs few draw calls.

### 6.7 Water

- The lake as a flat plane at its level, cut to the OSM outline.
- A simple water shader: sky reflection, Fresnel, small waves, darker toward the middle. A planar reflection only on the "high" preset.
- Streams later.

### 6.8 CYCLOWATT branding (plan section 13.2)

A placement step writes `boards.json`. Each entry has:
- distance along the route
- side
- offset from the road edge
- kind
- text

**What goes where:**
- **Start/finish arch:** an inflatable arch over the road at the start line, with the white-on-transparent wordmark on a brand-colour band. Banner fences on the last 200 m and the first 50 m.
- **Roadside boards** every 300–500 m, alternating sides, 2–4 m off the road edge. Black boards use the white-on-black wordmark. None in bends: heading change over ±30 m < 25°. None in villages: inside built-up land cover, only at the edge.
- **The climb:** flags at the foot and the top, and a banner like "CYCLOWATT · 1.2 km at 6 %" (computed from the profile).
- **Distance boards:** "5 km to go", "1 km to go", and "Lap 2/3" on lap circuits.

**How it's drawn:**
- One texture atlas, built from `brand/` plus text rendered once onto a canvas.
- All boards are instanced; they're hidden beyond ~400 m.
- Text from a host (the rideout name on the arch) is drawn as text on the banner, never loaded from elsewhere.

### 6.9 The circuit pack

`spikes/web/public/circuits/aegerisee/` (or `app/public/...` once the real app exists):

| File | Contents | Budget |
| --- | --- | --- |
| `circuit.json` | Name, version, origin, credits, the 5 m route (distance, elevation, grade, heading, width, road class), start/finish, lake level | 0.5 MB |
| `terrain-near.bin`, `terrain-mid.bin`, `terrain-far.bin` | 16-bit heights + baked light, per chunk | 8 MB |
| `landcover.bin` | 8-bit classes on the near and mid grids | 1 MB |
| `ground-mid.webp`, `ground-far.webp` | Aerial colour | 5 MB |
| `buildings.bin` | Footprints, heights and roof types | 1 MB |
| `trees.bin` | Positions, heights and species | 1 MB |
| `boards.json` | Branding placement | small |
| `README.md` | Sources, licences, ODbL note, build date | small |

**Total about 15–20 MB, at most 25 MB.**
- GitHub Pages serves the text-based files compressed.
- The viewer shows progress, and builds the first view after the near ring plus the route (~5 MB). The rest streams in.

## 7. The renderer (`world/`)

Plain **Three.js** (MIT) from npm, bundled by Vite. No CDN, no React.
- The prototype is plain JavaScript, and golden-hour-ride shows plain Three.js is enough for this.
- This changes the plan's §5.9 recommendation (React + react-three-fiber) for the world view.
- See the decision log in the implementation plan.

### 7.1 Modules

| Module | Job |
| --- | --- |
| `world.js` | Creates renderer, scene, sky, sun, fog, environment light; loads a pack; owns the frame loop (`requestAnimationFrame`); quality presets; context-loss handling |
| `pose.js` | Distance along the route + lane offset → position, heading and pitch. Wraps around for laps. Interpolates between the 1.5 m samples (golden-hour-ride's `at()`) |
| `terrain.js` | Builds the ring chunks; one shader with land-cover splatting, aerial tint and baked light; hides chunks outside the view |
| `road.js` | Ribbons via a `strip()` helper: asphalt, verge, kerb or gravel shoulder; markings: white edge lines on main roads, dashed centre line, yellow bike-lane lines where OSM has them |
| `buildings.js`, `trees.js`, `water.js`, `boards.js` | As in 6.5–6.8 |
| `riders.js` | Rider models (section 7.3) |
| `cameras.js` | Chase, first person, side, drone (orbit), cinematic (section 7.4) |
| `overlay.js` | Credits, and in the viewer the statistics panel |

### 7.2 Smooth motion

- The physics runs at 20 Hz on the Worker clock (unchanged); the screen draws at 60 Hz or more.
- Drawing the rider at the last physics position would stutter, so the renderer shows `d + v × (time since that tick)`, capped at one tick. Other riders already use the same extrapolation (`extrapolate()` in `app.js`).
- Positions are then smoothed, so a correction from the network glides instead of jumping.

### 7.3 Riders

- **First version:** built from primitives, as in golden-hour-ride: frame, wheels, rider bent over the bars, helmet. About 1–2k triangles.
- **Instanced:** up to 20 riders cost a few draw calls.
- **Animation:**
  - wheels turn with speed
  - pedals and legs turn with each rider's cadence (sent in the state message already)
  - a slight sway when out of the saddle at high power
  - riders lean in bends
- **Jersey:** all riders wear the CYCLOWATT jersey (black, wordmark across the back and small on the chest, `jerseyTexture` in `world/branding.js`, asked for on 2026-12-02); later each rider gets their own accent colour, so they can still be told apart. The same colour appears in the rider table and on the profile dots, so you can match people across the screen.
- **Names:** a small label above each rider, hidden beyond 60 m.
- **Lanes:** the physics is 1D, so riders get a fixed lateral slot from their join order, spread over the right half of the road. Lane steering for drafting comes later (plan §5.3).
- **Later:** a glTF model with a proper pedalling animation.

### 7.4 Cameras

- **Chase (default):** 6 m behind and 2.2 m above your rider, looking 15 m ahead along the route. Shows the group around you.
- **First person:** eye height, looking 9 m ahead, leaning into bends, swaying with pedalling (golden-hour-ride's camera). Handlebars optional.
- **Side:** beside the group, for watching a sprint.
- **Drone:** free orbit with the mouse. Viewer only.
- **Cinematic:** changes between the above every 20–40 s. Viewer only.
- **In the ride:** a key or button cycles the cameras, and the choice is remembered.

### 7.5 Sky and light

- Three.js `Sky` with three time-of-day presets: morning, midday, golden hour. Golden hour is the default, after golden-hour-ride.
- Environment light from the sky (PMREM). Exponential fog whose colour is sampled from the sky at the horizon.
- One sun with a 2048 shadow map covering about ±100 m around the camera. Far shadows are baked (6.3).
- ACES tone mapping. Bloom only on "high".

### 7.6 Performance budget and quality presets

| | Low | Medium (default) | High |
| --- | --- | --- | --- |
| Target | Older laptops, Android phones | Laptop with integrated graphics, 1080p | Gaming PC |
| Pixel ratio | 0.75 | 1 | up to 2 |
| Shadows | none | 2048, ±100 m | 4096, ±150 m |
| Trees as meshes | ±60 m | ±150 m | ±300 m |
| Grass tufts | off | ±40 m | ±80 m |
| Water reflection | sky only | sky only | planar |
| Bloom | off | off | on |

- **Budget for medium:** 60 fps, at least 30. Fewer than 300 draw calls, fewer than 1.5 M triangles in view, under 300 MB of GPU memory.
- **Choosing the preset:** the preset starts from the device and drops a level by itself if the frame time stays above 25 ms for 5 s.
- **Fallback:** without WebGL2, or still too slow on "low", the plain ride view takes over.

## 8. The demo viewer (`viewer.html`)

**Purpose:** see the graphics without a bike, a trainer or other riders.
- It is the first thing built. Every later milestone is reviewed in it.
- It's on GitHub Pages next to the app: `…/viewer.html`.

**What it does:**
- **Autoplay:** your rider rides the circuit on its own, at a chosen speed (default 30 km/h).
  - Play/pause, and fast-forward: 1×, 2×, 5×, 20×.
  - Speed follows the gradient (the plan's physics at a fixed 200 W), so climbs look like climbs.
- **Scrub:** a slider along the route, with its elevation profile drawn behind it, plus jump buttons: start, climb foot, climb top, village, lake, finish.
- **Bot riders:** 0–20 simulated riders with varied power, so you see a group stretch out on the climb and bunch up on the flat. They use the same physics and drafting as the ride.
- **Cameras:** all five (7.4). The drone camera lets you fly around freely.
- **Layers:** on/off for buildings, trees, water, branding, grass, fog and shadows. Ground: painted / aerial photo / grey (to judge each part on its own).
- **Look:** time of day (morning, midday, golden hour) and quality preset.
- **Statistics panel:**
  - fps and frame time
  - draw calls, triangles, GPU memory
  - pack size loaded
  - current distance, elevation, grade
- **Shareable views:** the address holds the state, e.g. `viewer.html?circuit=aegerisee&d=3200&cam=chase&speed=2&bots=8&tod=golden&q=medium`.
- **Screenshot** button.

**As a test bench:**
- A script opens the viewer at 6–8 fixed points (by URL), waits for loading, and saves screenshots and the statistics.
- It uses headless Chrome over CDP, like the hidden-host runner in `spikes/hidden-host/`.
- This gives a before/after for every change and catches performance regressions.

## 9. Integration into the ride

- **Route:** the circuit appears in the host's route list as "Ägerisee loop (3D)".
  - Its 1D profile from the pack replaces the formula routes for the physics, so gradients and the trainer's resistance follow the real road.
  - The host chooses the number of laps (1–5). The plan's loop detection, §5.1.
- **Loading:**
  - Riders start downloading the pack as soon as the host picks the circuit in the lobby. The lobby shows "3D world: loading 60 %" per rider, and the host sees it in "Who's here".
  - Starting doesn't wait for it: a rider without the world yet rides in the plain view and switches over when it's ready.
- **Ride screen:**
  - The 3D view fills the top of the screen.
  - The key numbers lie over it: power, speed, distance, time, grade, position, draft.
  - The rider table and the power card move into a side panel (a bottom sheet on phones).
  - The plain profile stays as a small strip under the 3D view.
- **Frame loop:** the renderer draws on `requestAnimationFrame`. In a hidden window it simply stops drawing, while physics and networking go on, on the Worker clock, as now.
- **Fallback:** the plain ride view (today's) is used when WebGL2 is missing, when the device is too slow, after a graphics reset by the browser, or when a rider switches it off.

## 10. Milestones

Each milestone ends with something to look at in the viewer, and a short note in `docs/02` with screenshots and numbers.

| # | Milestone | Content | Done when | Size |
| --- | --- | --- | --- | --- |
| M0 ✓ | Viewer skeleton (done 2026-12-02, see results §6) | Three.js in the build; `viewer.html` with sky, fog, a flat ground and a road ribbon along today's "Rolling hills" formula route; one rider from primitives; chase camera; autoplay and scrub; statistics panel | The viewer runs on Pages at 60 fps on this PC | 1 session |
| M1 ✓ | Circuit data (done 2026-12-02 except the circuit choice, see §3 and results §7) | Pipeline stages 6.1–6.3: route, road heights, terrain rings (grey) for the Ägerisee loop; confirm range reads, sizes, licence wording | The real loop rides in the viewer on grey terrain; the profile matches swisstopo (climbing within 5 %); the loop closes; pack under budget | 2–3 sessions |
| M2 ✓ (first version, for your review) | Ground and light (done 2026-12-02, results §9) | Land cover, ground shader (textures + aerial tint), baked light, sky presets, shadows around the rider | Screenshots at the fixed points look right to you: fields, forest edges and lake shore where they belong | 2 sessions |
| M3 ✓ (first version, for your review) | Buildings, trees, water, roadside (done 2026-12-02, results §10) | 6.5–6.7 and 6.6b (everything next to the road) with level of detail | The villages and forest are recognisable from the road; medium preset still at 60 fps | 2–3 sessions |
| M4 ✓ (2026-12-03, results §12) | Riders and cameras | Animated riders (cadence, speed, lean), jersey colours, names, lanes, bots; all camera modes | A group of 10 bots looks like a group; all cameras work | 1–2 sessions |
| M5 (first prototype ✓) | CYCLOWATT branding (prototype 2026-12-02: arches, boards, distance boards; see results §8) | Board placement, atlas from `brand/`, start/finish arch, climb flags, distance boards | Boards on the whole loop, none in bends; frame rate unchanged with branding on or off | 1 session |
| M6 ✓ (first version, 2026-12-03, results §11) | Into the ride | Route in the host's list with laps, pack loading in the lobby, 3D ride screen with overlay, fallback | A rideout with 3 tabs on the 3D circuit, start to results; a rider without WebGL rides in the plain view | 2 sessions |
| M7 | Quality and polish | Presets with the automatic step-down, the screenshot test bench, mobile check, credits | Test bench runs; an Android phone rides on "low" at 30 fps or falls back cleanly | 1–2 sessions |

**Total:** about 12–16 sessions.

**Suggested order:**
- M0 → M1 → M2 first: from then on, it already looks like the real place.
- M5 can come any time after M1, if you want the branding early.

## 11. Risks

| Risk | What we do |
| --- | --- |
| Aerial photo looks blurry and wrong at eye level | Painted ground near the road, photo colour only further away (6.4); the viewer's ground toggle lets you compare |
| Data volume (0.5 m terrain, surface model) | Range reads of only the corridor and overviews; budget per file; the pipeline stops if the pack exceeds 25 MB |
| Road and terrain disagree (bridges, cuttings, walls) | Flattest-across-road heights and the road blend; OSM `bridge`/`tunnel` tags: bridges get a deck mesh and the terrain isn't pulled up |
| OSM gaps (missing buildings or tags) | Heights from the surface model; footprints missing in OSM stay missing in v1 (swissBUILDINGS3D later) |
| Weak GPUs, phones | Presets with automatic step-down; plain-view fallback; everything instanced and chunked |
| Motion sickness with first person on a big screen | Chase camera is the default; smoothing and limited lean |
| Licence obligations | Credits on screen; ODbL note on the OSM-derived pack; adapted golden-hour-ride code credited in the files |
| The far horizon needs swissALTI3D over ~700 km² | Overviews only: checked first in M1. Fallback: a coarser national height model |

## 12. Open questions for you

1. ~~**Circuit:** the Ägerisee loop, or another loop?~~ Decided 2026-12-02: the Ägerisee loop.
2. **Name:** the logo says **CYCLOWATT**; the app and repository say **CycloWattt**. Which spelling should the app use?
3. **Look:** golden hour by default, or midday?
4. **Logo files:** an SVG version and the brand colours, if you have them (see [`brand/README.md`](../brand/README.md)).
