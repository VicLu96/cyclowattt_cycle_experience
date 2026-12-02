# Ägerisee loop: circuit pack

Built 2026-12-02 by `tools/circuit/build.mjs` from `tools/circuit/aegerisee.json`.

- `circuit.json`: the route (samples every 5.00 m, local metres around LV95 E 2688910 / N 1219430, x east, z south, y = height above sea level), grid descriptions, lake level
- `mid.bin`, `far.bin`: terrain heights as 16-bit values between each grid's min and max (10 m and 40 m)
- `lake.bin`: one bit per mid-grid cell that is lake surface
- `landcover.bin`: one land-use class per mid-grid cell (meadow, forest, farmland, built, water, wetland, rock, orchard, park)
- `ground-mid.jpg`, `ground-far.jpg`: aerial colour (SWISSIMAGE), north up
- `features.json`: buildings, single trees, barriers, railways, lamps, bus stops, crossings and places near the road (OSM)
- `trees.bin`: tree tops within 150 m of the road from the NFI vegetation height model (BAFU)

Sources and licences:

- Heights and aerial photos: swissALTI3D, swissALTIRegio, SWISSIMAGE, © swisstopo (free geodata, source must be named).
- Tree heights: NFI vegetation height model, © BAFU / WSL (Swiss National Forest Inventory), free geodata.
- Route and land use: © OpenStreetMap contributors. The route geometry and the land-cover grid are derived from OpenStreetMap and are available under the Open Database Licence (ODbL) 1.0.
