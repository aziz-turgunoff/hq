import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/hq/',
  plugins: [react()],
  server: { fs: { allow: ['..', '../shared'] } },
});
