import type {
  ArchidektProfileDeckSummary,
  ArchidektProfileFetchResult,
  CardData,
  Deck,
  DeckCardEntry,
  DeckImportResult,
  DeckVisibility,
  ManaColor,
} from '@/types';
import { getScryfallImageUris } from '@/data';
import { getArchidektProxyBase } from './firebaseClient';
import { normalizeCardLookupName, scryfallService } from './scryfallService';

const PURE_DECK_ID_REGEX = /^\d{1,12}$/;
const STRICT_ARCHIDEKT_URL_REGEX =
  /^(?:https?:\/\/)?(?:www\.)?archidekt\.com\/decks\/(\d{1,12})(?:\/[^/\\?#\s]+)?\/?(?:\?[^#\s]*)?(?:#[^\s]*)?$/i;
const STRICT_DECK_PATH_REGEX = /^\/decks\/(\d{1,12})(?:\/[^/\\?#]+)?\/?$/;
const BARE_ARCHIDEKT_USERNAME_REGEX = /^[A-Za-z0-9_.-]{1,64}$/;
const URL_LIKE_USERNAME_INPUT_REGEX =
  /:\/\/|[:/?#@%]|^www\.|\.(?:com|org|net|io|app|gov|edu|co|gg|dev|xyz|me|info|biz|tv|local)$/i;
const STRICT_ARCHIDEKT_PROFILE_URL_REGEX =
  /^(?:https?:\/\/)?(?:www\.)?archidekt\.com\/(?:u|user|users)\/([A-Za-z0-9_.-]{1,64})\/?(?:\?[^#\s]*)?(?:#[^\s]*)?$/i;
const STRICT_PROFILE_PATH_REGEX = /^\/(?:u|user|users)\/([A-Za-z0-9_.-]{1,64})\/?$/i;
const ARCHIDEKT_PUBLIC_RELAY_BASE = 'https://r.jina.ai/https://archidekt.com/api';
const ARCHIDEKT_COMMANDER_FORMAT_ID = 3;
const MAX_PROFILE_PAGES = 10;
const PROFILE_PAGE_SIZE = 50;
const WUBRG_ORDER: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

const EXCLUDED_CATEGORIES = new Set([
  'maybeboard',
  'sideboard',
  'considering',
  'companion',
  'companions',
  'outside the game',
]);
const COMMANDER_CATEGORIES = new Set(['commander', 'commanders', 'command zone']);
const MAINBOARD_SECTION_NAMES = new Set(['deck', 'mainboard', 'main', 'maindeck']);
const RECOGNIZED_BARE_SECTIONS = new Set([
  'deck',
  'mainboard',
  'main',
  'maindeck',
  'about',
  'creatures',
  'creature',
  'lands',
  'land',
  'ramp',
  'removal',
  'draw',
  'card draw',
  'board wipes',
  'artifacts',
  'artifact',
  'enchantments',
  'enchantment',
  'instants',
  'instant',
  'sorceries',
  'sorcery',
  'planeswalkers',
  'planeswalker',
  'battles',
  'battle',
  'spells',
  'tutors',
  'interaction',
  'protection',
  'synergy',
  'combo',
  'finishers',
]);

/** Strip control characters, collapse whitespace, and cap length for untrusted deck/category strings. */
export function sanitizeImportText(value: string, maxLength = 80): string {
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function safeDecodeURIComponent(input: string): string | null {
  try {
    return decodeURIComponent(input);
  } catch {
    return null;
  }
}

/**
 * Strictly extract a numeric Archidekt deck ID from either a pure numeric ID or an official
 * `archidekt.com/decks/<id>` URL. Rejects ALL foreign hosts, subdomains, credentials (`@`),
 * ports, path traversal (`..` / `%2e`), query/scheme injection, and non-numeric IDs.
 */
export function extractArchidektDeckId(urlOrId: string): string | null {
  if (typeof urlOrId !== 'string') return null;
  const trimmed = urlOrId.trim();
  if (!trimmed || trimmed.length > 512) return null;

  // Reject any control characters, whitespace inside value, backslashes, or traversal tokens
  if (/[\u0000-\u001F\u007F\s\\]/.test(trimmed)) return null;
  if (
    trimmed.includes('..') ||
    /%2e/i.test(trimmed) ||
    /%2f/i.test(trimmed) ||
    /%5c/i.test(trimmed)
  ) {
    return null;
  }

  if (PURE_DECK_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  if (!STRICT_ARCHIDEKT_URL_REGEX.test(trimmed)) {
    return null;
  }

  const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:') return null;

  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== 'archidekt.com' && hostname !== 'www.archidekt.com') return null;

  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return null;

  const decodedPath = safeDecodeURIComponent(parsed.pathname);
  if (!decodedPath || decodedPath.includes('..') || decodedPath.includes('\\')) return null;

  const pathMatch = decodedPath.match(STRICT_DECK_PATH_REGEX);
  if (!pathMatch) return null;

  const id = pathMatch[1];
  return PURE_DECK_ID_REGEX.test(id) ? id : null;
}

function isValidArchidektUsernameValue(value: string): boolean {
  if (!BARE_ARCHIDEKT_USERNAME_REGEX.test(value)) return false;
  if (value === '.' || value === '..' || value.includes('..')) return false;
  if (value.startsWith('.') || value.endsWith('.')) return false;
  if (/^\d+(?:\.\d+){3}$/.test(value)) return false;
  return true;
}

/**
 * Strictly extract a validated Archidekt username from either an official Archidekt profile URL
 * (`https://archidekt.com/u/<username>`, `/user/<username>`, `/users/<username>`) or a bare username.
 * Rejects ALL foreign hosts, subdomains, credentials (`@`), ports, path traversal (`..`/`%2e`/`%2f`/`%5c`),
 * query/fragment injection, control characters, whitespace, and malformed dot usernames.
 */
export function extractArchidektUsername(input: string): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 512) return null;

  if (/[\u0000-\u001F\u007F\s\\]/.test(trimmed)) return null;
  if (
    trimmed.includes('..') ||
    /%2e/i.test(trimmed) ||
    /%2f/i.test(trimmed) ||
    /%5c/i.test(trimmed)
  ) {
    return null;
  }

  // If the input does not look like a URL/path/domain, validate as a bare username
  if (!URL_LIKE_USERNAME_INPUT_REGEX.test(trimmed)) {
    return isValidArchidektUsernameValue(trimmed) ? trimmed : null;
  }

  if (!STRICT_ARCHIDEKT_PROFILE_URL_REGEX.test(trimmed)) {
    return null;
  }

  const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:') return null;

  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== 'archidekt.com' && hostname !== 'www.archidekt.com') return null;

  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return null;

  const decodedPath = safeDecodeURIComponent(parsed.pathname);
  if (
    !decodedPath ||
    decodedPath.includes('..') ||
    decodedPath.includes('\\') ||
    decodedPath.includes('%')
  ) {
    return null;
  }

  const pathMatch = decodedPath.match(STRICT_PROFILE_PATH_REGEX);
  if (!pathMatch) return null;

  const username = pathMatch[1];
  return isValidArchidektUsernameValue(username) ? username : null;
}

interface ArchidektApiProfileDeckItem {
  id?: number | string;
  name?: string;
  size?: number;
  deckFormat?: number;
  colors?: Record<string, number>;
  featured?: string;
  customFeatured?: string;
  updatedAt?: string;
  owner?: { username?: string } | string;
}

interface ArchidektApiProfileResponse {
  count?: number;
  next?: string | null;
  previous?: string | null;
  results?: ArchidektApiProfileDeckItem[];
  error?: string;
  detail?: string;
  message?: string;
}

function sanitizeHttpsImageUrl(url?: string | null): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return undefined;
    if (parsed.username !== '' || parsed.password !== '') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function canonicalizeArchidektSourceUrl(sourceUrl?: string): string | undefined {
  if (!sourceUrl) return undefined;
  const id = extractArchidektDeckId(sourceUrl);
  return id ? `https://archidekt.com/decks/${id}` : undefined;
}

/**
 * Extract a balanced JSON object from raw text, markdown code fences (```json ... ```),
 * or `r.jina.ai` plain-text/markdown responses (`Title: ... Markdown Content: {...}`).
 */
function extractJsonObjectFromText(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) return trimmed;

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch?.[1]) {
    const inner = fencedMatch[1].trim();
    if (inner.startsWith('{')) return inner;
  }

  const start = trimmed.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return trimmed.slice(start, i + 1);
      }
    }
  }
  return null;
}

