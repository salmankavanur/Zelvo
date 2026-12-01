import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' so the same build works on the web, inside Capacitor and from Electron's file://
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { target: 'es2021', sourcemap: false },
});
