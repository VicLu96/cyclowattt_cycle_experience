# CycloWattt Cycle Experience

A self-hosted group ride for indoor cycling, in the spirit of Zwift. One rider hosts a ride in their own browser tab; friends join with a code and ride together on their smart trainers. There is no server: the host's tab is the ride server, and public Nostr relays only introduce the browsers to each other.

**Open the app:** https://viclu96.github.io/cyclowattt_cycle_experience/. Use Chrome or Edge; nothing to install.

- **Plan a rideout:** name, description, now or later. Publish it in the list or keep it private.
- **Join:** pick a published rideout from the list, or use a friend's code or link.

Status (2026-12-02): Phase 0 prototype. Riders find a host, see its rideouts and connect directly. Trainer control, physics and the ride view come next.

## Documents

- [docs/00_kickoff_outline.md](docs/00_kickoff_outline.md): the original outline
- [docs/01_implementation_plan.md](docs/01_implementation_plan.md): implementation plan, reviewed, with a decision log
- [docs/02_phase0_spike_results.md](docs/02_phase0_spike_results.md): what the spikes measured

## Code

- [spikes/](spikes): Phase 0 experiments (network join page, hidden-host timing, relay survey, FIT export). See [spikes/README.md](spikes/README.md).
- `.github/workflows/pages.yml`: builds `spikes/` and publishes it to GitHub Pages on every push to `main`.

Run it locally:

```
cd spikes
npm install
npm run dev        # http://localhost:5173/
npm run dev:lan    # https://<this PC's address>:5443/ for phones on the same Wi-Fi
```
