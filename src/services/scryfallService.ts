import type { CardData, CardFace, CardImageUris, ManaColor } from '@/types';
import { getSampleCardByName, SAMPLE_CARDS_BY_NAME } from '@/data';

const SCRYFALL_API_BASE = 'https://api.scryfall.com';
const IDB_NAME = 'bh-mtg-scryfall-cache';
const IDB_STORE = 'cards';
const IDB_PRINTS_STORE = 'printings';
const IDB_VERSION = 2;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const RATE_LIMIT_DELAY_MS = 100;
const MAX_CARD_PRINTINGS = 40;

interface CachedCardRecord {
  key: string;
  card: CardData;
  cachedAt: number;
}

interface CachedPrintingsRecord {
  key: string;
  cards: CardData[];
  cachedAt: number;
}

const memoryCache = new Map<string, CardData>();
const printingsMemoryCache = new Map<string, { cards: CardData[]; cachedAt: number }>();
let idbPromise: Promise<IDBDatabase | null> | null = null;
let lastScryfallRequestAt = 0;
let requestQueue: Promise<unknown> = Promise.resolve();

/** Clear in-memory Scryfall caches (primarily for deterministic test isolation). */
export function clearScryfallCaches(): void {
  memoryCache.clear();
  printingsMemoryCache.clear();
}

