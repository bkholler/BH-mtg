import type {
  CardData,
  Deck,
  DeckCardEntry,
  DeckValidationResult,
  DeckValidationWarning,
  ManaColor,
} from '@/types';

/** Official Commander banlist (lowercase ASCII-normalized card names). */
export const COMMANDER_BANLIST = new Set<string>([
  'ancestral recall',
  'balance',
  'black lotus',
  'chaos orb',
  'channel',
  'dockside extortionist',
  'emrakul, the aeons torn',
  'erayo, soratami ascendant',
  'falling star',
  'fastbond',
  'flash',
  'golos, tireless pilgrim',
  'hullbreacher',
  'iona, shield of emeria',
  'jeweled lotus',
  'karakas',
  'leovold, emissary of trest',
  'library of alexandria',
  'limited resources',
  'mana crypt',
  'mox emerald',
  'mox jet',
  'mox pearl',
  'mox ruby',
  'mox sapphire',
  'nadu, winged wisdom',
  'paradox engine',
  'primeval titan',
  'prophet of kruphix',
  'recurring nightmare',
  'rofellos, llanowar emissary',
  'shahrazad',
  'sundering titan',
  'time vault',
  'time walk',
  'tinker',
  'tolarian academy',
  'trade secrets',
  'upheaval',
  "yawgmoth's bargain",
]);

const BASIC_LAND_SET = new Set<string>([
  'plains',
  'island',
  'swamp',
  'mountain',
  'forest',
  'wastes',
  'snow-covered plains',
  'snow-covered island',
  'snow-covered swamp',
  'snow-covered mountain',
  'snow-covered forest',
  'snow-covered wastes',
]);

export const UNLIMITED_COPIES_NAMES = new Set<string>([
  'relentless rats',
  'shadowborn apostle',
  'persistent petitioners',
  'rat colony',
  "dragon's approach",
  'slime against humanity',
  'hare apparent',
  'tempest hawk',
  'cid, timeless artificer',
]);

export const LIMITED_MULTI_COPIES: Record<string, number> = {
  'seven dwarves': 7,
  nazgûl: 9,
  nazgul: 9,
};

const WUBRG_ORDER: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

const NUMBER_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};

function normalizeLookupName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .trim()
    .toLowerCase();
}

function getFrontTypeLine(card: CardData): string {
  return (card.cardFaces?.[0]?.typeLine ?? card.typeLine.split(/\s*\/\/\s*/)[0] ?? '').toLowerCase();
}

function getFrontOracleText(card: CardData): string {
  return card.cardFaces?.[0]?.oracleText ?? card.oracleText ?? '';
}

function isBasicLandEntry(entry: DeckCardEntry): boolean {
  const lower = normalizeLookupName(entry.cardName);
  if (BASIC_LAND_SET.has(lower)) return true;
  if (entry.card && /\bbasic\b/i.test(getFrontTypeLine(entry.card))) return true;
  return false;
}

function getAllowedCopies(entry: DeckCardEntry): number {
  if (isBasicLandEntry(entry)) return Infinity;
  const rawLower = entry.cardName.trim().toLowerCase();
  const asciiLower = normalizeLookupName(entry.card?.name ?? entry.cardName);
  if (UNLIMITED_COPIES_NAMES.has(rawLower) || UNLIMITED_COPIES_NAMES.has(asciiLower)) {
    return Infinity;
  }
  if (LIMITED_MULTI_COPIES[rawLower] !== undefined) return LIMITED_MULTI_COPIES[rawLower];
  if (LIMITED_MULTI_COPIES[asciiLower] !== undefined) return LIMITED_MULTI_COPIES[asciiLower];
  const oracle = entry.card?.oracleText ?? '';
  if (/a deck can have any number of cards named/i.test(oracle)) {
    return Infinity;
  }
  const upToMatch = oracle.match(/a deck can have up to (\w+) cards named/i);
  if (upToMatch) {
    const token = upToMatch[1].toLowerCase();
    const parsed = NUMBER_WORDS[token] ?? parseInt(token, 10);
    if (!Number.isNaN(parsed) && parsed > 1) return parsed;
  }
  return 1;
}

