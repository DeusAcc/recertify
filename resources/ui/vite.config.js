// Vite build for the Recertify Custom UI. RECERTIFY_LOCAL=1 swaps @forge/bridge for a stub so the demo data
// adapter (src/fake.js) can be previewed and photographed outside Atlassian.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const local = process.env.RECERTIFY_LOCAL === '1';
export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: local ? { alias: { '@forge/bridge': fileURLToPath(new URL('./src/bridge-stub.js', import.meta.url)) } } : {},
  build: { outDir: local ? 'build-local' : 'build', emptyOutDir: true, target: 'es2020' },
});