function normalizeCardKey(name: string): string {
  return name.trim().toLowerCase();
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (idbPromise) return idbPromise;

  idbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(IDB_PRINTS_STORE)) {
          db.createObjectStore(IDB_PRINTS_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbPromise;
}

async function readCachedCard(name: string): Promise<CardData | null> {
  const key = normalizeCardKey(name);
  const mem = memoryCache.get(key);
  if (mem) return mem;

  const db = await openCacheDb();
  if (!db) return null;

  return new Promise<CardData | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const rec = req.result as CachedCardRecord | undefined;
        if (!rec || Date.now() - rec.cachedAt > CACHE_TTL_MS) {
          resolve(null);
          return;
        }
        memoryCache.set(key, rec.card);
        resolve(rec.card);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeCachedCard(card: CardData): Promise<void> {
  const keys = [normalizeCardKey(card.name)];
  if (card.name.includes(' // ')) {
    keys.push(normalizeCardKey(card.name.split(' // ')[0]));
  }
  for (const k of keys) {
    memoryCache.set(k, card);
  }

  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const now = Date.now();
      for (const key of keys) {
        const rec: CachedCardRecord = { key, card, cachedAt: now };
        store.put(rec);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function readCachedPrintings(cardName: string): Promise<CardData[] | null> {
  const key = normalizeCardKey(cardName);
  const mem = printingsMemoryCache.get(key);
  if (mem) {
    if (Date.now() - mem.cachedAt <= CACHE_TTL_MS) {
      return mem.cards;
    }
    printingsMemoryCache.delete(key);
  }

  const db = await openCacheDb();
  if (!db || !db.objectStoreNames.contains(IDB_PRINTS_STORE)) return null;

  return new Promise<CardData[] | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_PRINTS_STORE, 'readonly');
      const store = tx.objectStore(IDB_PRINTS_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const rec = req.result as CachedPrintingsRecord | undefined;
        if (!rec || !Array.isArray(rec.cards) || Date.now() - rec.cachedAt > CACHE_TTL_MS) {
          resolve(null);
          return;
        }
        printingsMemoryCache.set(key, { cards: rec.cards, cachedAt: rec.cachedAt });
        resolve(rec.cards);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeCachedPrintings(cardName: string, cards: CardData[]): Promise<void> {
  const key = normalizeCardKey(cardName);
  const now = Date.now();
  printingsMemoryCache.set(key, { cards, cachedAt: now });

  const db = await openCacheDb();
  if (!db || !db.objectStoreNames.contains(IDB_PRINTS_STORE)) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_PRINTS_STORE, 'readwrite');
      const store = tx.objectStore(IDB_PRINTS_STORE);
      const rec: CachedPrintingsRecord = { key, cards, cachedAt: now };
      store.put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Polite serialized Scryfall request queue respecting Scryfall's 50-100ms rate limit guideline. */
function enqueueScryfallFetch<T>(fn: () => Promise<T>): Promise<T> {
  const run = requestQueue.then(async () => {
    const elapsed = Date.now() - lastScryfallRequestAt;
    if (elapsed < RATE_LIMIT_DELAY_MS) {
      await new Promise((r) => setTimeout(r, RATE_LIMIT_DELAY_MS - elapsed));
    }
    lastScryfallRequestAt = Date.now();
    return fn();
  });
  requestQueue = run.catch(() => undefined);
  return run;
}

interface RawScryfallImageUris {
  small?: string;
  normal?: string;
  large?: string;
  png?: string;
  art_crop?: string;
  border_crop?: string;
}

interface RawScryfallFace {
  name: string;
  mana_cost?: string;
  type_line?: string;
  oracle_text?: string;
  colors?: string[];
  power?: string;
  toughness?: string;
  loyalty?: string;
  image_uris?: RawScryfallImageUris;
}

interface RawScryfallCard {
  id: string;
  oracle_id?: string;
  name: string;
  mana_cost?: string;
  cmc?: number;
  type_line?: string;
  oracle_text?: string;
  colors?: string[];
  color_identity?: string[];
  keywords?: string[];
  power?: string;
  toughness?: string;
  loyalty?: string;
  image_uris?: RawScryfallImageUris;
  card_faces?: RawScryfallFace[];
  legalities?: Record<string, string>;
  set?: string;
  collector_number?: string;
  layout?: string;
  produced_mana?: string[];
  rarity?: string;
  scryfall_uri?: string;
  edhrec_rank?: number;
}

function mapImageUris(raw?: RawScryfallImageUris): CardImageUris | undefined {
  if (!raw) return undefined;
  return {
    small: raw.small,
    normal: raw.normal,
    large: raw.large,
    png: raw.png,
    artCrop: raw.art_crop,
    borderCrop: raw.border_crop,
  };
}

function filterManaColors(arr?: string[]): ManaColor[] {
  if (!Array.isArray(arr)) return [];
  const valid = new Set<ManaColor>(['W', 'U', 'B', 'R', 'G', 'C']);
  return arr.filter((c): c is ManaColor => valid.has(c as ManaColor));
}

/** Convert a raw Scryfall REST card JSON object into our canonical `CardData`. */
export function mapScryfallCard(raw: RawScryfallCard): CardData {
  const faces: CardFace[] | undefined = raw.card_faces?.map((face) => ({
    name: face.name,
    manaCost: face.mana_cost,
    typeLine: face.type_line ?? '',
    oracleText: face.oracle_text,
    colors: filterManaColors(face.colors),
    power: face.power,
    toughness: face.toughness,
    loyalty: face.loyalty,
    imageUris: mapImageUris(face.image_uris),
  }));

  const frontFace = faces?.[0];
  const typeLine = raw.type_line ?? frontFace?.typeLine ?? '';
  const oracleText =
    raw.oracle_text ??
    (faces ? faces.map((f) => f.oracleText ?? '').filter(Boolean).join('\n//\n') : '');
  const manaCost = raw.mana_cost ?? frontFace?.manaCost ?? '';
  const imageUris = mapImageUris(raw.image_uris) ?? frontFace?.imageUris;
  const keywords = Array.isArray(raw.keywords) ? raw.keywords : [];

  const frontTypeLower = (frontFace?.typeLine ?? typeLine.split('//')[0] ?? '').toLowerCase();
  const oracleLower = oracleText.toLowerCase();
  const isBackground = frontTypeLower.includes('legendary') && frontTypeLower.includes('background');
  const hasChooseABackground = oracleLower.includes('choose a background');
  const partnerWithMatch = oracleText.match(/partner with ([^(\n.]+)/i);
  const hasPartnerWith = partnerWithMatch ? partnerWithMatch[1].trim() : undefined;
  const hasPartner =
    !hasPartnerWith &&
    (keywords.some((k) => k.toLowerCase() === 'partner') ||
      /(^|\n)\s*partner(\s*\(|$|\n)/i.test(oracleText));
  const canBeCommander =
    (frontTypeLower.includes('legendary') && frontTypeLower.includes('creature')) ||
    oracleLower.includes('can be your commander');

  return {
    id: raw.id,
    oracleId: raw.oracle_id ?? raw.id,
    name: raw.name,
    manaCost,
    cmc: typeof raw.cmc === 'number' ? raw.cmc : 0,
    typeLine,
    oracleText,
    colors: filterManaColors(raw.colors ?? frontFace?.colors),
    colorIdentity: filterManaColors(raw.color_identity),
    keywords,
    power: raw.power ?? frontFace?.power,
    toughness: raw.toughness ?? frontFace?.toughness,
    loyalty: raw.loyalty ?? frontFace?.loyalty,
    imageUris,
    cardFaces: faces,
    legalities: raw.legalities ?? { commander: 'legal' },
    set: raw.set ?? '',
    collectorNumber: raw.collector_number ?? '',
    layout: raw.layout ?? 'normal',
    producedMana: raw.produced_mana ? filterManaColors(raw.produced_mana) : undefined,
    rarity: raw.rarity,
    scryfallUri: raw.scryfall_uri,
    edhrecRank: raw.edhrec_rank,
    canBeCommander,
    hasPartner: hasPartner || undefined,
    hasPartnerWith,
    hasChooseABackground: hasChooseABackground || undefined,
    isBackground: isBackground || undefined,
  };
}

/** Local offline fallback search supporting common Scryfall tokens (`t:`, `c:`, `id<=`, `cmc<=`, `o:`). */
function searchSampleCatalog(
  query: string,
  page = 1,
  pageSize = 30
): { cards: CardData[]; hasMore: boolean; totalCards: number } {
  const tokens = query
    .trim()
    .toLowerCase()
    .match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];

  const allCards = Object.values(SAMPLE_CARDS_BY_NAME);
  const filtered = allCards.filter((card) => {
    for (const rawToken of tokens) {
      const token = rawToken.replace(/^"|"$/g, '');
      if (token.startsWith('t:') || token.startsWith('type:')) {
        const wanted = token.split(':')[1] ?? '';
        if (!card.typeLine.toLowerCase().includes(wanted)) return false;
      } else if (token.startsWith('o:') || token.startsWith('oracle:')) {
        const wanted = token.slice(token.indexOf(':') + 1).replace(/^"|"$/g, '');
        if (!card.oracleText.toLowerCase().includes(wanted)) return false;
      } else if (token.startsWith('id<=') || token.startsWith('ci<=')) {
        const allowed = new Set(token.slice(token.indexOf('<=') + 2).toUpperCase().split(''));
        if (card.colorIdentity.some((c) => c !== 'C' && !allowed.has(c))) return false;
      } else if (token.startsWith('c:') || token.startsWith('color:')) {
        const wanted = token.split(':')[1]?.toUpperCase().split('') ?? [];
        if (wanted.includes('C')) {
          if (card.colors.length > 0) return false;
        } else if (!wanted.every((c) => card.colors.includes(c as ManaColor))) {
          return false;
        }
      } else if (token.startsWith('cmc<=') || token.startsWith('mv<=')) {
        const limit = parseFloat(token.slice(token.indexOf('<=') + 2));
        if (!Number.isNaN(limit) && card.cmc > limit) return false;
      } else if (token.startsWith('cmc>=') || token.startsWith('mv>=')) {
        const limit = parseFloat(token.slice(token.indexOf('>=') + 2));
        if (!Number.isNaN(limit) && card.cmc < limit) return false;
      } else if (token.startsWith('cmc=') || token.startsWith('mv=')) {
        const target = parseFloat(token.slice(token.indexOf('=') + 1));
        if (!Number.isNaN(target) && card.cmc !== target) return false;
      } else if (token.startsWith('is:commander')) {
        if (!card.canBeCommander) return false;
      } else {
        const hay = `${card.name} ${card.typeLine} ${card.oracleText}`.toLowerCase();
        if (!hay.includes(token)) return false;
      }
    }
    return true;
  });

  const start = Math.max(0, (page - 1) * pageSize);
  const slice = filtered.slice(start, start + pageSize);
  return {
    cards: slice,
    hasMore: start + pageSize < filtered.length,
    totalCards: filtered.length,
  };
}

export const scryfallService = {
  /**
   * Search live Scryfall `/cards/search` with polite rate limiting & IndexedDB caching.
   * Gracefully falls back to searching `SAMPLE_CARDS_BY_NAME` when offline.
   */
  async searchCards(
    query: string,
    page = 1
  ): Promise<{ cards: CardData[]; hasMore: boolean; totalCards: number }> {
    const trimmed = query.trim();
    if (!trimmed) {
      return searchSampleCatalog('', page);
    }

    try {
      const url = `${SCRYFALL_API_BASE}/cards/search?q=${encodeURIComponent(trimmed)}&page=${Math.max(1, page)}`;
      const response = await enqueueScryfallFetch(() =>
        fetch(url, { headers: { Accept: 'application/json' } })
      );

      if (response.status === 404) {
        // Scryfall returns 404 when a valid search matches zero cards
        return { cards: [], hasMore: false, totalCards: 0 };
      }
      if (!response.ok) {
        return searchSampleCatalog(trimmed, page);
      }

      const json = (await response.json()) as {
        data?: RawScryfallCard[];
        has_more?: boolean;
        total_cards?: number;
      };
      const cards = (json.data ?? []).map(mapScryfallCard);
      await Promise.all(cards.map((c) => writeCachedCard(c)));
      return {
        cards,
        hasMore: Boolean(json.has_more),
        totalCards: typeof json.total_cards === 'number' ? json.total_cards : cards.length,
      };
    } catch {
      return searchSampleCatalog(trimmed, page);
    }
  },

  /** Look up a single card by exact name (IndexedDB cache -> sample catalog -> live Scryfall). */
  async getCardByName(name: string): Promise<CardData | null> {
    const trimmed = name.trim();
    if (!trimmed) return null;

    const cached = await readCachedCard(trimmed);
    if (cached) return cached;

    const sample = getSampleCardByName(trimmed);
    if (sample) {
      memoryCache.set(normalizeCardKey(trimmed), sample);
      return sample;
    }

    try {
      const exactUrl = `${SCRYFALL_API_BASE}/cards/named?exact=${encodeURIComponent(trimmed)}`;
      let res = await enqueueScryfallFetch(() =>
        fetch(exactUrl, { headers: { Accept: 'application/json' } })
      );
      if (res.status === 404) {
        const fuzzyUrl = `${SCRYFALL_API_BASE}/cards/named?fuzzy=${encodeURIComponent(trimmed)}`;
        res = await enqueueScryfallFetch(() =>
          fetch(fuzzyUrl, { headers: { Accept: 'application/json' } })
        );
      }
      if (!res.ok) return null;
      const raw = (await res.json()) as RawScryfallCard;
      const card = mapScryfallCard(raw);
      await writeCachedCard(card);
      return card;
    } catch {
      return null;
    }
  },

  /**
   * Batch-resolve many card names (IndexedDB cache -> sample catalog -> Scryfall `/cards/collection`
   * in chunks of up to 75 cards per request).
   */
  async getCardsByNames(names: string[]): Promise<Record<string, CardData>> {
    const uniqueNames = Array.from(
      new Set(names.map((n) => n.trim()).filter((n) => n.length > 0))
    );
    const result: Record<string, CardData> = {};
    const missing: string[] = [];

    for (const name of uniqueNames) {
      const cached = await readCachedCard(name);
      if (cached) {
        result[name] = cached;
        continue;
      }
      const sample = getSampleCardByName(name);
      if (sample) {
        memoryCache.set(normalizeCardKey(name), sample);
        result[name] = sample;
        continue;
      }
      missing.push(name);
    }

    if (missing.length === 0) {
      return result;
    }

    // Batch missing cards via Scryfall /cards/collection (max 75 identifiers per POST)
    const missingByLower = new Map<string, string[]>();
    for (const original of missing) {
      const lower = normalizeCardKey(original);
      const list = missingByLower.get(lower) ?? [];
      list.push(original);
      missingByLower.set(lower, list);
    }

    const CHUNK_SIZE = 75;
    for (let i = 0; i < missing.length; i += CHUNK_SIZE) {
      const chunk = missing.slice(i, i + CHUNK_SIZE);
      try {
        const response = await enqueueScryfallFetch(() =>
          fetch(`${SCRYFALL_API_BASE}/cards/collection`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              identifiers: chunk.map((name) => ({ name })),
            }),
          })
        );

        if (!response.ok) continue;

        const payload = (await response.json()) as { data?: RawScryfallCard[] };
        for (const raw of payload.data ?? []) {
          const card = mapScryfallCard(raw);
          await writeCachedCard(card);

          const fullKey = normalizeCardKey(card.name);
          const frontKey = card.name.includes(' // ')
            ? normalizeCardKey(card.name.split(' // ')[0])
            : '';

          for (const key of [fullKey, frontKey].filter(Boolean)) {
            const originals = missingByLower.get(key);
            if (originals) {
              for (const orig of originals) {
                result[orig] = card;
              }
            }
          }
          result[card.name] = card;
        }
      } catch {
        // Network offline: leave unresolved cards out so caller can report them cleanly
      }
    }

    return result;
  },

  /** Autocomplete card names via Scryfall `/cards/autocomplete`, falling back to sample catalog. */
  async autocompleteCardNames(query: string): Promise<string[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];

    try {
      const url = `${SCRYFALL_API_BASE}/cards/autocomplete?q=${encodeURIComponent(trimmed)}`;
      const res = await enqueueScryfallFetch(() =>
        fetch(url, { headers: { Accept: 'application/json' } })
      );
      if (res.ok) {
        const json = (await res.json()) as { data?: string[] };
        if (Array.isArray(json.data) && json.data.length > 0) {
          return json.data;
        }
      }
    } catch {
      // Fall through to local sample catalog
    }

    const lower = trimmed.toLowerCase();
    return Object.keys(SAMPLE_CARDS_BY_NAME)
      .filter((name) => name.toLowerCase().includes(lower))
      .slice(0, 20);
  },

  /**
   * Fetch alternative art & set printings for a card via Scryfall
   * (`unique=prints&order=released`, up to 40 printings), cached per normalized card
   * name in IndexedDB (7d TTL) + in-memory map, with graceful offline fallback to
   * the bundled sample catalog or cached card entry.
   */
  async getCardPrintings(cardName: string): Promise<CardData[]> {
    const trimmed = cardName.trim();
    if (!trimmed) return [];

    const cachedPrintings = await readCachedPrintings(trimmed);
    if (cachedPrintings && cachedPrintings.length > 0) {
      return cachedPrintings;
    }

    const fallbackOffline = async (): Promise<CardData[]> => {
      const sample = getSampleCardByName(trimmed);
      if (sample) return [sample];
      const cachedSingle = await readCachedCard(trimmed);
      return cachedSingle ? [cachedSingle] : [];
    };

    try {
      const escapedName = trimmed.replace(/"/g, '');
      const query = `!"${escapedName}"`;
      const url = `${SCRYFALL_API_BASE}/cards/search?q=${encodeURIComponent(query)}&unique=prints&order=released`;

      const response = await enqueueScryfallFetch(() =>
        fetch(url, { headers: { Accept: 'application/json' } })
      );

      if (!response.ok) {
        return fallbackOffline();
      }

      const json = (await response.json()) as { data?: RawScryfallCard[] };
      const mapped = (json.data ?? []).map(mapScryfallCard);

      // Deduplicate by printing id and prefer printings that carry image artwork
      const seenIds = new Set<string>();
      const unique: CardData[] = [];
      for (const card of mapped) {
        if (!card.id || seenIds.has(card.id)) continue;
        seenIds.add(card.id);
        unique.push(card);
      }

      const withImages = unique.filter((c) => Boolean(c.imageUris?.normal || c.imageUris?.artCrop));
      const printings = (withImages.length > 0 ? withImages : unique).slice(0, MAX_CARD_PRINTINGS);

      if (printings.length === 0) {
        return fallbackOffline();
      }

      await writeCachedPrintings(trimmed, printings);
      return printings;
    } catch {
      return fallbackOffline();
    }
  },
};
