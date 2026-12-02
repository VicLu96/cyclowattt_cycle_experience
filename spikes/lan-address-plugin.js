// Vite plugin for the spike dev servers: GET /__cw/lan returns this PC's current network addresses and whether
// the Wi-Fi server (npm run dev:lan, port 5443) is running. The host page polls it, so its Wi-Fi join link and
// QR code follow the PC's address when it changes (new network, new address from the router).
import net from 'node:net';
import os from 'node:os';

export const LAN_PORT = 5443;
const VIRTUAL = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Loopback|Bluetooth|Tailscale|ZeroTier|docker|vboxnet|utun/i;

function addresses() {
  return Object.entries(os.networkInterfaces())
    .flatMap(([name, list]) => (list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ name, address: i.address, virtual: VIRTUAL.test(name) })))
    .sort((a, b) => Number(a.virtual) - Number(b.virtual));
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(300, () => done(false));
  });
}

export function lanAddressPlugin() {
  return {
    name: 'cyclowattt-lan-address',
    configureServer(server) {
      server.middlewares.use('/__cw/lan', async (_req, res) => {
        const body = { addresses: addresses(), lanPort: LAN_PORT, lanRunning: await portOpen(LAN_PORT), checkedAt: new Date().toISOString() };
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(body));
      });
    },
  };
}
