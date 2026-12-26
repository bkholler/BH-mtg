import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {
  ALLOWED_ARCHIDEKT_DECK_PROXY_KEY,
  ALLOWED_ARCHIDEKT_PROFILE_PROXY_KEY,
  archidektProxyGuardMiddleware,
  bypassDisallowedProxyRequest,
} from './src/services/archidektProxyGuard';

/**
 * Security guard for the local Archidekt dev and preview proxy:
 * strictly rejects any non-GET/HEAD request, fragment, percent-encoding,
 * path traversal, control characters, or path outside bounded numeric deck endpoints
 * (`/api/archidekt/decks/<1-12 digit id>/`) and bounded profile listings
 * (`/api/archidekt/decks/v3/?ownerUsername=<user>&pageSize=<1-50>&page=<1-999>`)
 * to prevent open proxy / SSRF / query smuggling.
 */
function archidektProxyGuardPlugin(): Plugin {
  return {
    name: 'archidekt-proxy-guard',
    configureServer(server) {
      server.middlewares.use('/api/archidekt', archidektProxyGuardMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/archidekt', archidektProxyGuardMiddleware);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), archidektProxyGuardPlugin()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    proxy: {
      [ALLOWED_ARCHIDEKT_PROFILE_PROXY_KEY]: {
        target: 'https://archidekt.com/api',
        changeOrigin: true,
        secure: true,
        bypass: bypassDisallowedProxyRequest,
        rewrite: (path) => path.replace(/^\/api\/archidekt/, ''),
      },
      [ALLOWED_ARCHIDEKT_DECK_PROXY_KEY]: {
        target: 'https://archidekt.com/api',
        changeOrigin: true,
        secure: true,
        bypass: bypassDisallowedProxyRequest,
        rewrite: (path) => path.split('?')[0].replace(/^\/api\/archidekt/, ''),
      },
    },
  },
});
