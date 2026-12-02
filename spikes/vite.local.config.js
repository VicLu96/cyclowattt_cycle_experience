// `npm run dev`: serves the spike pages on http://localhost:5173 (this PC only). Also answers /__cw/lan, so a
// host page opened here can still show the current Wi-Fi join link whenever `npm run dev:lan` is running.
import { lanAddressPlugin } from './lan-address-plugin.js';

export default {
  root: 'web',
  plugins: [lanAddressPlugin()],
  server: { port: 5173, strictPort: true },
};