function scanFaceColorIdentity(
  manaCost: string | undefined,
  oracleText: string | undefined,
  typeLine: string | undefined,
  colors: ManaColor[] | undefined,
  found: Set<ManaColor>
): void {
  const addColor = (c: string) => {
    if (c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G') {
      found.add(c);
    }
  };

  // CR 903.4c: Reminder text (e.g. Extort's "({W/B} can be paid...)") does NOT affect color identity
  const oracleNoReminder = (oracleText ?? '').replace(/\([^)]*\)/g, '');
  const ignoresCdaColorIdentity = /doesn't affect its color identity/i.test(oracleNoReminder);

  if (!ignoresCdaColorIdentity) {
    for (const c of colors ?? []) {
      addColor(c);
    }
    if (/\bis all colors\b/i.test(oracleNoReminder)) {
      for (const c of WUBRG_ORDER) found.add(c);
    }
  }

  // Parse all mana brace tokens ({W}, {W/U}, {2/W}, {C/W}, {W/P}, {G/U/P}, etc.)
  const combined = `${manaCost ?? ''} ${oracleNoReminder}`;
  const braceRegex = /\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = braceRegex.exec(combined)) !== null) {
    const parts = m[1].toUpperCase().split('/');
    if (parts.every((p) => /^(?:W|U|B|R|G|C|P|2)$/.test(p))) {
      for (const p of parts) addColor(p);
    }
  }

  // CR 903.5d: Basic land subtypes on lands confer corresponding color identity
  const tl = typeLine ?? '';
  const dashMatch = tl.match(/^(.*?)(?:—|\s-\s)(.+)$/);
  if (dashMatch) {
    const left = dashMatch[1].toLowerCase();
    const right = dashMatch[2].toLowerCase();
    if (/\bland\b/.test(left)) {
      if (/\bplains\b/.test(right)) found.add('W');
      if (/\bisland\b/.test(right)) found.add('U');
      if (/\bswamp\b/.test(right)) found.add('B');
      if (/\bmountain\b/.test(right)) found.add('R');
      if (/\bforest\b/.test(right)) found.add('G');
    }
  }
}

export function deriveCardColorIdentity(card: CardData): ManaColor[] {
  const hasMultipleFaces = Boolean(card.cardFaces && card.cardFaces.length > 1);
  const explicitIdentity = (card.colorIdentity ?? []).filter(
    (c): c is ManaColor => c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G'
  );

  // Single-face cards with explicit Scryfall colorIdentity are authoritative (handles Fallaji Wayfarer, etc.)
  if (explicitIdentity.length > 0 && !hasMultipleFaces) {
    const set = new Set<ManaColor>(explicitIdentity);
    return WUBRG_ORDER.filter((c) => set.has(c));
  }

  const found = new Set<ManaColor>(explicitIdentity);
  const overallNoReminder = (card.oracleText ?? '').replace(/\([^)]*\)/g, '');
  if (!/doesn't affect its color identity/i.test(overallNoReminder)) {
    for (const c of card.colors ?? []) {
      if (c !== 'C') found.add(c);
    }
  }

  if (card.cardFaces && card.cardFaces.length > 0) {
    for (const face of card.cardFaces) {
      scanFaceColorIdentity(face.manaCost, face.oracleText, face.typeLine, face.colors, found);
    }
  } else {
    scanFaceColorIdentity(card.manaCost, card.oracleText, card.typeLine, card.colors, found);
  }

  return WUBRG_ORDER.filter((c) => found.has(c));
}

export function canCardBeCommander(card: CardData): boolean {
  if (card.canBeCommander) return true;

  // CR 903.3: Check front face only (e.g. Elbrus, the Binding Blade // Withengar Unbound is an Artifact on front)
  const frontFace = card.cardFaces?.[0];
  const frontTypeLine = getFrontTypeLine(card);
  const frontOracleText = getFrontOracleText(card);

  // 1. Standard Legendary Creature on front face
  if (frontTypeLine.includes('legendary') && frontTypeLine.includes('creature')) {
    return true;
  }

  // 2. 2025 Commander Rules Update (CR 903.3): Legendary Vehicle or Spacecraft with printed P/T box
  const frontPower = frontFace?.power ?? card.power;
  const frontToughness = frontFace?.toughness ?? card.toughness;
  const hasPrintedPT =
    typeof frontPower === 'string' &&
    frontPower.trim() !== '' &&
    typeof frontToughness === 'string' &&
    frontToughness.trim() !== '';
  if (
    frontTypeLine.includes('legendary') &&
    (/\bvehicle\b/.test(frontTypeLine) || /\bspacecraft\b/.test(frontTypeLine)) &&
    hasPrintedPT
  ) {
    return true;
  }

  // 3. Explicit "can be your commander" text (Planeswalkers like Daretti, Tevesh Szat, Dihada, etc.)
  if (/\bcan be your commander\b/i.test(frontOracleText)) {
    return true;
  }

  // 4. Off-battlefield creature CDA (e.g. Grist, the Hunger Tide)
  if (
    frontTypeLine.includes('legendary') &&
    /isn't on the battlefield, it's a [^\n.]*\bcreature\b/i.test(frontOracleText)
  ) {
    return true;
  }

  // 5. Legendary Background (legal only when paired with "Choose a Background"; solo check enforced in validateDeck)
  if (card.isBackground || (frontTypeLine.includes('legendary') && frontTypeLine.includes('background'))) {
    return true;
  }

  return false;
}

