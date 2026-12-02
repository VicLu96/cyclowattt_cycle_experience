# CycloWattt Cycle Experience

A self-hosted group ride for indoor cycling, in the spirit of Zwift. One rider hosts a ride in their own browser tab; friends join with a code and ride together on their smart trainers. There is no server: the host's tab is the ride server, and public Nostr relays only introduce the browsers to each other.

**Open the app:** https://viclu96.github.io/cyclowattt_cycle_experience/. Use Chrome or Edge; nothing to install.

**3D viewer (preview):** https://viclu96.github.io/cyclowattt_cycle_experience/viewer.html shows the ride graphics without a bike: the Raten loop (28.7 km, from Lake Ägeri over the Raten pass) on real swisstopo terrain coloured with SWISSIMAGE aerial photos, a rider in the CYCLOWATT jersey, CYCLOWATT arches and boards; the Ägerisee loop as a second circuit.

- **Plan a rideout:** name, description, now or later. Publish it in the list or keep it private.
- **Join:** pick a published rideout from the list, or use a friend's code or link. Enter your name and press **Join rideout**.
- **Connect your power source:** a Bluetooth smart trainer (FTMS, resistance follows the road) or power meter, or simulated power with a slider.
- **Start:** the host sees who has joined and who is ready, picks a route and presses **Start the rideout**. Everyone gets a 5-second countdown.
- **Ride:** your watts drive your speed (real cycling physics, drafting behind other riders). Live numbers, a route profile and a rider table; results for everyone when the host ends the rideout.

Status (2026-12-02): first playable prototype, with plain graphics on purpose. The whole flow was tested with simulated power in three tabs; a real Bluetooth trainer or power meter has not been tried yet. Next: a ride on a real trainer, a phone on mobile data, the FIT export, then the visuals.

## Documents

- [docs/00_kickoff_outline.md](docs/00_kickoff_outline.md): the original outline
- [docs/01_implementation_plan.md](docs/01_implementation_plan.md): implementation plan, reviewed, with a decision log
- [docs/02_phase0_spike_results.md](docs/02_phase0_spike_results.md): what the spikes measured
- [docs/STATUS.md](docs/STATUS.md): where things stand and how to continue (read first)
- [docs/03_ride_graphics_plan.md](docs/03_ride_graphics_plan.md): plan for the 3D ride graphics (one circuit from swisstopo + OpenStreetMap, demo viewer, CYCLOWATT branding)
- [brand/](brand): the CYCLOWATT logos

## Code

- [spikes/](spikes): the prototype app (`web/`) and the Phase 0 experiments (hidden-host timing, relay survey, FIT export). See [spikes/README.md](spikes/README.md).
- `.github/workflows/pages.yml`: builds `spikes/` and publishes it to GitHub Pages on every push to `main`.

Run it locally:

```
cd spikes
npm install
npm run dev        # http://localhost:5173/
npm run dev:lan    # https://<this PC's address>:5443/ for phones on the same Wi-Fi
```
