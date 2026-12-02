import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), {
    name: 'paper-reader-resources',
    apply: 'build',
    async writeBundle({ dir }) {
      if (!dir) return;
      const assets = path.join(dir, 'assets', 'pdfjs');
      const source = fileURLToPath(new URL('./node_modules/pdfjs-dist/', import.meta.url));
      await mkdir(assets, { recursive: true });
      // PDF.js resolves these resources by their original names only when a page needs them.
      await Promise.all(['cmaps', 'standard_fonts', 'iccs', 'wasm', 'LICENSE'].map(name =>
        cp(path.join(source, name), path.join(assets, name), { recursive: true })));
    },
  }],
  server: {
    fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] },
    proxy: {
      '/api': { target: process.env.FOCUSDESK_DEV_BACKEND_URL || 'http://127.0.0.1:8787', changeOrigin: false },
      '/connect': { target: process.env.FOCUSDESK_DEV_BACKEND_URL || 'http://127.0.0.1:8787', changeOrigin: false },
      '/mail': { target: process.env.FOCUSDESK_DEV_BACKEND_URL || 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    restoreMocks: true,
  },
});