function isValidArchidektProfilePayload(value: unknown): value is ArchidektApiProfileResponse {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return Array.isArray(obj.results);
}

function classifyArchidektProfilePayload(
  payload: ArchidektApiProfileResponse
):
  | { kind: 'ok'; data: ArchidektApiProfileResponse }
  | { kind: 'upstream_error'; status: number; message?: string } {
  const results = Array.isArray(payload.results) ? payload.results : [];
  const hasNegativeCount = typeof payload.count === 'number' && payload.count < 0;
  const hasNoUsernameMessage =
    results.length === 0 &&
    typeof payload.message === 'string' &&
    /no username/i.test(payload.message);

  if (hasNegativeCount || hasNoUsernameMessage) {
    const rawMsg =
      typeof payload.message === 'string' && payload.message.trim()
        ? payload.message
        : 'Archidekt user not found.';
    return {
      kind: 'upstream_error',
      status: 404,
      message: sanitizeImportText(rawMsg, 200),
    };
  }

  return { kind: 'ok', data: payload };
}

function extractRecordErrorMessage(record: Record<string, unknown>): string | null {
  const candidates = [record.error, record.detail, record.readableMessage, record.message];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return sanitizeImportText(candidate, 200);
    }
  }
  return null;
}

async function parseArchidektProfileResponseBody(
  response: Response
): Promise<
  | { kind: 'ok'; data: ArchidektApiProfileResponse }
  | { kind: 'upstream_error'; status: number; message?: string }
  | { kind: 'not_archidekt_json'; detail: string }
> {
  const rawText = await response.text();
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { kind: 'not_archidekt_json', detail: 'empty response body' };
  }

  if (trimmed.startsWith('<')) {
    return { kind: 'not_archidekt_json', detail: 'received HTML instead of Archidekt JSON' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Attempt markdown / r.jina.ai plain-text JSON unwrap
    const extractedJson = extractJsonObjectFromText(trimmed);
    if (!extractedJson) {
      return { kind: 'not_archidekt_json', detail: 'invalid JSON response' };
    }
    try {
      parsed = JSON.parse(extractedJson);
    } catch {
      return { kind: 'not_archidekt_json', detail: 'invalid JSON response' };
    }
  }

  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;

    // Unwrap r.jina.ai JSON envelope (`{ code, data: { content, warning, httpStatus } }`)
    if (record.data && typeof record.data === 'object' && 'content' in (record.data as object)) {
      const dataObj = record.data as {
        content?: unknown;
        warning?: string;
        httpStatus?: number;
      };
      const warningStatus = extractHttpStatusFromWarning(dataObj.warning);
      const relayHttpStatus =
        typeof dataObj.httpStatus === 'number' && dataObj.httpStatus >= 400
          ? dataObj.httpStatus
          : null;
      const upstreamStatus = warningStatus ?? relayHttpStatus;
      const innerText = typeof dataObj.content === 'string' ? dataObj.content.trim() : '';
      const innerJsonText = extractJsonObjectFromText(innerText);

      if (innerJsonText) {
        try {
          const inner = JSON.parse(innerJsonText) as unknown;
          if (isValidArchidektProfilePayload(inner)) {
            const classified = classifyArchidektProfilePayload(inner);
            if (classified.kind === 'upstream_error') {
              return classified;
            }
            if (upstreamStatus === null) {
              return classified;
            }
          }
          const innerRecord =
            inner && typeof inner === 'object' ? (inner as Record<string, unknown>) : null;
          const innerErr = innerRecord ? extractRecordErrorMessage(innerRecord) : null;
          if (innerErr) {
            return {
              kind: 'upstream_error',
              status: upstreamStatus ?? 404,
              message: innerErr,
            };
          }
        } catch {
          // Fall through to status check
        }
      }

      if (upstreamStatus !== null) {
        return {
          kind: 'upstream_error',
          status: upstreamStatus,
          message: sanitizeImportText(dataObj.warning ?? `Upstream HTTP ${upstreamStatus}`, 200),
        };
      }
      return { kind: 'not_archidekt_json', detail: 'relay response did not contain profile JSON' };
    }

    // Handle top-level r.jina.ai error JSON (`{ code >= 400, message / readableMessage }`)
    if (typeof record.code === 'number' && record.code >= 400) {
      const relayErr = extractRecordErrorMessage(record) ?? `Relay HTTP ${record.code}`;
      return {
        kind: 'upstream_error',
        status: record.code,
        message: relayErr,
      };
    }

    if (isValidArchidektProfilePayload(parsed)) {
      return classifyArchidektProfilePayload(parsed);
    }

    const topErr = extractRecordErrorMessage(record);
    if (topErr) {
      return {
        kind: 'upstream_error',
        status: response.status >= 400 ? response.status : 404,
        message: topErr,
      };
    }
  }

  return { kind: 'not_archidekt_json', detail: 'unexpected JSON payload' };
}

