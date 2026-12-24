import type { CardData, Deck, DeckCardEntry, ManaColor } from '@/types';

const WUBRG: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'] as const;

const EXCLUDED_MAINBOARD_CATEGORIES = new Set([
  'sideboard',
  'maybeboard',
  'considering',
  'companion',
  'outside the game',
]);

const IDENTITY_RESTRICTED_SOURCE_NAMES = new Set([
  'command tower',
  'arcane signet',
  'path of ancestry',
  "commander's sphere",
  'opal palace',
]);

const BASIC_FETCH_LAND_NAMES = new Set([
  'evolving wilds',
  'terramorphic expanse',
  'fabled passage',
  'prismatic vista',
  'myriad landscape',
  'shire terrace',
  'promising vein',
  'escape tunnel',
  'ash barrens',
]);

const NAMED_DUAL_FETCH_COLORS: Record<string, ManaColor[]> = {
  'flooded strand': ['W', 'U'],
  'polluted delta': ['U', 'B'],
  'bloodstained mire': ['B', 'R'],
  'wooded foothills': ['R', 'G'],
  'windswept heath': ['G', 'W'],
  'marsh flats': ['W', 'B'],
  'scalding tarn': ['U', 'R'],
  'verdant catacombs': ['B', 'G'],
  'arid mesa': ['R', 'W'],
  'misty rainforest': ['G', 'U'],
  'brokers hideout': ['G', 'W', 'U'],
  'obscura storefront': ['W', 'U', 'B'],
  'maestros theater': ['U', 'B', 'R'],
  'riveteers overlook': ['B', 'R', 'G'],
  'cabaretti courtyard': ['R', 'G', 'W'],
  'perilous landscape': ['W', 'B', 'R'],
  'sheltering landscape': ['R', 'G', 'W'],
  'bountiful landscape': ['G', 'U', 'B'],
  'contaminated landscape': ['W', 'U', 'B'],
  'deceptive landscape': ['W', 'B', 'G'],
  'foreboding landscape': ['B', 'R', 'G'],
  'seething landscape': ['B', 'R', 'G'],
  'shattered landscape': ['U', 'R', 'W'],
  'tranquil landscape': ['G', 'W', 'U'],
  'twisted landscape': ['U', 'B', 'R'],
};

export interface SampleHandCard {
  uid: string;
  cardName: string;
  isLand: boolean;
  cmc: number;
  manaCost: string;
  colors: ManaColor[];
  producedColors: ManaColor[];
  typeLine: string;
  card?: CardData;
}

export interface SampleHandState {
  seed: number;
  hand: SampleHandCard[];
  library: SampleHandCard[];
  bottomed: SampleHandCard[];
  mulliganCount: number;
  freeFirstMulligan: boolean;
  cardsToBottom: number;
  hasKept: boolean;
  turnDraws: number;
  totalDeckSize: number;
  landCount: number;
  commanderNames: string[];
}

export interface ColorCurveOdds {
  color: ManaColor;
  sources: number;
  cardsRequiringColor: number;
  /** Probability of >= 1 source in opening 7 (Turn 1) */
  pTurn1: number;
  /** Probability of >= 1 source by Turn 2 (8 cards seen) */
  pTurn2: number;
  /** Probability of >= 1 source by Turn 3 (9 cards seen) */
  pTurn3: number;
  /** Probability of >= 1 source by Turn 4 (10 cards seen) */
  pTurn4: number;
}

export interface OpeningHandOdds {
  librarySize: number;
  landCount: number;
  nonLandCount: number;
  averageNonLandCmc: number;
  /** Exact hypergeometric probability of >= 2 lands in opening 7 cards (Turn 1). */
  pAtLeast2LandsOpening7: number;
  /** Exact hypergeometric probability of >= 3 lands in 9 cards seen (Turn 3). */
  pAtLeast3LandsByTurn3: number;
  /** Exact hypergeometric probability of >= 4 lands in 10 cards seen (Turn 4). */
  pAtLeast4LandsByTurn4: number;
  /** Exact opening-7 land count distribution (0 through 7). */
  openingLandDistribution: Array<{ lands: number; probability: number }>;
  /** Per-color W/U/B/R/G pip source availability across Turns 1–4. */
  colorOdds: ColorCurveOdds[];
}

