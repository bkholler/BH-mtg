import type { CardData, CardFace, CardImageUris, ManaColor } from '@/types';
import { getSampleCardByName, getScryfallImageUris, SAMPLE_CARDS_BY_NAME } from '@/data';

const SCRYFALL_API_BASE = 'https://api.scryfall.com';
const MTG_IO_API_BASE = 'https://api.magicthegathering.io/v1';
const IDB_NAME = 'bh-mtg-scryfall-cache';
const IDB_STORE = 'cards';
const IDB_PRINTS_STORE = 'printings';
const IDB_VERSION = 2;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const RATE_LIMIT_DELAY_MS = 100;
const MAX_CARD_PRINTINGS = 40;

/** Lookup hint preserving optional set + collector number from Archidekt/Moxfield exports. */
export interface CardLookupRequest {
  name: string;
  set?: string;
  collectorNumber?: string;
}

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

/**
 * Normalize punctuation, curly quotes, and split/DFC/Room/Adventure slash delimiters (`A / B` -> `A // B`),
 * while preserving single-face card names with embedded slashes such as `SP//dr, Piloted by Peni`.
 */
export function normalizeCardLookupName(rawName: string): string {
  return rawName
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+\/+\s+/g, ' // ')
    .replace(/([^\s/])\/([^\s/])/g, '$1 // $2')
    .replace(/([^\s/])\/\/([A-Z])/g, '$1 // $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripDiacritics(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const SAMPLE_CARDS_BY_ASCII = new Map<string, CardData>(
  Object.values(SAMPLE_CARDS_BY_NAME).flatMap((card) => {
    const entries: Array<[string, CardData]> = [
      [stripDiacritics(card.name).toLowerCase(), card],
    ];
    if (card.name.includes(' // ')) {
      entries.push([stripDiacritics(card.name.split(' // ')[0]).toLowerCase(), card]);
    }
    return entries;
  }),
);