async function fetchArchidektProfilePage(
  username: string,
  page: number,
  pageSize: number
): Promise<ArchidektApiProfileResponse> {
  const safeUsername = extractArchidektUsername(username);
  if (!safeUsername) {
    throw new Error('Invalid Archidekt profile username.');
  }
  const safePage = Number.isInteger(page) && page >= 1 && page <= 999 ? page : 1;
  const safePageSize = Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= 50 ? pageSize : 50;

  const queryPath = `/decks/v3/?ownerUsername=${encodeURIComponent(safeUsername)}&pageSize=${safePageSize}&page=${safePage}`;
  const proxyBase = getArchidektProxyBase();
  const primaryEndpoint = `${proxyBase}${queryPath}`;
  const relayEndpoint = `${ARCHIDEKT_PUBLIC_RELAY_BASE}${queryPath}`;

  let lastFailureDetail = 'network or CORS error';

  // Stage 1: Configured proxy (`VITE_ARCHIDEKT_PROXY_URL`) or Vite local dev `/api/archidekt` proxy
  let primaryResponse: Response | null = null;
  try {
    primaryResponse = await fetch(primaryEndpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  } catch (err) {
    lastFailureDetail = err instanceof Error ? err.message : 'network or CORS error';
  }

  if (primaryResponse) {
    const parsed = await parseArchidektProfileResponseBody(primaryResponse);
    if (parsed.kind === 'ok') {
      return parsed.data;
    }
    if (parsed.kind === 'upstream_error') {
      throw new Error(
        `Archidekt returned HTTP ${parsed.status} for profile @${safeUsername}${parsed.message ? ` (${parsed.message})` : ''}. Check that the username is correct and has public decks.`
      );
    }
    if (!primaryResponse.ok && primaryResponse.status !== 404) {
      lastFailureDetail = `HTTP ${primaryResponse.status}`;
    } else {
      lastFailureDetail = parsed.detail;
    }
  }

  // Stage 2: CORS-enabled read-only Archidekt API relay for static production hosting
  if (primaryEndpoint !== relayEndpoint) {
    try {
      const relayResponse = await fetch(relayEndpoint, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const parsedRelay = await parseArchidektProfileResponseBody(relayResponse);
      if (parsedRelay.kind === 'ok') {
        return parsedRelay.data;
      }
      if (parsedRelay.kind === 'upstream_error') {
        throw new Error(
          `Archidekt returned HTTP ${parsedRelay.status} for profile @${safeUsername}${parsedRelay.message ? ` (${parsedRelay.message})` : ''}. Check that the username is correct and has public decks.`
        );
      }
      lastFailureDetail = !relayResponse.ok ? `HTTP ${relayResponse.status}` : parsedRelay.detail;
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Archidekt returned HTTP')) {
        throw err;
      }
      if (err instanceof Error && err.message) {
        lastFailureDetail = err.message;
      }
    }
  }

  throw new Error(
    `Could not fetch Archidekt profile @${safeUsername} (${sanitizeImportText(lastFailureDetail, 200)}). Make sure the username is valid and the profile has public decks.`
  );
}

/**
 * Fetch all public decks listed under an Archidekt user profile (URL or bare username).
 * Strictly validates the username before making any network request and paginates up to 10 pages.
 */
export async function fetchArchidektProfileDecks(
  urlOrUsername: string
): Promise<ArchidektProfileFetchResult> {
  const username = extractArchidektUsername(urlOrUsername);
  if (!username) {
    throw new Error(
      'Invalid Archidekt profile URL or username. Enter an official https://archidekt.com/u/<username> URL or a valid Archidekt username.'
    );
  }

  const decks: ArchidektProfileDeckSummary[] = [];
  const seenIds = new Set<string>();
  let totalCount = 0;
  let truncated = false;

  for (let page = 1; page <= MAX_PROFILE_PAGES; page += 1) {
    const pageData = await fetchArchidektProfilePage(username, page, PROFILE_PAGE_SIZE);
    const results = Array.isArray(pageData.results) ? pageData.results : [];

    if (page === 1 && typeof pageData.count === 'number' && Number.isFinite(pageData.count)) {
      totalCount = Math.max(0, Math.floor(pageData.count));
    }

    let addedOnPage = 0;
    for (const item of results) {
      const idStr = String(item.id ?? '').trim();
      if (!PURE_DECK_ID_REGEX.test(idStr) || seenIds.has(idStr)) continue;
      seenIds.add(idStr);
      addedOnPage += 1;

      const deckFormat =
        typeof item.deckFormat === 'number' && Number.isFinite(item.deckFormat)
          ? item.deckFormat
          : 0;
      const colorsObj = item.colors && typeof item.colors === 'object' ? item.colors : {};
      const colorIdentity: ManaColor[] = WUBRG_ORDER.filter(
        (c) => (colorsObj[c] ?? colorsObj[c.toLowerCase()] ?? 0) > 0
      );
      const rawOwner =
        typeof item.owner === 'string'
          ? item.owner
          : typeof item.owner?.username === 'string'
            ? item.owner.username
            : username;

      decks.push({
        id: idStr,
        name: sanitizeImportText(item.name ?? '', 100) || `Archidekt Deck #${idStr}`,
        sourceUrl: `https://archidekt.com/decks/${idStr}`,
        size:
          typeof item.size === 'number' && Number.isFinite(item.size)
            ? Math.max(0, Math.floor(item.size))
            : 0,
        deckFormat,
        isCommander: deckFormat === ARCHIDEKT_COMMANDER_FORMAT_ID,
        colorIdentity,
        featuredImageUrl: sanitizeHttpsImageUrl(item.featured || item.customFeatured),
        updatedAt:
          typeof item.updatedAt === 'string' && item.updatedAt.trim()
            ? item.updatedAt.trim()
            : undefined,
        ownerUsername: sanitizeImportText(rawOwner, 64) || username,
      });
    }

    const hasNext = typeof pageData.next === 'string' && pageData.next.trim().length > 0;
    if (!hasNext || results.length === 0 || addedOnPage === 0) {
      break;
    }
    if (page === MAX_PROFILE_PAGES) {
      truncated = true;
    }
  }

  return {
    username,
    totalCount: Math.max(totalCount, decks.length),
    decks,
    ...(truncated ? { truncated: true } : {}),
  };
}

function deriveDeckColorIdentity(commanders: DeckCardEntry[], cards: DeckCardEntry[]): ManaColor[] {
  const identitySet = new Set<ManaColor>();
  const hasResolvedCommander = commanders.some((c) => Boolean(c.card));
  if (hasResolvedCommander) {
    for (const cmd of commanders) {
      for (const c of cmd.card?.colorIdentity ?? []) {
        identitySet.add(c);
      }
    }
  } else {
    for (const entry of cards) {
      for (const c of entry.card?.colorIdentity ?? []) {
        identitySet.add(c);
      }
    }
  }
  return WUBRG_ORDER.filter((c) => identitySet.has(c));
}

function deriveCoverImageUrl(commanders: DeckCardEntry[]): string | undefined {
  const lead = commanders[0];
  if (!lead) return undefined;

  const firstCmd = lead.card;
  if (firstCmd) {
    const candidates = [
      firstCmd.imageUris?.artCrop,
      firstCmd.cardFaces?.[0]?.imageUris?.artCrop,
      firstCmd.imageUris?.normal,
      firstCmd.cardFaces?.[0]?.imageUris?.normal,
      firstCmd.imageUris?.small,
    ];
    for (const candidate of candidates) {
      const safe = sanitizeHttpsImageUrl(candidate);
      if (safe) return safe;
    }
    if (firstCmd.name) {
      return getScryfallImageUris(firstCmd.name).artCrop;
    }
  }

  const fallbackName = lead.cardName.trim();
  return fallbackName ? getScryfallImageUris(fallbackName).artCrop : undefined;
}

function countCardsByLowerName(
  commanders: DeckCardEntry[],
  cards: DeckCardEntry[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of [...commanders, ...cards]) {
    const key = entry.cardName.trim().toLowerCase();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + Math.max(0, entry.quantity));
  }
  return counts;
}

function getCommanderSignature(commanders: DeckCardEntry[]): string {
  return commanders
    .map((c) => `${c.cardName.trim().toLowerCase()}:${Math.max(0, c.quantity)}`)
    .filter((entry) => !entry.startsWith(':'))
    .sort()
    .join('|');
}

export interface BuildDeckFromImportParams {
  imported: DeckImportResult;
  ownerUid: string;
  ownerName: string;
  visibility?: DeckVisibility;
  nameOverride?: string;
  id?: string;
  now?: string;
}

