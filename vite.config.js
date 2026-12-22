import { defineConfig } from 'vite';

export default defineConfig({
  base: '/keshav-kitchen-equipment/',
  publicDir: 'public',
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
});
