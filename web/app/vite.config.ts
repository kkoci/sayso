import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The app talks to its local server (server/main.ts, port 8787) under /api.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174, strictPort: true, host: '127.0.0.1',
    fs: { allow: ['../..'] },
    proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false } },
  },
  define: { global: 'globalThis' },
  build: { target: 'es2022' },
});