/** Build a brand-new `Deck` object from a `DeckImportResult`. */
export function buildDeckFromImportResult(params: BuildDeckFromImportParams): Deck {
  const now = params.now ?? new Date().toISOString();
  const { imported } = params;
  const customCategories = Array.from(
    new Set([
      ...imported.customCategories,
      ...imported.cards.map((c) => c.categories[0]).filter(Boolean),
    ])
  ).filter(Boolean);

  return {
    id: params.id ?? `deck-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: sanitizeImportText(params.nameOverride ?? imported.name, 100) || 'Imported Deck',
    ownerUid: params.ownerUid,
    ownerName: params.ownerName,
    visibility: params.visibility ?? 'private',
    format: 'commander',
    commanders: imported.commanders,
    cards: imported.cards,
    customCategories,
    sourceUrl: canonicalizeArchidektSourceUrl(imported.sourceUrl),
    colorIdentity: deriveDeckColorIdentity(imported.commanders, imported.cards),
    coverImageUrl: deriveCoverImageUrl(imported.commanders),
    createdAt: now,
    updatedAt: now,
  };
}

export interface MergeRefreshedDeckResult {
  deck: Deck;
  addedCards: number;
  removedCards: number;
  changedCards: number;
  commanderChanged: boolean;
}

/**
 * Merge a freshly re-pulled `DeckImportResult` into an existing `Deck`, preserving
 * ownership, ID, visibility, creation timestamp, and non-empty description while
 * updating cards, commanders, Archidekt categories, color identity, and cover art.
 */
export function mergeRefreshedDeck(
  existing: Deck,
  imported: DeckImportResult,
  options?: { nameOverride?: string; now?: string }
): MergeRefreshedDeckResult {
  const now = options?.now ?? new Date().toISOString();
  const prevCounts = countCardsByLowerName(existing.commanders, existing.cards);
  const nextCounts = countCardsByLowerName(imported.commanders, imported.cards);

  let addedCards = 0;
  let removedCards = 0;
  const allKeys = new Set<string>([...prevCounts.keys(), ...nextCounts.keys()]);
  for (const key of allKeys) {
    const prevQty = prevCounts.get(key) ?? 0;
    const nextQty = nextCounts.get(key) ?? 0;
    if (nextQty > prevQty) {
      addedCards += nextQty - prevQty;
    } else if (prevQty > nextQty) {
      removedCards += prevQty - nextQty;
    }
  }
  const changedCards = addedCards + removedCards;
  const commanderChanged =
    getCommanderSignature(existing.commanders) !== getCommanderSignature(imported.commanders);

  const customCategories = Array.from(
    new Set([
      ...imported.customCategories,
      ...imported.cards.map((c) => c.categories[0]).filter(Boolean),
    ])
  ).filter(Boolean);

  const mergedName =
    sanitizeImportText(options?.nameOverride ?? imported.name, 100) || existing.name;

  const deck: Deck = {
    ...existing,
    id: existing.id,
    ownerUid: existing.ownerUid,
    ownerName: existing.ownerName,
    visibility: existing.visibility,
    format: 'commander',
    name: mergedName,
    description: existing.description?.trim() ? existing.description : undefined,
    commanders: imported.commanders,
    cards: imported.cards,
    customCategories,
    sourceUrl:
      canonicalizeArchidektSourceUrl(imported.sourceUrl) ??
      canonicalizeArchidektSourceUrl(existing.sourceUrl),
    colorIdentity: deriveDeckColorIdentity(imported.commanders, imported.cards),
    coverImageUrl: deriveCoverImageUrl(imported.commanders),
    createdAt: existing.createdAt,
    updatedAt: now,
  };

  return {
    deck,
    addedCards,
    removedCards,
    changedCards,
    commanderChanged,
  };
}

/** Format a crisp user-facing summary string for a completed Archidekt refresh merge. */
export function formatRefreshSummary(result: MergeRefreshedDeckResult): string {
  const totalCards =
    result.deck.commanders.reduce((sum, c) => sum + c.quantity, 0) +
    result.deck.cards.reduce((sum, c) => sum + c.quantity, 0);
  if (result.addedCards === 0 && result.removedCards === 0) {
    if (result.commanderChanged) {
      return `Refreshed from Archidekt — commander updated (${totalCards} cards)`;
    }
    return `Refreshed from Archidekt — already up to date (${totalCards} cards)`;
  }
  const cmdNote = result.commanderChanged ? ', commander updated' : '';
  return `Refreshed from Archidekt (+${result.addedCards} added, -${result.removedCards} removed${cmdNote}, ${totalCards} cards)`;
}

interface ArchidektApiCategory {
  name?: string;
  includedInDeck?: boolean;
  isPremier?: boolean;
}

interface ArchidektApiCardItem {
  quantity?: number;
  categories?: string[];
  card?: {
    uid?: string;
    collectorNumber?: string;
    edition?: { editioncode?: string };
    oracleCard?: {
      uid?: string;
      name?: string;
      manaCost?: string;
      cmc?: number;
      types?: string[];
      subTypes?: string[];
      superTypes?: string[];
      text?: string;
      colors?: string[];
      colorIdentity?: string[];
      power?: string;
      toughness?: string;
      loyalty?: string;
      legalities?: Record<string, string>;
    };
  };
}

interface ArchidektApiDeckResponse {
  id?: number;
  name?: string;
  description?: string;
  categories?: ArchidektApiCategory[];
  cards?: ArchidektApiCardItem[];
  error?: string;
}

interface ArchidektNextDataDeck {
  id?: number;
  name?: string;
  description?: string;
  categories?: Record<string, ArchidektApiCategory> | ArchidektApiCategory[];
  cardMap?: Record<
    string,
    {
      name?: string;
      qty?: number;
      quantity?: number;
      categories?: string[];
      uid?: string;
      setCode?: string;
      collectorNumber?: string;
      cmc?: number;
      text?: string;
      types?: string[];
      subTypes?: string[];
      superTypes?: string[];
      colors?: string[];
      colorIdentity?: string[];
      power?: string;
      toughness?: string;
      loyalty?: string;
    }
  >;
}

/**
 * Extract an Archidekt deck payload from an Archidekt web page's embedded `__NEXT_DATA__` JSON
 * so page scrapes produce the exact same categories and cards as the Archidekt API.
 */
export function extractArchidektDeckFromHtml(html: string): ArchidektApiDeckResponse | null {
  const match = html.match(/<script\s+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match?.[1]) return null;

  let parsed: { props?: { pageProps?: { redux?: { deck?: ArchidektNextDataDeck } } } };
  try {
    parsed = JSON.parse(match[1]) as {
      props?: { pageProps?: { redux?: { deck?: ArchidektNextDataDeck } } };
    };
  } catch {
    return null;
  }

  const deck = parsed?.props?.pageProps?.redux?.deck;
  if (!deck || !deck.cardMap) return null;

  const categories: ArchidektApiCategory[] = Array.isArray(deck.categories)
    ? deck.categories
    : Object.values(deck.categories ?? {});

  const cards: ArchidektApiCardItem[] = Object.values(deck.cardMap).map((entry) => ({
    quantity: entry.qty ?? entry.quantity ?? 1,
    categories: Array.isArray(entry.categories) ? entry.categories : [],
    card: {
      uid: entry.uid,
      collectorNumber: entry.collectorNumber,
      edition: entry.setCode ? { editioncode: entry.setCode } : undefined,
      oracleCard: {
        name: entry.name,
        cmc: entry.cmc,
        types: entry.types,
        subTypes: entry.subTypes,
        superTypes: entry.superTypes,
        text: entry.text,
        colors: entry.colors,
        colorIdentity: entry.colorIdentity,
        power: entry.power,
        toughness: entry.toughness,
        loyalty: entry.loyalty,
      },
    },
  }));

  return {
    id: deck.id,
    name: deck.name,
    description: deck.description,
    categories,
    cards,
  };
}

function isValidArchidektDeckPayload(value: unknown): value is ArchidektApiDeckResponse {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return Array.isArray(obj.cards);
}

function extractHttpStatusFromWarning(warning?: string): number | null {
  if (!warning) return null;
  const m = warning.match(/\b(400|401|403|404|410|429|500|502|503|504|52[0-6])\b/);
  return m ? parseInt(m[1], 10) : null;
}

async function parseArchidektResponseBody(
  response: Response
): Promise<
  | { kind: 'ok'; data: ArchidektApiDeckResponse }
  | { kind: 'upstream_error'; status: number; message?: string }
  | { kind: 'not_archidekt_json'; detail: string }
> {
  const rawText = await response.text();
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { kind: 'not_archidekt_json', detail: 'empty response body' };
  }

  // Detect SPA HTML fallback (e.g. Firebase Hosting rewriting /api/archidekt/** to /index.html)
  if (trimmed.startsWith('<')) {
    const htmlDeck = extractArchidektDeckFromHtml(trimmed);
    if (htmlDeck && Array.isArray(htmlDeck.cards)) {
      return { kind: 'ok', data: htmlDeck };
    }
    return { kind: 'not_archidekt_json', detail: 'received HTML instead of Archidekt JSON' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const extractedJson = extractJsonObjectFromText(trimmed);
    if (!extractedJson) {
      return { kind: 'not_archidekt_json', detail: 'invalid JSON response' };
    }
    try {
      parsed = JSON.parse(extractedJson);
    } catch {
      return { kind: 'not_archidekt_json', detail: 'invalid JSON response' };
    }
  }

  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;

    // Unwrap r.jina.ai JSON envelope (`{ code, data: { content, warning, httpStatus } }`)
    if (record.data && typeof record.data === 'object' && 'content' in (record.data as object)) {
      const dataObj = record.data as {
        content?: unknown;
        warning?: string;
        httpStatus?: number;
      };
      const warningStatus = extractHttpStatusFromWarning(dataObj.warning);
      const relayHttpStatus =
        typeof dataObj.httpStatus === 'number' && dataObj.httpStatus >= 400
          ? dataObj.httpStatus
          : null;
      const upstreamStatus = warningStatus ?? relayHttpStatus;
      const innerText = typeof dataObj.content === 'string' ? dataObj.content.trim() : '';

      if (innerText.startsWith('<')) {
        const htmlDeck = extractArchidektDeckFromHtml(innerText);
        if (htmlDeck && Array.isArray(htmlDeck.cards)) {
          return { kind: 'ok', data: htmlDeck };
        }
      } else {
        const innerJsonText = extractJsonObjectFromText(innerText);
        if (innerJsonText) {
          try {
            const inner = JSON.parse(innerJsonText) as unknown;
            if (isValidArchidektDeckPayload(inner) && upstreamStatus === null) {
              return { kind: 'ok', data: inner };
            }
            const innerRecord =
              inner && typeof inner === 'object' ? (inner as Record<string, unknown>) : null;
            const innerErr = innerRecord ? extractRecordErrorMessage(innerRecord) : null;
            if (innerErr) {
              return {
                kind: 'upstream_error',
                status: upstreamStatus ?? 404,
                message: innerErr,
              };
            }
          } catch {
            // Fall through to status check
          }
        }
      }

      if (upstreamStatus !== null) {
        return {
          kind: 'upstream_error',
          status: upstreamStatus,
          message: sanitizeImportText(dataObj.warning ?? `Upstream HTTP ${upstreamStatus}`, 200),
        };
      }
      return { kind: 'not_archidekt_json', detail: 'relay response did not contain deck JSON' };
    }

    if (typeof record.code === 'number' && record.code >= 400) {
      const relayErr = extractRecordErrorMessage(record) ?? `Relay HTTP ${record.code}`;
      return {
        kind: 'upstream_error',
        status: record.code,
        message: relayErr,
      };
    }

    if (isValidArchidektDeckPayload(parsed)) {
      return { kind: 'ok', data: parsed };
    }

    const topErr = extractRecordErrorMessage(record);
    if (topErr) {
      return {
        kind: 'upstream_error',
        status: response.status >= 400 ? response.status : 404,
        message: topErr,
      };
    }
  }

  return { kind: 'not_archidekt_json', detail: 'unexpected JSON payload' };
}

async function fetchArchidektDeckData(deckId: string): Promise<ArchidektApiDeckResponse> {
  const proxyBase = getArchidektProxyBase();
  const primaryEndpoint = `${proxyBase}/decks/${deckId}/`;
  const relayEndpoint = `${ARCHIDEKT_PUBLIC_RELAY_BASE}/decks/${deckId}/`;

  let lastFailureDetail = 'network or CORS error';

  // Stage 1: Configured proxy (`VITE_ARCHIDEKT_PROXY_URL`) or Vite local dev `/api/archidekt` proxy
  let primaryResponse: Response | null = null;
  try {
    primaryResponse = await fetch(primaryEndpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  } catch (err) {
    lastFailureDetail = err instanceof Error ? err.message : 'network or CORS error';
  }

  if (primaryResponse) {
    const parsed = await parseArchidektResponseBody(primaryResponse);
    if (parsed.kind === 'ok') {
      return parsed.data;
    }
    if (parsed.kind === 'upstream_error') {
      throw new Error(
        `Archidekt returned HTTP ${parsed.status} for deck #${deckId}${parsed.message ? ` (${parsed.message})` : ''}. Make sure the deck is public, or use Extras → Export Deck → Text and paste it in the "Decklist Text" tab.`
      );
    }
    if (!primaryResponse.ok && primaryResponse.status !== 404) {
      lastFailureDetail = `HTTP ${primaryResponse.status}`;
    } else {
      // Static hosting SPA fallback (HTML 200 or 404 without proxy): transparently fall through to Stage 2
      lastFailureDetail = parsed.detail;
    }
  }

  // Stage 2: CORS-enabled read-only Archidekt API relay for static production hosting
  // (Only triggered when Stage 1 returned HTML SPA fallback or failed to connect — never on authoritative 401/403/404.)
  if (primaryEndpoint !== relayEndpoint) {
    try {
      const relayResponse = await fetch(relayEndpoint, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const parsedRelay = await parseArchidektResponseBody(relayResponse);
      if (parsedRelay.kind === 'ok') {
        return parsedRelay.data;
      }
      if (parsedRelay.kind === 'upstream_error') {
        throw new Error(
          `Archidekt returned HTTP ${parsedRelay.status} for deck #${deckId}${parsedRelay.message ? ` (${parsedRelay.message})` : ''}. Make sure the deck is public, or use Extras → Export Deck → Text and paste it in the "Decklist Text" tab.`
        );
      }
      lastFailureDetail = !relayResponse.ok ? `HTTP ${relayResponse.status}` : parsedRelay.detail;
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Archidekt returned HTTP')) {
        throw err;
      }
      if (err instanceof Error && err.message) {
        lastFailureDetail = err.message;
      }
    }
  }

  throw new Error(
    `Could not fetch Archidekt deck #${deckId} (${sanitizeImportText(lastFailureDetail, 200)}). Tip: In Archidekt, choose Extras → Export Deck → Text and paste it into the "Decklist Text" tab.`
  );
}

