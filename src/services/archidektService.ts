import type { CardData, Deck, DeckCardEntry, DeckImportResult, ManaColor } from '@/types';
import { getScryfallImageUris } from '@/data';
import { getArchidektProxyBase } from './firebaseClient';
import { normalizeCardLookupName, scryfallService } from './scryfallService';

const PURE_DECK_ID_REGEX = /^\d{1,12}$/;
const STRICT_ARCHIDEKT_URL_REGEX =
  /^https?:\/\/(?:www\.)?archidekt\.com\/decks\/(\d{1,12})(?:\/[A-Za-z0-9._~-]*)?\/?(?:\?[^#\s]*)?(?:#[^\s]*)?$/i;
const STRICT_DECK_PATH_REGEX = /^\/decks\/(\d{1,12})(?:\/[A-Za-z0-9._~-]*)?\/?$/;

const EXCLUDED_CATEGORIES = new Set([
  'maybeboard',
  'sideboard',
  'considering',
  'companion',
  'companions',
  'tokens',
  'token',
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
  if (trimmed.includes('..') || /%2e/i.test(trimmed) || /%2f/i.test(trimmed)) return null;

  if (PURE_DECK_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  if (!STRICT_ARCHIDEKT_URL_REGEX.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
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
  categories?: ArchidektApiCategory[];
  cards?: ArchidektApiCardItem[];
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

    const proxyBase = getArchidektProxyBase();
    const endpoint = `${proxyBase}/decks/${deckId}/`;

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'network or CORS error';
      throw new Error(
        `Could not fetch Archidekt deck #${deckId} (${detail}). Tip: In Archidekt, choose Extras → Export Deck → Text and paste it into the "Paste Archidekt Decklist Text" tab.`
      );
    }

    if (!response.ok) {
      throw new Error(
        `Archidekt returned HTTP ${response.status} for deck #${deckId}. Make sure the deck is public, or use Extras → Export Deck → Text and paste it in the "Paste Archidekt Decklist Text" tab.`
      );
    }

    const data = (await response.json()) as ArchidektApiDeckResponse;
    const rawItems = Array.isArray(data.cards) ? data.cards : [];
    const excludedCategoryNames = new Set<string>(EXCLUDED_CATEGORIES);
    const initialCategories: string[] = [];

    for (const cat of data.categories ?? []) {
      const clean = normalizeCategoryName(cat.name ?? '');
      if (!clean) continue;
      if (cat.includedInDeck === false) {
        excludedCategoryNames.add(clean.toLowerCase());
      } else if (!excludedCategoryNames.has(clean.toLowerCase())) {
        initialCategories.push(clean);
      }
    }

    const parsedLines: ParsedLine[] = [];
    const fallbackMap: Record<string, CardData> = {};
    let skippedExcludedCount = 0;

    for (const item of rawItems) {
      const cardName = normalizeCardLookupName(
        sanitizeImportText(item.card?.oracleCard?.name ?? '', 120)
      );
      if (!cardName) continue;
      const quantity = Math.max(1, item.quantity ?? 1);
      const rawCats = (item.categories ?? []).map(normalizeCategoryName).filter(Boolean);

      const isExcluded = rawCats.some((c) => excludedCategoryNames.has(c.toLowerCase()));
      if (isExcluded) {
        skippedExcludedCount += quantity;
        continue;
      }

      const isCommander = rawCats.some((c) => COMMANDER_CATEGORIES.has(c.toLowerCase()));
      const categories = rawCats.filter((c) => !excludedCategoryNames.has(c.toLowerCase()));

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
      initialCategories,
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