/**
 * Extract CR 702.124j restricted partner variant (e.g. `Partner—Character select`,
 * `Partner—Father & son`, `Partner—Survivors`, `Partner—Friends forever`, or legacy `Friends forever`).
 */
export function getPartnerVariant(card: CardData): string | null {
  const oracle = card.oracleText ?? '';
  const dashMatch = oracle.match(/(?:^|\n)\s*partner\s*[—–-]\s*([^(\n.]+)/i);
  if (dashMatch) {
    return dashMatch[1].trim().replace(/\s+/g, ' ').toLowerCase();
  }
  for (const kw of card.keywords ?? []) {
    const kwDash = kw.match(/^partner\s*[—–-]\s*(.+)$/i);
    if (kwDash) {
      return kwDash[1].trim().replace(/\s+/g, ' ').toLowerCase();
    }
    if (kw.trim().toLowerCase() === 'friends forever') {
      return 'friends forever';
    }
  }
  if (/(?:^|\n)\s*friends forever(\s*\(|$|\n)/i.test(oracle)) {
    return 'friends forever';
  }
  return null;
}

function getPartnerWithTarget(card: CardData): string | null {
  if (card.hasPartnerWith) return normalizeLookupName(card.hasPartnerWith);
  // Allow commas and abbreviations in legendary partner names (e.g. "Pir, Imaginative Rascal" / "Toothy, Imaginary Friend")
  const match = (card.oracleText ?? '').match(/(?:^|\n)\s*partner with ([^(\n]+?)(?:\.?\s*\(|\.?$|\n)/i);
  if (match) return normalizeLookupName(match[1]);
  const fallback = (card.oracleText ?? '').match(/partner with ([^(\n.]+)/i);
  return fallback ? normalizeLookupName(fallback[1]) : null;
}

function hasGenericPartner(card: CardData): boolean {
  // Restricted partner variants ("Partner with X", "Partner—Character select", "Friends forever") are NOT generic Partner
  if (getPartnerWithTarget(card)) return false;
  if (getPartnerVariant(card)) return false;
  const oracle = card.oracleText ?? '';
  if (/(^|\n)\s*partner(\s*\(|$|\n)/i.test(oracle)) return true;
  if (card.hasPartner) return true;
  if (!oracle.trim() && (card.keywords ?? []).some((k) => k.toLowerCase() === 'partner')) {
    return true;
  }
  return false;
}

function hasChooseABackground(card: CardData): boolean {
  if (card.hasChooseABackground) return true;
  return /choose a background/i.test(card.oracleText ?? '');
}

function isBackgroundCard(card: CardData): boolean {
  if (card.isBackground) return true;
  const tl = getFrontTypeLine(card);
  return tl.includes('legendary') && tl.includes('background');
}

function isTimeLordDoctor(card: CardData): boolean {
  const frontTypeLine = getFrontTypeLine(card);
  if (!frontTypeLine.includes('legendary') || !frontTypeLine.includes('creature')) {
    return false;
  }
  // CR 702.124m: Must have Time Lord and Doctor as its ONLY creature types (Changelings do not qualify)
  if (
    (card.keywords ?? []).some((k) => k.toLowerCase() === 'changeling') ||
    /(^|\n)\s*changeling(\s*\(|$|\n)/i.test(card.oracleText ?? '')
  ) {
    return false;
  }
  const dashMatch = frontTypeLine.match(/(?:—|\s-\s)(.+)$/);
  if (!dashMatch) return false;
  const subtypes = dashMatch[1].trim().replace(/\s+/g, ' ');
  return subtypes === 'time lord doctor';
}

function hasDoctorsCompanion(card: CardData): boolean {
  return (
    (card.keywords ?? []).some((k) => k.toLowerCase() === "doctor's companion") ||
    /doctor's companion/i.test(card.oracleText ?? '')
  );
}

export function isValidCommanderPair(a: CardData, b: CardData): boolean {
  // Cannot pair two copies of the same card
  if (normalizeLookupName(a.name) === normalizeLookupName(b.name)) return false;

  // 1. Both have generic Partner
  if (hasGenericPartner(a) && hasGenericPartner(b)) return true;

  // 2. Mutual "Partner with <Name>"
  const aTarget = getPartnerWithTarget(a);
  const bTarget = getPartnerWithTarget(b);
  const aNames = new Set([
    normalizeLookupName(a.name),
    normalizeLookupName(a.cardFaces?.[0]?.name ?? a.name.split(' // ')[0]),
  ]);
  const bNames = new Set([
    normalizeLookupName(b.name),
    normalizeLookupName(b.cardFaces?.[0]?.name ?? b.name.split(' // ')[0]),
  ]);
  if (aTarget && bTarget && bNames.has(aTarget) && aNames.has(bTarget)) {
    return true;
  }

  // 3. Matching CR 702.124j Partner—<variant> (Character select, Father & son, Survivors, Friends forever)
  const aVariant = getPartnerVariant(a);
  const bVariant = getPartnerVariant(b);
  if (aVariant && bVariant && aVariant === bVariant) {
    return true;
  }

  // 4. Choose a Background + Legendary Background
  if (hasChooseABackground(a) && isBackgroundCard(b)) return true;
  if (hasChooseABackground(b) && isBackgroundCard(a)) return true;

  // 5. Doctor's Companion + Time Lord Doctor (with no other creature types)
  if ((isTimeLordDoctor(a) && hasDoctorsCompanion(b)) || (isTimeLordDoctor(b) && hasDoctorsCompanion(a))) {
    return true;
  }

  return false;
}

/**
 * Validate a Commander deck and return structured soft warnings (never throws).
 * Emits errors for deck size != 100, missing/invalid commander or partner pairing,
 * color identity mismatches, singleton violations, and banned cards.
 */
export function validateDeck(deck: Deck): DeckValidationResult {
  const warnings: DeckValidationWarning[] = [];

  const commanderCount = deck.commanders.reduce((sum, entry) => sum + Math.max(0, entry.quantity), 0);
  const mainboardCount = deck.cards.reduce((sum, entry) => sum + Math.max(0, entry.quantity), 0);
  const totalCards = commanderCount + mainboardCount;

  // 1. Deck size check (exactly 100 including commander(s))
  if (totalCards !== 100) {
    warnings.push({
      code: 'DECK_SIZE',
      severity: 'error',
      message: `Commander decks must contain exactly 100 cards (currently ${totalCards}).`,
    });
  }

  // 2. Commander count & validity
  if (commanderCount === 0) {
    warnings.push({
      code: 'MISSING_COMMANDER',
      severity: 'error',
      message: 'Deck is missing a Commander.',
    });
  } else if (commanderCount > 2) {
    warnings.push({
      code: 'INVALID_COMMANDER',
      severity: 'error',
      message: `A Commander deck may have at most 2 commanders (currently ${commanderCount}).`,
    });
  }

  const commanderCards: CardData[] = [];
  for (const cmdEntry of deck.commanders) {
    if (!cmdEntry.card) {
      warnings.push({
        code: 'UNRESOLVED_CARD',
        severity: 'warning',
        cardName: cmdEntry.cardName,
        message: `Commander "${cmdEntry.cardName}" is missing Scryfall card data.`,
      });
      continue;
    }

    commanderCards.push(cmdEntry.card);

    if (!canCardBeCommander(cmdEntry.card)) {
      warnings.push({
        code: 'INVALID_COMMANDER',
        severity: 'error',
        cardName: cmdEntry.cardName,
        message: `"${cmdEntry.cardName}" cannot legally be your Commander.`,
      });
    } else if (
      commanderCount === 1 &&
      isBackgroundCard(cmdEntry.card) &&
      !/\bcan be your commander\b/i.test(cmdEntry.card.oracleText ?? '')
    ) {
      warnings.push({
        code: 'INVALID_COMMANDER',
        severity: 'error',
        cardName: cmdEntry.cardName,
        message: `Background "${cmdEntry.cardName}" must be paired with a Commander that has "Choose a Background".`,
      });
    }
  }

  if (commanderCount === 2) {
    if (deck.commanders.length === 1 && deck.commanders[0].quantity === 2) {
      warnings.push({
        code: 'INVALID_PARTNER',
        severity: 'error',
        cardName: deck.commanders[0].cardName,
        message: `Cannot run two copies of "${deck.commanders[0].cardName}" as commanders.`,
      });
    } else if (commanderCards.length === 2 && !isValidCommanderPair(commanderCards[0], commanderCards[1])) {
      warnings.push({
        code: 'INVALID_PARTNER',
        severity: 'error',
        message: `"${commanderCards[0].name}" and "${commanderCards[1].name}" do not have a valid Partner or Background pairing.`,
      });
    }
  }

  // 3. Determine deck color identity from commanders
  const identitySet = new Set<ManaColor>();
  for (const cmd of commanderCards) {
    for (const c of deriveCardColorIdentity(cmd)) {
      identitySet.add(c);
    }
  }
  const colorIdentity: ManaColor[] = (['W', 'U', 'B', 'R', 'G'] as ManaColor[]).filter((c) =>
    identitySet.has(c)
  );

  // 4. Singleton rule, color identity, banlist, and unresolved card check across all cards
  const allEntries: DeckCardEntry[] = [...deck.commanders, ...deck.cards];
  const countsByName = new Map<string, { count: number; sampleEntry: DeckCardEntry }>();

  for (const entry of allEntries) {
    const canonicalName = entry.card?.name ?? entry.cardName;
    const normName = normalizeLookupName(canonicalName);
    const frontNormName = normName.includes(' // ') ? normName.split(' // ')[0].trim() : normName;
    const existing = countsByName.get(normName);
    if (existing) {
      existing.count += entry.quantity;
    } else {
      countsByName.set(normName, { count: entry.quantity, sampleEntry: entry });
    }

    // Banlist check (matches full canonical name or front face for flip/DFC banned cards like Erayo)
    const isBannedByList = COMMANDER_BANLIST.has(normName) || COMMANDER_BANLIST.has(frontNormName);
    const isBannedByScryfall = entry.card?.legalities?.commander === 'banned';
    if (isBannedByList || isBannedByScryfall) {
      warnings.push({
        code: 'BANNED_CARD',
        severity: 'error',
        cardName: entry.cardName,
        message: `"${entry.cardName}" is banned in Commander.`,
      });
    }

    // Unresolved card metadata check (only for mainboard; commanders already checked)
    if (!entry.card && !deck.commanders.includes(entry)) {
      warnings.push({
        code: 'UNRESOLVED_CARD',
        severity: 'warning',
        cardName: entry.cardName,
        message: `"${entry.cardName}" is missing Scryfall card data.`,
      });
    }

    // Color identity check (only if at least one commander card is resolved)
    if (entry.card && commanderCards.length > 0 && !deck.commanders.includes(entry)) {
      const cardColors = deriveCardColorIdentity(entry.card);
      const illegalColors = cardColors.filter((c) => !identitySet.has(c));
      if (illegalColors.length > 0) {
        warnings.push({
          code: 'COLOR_IDENTITY',
          severity: 'error',
          cardName: entry.cardName,
          message: `"${entry.cardName}" includes color(s) {${illegalColors.join('}{')}} outside your Commander's color identity.`,
        });
      }
    }
  }

  for (const [, { count, sampleEntry }] of countsByName) {
    const allowed = getAllowedCopies(sampleEntry);
    if (count > allowed) {
      warnings.push({
        code: 'DUPLICATE_CARD',
        severity: 'error',
        cardName: sampleEntry.cardName,
        message:
          allowed === 1
            ? `Commander is singleton: "${sampleEntry.cardName}" appears ${count} times.`
            : `"${sampleEntry.cardName}" may appear at most ${allowed} times (currently ${count}).`,
      });
    }
  }

  const isLegal = !warnings.some((w) => w.severity === 'error');

  return {
    isLegal,
    totalCards,
    commanderCount,
    colorIdentity,
    warnings,
  };
}