/**
 * Deterministic 32-bit seeded PRNG (Mulberry32).
 * Purely deterministic — identical seeds always produce identical shuffles.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic Fisher-Yates shuffle returning a new array without mutating input. */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const result = items.slice();
  const rng = mulberry32(seed);
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

function isExcludedCategoryEntry(entry: DeckCardEntry): boolean {
  return (entry.categories ?? []).some((cat) =>
    EXCLUDED_MAINBOARD_CATEGORIES.has(cat.trim().toLowerCase()),
  );
}

/**
 * Determines whether a deck entry counts as an opening-hand playable land.
 * - Front-face lands and `modal_dfc` cards with a land back face count as lands.
 * - Transform DFCs (`layout: 'transform'`) whose front face is NOT a land
 *   (e.g. Growing Rites of Itlimoc, Search for Azcanta, Treasure Map) do NOT count as lands!
 */
function isLandEntry(entry: DeckCardEntry): boolean {
  const card = entry.card;
  if (!card) {
    return (entry.categories ?? []).some((c) => {
      const lower = c.trim().toLowerCase();
      return lower === 'lands' || lower === 'land';
    });
  }

  const layout = (card.layout ?? '').toLowerCase();
  const frontTypeLine = card.cardFaces?.[0]?.typeLine || card.typeLine || '';
  if (/\bland\b/i.test(frontTypeLine)) {
    return true;
  }

  // Only modal DFCs can be played directly as their back-face land from opening hand
  if (layout === 'modal_dfc') {
    return Boolean(card.cardFaces?.some((f) => /\bland\b/i.test(f.typeLine)));
  }

  // Transform / reversible / meld DFCs with non-land front face are spells, not opening-hand lands
  if (layout === 'transform' || (card.cardFaces && card.cardFaces.length > 1)) {
    return false;
  }

  return /\bland\b/i.test(card.typeLine || '');
}

function extractDeckIdentity(deck: Deck): ManaColor[] {
  const set = new Set<ManaColor>();
  for (const col of deck.colorIdentity ?? []) {
    if (WUBRG.includes(col)) set.add(col);
  }
  for (const cmd of deck.commanders) {
    for (const col of cmd.card?.colorIdentity ?? cmd.card?.colors ?? []) {
      if (WUBRG.includes(col)) set.add(col);
    }
  }
  if (set.size === 0) {
    for (const entry of deck.cards) {
      if (entry.isCommander || isExcludedCategoryEntry(entry)) continue;
      for (const col of entry.card?.colorIdentity ?? entry.card?.colors ?? []) {
        if (WUBRG.includes(col)) set.add(col);
      }
    }
  }
  return WUBRG.filter((c) => set.has(c));
}

function extractBasicLandColorsInDeck(deck: Deck): ManaColor[] {
  const found = new Set<ManaColor>();
  for (const entry of deck.cards) {
    if (entry.isCommander || isExcludedCategoryEntry(entry)) continue;
    const typeLine = (entry.card?.typeLine ?? '').toLowerCase();
    const nameLower = entry.cardName.trim().toLowerCase();
    const isBasic = /\bbasic\b/.test(typeLine) || ['plains', 'island', 'swamp', 'mountain', 'forest'].includes(nameLower);
    if (!isBasic) continue;
    if (/\bplains\b/.test(typeLine) || nameLower === 'plains') found.add('W');
    if (/\bisland\b/.test(typeLine) || nameLower === 'island') found.add('U');
    if (/\bswamp\b/.test(typeLine) || nameLower === 'swamp') found.add('B');
    if (/\bmountain\b/.test(typeLine) || nameLower === 'mountain') found.add('R');
    if (/\bforest\b/.test(typeLine) || nameLower === 'forest') found.add('G');
  }
  return WUBRG.filter((c) => found.has(c));
}

function extractManaPipColors(manaCost?: string): ManaColor[] {
  if (!manaCost) return [];
  const matches = manaCost.match(/\{[^}]+\}/g);
  if (!matches) return [];
  const found = new Set<ManaColor>();
  for (const token of matches) {
    const inner = token.slice(1, -1).toUpperCase();
    for (const col of WUBRG) {
      if (inner === col || inner.split('/').includes(col)) {
        found.add(col);
      }
    }
  }
  return WUBRG.filter((c) => found.has(c));
}

