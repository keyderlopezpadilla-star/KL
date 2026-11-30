import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: { target: 'chrome130', outDir: 'dist', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 2000 },
  server: { port: 5199, strictPort: true },
  // El núcleo se consume como TypeScript fuente desde el workspace
  optimizeDeps: { exclude: ['@neon/core'] },
});
