import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
  server: {
    port: 5198,
    proxy: { '/api': 'http://localhost:4198', '/auth': 'http://localhost:4198' },
  },
});