function getRelevantFaceTexts(card?: CardData): { typeLines: string; oracleText: string } {
  if (!card) return { typeLines: '', oracleText: '' };
  const layout = (card.layout ?? '').toLowerCase();
  if (card.cardFaces && card.cardFaces.length > 0) {
    // For modal DFCs, either face can be played directly; for transform DFCs, only front face is castable from opening hand
    const faces = layout === 'modal_dfc' ? card.cardFaces : [card.cardFaces[0]];
    const faceTypes = faces.map((f) => f.typeLine || '').filter(Boolean).join(' // ');
    const faceOracle = faces.map((f) => f.oracleText || '').filter(Boolean).join('\n');
    return {
      typeLines: faceTypes || card.typeLine || '',
      oracleText: card.oracleText || faceOracle,
    };
  }
  return {
    typeLines: card.typeLine || '',
    oracleText: card.oracleText || '',
  };
}

function extractProducedManaColors(
  entry: DeckCardEntry,
  deckIdentity: ManaColor[],
  basicLandColors: ManaColor[],
): ManaColor[] {
  const card = entry.card;
  const found = new Set<ManaColor>();
  const identitySet = new Set<ManaColor>(deckIdentity);
  const anyColorFallback = deckIdentity.length > 0 ? deckIdentity : [...WUBRG];
  const basicFetchFallback =
    basicLandColors.length > 0 ? basicLandColors : anyColorFallback;

  const { typeLines, oracleText } = getRelevantFaceTexts(card);
  const typeLineLower = typeLines.toLowerCase();
  const oracleLower = oracleText.toLowerCase();
  const nameLower = entry.cardName.trim().toLowerCase();

  const isIdentityRestricted =
    IDENTITY_RESTRICTED_SOURCE_NAMES.has(nameLower) ||
    /any color in your commander/i.test(oracleLower);

  // For transform DFCs whose front face isn't a land/mana-producer, do not inherit back-face producedMana
  const isTransformNonLandFront =
    (card?.layout ?? '').toLowerCase() === 'transform' && !isLandEntry(entry);

  if (card?.producedMana && card.producedMana.length > 0 && !isTransformNonLandFront) {
    for (const col of card.producedMana) {
      if (!WUBRG.includes(col)) continue;
      if (isIdentityRestricted && identitySet.size > 0 && !identitySet.has(col)) continue;
      found.add(col);
    }
  }

  if (/\bplains\b/.test(typeLineLower) || nameLower === 'plains') found.add('W');
  if (/\bisland\b/.test(typeLineLower) || nameLower === 'island') found.add('U');
  if (/\bswamp\b/.test(typeLineLower) || nameLower === 'swamp') found.add('B');
  if (/\bmountain\b/.test(typeLineLower) || nameLower === 'mountain') found.add('R');
  if (/\bforest\b/.test(typeLineLower) || nameLower === 'forest') found.add('G');

  // Named dual/tri fetchlands
  if (NAMED_DUAL_FETCH_COLORS[nameLower]) {
    for (const col of NAMED_DUAL_FETCH_COLORS[nameLower]) {
      found.add(col);
    }
  }

  // Named universal basic fetchlands (Evolving Wilds, Terramorphic Expanse, Fabled Passage, etc.)
  if (BASIC_FETCH_LAND_NAMES.has(nameLower)) {
    for (const col of basicFetchFallback) {
      found.add(col);
    }
  }

  // Oracle-text fetchland detection ("search your library for a Plains or Island card", "search your library for a basic land")
  if (isLandEntry(entry) && /search your library for/i.test(oracleLower)) {
    const searchClauses = oracleLower.match(/search your library for[^.\n]+/gi) ?? [];
    for (const clause of searchClauses) {
      let matchedSubtype = false;
      if (/\bplains\b/.test(clause)) { found.add('W'); matchedSubtype = true; }
      if (/\bisland\b/.test(clause)) { found.add('U'); matchedSubtype = true; }
      if (/\bswamp\b/.test(clause)) { found.add('B'); matchedSubtype = true; }
      if (/\bmountain\b/.test(clause)) { found.add('R'); matchedSubtype = true; }
      if (/\bforest\b/.test(clause)) { found.add('G'); matchedSubtype = true; }
      if (!matchedSubtype && /\bbasic\s+land\b/.test(clause)) {
        for (const col of basicFetchFallback) {
          found.add(col);
        }
      }
    }
  }

  // Commander rainbow lands / mana rocks / oracle text
  if (
    isIdentityRestricted ||
    nameLower === 'exotic orchard' ||
    nameLower === 'city of brass' ||
    nameLower === 'mana confluence' ||
    nameLower === 'reflecting pool' ||
    /add one mana of any (color|type)/i.test(oracleLower)
  ) {
    for (const col of anyColorFallback) found.add(col);
  }

  // Parse explicit `Add {W}`, `Add {U} or {B}`, etc. from oracleText (skip expensive non-ramp spells)
  if (card && !isTransformNonLandFront && (isLandEntry(entry) || (card.cmc <= 3 && /\badd\b/i.test(oracleLower)))) {
    const addClauses = oracleLower.match(/add\s+[^.\n]+/gi) ?? [];
    for (const clause of addClauses) {
      for (const col of WUBRG) {
        if (clause.includes(`{${col.toLowerCase()}}`)) {
          if (isIdentityRestricted && identitySet.size > 0 && !identitySet.has(col)) continue;
          found.add(col);
        }
      }
    }
  }

  return WUBRG.filter((c) => found.has(c));
}

