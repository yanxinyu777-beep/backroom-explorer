import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { writeWebRelease } from './server/web-release.js';

function stampRelease() {
  let config;
  return { name:'backrooms-web-release', apply:'build', enforce:'post',
    configResolved(value) { config = value; },
    writeBundle: { sequential:true, order:'post', handler(options) {
      writeWebRelease(config.root, path.resolve(config.root, options.dir || config.build.outDir));
    } } };
}

export default defineConfig({
  plugins: [react(), stampRelease()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
});
