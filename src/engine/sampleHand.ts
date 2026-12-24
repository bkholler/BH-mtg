import type { CardData, Deck, DeckCardEntry, ManaColor } from '@/types';

const WUBRG: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'] as const;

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

function isLandEntry(entry: DeckCardEntry): boolean {
  const typeLine = entry.card?.typeLine ?? '';
  if (/\bland\b/i.test(typeLine)) return true;
  if (entry.card?.cardFaces?.some((f) => /\bland\b/i.test(f.typeLine))) return true;
  if (!typeLine && entry.categories.some((c) => c.trim().toLowerCase() === 'lands' || c.trim().toLowerCase() === 'land')) {
    return true;
  }
  return false;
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
      for (const col of entry.card?.colorIdentity ?? entry.card?.colors ?? []) {
        if (WUBRG.includes(col)) set.add(col);
      }
    }
  }
  return WUBRG.filter((c) => set.has(c));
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

function extractProducedManaColors(
  entry: DeckCardEntry,
  deckIdentity: ManaColor[],
): ManaColor[] {
  const card = entry.card;
  const found = new Set<ManaColor>();
  const anyColorFallback = deckIdentity.length > 0 ? deckIdentity : [...WUBRG];

  if (card?.producedMana && card.producedMana.length > 0) {
    for (const col of card.producedMana) {
      if (WUBRG.includes(col)) found.add(col);
    }
  }

  const typeLine = (card?.typeLine ?? '').toLowerCase();
  const oracle = (card?.oracleText ?? '').toLowerCase();
  const nameLower = entry.cardName.toLowerCase();

  if (/\bplains\b/.test(typeLine) || nameLower === 'plains') found.add('W');
  if (/\bisland\b/.test(typeLine) || nameLower === 'island') found.add('U');
  if (/\bswamp\b/.test(typeLine) || nameLower === 'swamp') found.add('B');
  if (/\bmountain\b/.test(typeLine) || nameLower === 'mountain') found.add('R');
  if (/\bforest\b/.test(typeLine) || nameLower === 'forest') found.add('G');

  // Common Commander rainbow lands / mana rocks / oracle text
  if (
    nameLower === 'command tower' ||
    nameLower === 'arcane signet' ||
    nameLower === 'exotic orchard' ||
    nameLower === 'city of brass' ||
    nameLower === 'mana confluence' ||
    nameLower === 'reflecting pool' ||
    nameLower === 'path of ancestry' ||
    /add one mana of any (color|type)/i.test(oracle) ||
    /add one mana of any color in your commander/i.test(oracle)
  ) {
    for (const col of anyColorFallback) found.add(col);
  }

  // Parse explicit `Add {W}`, `Add {U} or {B}`, etc. from oracleText (skip non-mana spells)
  if (card && (isLandEntry(entry) || (card.cmc <= 3 && /\badd\b/i.test(oracle)))) {
    const addClauses = oracle.match(/add\s+[^.\n]+/gi) ?? [];
    for (const clause of addClauses) {
      for (const col of WUBRG) {
        if (clause.includes(`{${col.toLowerCase()}}`)) {
          found.add(col);
        }
      }
    }
  }

  return WUBRG.filter((c) => found.has(c));
}

/**
 * Expands a Commander `Deck` into its individual non-commander library cards
 * (typically 99 cards, or 98 with partner/background commanders).
 */
export function expandDeckLibrary(deck: Deck): SampleHandCard[] {
  const deckIdentity = extractDeckIdentity(deck);
  const expanded: SampleHandCard[] = [];
  let index = 0;

  for (const entry of deck.cards) {
    if (entry.isCommander) continue;
    const qty = Math.max(0, Math.floor(entry.quantity || 0));
    const isLand = isLandEntry(entry);
    const cmc = isLand ? 0 : Math.max(0, Number(entry.card?.cmc ?? 0) || 0);
    const manaCost = entry.card?.manaCost ?? entry.card?.cardFaces?.[0]?.manaCost ?? '';
    const pipColors = extractManaPipColors(manaCost);
    const cardColors: ManaColor[] =
      pipColors.length > 0
        ? pipColors
        : (entry.card?.colors ?? []).filter((c): c is ManaColor => WUBRG.includes(c));
    const producedColors = extractProducedManaColors(entry, deckIdentity);
    const typeLine = entry.card?.typeLine ?? (isLand ? 'Land' : '');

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

    if (sources > 0 || cardsRequiringColor > 0 || deckIdentity.has(color)) {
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
 */
export function keepSampleHand(
  state: SampleHandState,
  bottomUids: readonly string[] = [],
): SampleHandState {
  if (state.hasKept) return state;

  const uniqueBottomUids: string[] = [];
  const seen = new Set<string>();
  const handByUid = new Map(state.hand.map((c) => [c.uid, c]));

  for (const uid of bottomUids) {
    if (!seen.has(uid) && handByUid.has(uid)) {
      seen.add(uid);
      uniqueBottomUids.push(uid);
    }
  }

  if (uniqueBottomUids.length !== state.cardsToBottom) {
    return state;
  }

  const bottomCards = uniqueBottomUids.map((uid) => handByUid.get(uid)!);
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