function buildFallbackCardFromArchidekt(item: ArchidektApiCardItem): CardData | undefined {
  const oracle = item.card?.oracleCard;
  if (!oracle?.name) return undefined;
  const name = normalizeCardLookupName(sanitizeImportText(oracle.name, 120));
  const superTypes = oracle.superTypes ?? [];
  const types = oracle.types ?? [];
  const subTypes = oracle.subTypes ?? [];
  const left = [...superTypes, ...types].join(' ');
  const typeLine = subTypes.length > 0 ? `${left} — ${subTypes.join(' ')}` : left || 'Card';
  const colorMap: Record<string, ManaColor> = {
    white: 'W',
    blue: 'U',
    black: 'B',
    red: 'R',
    green: 'G',
    w: 'W',
    u: 'U',
    b: 'B',
    r: 'R',
    g: 'G',
  };
  const mapColors = (arr?: string[]): ManaColor[] =>
    Array.from(
      new Set(
        (arr ?? [])
          .map((c) => colorMap[c.toLowerCase()])
          .filter((c): c is ManaColor => Boolean(c))
      )
    );

  const frontTypeLower = typeLine.split(/\s*\/\/\s*/)[0].toLowerCase();
  const oracleText = oracle.text ?? '';
  const hasPT =
    typeof oracle.power === 'string' &&
    oracle.power.trim() !== '' &&
    typeof oracle.toughness === 'string' &&
    oracle.toughness.trim() !== '';
  const isBackground = frontTypeLower.includes('legendary') && frontTypeLower.includes('background');
  const isVehicleOrSpacecraftCommander =
    frontTypeLower.includes('legendary') &&
    (/\bvehicle\b/.test(frontTypeLower) || /\bspacecraft\b/.test(frontTypeLower)) &&
    hasPT;
  const isOffBattlefieldCreature =
    frontTypeLower.includes('legendary') &&
    /isn't on the battlefield, it's a [^\n.]*\bcreature\b/i.test(oracleText);

  return {
    id: item.card?.uid ?? `archidekt-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    oracleId: oracle.uid ?? `archidekt-oracle-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name,
    manaCost: oracle.manaCost ?? '',
    cmc: typeof oracle.cmc === 'number' ? oracle.cmc : 0,
    typeLine,
    oracleText,
    colors: mapColors(oracle.colors),
    colorIdentity: mapColors(oracle.colorIdentity),
    keywords: [],
    power: oracle.power,
    toughness: oracle.toughness,
    loyalty: oracle.loyalty,
    imageUris: getScryfallImageUris(name),
    legalities: oracle.legalities ?? { commander: 'legal' },
    set: item.card?.edition?.editioncode ?? '',
    collectorNumber: item.card?.collectorNumber ?? '',
    layout: 'normal',
    canBeCommander:
      (frontTypeLower.includes('legendary') && frontTypeLower.includes('creature')) ||
      isVehicleOrSpacecraftCommander ||
      isOffBattlefieldCreature ||
      /\bcan be your commander\b/i.test(oracleText),
    isBackground: isBackground || undefined,
  };
}

