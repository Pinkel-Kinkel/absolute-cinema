import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './', // works from any folder: the computer, the Android app and a web host
  plugins: [react()],
  server: { port: 7172, proxy: { '/api': 'http://127.0.0.1:7171' } },
  build: { chunkSizeWarningLimit: 1500 },
});