/**
 * Expands a Commander `Deck` into its individual non-commander mainboard library cards
 * (typically 99 cards, or 98 with partner/background commanders), excluding sideboard/maybeboard/considering/companion entries.
 */
export function expandDeckLibrary(deck: Deck): SampleHandCard[] {
  const deckIdentity = extractDeckIdentity(deck);
  const basicLandColors = extractBasicLandColorsInDeck(deck);
  const expanded: SampleHandCard[] = [];
  let index = 0;

  for (const entry of deck.cards) {
    if (entry.isCommander || isExcludedCategoryEntry(entry)) continue;
    const qty = Math.max(0, Math.floor(entry.quantity || 0));
    const isLand = isLandEntry(entry);
    const cmc = isLand ? 0 : Math.max(0, Number(entry.card?.cmc ?? 0) || 0);
    const manaCost = entry.card?.manaCost || entry.card?.cardFaces?.[0]?.manaCost || '';
    const pipColors = extractManaPipColors(manaCost);
    const cardColors: ManaColor[] =
      pipColors.length > 0
        ? pipColors
        : (entry.card?.colors ?? []).filter((c): c is ManaColor => WUBRG.includes(c));
    const producedColors = extractProducedManaColors(entry, deckIdentity, basicLandColors);
    const { typeLines } = getRelevantFaceTexts(entry.card);
    const typeLine = typeLines || (isLand ? 'Land' : '');

    for (let copy = 0; copy < qty; copy += 1) {
      expanded.push({
        uid: `sh-${index}-${copy}`,
        cardName: entry.cardName,
        isLand,
        cmc,
        manaCost,
        colors: cardColors,
        producedColors,
        typeLine,
        card: entry.card,
      });
      index += 1;
    }
  }

  return expanded;
}

/** Computes ln(C(n, k)) accurately without factorial overflow for arbitrary deck sizes. */
function logChoose(n: number, k: number): number {
  if (k < 0 || k > n) return -Infinity;
  if (k === 0 || k === n) return 0;
  const m = Math.min(k, n - k);
  let sum = 0;
  for (let i = 1; i <= m; i += 1) {
    sum += Math.log(n - m + i) - Math.log(i);
  }
  return sum;
}

/**
 * Exact hypergeometric probability mass function P(X = k):
 * drawing exactly `successes` target cards in `sampleSize` draws without replacement
 * from a library of `populationSize` cards containing `successStates` target cards.
 */
export function hypergeometricPMF(
  populationSize: number,
  successStates: number,
  sampleSize: number,
  successes: number,
): number {
  if (
    !Number.isFinite(populationSize) ||
    !Number.isFinite(successStates) ||
    !Number.isFinite(sampleSize) ||
    !Number.isFinite(successes)
  ) {
    return 0;
  }

  const N = Math.floor(populationSize);
  const K = Math.floor(successStates);
  const n = Math.floor(sampleSize);
  const k = Math.floor(successes);

  if (N <= 0 || n <= 0) {
    return k === 0 ? 1 : 0;
  }
  if (K < 0 || K > N || n > N) {
    return 0;
  }
  const minK = Math.max(0, n - (N - K));
  const maxK = Math.min(n, K);
  if (k < minK || k > maxK) {
    return 0;
  }

  const logProb = logChoose(K, k) + logChoose(N - K, n - k) - logChoose(N, n);
  const prob = Math.exp(logProb);
  if (!Number.isFinite(prob)) return 0;
  return Math.max(0, Math.min(1, prob));
}