function normalizeCategoryName(raw: string): string {
  // Strip Archidekt metadata braces such as `Commander{top}` or `Ramp{noDeck}`
  const withoutBraces = raw.replace(/\{[^}]*\}/g, '').trim();
  return sanitizeImportText(withoutBraces, 40);
}

function parseCategoryBracketList(bracketContents: string[]): {
  categories: string[];
  isCommander: boolean;
  isExcluded: boolean;
} {
  const categories: string[] = [];
  let isCommander = false;
  let isExcluded = false;

  for (const group of bracketContents) {
    const parts = group.split(',');
    for (const part of parts) {
      const hasNoDeckModifier = /\{noDeck\}/i.test(part);
      const clean = normalizeCategoryName(part);
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (EXCLUDED_CATEGORIES.has(lower) || hasNoDeckModifier) {
        isExcluded = true;
        continue;
      }
      if (COMMANDER_CATEGORIES.has(lower)) {
        isCommander = true;
        if (!categories.includes('Commander')) {
          categories.push('Commander');
        }
        continue;
      }
      if (!categories.includes(clean)) {
        categories.push(clean);
      }
    }
  }

  return { categories, isCommander, isExcluded };
}

interface ParsedLine {
  quantity: number;
  cardName: string;
  setCode?: string;
  collectorNumber?: string;
  categories: string[];
  isCommander: boolean;
  isExcluded: boolean;
}

function parseDeckTextLines(text: string): {
  parsedLines: ParsedLine[];
  skippedMaybeboardCount: number;
  unparsedLines: string[];
  detectedDeckName?: string;
} {
  const rawLines = text.split(/\r?\n/);
  const parsedLines: ParsedLine[] = [];
  const unparsedLines: string[] = [];
  let skippedMaybeboardCount = 0;

  let activeSectionCategory: string | null = null;
  let activeSectionIsCommander = false;
  let activeSectionIsExcluded = false;
  let inAboutSection = false;
  let detectedDeckName: string | undefined;

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Comment or section header starting with `//` (e.g. `// Ramp`, `// Commander (1)`, `// Companion`)
    if (line.startsWith('//')) {
      const stripped = line
        .replace(/^\/+\s*/, '')
        .replace(/\s*\(\d+\)\s*$/, '')
        .replace(/:$/, '');
      const header = sanitizeImportText(stripped, 40);
      if (header) {
        const lower = header.toLowerCase();
        inAboutSection = lower === 'about';
        activeSectionIsExcluded = EXCLUDED_CATEGORIES.has(lower);
        activeSectionIsCommander = COMMANDER_CATEGORIES.has(lower);
        activeSectionCategory =
          MAINBOARD_SECTION_NAMES.has(lower) || inAboutSection ? null : header;
      }
      continue;
    }

    // Section headers without a leading quantity (e.g. `COMMANDER:`, `Commander (1)`, `Companion`, `Sideboard`, `Ramp:`)
    if (!/^\d+\s*x?\s+/i.test(line)) {
      if (inAboutSection && /^name\s+(.+)$/i.test(line)) {
        const nameMatch = line.match(/^name\s+(.+)$/i);
        if (nameMatch?.[1]) {
          detectedDeckName = sanitizeImportText(nameMatch[1], 100);
        }
        continue;
      }
      const headerMatch = line.match(/^([A-Za-z][A-Za-z0-9 _&-]{0,39}?)(?:\s*\(\d+\))?:?$/);
      if (headerMatch) {
        const header = sanitizeImportText(headerMatch[1], 40);
        const lower = header.toLowerCase();
        if (
          line.endsWith(':') ||
          /\(\d+\)$/.test(line) ||
          COMMANDER_CATEGORIES.has(lower) ||
          EXCLUDED_CATEGORIES.has(lower) ||
          RECOGNIZED_BARE_SECTIONS.has(lower)
        ) {
          inAboutSection = lower === 'about';
          activeSectionIsExcluded = EXCLUDED_CATEGORIES.has(lower);
          activeSectionIsCommander = COMMANDER_CATEGORIES.has(lower);
          activeSectionCategory =
            MAINBOARD_SECTION_NAMES.has(lower) || inAboutSection ? null : header;
          continue;
        }
      }
      unparsedLines.push(sanitizeImportText(line, 60));
      continue;
    }

    inAboutSection = false;

    // Extract quantity prefix (`1x `, `1 `, `12x `)
    const qtyMatch = line.match(/^(\d{1,3})\s*x?\s+(.+)$/i);
    if (!qtyMatch) {
      unparsedLines.push(sanitizeImportText(line, 60));
      continue;
    }

    const quantity = Math.max(1, parseInt(qtyMatch[1], 10));
    let remainder = qtyMatch[2].trim();

    // Remove Archidekt color/status caret tags like `^Have,#37d67a^`
    remainder = remainder.replace(/\^[^^]*\^/g, '').trim();

    // Extract all `[Category]` / `[Commander{top}]` / `[Ramp,Artifacts]` tags
    const bracketMatches: string[] = [];
    remainder = remainder
      .replace(/\[([^\]]+)\]/g, (_full, inner: string) => {
        bracketMatches.push(inner);
        return '';
      })
      .trim();

    // Remove foil / etched / commander markers (`*F*`, `*E*`, `*F-E*`, `*CMDR*`, `#!Commander`, `<F>`, trailing `(F)`)
    const hasCmdrMarker = /\*CMDR\*/i.test(remainder) || /\s#!?commander\b/i.test(remainder);
    remainder = remainder
      .replace(/\*[A-Za-z0-9-]+\*/g, '')
      .replace(/\s#!?commander\b/gi, '')
      .replace(/\s<(?:F|E|Foil|Etched)>/gi, '')
      .replace(/\s\((?:F|E|Foil|Etched)\)\s*$/i, '')
      .trim();

    // Extract optional trailing set code & collector number before stripping:
    // `(cmm) 410`, `(CMR) 332a`, `(KHM) 168★`, `(STA) 10†`, `(PLST) ELD-303`, `(C19) 123/302`
    let setCode: string | undefined;
    let collectorNumber: string | undefined;
    const printMatch = remainder.match(
      /\s+\(([A-Za-z0-9_-]{2,8})\)(?:\s+([A-Za-z0-9★☆†‡Φφ*-]+)(?:\/\d+)?)?\s*$/
    );
    if (printMatch) {
      setCode = printMatch[1].toLowerCase();
      collectorNumber = printMatch[2] ? printMatch[2].replace(/\*$/, '★') : undefined;
      remainder = remainder.slice(0, printMatch.index).trim();
    }

    const cardName = normalizeCardLookupName(sanitizeImportText(remainder, 120));
    if (!cardName) {
      unparsedLines.push(sanitizeImportText(line, 60));
      continue;
    }

    const parsedBrackets = parseCategoryBracketList(bracketMatches);
    const isExcluded = parsedBrackets.isExcluded || activeSectionIsExcluded;
    if (isExcluded) {
      skippedMaybeboardCount += quantity;
      continue;
    }

    const isCommander = parsedBrackets.isCommander || activeSectionIsCommander || hasCmdrMarker;
    const categories = [...parsedBrackets.categories];
    if (categories.length === 0 && activeSectionCategory && !activeSectionIsCommander) {
      categories.push(activeSectionCategory);
    }
    if (isCommander && !categories.includes('Commander')) {
      categories.unshift('Commander');
    }

    parsedLines.push({
      quantity,
      cardName,
      setCode,
      collectorNumber,
      categories,
      isCommander,
      isExcluded: false,
    });
  }

  return { parsedLines, skippedMaybeboardCount, unparsedLines, detectedDeckName };
}

