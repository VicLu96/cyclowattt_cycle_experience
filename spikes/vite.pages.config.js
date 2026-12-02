// `npm run build`: static build of the pages for GitHub Pages (spikes/dist). Relative asset paths (base './'),
// so the site works under https://<user>.github.io/<repo>/ as well as from any other folder.
import { fileURLToPath } from 'node:url';

const page = (name) => fileURLToPath(new URL(`./web/${name}.html`, import.meta.url));

export default {
  root: 'web',
  base: './',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 800, // the 3D viewer bundles three.js (~600 kB, 150 kB gzipped)
    rollupOptions: {
      input: { index: page('index'), viewer: page('viewer'), network: page('network'), 'hidden-host': page('hidden-host') },
    },
  },
  preview: { port: 4173, strictPort: true },
};
