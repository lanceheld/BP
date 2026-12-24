import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // The read worker imports packages that need code splitting, which the default `iife` format can't do (#81).
  worker: { format: 'es' },
  // Tauri expects a fixed dev port (see src-tauri/tauri.conf.json build.devUrl).
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
    watch: { ignored: ['**/src-tauri/**'] },
  },
  test: {
    environment: 'jsdom',
  },
});
