import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // The read worker imports packages that need code splitting, which the default `iife` format can't do (#81).
  worker: { format: 'es' },
  test: {
    environment: 'jsdom',
  },
});
