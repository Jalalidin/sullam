import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  root: 'web',
  publicDir: 'public',
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    chunkSizeWarningLimit: 500,
    // Fonts are always separate files, never text inside the stylesheet. So are audio worklets:
    // the page's security rule loads scripts from this server only, never from inline text.
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$|-worklet\.js$/.test(file) ? false : undefined),
    rollupOptions: {
      output: {
        // Libraries change far less often than the app, so they get their own long-cached files.
        manualChunks(id) {
          if (!id.includes('/node_modules/')) return;
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          if (id.includes('/node_modules/lucide-react/')) return 'icons';
          if (/\/node_modules\/(marked|dompurify)\//.test(id)) return 'markdown';
          // Bottom sheets that follow the finger: fetched on a phone only (web/ui/sheet-loader.ts).
          if (/\/node_modules\/(motion|motion-dom|motion-utils|framer-motion)\//.test(id)) return 'motion';
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:4310', changeOrigin: false },
      '/mcp': 'http://127.0.0.1:4310',
      '/a2a': 'http://127.0.0.1:4310',
      '/.well-known': 'http://127.0.0.1:4310',
    },
  },
});
