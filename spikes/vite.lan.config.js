// `npm run dev:lan`: serves the spike pages over HTTPS on this PC's network address, so a phone or a second
// computer on the same Wi-Fi can open them. HTTPS is required because the page uses WebCrypto (and later
// Web Bluetooth), which browsers only allow on secure pages. The certificate is self-signed, so each device
// shows a warning once: choose "Advanced" → "Proceed".
import basicSsl from '@vitejs/plugin-basic-ssl';
import { lanAddressPlugin, LAN_PORT } from './lan-address-plugin.js';

export default {
  root: 'web',
  plugins: [basicSsl(), lanAddressPlugin()],
  server: { host: true, port: LAN_PORT, strictPort: true },
};