/**
 * Exact hypergeometric cumulative tail probability P(X >= minSuccesses).
 * Safely clamps `sampleSize` to `populationSize` for small/incomplete draft decks.
 */
export function hypergeometricAtLeast(
  populationSize: number,
  successStates: number,
  sampleSize: number,
  minSuccesses: number,
): number {
  if (
    !Number.isFinite(populationSize) ||
    !Number.isFinite(successStates) ||
    !Number.isFinite(sampleSize) ||
    !Number.isFinite(minSuccesses)
  ) {
    return 0;
  }

  const N = Math.floor(populationSize);
  const K = Math.max(0, Math.min(N, Math.floor(successStates)));
  const n = Math.max(0, Math.min(N, Math.floor(sampleSize)));
  const minK = Math.max(0, Math.floor(minSuccesses));

  if (minK === 0) return 1;
  if (N <= 0 || n === 0 || K < minK || n < minK) return 0;

  const upper = Math.min(n, K);
  let total = 0;
  for (let k = minK; k <= upper; k += 1) {
    total += hypergeometricPMF(N, K, n, k);
  }
  return Math.max(0, Math.min(1, total));
}

/**
 * Computes exact hypergeometric Turn 1–4 opening odds for a Commander deck:
 * - >= 2 lands in opening 7 (Turn 1)
 * - >= 3 lands by Turn 3 (9 cards seen)
 * - >= 4 lands by Turn 4 (10 cards seen)
 * - Per-color W/U/B/R/G mana source availability across Turns 1–4
 * - Average CMC of non-land spells in the library
 */
export function computeOpeningHandOdds(deck: Deck): OpeningHandOdds {
  const library = expandDeckLibrary(deck);
  const N = library.length;
  const landCount = library.filter((c) => c.isLand).length;
  const nonLands = library.filter((c) => !c.isLand);
  const nonLandCount = nonLands.length;

  const totalNonLandCmc = nonLands.reduce((sum, c) => sum + c.cmc, 0);
  const averageNonLandCmc = nonLandCount > 0 ? totalNonLandCmc / nonLandCount : 0;

  const openingDraw = Math.min(7, N);
  const openingLandDistribution = Array.from({ length: 8 }, (_, lands) => ({
    lands,
    probability:
      lands <= openingDraw
        ? hypergeometricPMF(N, landCount, openingDraw, lands)
        : 0,
  }));

  const pAtLeast2LandsOpening7 = hypergeometricAtLeast(N, landCount, 7, 2);
  const pAtLeast3LandsByTurn3 = hypergeometricAtLeast(N, landCount, 9, 3);
  const pAtLeast4LandsByTurn4 = hypergeometricAtLeast(N, landCount, 10, 4);

  const deckIdentity = new Set(extractDeckIdentity(deck));
  const colorOdds: ColorCurveOdds[] = [];

  for (const color of WUBRG) {
    // Count lands and cheap mana rocks (CMC <= 2) that produce this color as on-curve sources
    const sources = library.filter(
      (c) => (c.isLand || c.cmc <= 2) && c.producedColors.includes(color),
    ).length;
    const cardsRequiringColor = nonLands.filter((c) => c.colors.includes(color)).length;

    const relevantToDeck =
      deckIdentity.size > 0
        ? deckIdentity.has(color) || cardsRequiringColor > 0
        : sources > 0 || cardsRequiringColor > 0;

    if (relevantToDeck) {
      colorOdds.push({
        color,
        sources,
        cardsRequiringColor,
        pTurn1: hypergeometricAtLeast(N, sources, 7, 1),
        pTurn2: hypergeometricAtLeast(N, sources, 8, 1),
        pTurn3: hypergeometricAtLeast(N, sources, 9, 1),
        pTurn4: hypergeometricAtLeast(N, sources, 10, 1),
      });
    }
  }

  return {
    librarySize: N,
    landCount,
    nonLandCount,
    averageNonLandCmc,
    pAtLeast2LandsOpening7,
    pAtLeast3LandsByTurn3,
    pAtLeast4LandsByTurn4,
    openingLandDistribution,
    colorOdds,
  };
}

