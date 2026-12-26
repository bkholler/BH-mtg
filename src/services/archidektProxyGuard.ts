export const ALLOWED_ARCHIDEKT_DECK_PATH = /^\/decks\/\d{1,12}(?:\/small)?\/?$/;
export const ALLOWED_ARCHIDEKT_PROFILE_PATH =
  /^\/decks\/v3\/\?ownerUsername=(?!.*\.\.)[A-Za-z0-9_-](?:[A-Za-z0-9_.-]{0,62}[A-Za-z0-9_-])?&pageSize=(?:[1-9]|[1-4]\d|50)&page=[1-9]\d{0,2}$/;

export const ALLOWED_ARCHIDEKT_PROFILE_PROXY_KEY =
  '^/api/archidekt/decks/v3/\\?ownerUsername=(?!.*\\.\\.)[A-Za-z0-9_-](?:[A-Za-z0-9_.-]{0,62}[A-Za-z0-9_-])?&pageSize=(?:[1-9]|[1-4]\\d|50)&page=[1-9]\\d{0,2}$';

export const ALLOWED_ARCHIDEKT_DECK_PROXY_KEY = '^/api/archidekt/decks/\\d{1,12}(?:/small)?/?$';

export interface ProxyGuardRequest {
  method?: string;
  url?: string;
}

export interface ProxyGuardResponse {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(chunk?: string): void;
}

/**
 * Validate a local `/api/archidekt` proxy sub-path against strict allowlisted patterns.
 * Rejects path traversal (`..`), percent-encoding (`%`), backslashes, fragments,
 * control chars, whitespace, leading/trailing-dot usernames, and any unrecognized query parameters.
 */
export function isAllowedArchidektProxyUrl(rawUrl: string): boolean {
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
 * Connect middleware guard for `/api/archidekt` mounted on both Vite dev and preview servers.
 */
export function archidektProxyGuardMiddleware(
  req: ProxyGuardRequest,
  res: ProxyGuardResponse,
  next: () => void
): void {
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
}

/**
 * Defense-in-depth `server.proxy[*].bypass` callback ensuring non-GET/HEAD or disallowed
 * sub-paths are rejected even if the Connect middleware were bypassed.
 */
export function bypassDisallowedProxyRequest(req: ProxyGuardRequest): false | undefined {
  const methodAllowed = req.method === 'GET' || req.method === 'HEAD';
  const subUrl = (req.url ?? '').replace(/^\/api\/archidekt/, '');
  if (!methodAllowed || !isAllowedArchidektProxyUrl(subUrl)) {
    return false;
  }
  return undefined;
}