function findBundledSampleCard(name: string): CardData | undefined {
  const normalized = normalizeCardLookupName(name);
  const direct = getSampleCardByName(normalized);
  if (direct) return direct;
  const asciiKey = stripDiacritics(normalized).toLowerCase();
  const byAscii = SAMPLE_CARDS_BY_ASCII.get(asciiKey);
  if (byAscii) return byAscii;
  if (normalized.includes(' // ')) {
    const front = normalized.split(' // ')[0].trim();
    return getSampleCardByName(front) ?? SAMPLE_CARDS_BY_ASCII.get(stripDiacritics(front).toLowerCase());
  }
  return undefined;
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

async function writeCachedCard(card: CardData, extraKeys: string[] = []): Promise<void> {
  const keySet = new Set<string>([
    normalizeCardKey(card.name),
    stripDiacritics(card.name).toLowerCase(),
  ]);
  if (card.name.includes(' // ')) {
    const front = card.name.split(' // ')[0].trim();
    keySet.add(normalizeCardKey(front));
    keySet.add(stripDiacritics(front).toLowerCase());
  }
  for (const extra of extraKeys) {
    if (!extra?.trim()) continue;
    keySet.add(normalizeCardKey(extra));
    keySet.add(stripDiacritics(extra).toLowerCase());
  }
  const keys = Array.from(keySet);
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
  flavor_name?: string;
  mana_cost?: string;
  type_line?: string;
  oracle_text?: string;
  colors?: string[];
  color_indicator?: string[];
  power?: string;
  toughness?: string;
  loyalty?: string;
  image_uris?: RawScryfallImageUris;
}

interface RawScryfallCard {
  id: string;
  oracle_id?: string;
  name: string;
  flavor_name?: string;
  mana_cost?: string;
  cmc?: number;
  type_line?: string;
  oracle_text?: string;
  colors?: string[];
  color_indicator?: string[];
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

function mergeColorsWithIndicator(colors?: string[], indicator?: string[]): ManaColor[] {
  const combined = [...filterManaColors(colors), ...filterManaColors(indicator)];
  return Array.from(new Set(combined));
}

function collectRawFlavorKeys(raw: RawScryfallCard): string[] {
  const extras: string[] = [];
  if (raw.flavor_name) extras.push(raw.flavor_name);
  const faceFlavors = (raw.card_faces ?? [])
    .map((f) => f.flavor_name?.trim())
    .filter((n): n is string => Boolean(n));
  if (faceFlavors.length > 0) {
    extras.push(faceFlavors[0]);
    if (faceFlavors.length > 1) {
      extras.push(faceFlavors.join(' // '));
    }
  }
  return extras;
}

/** Convert a raw Scryfall REST card JSON object into our canonical `CardData`. */
export function mapScryfallCard(raw: RawScryfallCard): CardData {
  const faces: CardFace[] | undefined = raw.card_faces?.map((face) => ({
    name: face.name,
    manaCost: face.mana_cost,
    typeLine: face.type_line ?? '',
    oracleText: face.oracle_text,
    colors: mergeColorsWithIndicator(face.colors, face.color_indicator),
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

  const frontTypeLower = (frontFace?.typeLine ?? typeLine.split(/\s*\/\/\s*/)[0] ?? '').toLowerCase();
  const frontOracleText = frontFace?.oracleText ?? oracleText;
  const oracleLower = oracleText.toLowerCase();
  const isBackground = frontTypeLower.includes('legendary') && frontTypeLower.includes('background');
  const hasChooseABackground = oracleLower.includes('choose a background');
  const partnerWithMatch =
    oracleText.match(/(?:^|\n)\s*partner with ([^(\n]+?)(?:\.?\s*\(|\.?$|\n)/i) ??
    oracleText.match(/partner with ([^(\n.]+)/i);
  const hasPartnerWith = partnerWithMatch ? partnerWithMatch[1].trim() : undefined;
  const hasPartnerVariant =
    /(?:^|\n)\s*partner\s*[—–-]\s*[^(\n.]+/i.test(oracleText) ||
    /(?:^|\n)\s*friends forever(\s*\(|$|\n)/i.test(oracleText) ||
    keywords.some((k) => /^partner\s*[—–-]/i.test(k) || k.toLowerCase() === 'friends forever');
  const hasPartner =
    !hasPartnerWith &&
    !hasPartnerVariant &&
    (/(^|\n)\s*partner(\s*\(|$|\n)/i.test(oracleText) ||
      (!oracleText.trim() && keywords.some((k) => k.toLowerCase() === 'partner')));

  const frontPower = frontFace?.power ?? raw.power;
  const frontToughness = frontFace?.toughness ?? raw.toughness;
  const hasFrontPT =
    typeof frontPower === 'string' &&
    frontPower.trim() !== '' &&
    typeof frontToughness === 'string' &&
    frontToughness.trim() !== '';
  const isFrontLegendaryVehicleOrSpacecraft =
    frontTypeLower.includes('legendary') &&
    (/\bvehicle\b/.test(frontTypeLower) || /\bspacecraft\b/.test(frontTypeLower)) &&
    hasFrontPT;
  const isOffBattlefieldLegendaryCreature =
    frontTypeLower.includes('legendary') &&
    /isn't on the battlefield, it's a [^\n.]*\bcreature\b/i.test(frontOracleText);

  const canBeCommander =
    (frontTypeLower.includes('legendary') && frontTypeLower.includes('creature')) ||
    isFrontLegendaryVehicleOrSpacecraft ||
    isOffBattlefieldLegendaryCreature ||
    /\bcan be your commander\b/i.test(frontOracleText);

  const topColors = mergeColorsWithIndicator(raw.colors, raw.color_indicator);

  return {
    id: raw.id,
    oracleId: raw.oracle_id ?? raw.id,
    name: raw.name,
    manaCost,
    cmc: typeof raw.cmc === 'number' ? raw.cmc : 0,
    typeLine,
    oracleText,
    colors: topColors.length > 0 ? topColors : (frontFace?.colors ?? []),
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

interface RawMtgIoCard {
  id?: string;
  multiverseid?: string | number;
  name?: string;
  manaCost?: string;
  cmc?: number;
  type?: string;
  text?: string;
  colors?: string[];
  colorIdentity?: string[];
  power?: string;
  toughness?: string;
  loyalty?: string;
  set?: string;
  number?: string;
  layout?: string;
  rarity?: string;
  imageUrl?: string;
  legalities?: Array<{ format?: string; legality?: string }>;
}

/**
 * Secondary non-Scryfall public REST fallback (`api.magicthegathering.io`) used ONLY when
 * Scryfall exact, fuzzy, and flavor-name lookups all fail or Scryfall is unreachable.
 */
async function fetchFromMtgApiFallback(cardName: string): Promise<CardData | null> {
  const cleaned = normalizeCardLookupName(cardName);
  const frontName = cleaned.includes(' // ') ? cleaned.split(' // ')[0].trim() : cleaned;
  if (!frontName) return null;

  try {
    const url = `${MTG_IO_API_BASE}/cards?name=${encodeURIComponent(`"${frontName}"`)}&pageSize=5`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const json = (await res.json()) as { cards?: RawMtgIoCard[] };
    const candidates = Array.isArray(json.cards) ? json.cards : [];
    if (candidates.length === 0) return null;

    const exact =
      candidates.find(
        (c) =>
          c.name &&
          stripDiacritics(c.name).toLowerCase() === stripDiacritics(frontName).toLowerCase() &&
          Boolean(c.imageUrl),
      ) ??
      candidates.find((c) => Boolean(c.imageUrl)) ??
      candidates[0];

    if (!exact?.name) return null;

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
    const mapColorList = (list?: string[]): ManaColor[] =>
      Array.from(
        new Set(
          (list ?? [])
            .map((v) => colorMap[v.trim().toLowerCase()])
            .filter((c): c is ManaColor => Boolean(c)),
        ),
      );

    const typeLine = exact.type ?? 'Card';
    const oracleText = exact.text ?? '';
    const frontLower = typeLine.toLowerCase();
    const oracleLower = oracleText.toLowerCase();
    const legalities: Record<string, string> = { commander: 'legal' };
    for (const entry of exact.legalities ?? []) {
      if (entry.format && entry.legality) {
        legalities[entry.format.toLowerCase()] = entry.legality.toLowerCase();
      }
    }

    const gathererHttps = exact.imageUrl ? exact.imageUrl.replace(/^http:\/\//i, 'https://') : undefined;
    const scryfallUris = getScryfallImageUris(exact.name);

    const hasFallbackPT =
      typeof exact.power === 'string' &&
      exact.power.trim() !== '' &&
      typeof exact.toughness === 'string' &&
      exact.toughness.trim() !== '';
    const isFallbackVehicleOrSpacecraft =
      frontLower.includes('legendary') &&
      (/\bvehicle\b/.test(frontLower) || /\bspacecraft\b/.test(frontLower)) &&
      hasFallbackPT;
    const isFallbackOffBattlefieldCreature =
      frontLower.includes('legendary') &&
      /isn't on the battlefield, it's a [^\n.]*\bcreature\b/i.test(oracleText);

    return {
      id: exact.id ?? `mtgio-${stripDiacritics(exact.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      oracleId: exact.id ?? `mtgio-oracle-${stripDiacritics(exact.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: exact.name,
      manaCost: exact.manaCost ?? '',
      cmc: typeof exact.cmc === 'number' ? exact.cmc : 0,
      typeLine,
      oracleText,
      colors: mapColorList(exact.colors),
      colorIdentity: mapColorList(exact.colorIdentity ?? exact.colors),
      keywords: [],
      power: exact.power,
      toughness: exact.toughness,
      loyalty: exact.loyalty,
      imageUris: gathererHttps
        ? {
            small: gathererHttps,
            normal: gathererHttps,
            large: gathererHttps,
            artCrop: scryfallUris.artCrop,
            borderCrop: gathererHttps,
          }
        : scryfallUris,
      legalities,
      set: (exact.set ?? '').toLowerCase(),
      collectorNumber: exact.number ?? '',
      layout: exact.layout ?? 'normal',
      rarity: exact.rarity?.toLowerCase(),
      canBeCommander:
        (frontLower.includes('legendary') && frontLower.includes('creature')) ||
        isFallbackVehicleOrSpacecraft ||
        isFallbackOffBattlefieldCreature ||
        oracleLower.includes('can be your commander'),
    };
  } catch {
    return null;
  }
}

/**
 * Multi-stage single-card resolver:
 * Scryfall exact -> Scryfall fuzzy -> Scryfall flavor_name (Universes Beyond/Secret Lair) -> MTG API fallback.
 */
async function resolveSingleMissingCard(rawName: string): Promise<CardData | null> {
  const normalized = normalizeCardLookupName(rawName);
  const frontFace = normalized.includes(' // ') ? normalized.split(' // ')[0].trim() : normalized;

  // 1. Scryfall exact -> fuzzy (handles diacritics, typos, split/room/adventure/DFC names)
  try {
    const exactUrl = `${SCRYFALL_API_BASE}/cards/named?exact=${encodeURIComponent(normalized)}`;
    let res = await enqueueScryfallFetch(() =>
      fetch(exactUrl, { headers: { Accept: 'application/json' } }),
    );
    if (res.status === 404 && normalized !== frontFace) {
      const fullFuzzyUrl = `${SCRYFALL_API_BASE}/cards/named?fuzzy=${encodeURIComponent(normalized)}`;
      res = await enqueueScryfallFetch(() =>
        fetch(fullFuzzyUrl, { headers: { Accept: 'application/json' } }),
      );
    }
    if (res.status === 404) {
      const fuzzyUrl = `${SCRYFALL_API_BASE}/cards/named?fuzzy=${encodeURIComponent(frontFace)}`;
      res = await enqueueScryfallFetch(() =>
        fetch(fuzzyUrl, { headers: { Accept: 'application/json' } }),
      );
    }
    if (res.ok) {
      const raw = (await res.json()) as RawScryfallCard;
      const card = mapScryfallCard(raw);
      await writeCachedCard(card, [rawName, normalized, ...collectRawFlavorKeys(raw)]);
      return card;
    }
  } catch {
    // Continue to flavor / secondary fallback
  }

  // 2. Scryfall flavor_name search (Godzilla / Dracula / Jurassic World / Marvel / Secret Lair reskins)
  try {
    const escaped = frontFace.replace(/"/g, '');
    const flavorQueries = [
      `flavor:"${escaped}"`,
      `!"${escaped}"`,
    ];
    for (const q of flavorQueries) {
      const flavorUrl = `${SCRYFALL_API_BASE}/cards/search?q=${encodeURIComponent(q)}&include_extras=true`;
      const flavorRes = await enqueueScryfallFetch(() =>
        fetch(flavorUrl, { headers: { Accept: 'application/json' } }),
      );
      if (flavorRes.ok) {
        const json = (await flavorRes.json()) as { data?: RawScryfallCard[] };
        const first = json.data?.[0];
        if (first) {
          const card = mapScryfallCard(first);
          await writeCachedCard(card, [rawName, normalized, ...collectRawFlavorKeys(first)]);
          return card;
        }
      }
    }
  } catch {
    // Continue to non-Scryfall fallback
  }

  // 3. Non-Scryfall public REST fallback (api.magicthegathering.io)
  const mtgIoCard = await fetchFromMtgApiFallback(normalized);
  if (mtgIoCard) {
    await writeCachedCard(mtgIoCard);
    return mtgIoCard;
  }

  return null;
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

  /** Look up a single card by name (cache -> sample catalog -> Scryfall exact/fuzzy/flavor -> MTG API fallback). */
  async getCardByName(name: string): Promise<CardData | null> {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const normalized = normalizeCardLookupName(trimmed);

    const cached = (await readCachedCard(trimmed)) ?? (await readCachedCard(normalized));
    if (cached) return cached;

    const sample = findBundledSampleCard(normalized);
    if (sample) {
      memoryCache.set(normalizeCardKey(trimmed), sample);
      memoryCache.set(normalizeCardKey(normalized), sample);
      return sample;
    }

    const resolved = await resolveSingleMissingCard(normalized);
    if (resolved) {
      memoryCache.set(normalizeCardKey(trimmed), resolved);
    }
    return resolved;
  },

  /**
   * Batch-resolve deck entries with optional set + collector number hints:
   * 1. Cache + accent-insensitive sample catalog
   * 2. Scryfall `/cards/collection` (up to 75 per POST, exact set+number when provided)
   * 3. Automatic retry for every `not_found` card via name, fuzzy, flavor_name (UB/SLD), and MTG API fallback!
   */
  async getCardsByLookupRequests(
    requests: CardLookupRequest[],
  ): Promise<Record<string, CardData>> {
    const deduped = new Map<string, CardLookupRequest>();
    for (const req of requests) {
      const origName = req.name.trim();
      if (!origName) continue;
      if (!deduped.has(origName)) {
        deduped.set(origName, {
          name: origName,
          set: req.set?.trim().toLowerCase() || undefined,
          collectorNumber: req.collectorNumber?.trim() || undefined,
        });
      }
    }

    const result: Record<string, CardData> = {};
    const missing: CardLookupRequest[] = [];

    for (const req of deduped.values()) {
      const normalized = normalizeCardLookupName(req.name);
      // If caller asked for a specific set+collectorNumber and we aren't matching a bundled card with that printing,
      // prefer cached/sample unless a distinct printing lookup is needed; keep offline/sample fast path for standard imports.
      const cached = (await readCachedCard(req.name)) ?? (await readCachedCard(normalized));
      if (cached) {
        result[req.name] = cached;
        continue;
      }
      const sample = findBundledSampleCard(normalized);
      if (sample) {
        memoryCache.set(normalizeCardKey(req.name), sample);
        memoryCache.set(normalizeCardKey(normalized), sample);
        result[req.name] = sample;
        continue;
      }
      missing.push(req);
    }

    if (missing.length === 0) {
      return result;
    }

    // Build lookup index by exact normalized name, ascii-stripped name, front face, and set+collector
    const registerMatchKeys = (req: CardLookupRequest, map: Map<string, string[]>) => {
      const normalized = normalizeCardLookupName(req.name);
      const keys = [
        normalizeCardKey(req.name),
        normalizeCardKey(normalized),
        stripDiacritics(normalized).toLowerCase(),
      ];
      if (normalized.includes(' // ')) {
        const front = normalized.split(' // ')[0].trim();
        keys.push(normalizeCardKey(front), stripDiacritics(front).toLowerCase());
      }
      if (req.set && req.collectorNumber) {
        keys.push(`print:${req.set.toLowerCase()}#${req.collectorNumber.toLowerCase()}`);
      }
      for (const k of keys) {
        const list = map.get(k) ?? [];
        if (!list.includes(req.name)) list.push(req.name);
        map.set(k, list);
      }
    };

    const missingIndex = new Map<string, string[]>();
    for (const req of missing) {
      registerMatchKeys(req, missingIndex);
    }

    const indexBatchResponse = async (payload: { data?: RawScryfallCard[] }) => {
      for (const raw of payload.data ?? []) {
        const card = mapScryfallCard(raw);
        const flavorKeys = collectRawFlavorKeys(raw);
        await writeCachedCard(card, flavorKeys);

        const keys = [
          normalizeCardKey(card.name),
          stripDiacritics(card.name).toLowerCase(),
        ];
        if (card.name.includes(' // ')) {
          const parts = card.name.split(' // ').map((p) => p.trim());
          for (const part of parts) {
            if (!part) continue;
            keys.push(normalizeCardKey(part), stripDiacritics(part).toLowerCase());
          }
        }
        for (const fk of flavorKeys) {
          keys.push(normalizeCardKey(fk), stripDiacritics(fk).toLowerCase());
        }
        if (card.set && card.collectorNumber) {
          keys.push(`print:${card.set.toLowerCase()}#${card.collectorNumber.toLowerCase()}`);
        }

        for (const key of keys) {
          const originals = missingIndex.get(key);
          if (originals) {
            for (const orig of originals) {
              result[orig] = card;
            }
          }
        }
        result[card.name] = card;
      }
    };

    const CHUNK_SIZE = 75;
    for (let i = 0; i < missing.length; i += CHUNK_SIZE) {
      const chunk = missing.slice(i, i + CHUNK_SIZE);
      try {
        const identifiers = chunk.map((req) =>
          req.set && req.collectorNumber
            ? { set: req.set, collector_number: req.collectorNumber }
            : { name: normalizeCardLookupName(req.name) },
        );
        const response = await enqueueScryfallFetch(() =>
          fetch(`${SCRYFALL_API_BASE}/cards/collection`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ identifiers }),
          }),
        );

        if (!response.ok) continue;
        const payload = (await response.json()) as { data?: RawScryfallCard[] };
        await indexBatchResponse(payload);
      } catch {
        // Fall through to batch name retry & per-card fallback resolver below
      }
    }

    // Batch name-only retry for cards whose specific (set, collector_number) printing missed (e.g. promo suffix 123★ / 123† / 0410 / PLST)
    const missedByPrint = missing.filter((req) => !result[req.name] && req.set && req.collectorNumber);
    for (let i = 0; i < missedByPrint.length; i += CHUNK_SIZE) {
      const chunk = missedByPrint.slice(i, i + CHUNK_SIZE);
      try {
        const identifiers = chunk.map((req) => ({ name: normalizeCardLookupName(req.name) }));
        const response = await enqueueScryfallFetch(() =>
          fetch(`${SCRYFALL_API_BASE}/cards/collection`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ identifiers }),
          }),
        );
        if (!response.ok) continue;
        const payload = (await response.json()) as { data?: RawScryfallCard[] };
        await indexBatchResponse(payload);
      } catch {
        // Fall through to per-card fallback resolver
      }
    }

    // Retry every still-unresolved card through exact-name -> fuzzy -> flavor_name -> MTG API fallback
    const stillUnresolved = missing.filter((req) => !result[req.name]);
    for (const req of stillUnresolved) {
      const recovered = await resolveSingleMissingCard(req.name);
      if (recovered) {
        result[req.name] = recovered;
        memoryCache.set(normalizeCardKey(req.name), recovered);
      }
    }

    return result;
  },

  /**
   * Batch-resolve many card names (IndexedDB cache -> sample catalog -> Scryfall `/cards/collection`
   * + fuzzy/flavor retries + non-Scryfall MTG API fallback).
   */
  async getCardsByNames(names: string[]): Promise<Record<string, CardData>> {
    return this.getCardsByLookupRequests(names.map((name) => ({ name })));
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