function mergeEntriesAndBuildResult(params: {
  name: string;
  parsedLines: ParsedLine[];
  resolvedMap: Record<string, CardData>;
  fallbackMap?: Record<string, CardData>;
  sourceUrl?: string;
  initialCategories?: string[];
  warnings: string[];
}): DeckImportResult {
  const commandersByKey = new Map<string, DeckCardEntry>();
  const cardsByKey = new Map<string, DeckCardEntry>();
  const categorySet = new Set<string>(
    (params.initialCategories ?? []).map((c) => normalizeCategoryName(c)).filter(Boolean)
  );
  const unresolvedSet = new Set<string>();

  for (const line of params.parsedLines) {
    const resolvedCard =
      params.resolvedMap[line.cardName] ??
      params.fallbackMap?.[line.cardName];

    const canonicalName = resolvedCard?.name ?? line.cardName;
    if (!resolvedCard) {
      unresolvedSet.add(line.cardName);
    }

    const entryCategories = line.categories.filter(Boolean);
    for (const c of entryCategories) {
      categorySet.add(c);
    }

    const key = canonicalName.toLowerCase();
    const targetMap = line.isCommander ? commandersByKey : cardsByKey;
    const existing = targetMap.get(key);

    if (existing) {
      existing.quantity += line.quantity;
      for (const c of entryCategories) {
        if (!existing.categories.includes(c)) existing.categories.push(c);
      }
      if (!existing.card && resolvedCard) {
        existing.card = resolvedCard;
        existing.scryfallId = resolvedCard.id;
      }
    } else {
      targetMap.set(key, {
        cardName: canonicalName,
        scryfallId: resolvedCard?.id,
        quantity: line.quantity,
        categories: entryCategories.length > 0 ? entryCategories : [line.isCommander ? 'Commander' : 'Uncategorized'],
        isCommander: line.isCommander,
        card: resolvedCard,
      });
    }
  }

  const unresolvedCards = Array.from(unresolvedSet);
  const warnings = [...params.warnings];
  if (unresolvedCards.length > 0) {
    warnings.push(
      `${unresolvedCards.length} card(s) could not be enriched from Scryfall and were imported with minimal metadata.`
    );
  }

  return {
    name: sanitizeImportText(params.name, 100) || 'Imported Commander Deck',
    commanders: Array.from(commandersByKey.values()),
    cards: Array.from(cardsByKey.values()),
    customCategories: Array.from(categorySet),
    sourceUrl: params.sourceUrl,
    unresolvedCards,
    warnings,
  };
}

