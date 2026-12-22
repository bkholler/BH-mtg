import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const ALLOWED_ARCHIDEKT_DECK_PATH = /^\/decks\/\d{1,12}(?:\/small)?\/?$/;

/**
 * Security guard for the local Archidekt dev proxy:
 * strictly rejects any non-GET/HEAD request, query string, fragment, percent-encoding,
 * path traversal, or path outside bounded numeric deck endpoints
 * (`/api/archidekt/decks/<1-12 digit id>/`) to prevent open proxy / SSRF / query smuggling.
 */
function archidektProxyGuardPlugin(): Plugin {
  return {
    name: 'archidekt-proxy-guard',
    configureServer(server) {
      server.middlewares.use('/api/archidekt', (req, res, next) => {
        const rawUrl = req.url ?? '';
        const methodAllowed = req.method === 'GET' || req.method === 'HEAD';
        const hasForbiddenTokens =
          rawUrl.includes('..') || /[?#%\\]/.test(rawUrl);

        if (
          !methodAllowed ||
          hasForbiddenTokens ||
          !ALLOWED_ARCHIDEKT_DECK_PATH.test(rawUrl)
        ) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error:
                'Forbidden: Archidekt proxy only allows GET /api/archidekt/decks/<numeric-id>/',
            })
          );
          return;
        }
        next();
      });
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
      '^/api/archidekt/decks/\\d{1,12}(?:/small)?/?$': {
        target: 'https://archidekt.com/api',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.split('?')[0].replace(/^\/api\/archidekt/, ''),
      },
    },
  },
});
