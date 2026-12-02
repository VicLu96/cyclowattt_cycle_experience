# Self-Hosted Group Ride Platform — Implementation Kickoff

Dec 1, 2026 · @Vic

## Concept

A Zwift-style indoor cycling app where any rider can host a group ride, friends join with a code, and the server disappears when the ride ends. It works like a LAN or dedicated server in old-school multiplayer games: no central platform, no subscription, no permanent accounts.

- **Host:** picks a route, starts a lobby, shares a join code.
- **Riders:** connect their smart trainer, join, ride together with drafting and live positions.
- **After the ride:** the session ends, and each rider keeps a local ride file (FIT/GPX) to upload to Strava or similar.
- **Target users:** friends, clubs and small teams, not a public mass-market platform.

## Feasibility

The project is technically feasible. Networking and hosting are cheap and simple. The real gap compared with Zwift is content and community, not technology.

- **Bandwidth:** each rider's state is position, speed, power and heading. At 5–10 updates per second, that is a few KB/s per rider.
- **Hosting:** the host's own Chrome tab runs the ride. There is no server to install or pay for.
- **Fit with the ephemeral model:** group rides are already planned events with a start and an end, so short-lived servers match how people ride.
- **Cheating:** mostly irrelevant, because riders are friends or club members.

## Architecture

The whole app runs in Chrome. The host's browser tab is the ride server: riders connect to it directly over WebRTC, and the ride ends when the host closes the tab. Nobody installs anything.

| Component | Responsibility | Tech |
| --- | --- | --- |
| Web app | Lobby, route picker, ride view, HUD (power, speed, gradient, gaps) | Next.js static export on free static hosting (Vercel or GitHub Pages) |
| Trainer link | Read power and cadence; send slope (sim mode) or target watts (ERG) | Web Bluetooth, FTMS profile |
| Physics | Convert power to speed: gravity, rolling resistance, aero drag, drafting behind other riders | Shared TypeScript module, runs in each rider's tab |
| Ride view | Route, terrain, other riders | react-three-fiber (Three.js) |
| Host tab | Join code, rider list, route choice, start/finish, relays rider states at 5–10 Hz | Runs in the host's browser; every rider connects to the host (star layout) |
| Connection setup | Exchange the WebRTC handshake so riders find the host | PeerJS with its free public signaling server, or a tiny signaling endpoint |
| Strict-router fallback | Connect riders whose routers block direct connections | TURN relay (free tier) |
| Ride export | Save the ride after the session | FIT / GPX download in the browser |

Constraints of the Chrome approach: Chrome or Edge on desktop or Android only (no Safari, iPhone or iPad), Bluetooth FTMS only (no ANT+), and the host's tab must stay open and online for the whole ride.

## Graphics and world data

Build worlds from open data, which can be cached, shipped and self-hosted. Add an optional video mode for rides people record themselves.

| Source | Look | Can it be self-hosted? | Verdict |
| --- | --- | --- | --- |
| Open data: OSM + elevation (Copernicus DEM; swisstopo swissALTI3D / swissIMAGE in Switzerland) | Stylized 3D, procedurally generated roads, buildings, trees | Yes: cache, package, host anywhere | **Default** |
| Own GPS-tagged ride videos (GoPro + GPS) | Photoreal, playback speed matched to rider speed (Rouvy/FulGaz style) | Yes, if you own or license the footage | **Optional mode**; other riders only as overlays or minimap |
| Google Photorealistic 3D Tiles | Photoreal 3D, streamed into CesiumJS | No: Google's terms prohibit caching, extraction and offline use; billed per session | Demo only |
| YouTube ride videos | Photoreal | No: downloading breaks YouTube's terms, and creators own the footage | Not viable |

Tools to check: OSM2World or OSM importers for Godot/Unity; Cesium for terrain streaming. A Swiss pass route built from swisstopo data is a good first showcase.

Sources: [Map Tiles API policies](https://developers.google.com/maps/documentation/tile/policies), [Photorealistic 3D Tiles](https://developers.google.com/maps/documentation/tile/3d-tiles)

## MVP scope and roadmap

The MVP is phases 1 and 2: a GPX route, riders shown as dots on a 2D or simple 3D view, drafting, and a join code.

&#91;embedded content: roadmap · 4 phases\]

Each phase ships something usable on its own. Phase 2 is the key milestone, because it proves the self-hosted group ride idea.

## Risks and next steps

The biggest risks are trainer compatibility and the effort needed to make worlds look good. Networking is a smaller risk.

| Risk | Mitigation |
| --- | --- |
| Trainers implement FTMS differently | Test early on 2–3 popular brands; reuse existing open-source FTMS code |
| Host tab closes or drops offline, ending the ride for everyone | Warn before closing the tab; later, hand hosting to another rider |
| Host's upload limits the group size | Star layout keeps traffic small; measure how many riders one home connection handles |
| World graphics take far more work than expected | Start with 2D or low-poly views; generate worlds procedurally from OSM |
| Riders behind strict routers can't connect | TURN relay fallback |
| Map or video licensing | Use only open data and footage you own |

**Open questions**

- Should the host check drafting and speed, or trust each rider's tab?
- Can the host ride on the same machine that hosts? (Likely yes, since hosting is light.)
- PeerJS public server, or a small self-made signaling endpoint?

**Next steps**

- [ ] Set up the Next.js app with static export
- [ ] Prototype Web Bluetooth FTMS read/write against one smart trainer in Chrome
- [ ] Write the power-to-speed physics module and test it on a GPX route
- [ ] Connect two Chrome tabs over WebRTC with PeerJS and relay rider states
- [ ] Review existing open-source trainer apps and FTMS libraries to reuse