export const archidektService = {
  extractArchidektDeckId,
  extractArchidektUsername,
  fetchArchidektProfileDecks,
  buildDeckFromImportResult,
  mergeRefreshedDeck,
  formatRefreshSummary,

  /**
   * Fetch and import a Commander deck directly from Archidekt by URL or numeric deck ID.
   * Uses the guarded `/api/archidekt` dev proxy (or `VITE_ARCHIDEKT_PROXY_URL` in production)
   * and gives a clear fallback suggestion to paste Archidekt text export if blocked by CORS.
   */
  async importFromArchidektUrl(urlOrId: string): Promise<DeckImportResult> {
    const deckId = extractArchidektDeckId(urlOrId);
    if (!deckId) {
      throw new Error(
        'Invalid Archidekt URL or deck ID. Provide an official https://archidekt.com/decks/<id> URL or numeric deck ID.'
      );
    }

    const data = await fetchArchidektDeckData(deckId);
    const rawItems = Array.isArray(data.cards) ? data.cards : [];

    // Preserve exact Archidekt page category metadata (includedInDeck, isPremier, canonical names & order)
    const categoryMetaByLower = new Map<
      string,
      { name: string; includedInDeck: boolean; isPremier: boolean }
    >();
    const orderedDeckCategories: string[] = [];

    for (const cat of data.categories ?? []) {
      const clean = normalizeCategoryName(cat.name ?? '');
      if (!clean) continue;
      const lower = clean.toLowerCase();
      const includedInDeck = cat.includedInDeck !== false;
      const isPremier = Boolean(cat.isPremier);
      categoryMetaByLower.set(lower, { name: clean, includedInDeck, isPremier });
      if (includedInDeck && !EXCLUDED_CATEGORIES.has(lower)) {
        orderedDeckCategories.push(clean);
      }
    }

    const isCategoryExcluded = (catName: string): boolean => {
      const lower = catName.toLowerCase();
      const meta = categoryMetaByLower.get(lower);
      if (meta) {
        if (!meta.includedInDeck) return true;
        // Even if Archidekt leaves Sideboard/Maybeboard marked includedInDeck=true in legacy decks,
        // keep standard non-mainboard zones excluded for 100-card Commander decks.
        return EXCLUDED_CATEGORIES.has(lower);
      }
      return EXCLUDED_CATEGORIES.has(lower);
    };

    const isCategoryCommander = (catName: string): boolean => {
      const lower = catName.toLowerCase();
      if (COMMANDER_CATEGORIES.has(lower)) return true;
      return Boolean(categoryMetaByLower.get(lower)?.isPremier);
    };

    const parsedLines: ParsedLine[] = [];
    const fallbackMap: Record<string, CardData> = {};
    const usedPrimaryCategories = new Set<string>();
    let skippedExcludedCount = 0;

    for (const item of rawItems) {
      const cardName = normalizeCardLookupName(
        sanitizeImportText(item.card?.oracleCard?.name ?? '', 120)
      );
      if (!cardName) continue;
      const quantity = Math.max(1, item.quantity ?? 1);
      const rawCats = (item.categories ?? [])
        .map((c) => {
          const clean = normalizeCategoryName(c);
          if (!clean) return '';
          return categoryMetaByLower.get(clean.toLowerCase())?.name ?? clean;
        })
        .filter(Boolean);

      // Follow Archidekt's page grouping rules:
      // - Skip cards whose primary category is excluded, or any card tagged with an explicit `includedInDeck: false` category.
      const primaryCat = rawCats[0];
      const hasExplicitNonDeckCat = rawCats.some(
        (c) => categoryMetaByLower.get(c.toLowerCase())?.includedInDeck === false
      );
      const isExcluded =
        hasExplicitNonDeckCat ||
        (primaryCat ? isCategoryExcluded(primaryCat) : false) ||
        (rawCats.length > 0 && rawCats.every((c) => isCategoryExcluded(c)));

      if (isExcluded) {
        skippedExcludedCount += quantity;
        continue;
      }

      const isCommander = rawCats.some((c) => isCategoryCommander(c));
      const categories = rawCats.filter((c) => !isCategoryExcluded(c));

      // On Archidekt's page, cards with no explicit custom category display under their primary card type.
      if (categories.length === 0 && !isCommander) {
        const defaultTypeCat = normalizeCategoryName(item.card?.oracleCard?.types?.[0] ?? '');
        if (defaultTypeCat && !isCategoryExcluded(defaultTypeCat)) {
          categories.push(defaultTypeCat);
        }
      }

      if (isCommander) {
        usedPrimaryCategories.add('Commander');
      } else if (categories[0]) {
        usedPrimaryCategories.add(categories[0]);
      }

      const fallbackCard = buildFallbackCardFromArchidekt(item);
      if (fallbackCard) {
        fallbackMap[cardName] = fallbackCard;
      }

      parsedLines.push({
        quantity,
        cardName,
        setCode: item.card?.edition?.editioncode?.toLowerCase(),
        collectorNumber: item.card?.collectorNumber,
        categories,
        isCommander,
        isExcluded: false,
      });
    }

    // Create the exact categories that actually appear on the Archidekt page (preserving Archidekt order,
    // without creating empty boxes for unused template categories).
    const activeOrderedCategories: string[] = [];
    for (const cat of orderedDeckCategories) {
      if (usedPrimaryCategories.has(cat) && !activeOrderedCategories.includes(cat)) {
        activeOrderedCategories.push(cat);
      }
    }
    for (const cat of usedPrimaryCategories) {
      if (!activeOrderedCategories.includes(cat)) {
        activeOrderedCategories.push(cat);
      }
    }

    const warnings: string[] = [];
    if (skippedExcludedCount > 0) {
      warnings.push(
        `Skipped ${skippedExcludedCount} card(s) from Maybeboard / Sideboard / non-deck categories.`
      );
    }

    const resolvedMap = await scryfallService.getCardsByLookupRequests(
      parsedLines.map((l) => ({
        name: l.cardName,
        set: l.setCode,
        collectorNumber: l.collectorNumber,
      }))
    );

    return mergeEntriesAndBuildResult({
      name: data.name ? sanitizeImportText(data.name, 100) : `Archidekt Deck #${deckId}`,
      parsedLines,
      resolvedMap,
      fallbackMap,
      sourceUrl: `https://archidekt.com/decks/${deckId}`,
      initialCategories: activeOrderedCategories,
      warnings,
    });
  },

  /**
   * Parse Archidekt text exports (`1x Sol Ring (cmm) 410 [Ramp]`, `[Commander{top}]`,
   * multi-category tags, Maybeboard filtering) as well as MTGO / Moxfield / Arena plain text.
   */
  async importFromArchidektText(text: string, deckName?: string): Promise<DeckImportResult> {
    if (!text || !text.trim()) {
      throw new Error('Decklist text is empty.');
    }

    const { parsedLines, skippedMaybeboardCount, unparsedLines, detectedDeckName } =
      parseDeckTextLines(text);
    const warnings: string[] = [];

    if (skippedMaybeboardCount > 0) {
      warnings.push(
        `Skipped ${skippedMaybeboardCount} card(s) marked as Maybeboard, Sideboard, or Companion.`
      );
    }
    if (unparsedLines.length > 0) {
      warnings.push(
        `Ignored ${unparsedLines.length} unrecognized line(s): ${unparsedLines.slice(0, 3).join('; ')}`
      );
    }

    const resolvedMap = await scryfallService.getCardsByLookupRequests(
      parsedLines.map((l) => ({
        name: l.cardName,
        set: l.setCode,
        collectorNumber: l.collectorNumber,
      }))
    );

    const inferredName =
      deckName?.trim() ||
      detectedDeckName ||
      (parsedLines.find((l) => l.isCommander)?.cardName
        ? `${parsedLines.find((l) => l.isCommander)?.cardName} — Imported`
        : 'Imported Commander Deck');

    return mergeEntriesAndBuildResult({
      name: inferredName,
      parsedLines,
      resolvedMap,
      warnings,
    });
  },

  /** Export a Deck into Archidekt-compatible text preserving commanders and custom categories. */
  exportDeckToArchidektText(deck: Deck): string {
    const lines: string[] = [];

    for (const cmd of deck.commanders) {
      const extraCats = cmd.categories
        .map((c) => sanitizeImportText(c, 40))
        .filter((c) => c && c.toLowerCase() !== 'commander');
      const tagList = ['Commander{top}', ...extraCats].join(',');
      lines.push(`${cmd.quantity}x ${cmd.cardName} [${tagList}]`);
    }

    const sortedCards = [...deck.cards].sort((a, b) => {
      const catA = a.categories[0] ?? 'Uncategorized';
      const catB = b.categories[0] ?? 'Uncategorized';
      if (catA !== catB) return catA.localeCompare(catB);
      return a.cardName.localeCompare(b.cardName);
    });

    for (const entry of sortedCards) {
      const cats = entry.categories
        .map((c) => sanitizeImportText(c, 40))
        .filter((c) => c && c.toLowerCase() !== 'uncategorized');
      if (cats.length > 0) {
        lines.push(`${entry.quantity}x ${entry.cardName} [${cats.join(',')}]`);
      } else {
        lines.push(`${entry.quantity}x ${entry.cardName}`);
      }
    }

    return lines.join('\n');
  },
};
