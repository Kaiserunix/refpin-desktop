import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  base: './',
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
    fs: {
      allow: ['.'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/pdfjs-dist/')) return 'pdf-reader';
          if (id.includes('/node_modules/') && !id.includes('/@tauri-apps/')) return 'vendor';
          if (id.endsWith('/src/features/pinboard/InfinitePinCanvas.tsx')) return 'pinboard';
          if (id.includes('/src/engine/')) return 'paper-engine';
          if (id.endsWith('/src/features/translation/TranslateSettingsDialog.tsx')) return 'settings';
          if (id.includes('/src/i18n/locales/')) return 'locales';
          if (/\/(showcaseTranslations|termDefinitions)\.ts$/.test(id)) return 'reader-data';
        },
      },
    },
    minify: !process.env.TAURI_ENV_DEBUG ? 'esbuild' : false,
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
  },
});
