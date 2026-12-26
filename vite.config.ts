import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const ALLOWED_ARCHIDEKT_DECK_PATH = /^\/decks\/\d{1,12}(?:\/small)?\/?$/;
const ALLOWED_ARCHIDEKT_PROFILE_PATH =
  /^\/decks\/v3\/\?ownerUsername=[A-Za-z0-9_.-]{1,64}&pageSize=(?:[1-9]|[1-4]\d|50)&page=[1-9]\d{0,2}$/;

/**
 * Validate a local `/api/archidekt` proxy sub-path against strict allowlisted patterns.
 * Rejects non-GET/HEAD requests, path traversal (`..`), percent-encoding (`%`),
 * backslashes, fragments, control chars, whitespace, and any unrecognized query parameters.
 */
function isAllowedArchidektProxyUrl(rawUrl: string): boolean {
  if (!rawUrl || rawUrl.length > 256) return false;
  if (rawUrl.includes('..') || /[#%\\\u0000-\u001F\u007F\s]/.test(rawUrl)) {
    return false;
  }
  if (!rawUrl.includes('?') && ALLOWED_ARCHIDEKT_DECK_PATH.test(rawUrl)) {
    return true;
  }
  if (ALLOWED_ARCHIDEKT_PROFILE_PATH.test(rawUrl)) {
    const match = rawUrl.match(/\?ownerUsername=([^&]+)/);
    const username = match?.[1] ?? '';
    if (!username || username.startsWith('.') || username.endsWith('.')) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Security guard for the local Archidekt dev proxy:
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
      server.middlewares.use('/api/archidekt', (req, res, next) => {
        const rawUrl = req.url ?? '';
        const methodAllowed = req.method === 'GET' || req.method === 'HEAD';

        if (!methodAllowed || !isAllowedArchidektProxyUrl(rawUrl)) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error:
                'Forbidden: Archidekt proxy only allows GET /api/archidekt/decks/<numeric-id>/ or /api/archidekt/decks/v3/?ownerUsername=<user>&pageSize=<1-50>&page=<1-999>',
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
      '^/api/archidekt/decks/v3/\\?ownerUsername=[A-Za-z0-9_.-]{1,64}&pageSize=(?:[1-9]|[1-4]\\d|50)&page=[1-9]\\d{0,2}$': {
        target: 'https://archidekt.com/api',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.replace(/^\/api\/archidekt/, ''),
      },
      '^/api/archidekt/decks/\\d{1,12}(?:/small)?/?$': {
        target: 'https://archidekt.com/api',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.split('?')[0].replace(/^\/api\/archidekt/, ''),
      },
    },
  },
});
