# Ägerisee loop: circuit pack

Built 2026-12-02 by `tools/circuit/build.mjs` from `tools/circuit/aegerisee.json`.

- `circuit.json`: the route (samples every 5.00 m, local metres around LV95 E 2688910 / N 1219430, x east, z south, y = height above sea level), grid descriptions, lake level
- `mid.bin`, `far.bin`: terrain heights as 16-bit values between each grid's min and max (10 m and 40 m)
- `lake.bin`: one bit per mid-grid cell that is lake surface

Sources and licences:

- Heights: swissALTI3D and swissALTIRegio, © swisstopo (free geodata, source must be named).
- Route: © OpenStreetMap contributors. The route geometry is derived from OpenStreetMap and is available under the Open Database Licence (ODbL) 1.0.