/**
 * Starts a fresh seeded opening-7 Sample Hand session for a Commander deck.
 */
export function createSampleHandSession(
  deck: Deck,
  seed: number,
  options?: { freeFirstMulligan?: boolean },
): SampleHandState {
  const freeFirstMulligan = options?.freeFirstMulligan ?? true;
  const fullLibrary = expandDeckLibrary(deck);
  const normalizedSeed = seed >>> 0;
  const shuffled = seededShuffle(fullLibrary, normalizedSeed);
  const drawCount = Math.min(7, shuffled.length);

  return {
    seed: normalizedSeed,
    hand: shuffled.slice(0, drawCount),
    library: shuffled.slice(drawCount),
    bottomed: [],
    mulliganCount: 0,
    freeFirstMulligan,
    cardsToBottom: 0,
    hasKept: false,
    turnDraws: 0,
    totalDeckSize: fullLibrary.length,
    landCount: fullLibrary.filter((c) => c.isLand).length,
    commanderNames: deck.commanders.map((c) => c.cardName),
  };
}

/**
 * Performs a London Mulligan: reshuffles the full library with a new deterministic seed,
 * draws a fresh 7 cards, and computes the required bottom count (with Commander free first mulligan).
 */
export function mulliganSampleHand(
  deck: Deck,
  prevState: SampleHandState,
  nextSeed?: number,
): SampleHandState {
  const nextMulliganCount = prevState.mulliganCount + 1;
  const derivedSeed =
    nextSeed !== undefined
      ? nextSeed >>> 0
      : ((Math.imul(prevState.seed ^ 0x9e3779b9, 1664525) + 1013904223) >>> 0);
  const fullLibrary = expandDeckLibrary(deck);
  const shuffled = seededShuffle(fullLibrary, derivedSeed);
  const drawCount = Math.min(7, shuffled.length);
  const rawBottom = prevState.freeFirstMulligan
    ? Math.max(0, nextMulliganCount - 1)
    : nextMulliganCount;
  const cardsToBottom = Math.min(drawCount, rawBottom);

  return {
    seed: derivedSeed,
    hand: shuffled.slice(0, drawCount),
    library: shuffled.slice(drawCount),
    bottomed: [],
    mulliganCount: nextMulliganCount,
    freeFirstMulligan: prevState.freeFirstMulligan,
    cardsToBottom,
    hasKept: false,
    turnDraws: 0,
    totalDeckSize: fullLibrary.length,
    landCount: fullLibrary.filter((c) => c.isLand).length,
    commanderNames: deck.commanders.map((c) => c.cardName),
  };
}

/**
 * Keeps the current sample hand, placing the exact `cardsToBottom` selected card UIDs
 * onto the bottom of the library in selection order (London Mulligan).
 * Strictly rejects mismatched lengths, duplicate UIDs, or unknown UIDs.
 */
export function keepSampleHand(
  state: SampleHandState,
  bottomUids: readonly string[] = [],
): SampleHandState {
  if (state.hasKept) return state;
  if (bottomUids.length !== state.cardsToBottom) {
    return state;
  }

  const seen = new Set<string>();
  const handByUid = new Map(state.hand.map((c) => [c.uid, c]));
  const bottomCards: SampleHandCard[] = [];

  for (const uid of bottomUids) {
    if (seen.has(uid) || !handByUid.has(uid)) {
      return state;
    }
    seen.add(uid);
    bottomCards.push(handByUid.get(uid)!);
  }

  const keptHand = state.hand.filter((c) => !seen.has(c.uid));

  return {
    ...state,
    hand: keptHand,
    library: [...state.library, ...bottomCards],
    bottomed: bottomCards,
    cardsToBottom: 0,
    hasKept: true,
  };
}

/**
 * Draws the next top card from the remaining library (+1 Draw for Turn 1/2/3/4 goldfishing).
 * If the hand wasn't explicitly kept yet and needs 0 cards bottomed, marks it kept automatically.
 */
export function drawNextSampleCard(state: SampleHandState): SampleHandState {
  if (state.library.length === 0) return state;
  if (!state.hasKept && state.cardsToBottom > 0) {
    return state;
  }

  const [nextCard, ...restLibrary] = state.library;
  return {
    ...state,
    hand: [...state.hand, nextCard],
    library: restLibrary,
    hasKept: true,
    turnDraws: state.turnDraws + 1,
  };
}
