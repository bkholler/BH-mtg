import type {
  CardData,
  Deck,
  DeckCardEntry,
  DeckValidationResult,
  DeckValidationWarning,
  ManaColor,
} from '@/types';

/** Official Commander banlist (lowercase normalized card names). */
export const COMMANDER_BANLIST = new Set<string>([
  'ancestral recall',
  'balance',
  'biorhythm',
  'black lotus',
  'braids, cabal minion',
  'chaos orb',
  'channel',
  'coalition victory',
  'dockside extortionist',
  'emrakul, the aeons torn',
  'erayo, soratami ascendant',
  'falling star',
  'fastbond',
  'flash',
  'gifts ungiven',
  'golos, tireless pilgrim',
  'griselbrand',
  'hullbreacher',
  'iona, shield of emeria',
  'jeweled lotus',
  'karakas',
  'leovold, emissary of trest',
  'library of alexandria',
  'limited resources',
  'lutri, the spellchaser',
  'mana crypt',
  'mox emerald',
  'mox jet',
  'mox pearl',
  'mox ruby',
  'mox sapphire',
  'nadu, winged wisdom',
  'panoptic mirror',
  'paradox engine',
  'primeval titan',
  'prophet of kruphix',
  'recurring nightmare',
  'rofellos, llanowar emissary',
  'shahrazad',
  'sundering titan',
  'sway of the stars',
  'sylvan primordial',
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
]);

const UNLIMITED_COPIES_NAMES = new Set<string>([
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

const LIMITED_MULTI_COPIES: Record<string, number> = {
  'seven dwarves': 7,
  nazgûl: 9,
  nazgul: 9,
};

function isBasicLandEntry(entry: DeckCardEntry): boolean {
  const lower = entry.cardName.trim().toLowerCase();
  if (BASIC_LAND_SET.has(lower)) return true;
  if (entry.card?.typeLine.toLowerCase().includes('basic')) return true;
  return false;
}

function getAllowedCopies(entry: DeckCardEntry): number {
  if (isBasicLandEntry(entry)) return Infinity;
  const lower = entry.cardName.trim().toLowerCase();
  if (UNLIMITED_COPIES_NAMES.has(lower)) return Infinity;
  if (LIMITED_MULTI_COPIES[lower] !== undefined) return LIMITED_MULTI_COPIES[lower];
  const oracle = entry.card?.oracleText ?? '';
  if (/a deck can have any number of cards named/i.test(oracle)) {
    return Infinity;
  }
  const upToMatch = oracle.match(/a deck can have up to (\w+) cards named/i);
  if (upToMatch) {
    const wordMap: Record<string, number> = {
      seven: 7,
      nine: 9,
      four: 4,
    };
    const parsed = wordMap[upToMatch[1].toLowerCase()] ?? parseInt(upToMatch[1], 10);
    if (!Number.isNaN(parsed) && parsed > 1) return parsed;
  }
  return 1;
}

function deriveCardColorIdentity(card: CardData): ManaColor[] {
  if (card.colorIdentity && card.colorIdentity.length > 0) {
    return Array.from(new Set(card.colorIdentity.filter((c): c is ManaColor => c !== 'C')));
  }
  const found = new Set<ManaColor>();
  for (const c of card.colors) {
    if (c !== 'C') found.add(c);
  }
  // CR 903.4c: Reminder text (e.g. Extort's "({W/B} can be paid...)") does NOT affect color identity
  const oracleNoReminder = (card.oracleText ?? '').replace(/\([^)]*\)/g, '');
  const combined = `${card.manaCost ?? ''} ${oracleNoReminder}`;
  const regex = /\{([WUBRG])(?:\/[WUBRGP2])?\}/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(combined)) !== null) {
    found.add(m[1].toUpperCase() as ManaColor);
  }
  const hybridSecond = /\{[WUBRG2]\/([WUBRG])\}/gi;
  while ((m = hybridSecond.exec(combined)) !== null) {
    found.add(m[1].toUpperCase() as ManaColor);
  }
  return Array.from(found);
}

function canCardBeCommander(card: CardData): boolean {
  if (card.canBeCommander) return true;
  // CR 903.3: Check front face type line only (e.g. Elbrus, the Binding Blade // Withengar Unbound is an Artifact on front)
  const frontTypeLine = (card.cardFaces?.[0]?.typeLine ?? card.typeLine.split('//')[0] ?? '').toLowerCase();
  if (frontTypeLine.includes('legendary') && frontTypeLine.includes('creature')) return true;
  if (/\bcan be your commander\b/i.test(card.oracleText ?? '')) return true;
  if (card.isBackground || (frontTypeLine.includes('legendary') && frontTypeLine.includes('background'))) {
    return true;
  }
  return false;
}

function hasGenericPartner(card: CardData): boolean {
  if (card.hasPartner) return true;
  const oracle = card.oracleText ?? '';
  // "Partner" keyword without "Partner with"
  if (card.hasPartnerWith) return false;
  if (/partner with /i.test(oracle)) return false;
  if (card.keywords.some((k) => k.toLowerCase() === 'partner')) return true;
  return /(^|\n)\s*partner(\s*\(|$|\n)/i.test(oracle);
}

function getPartnerWithTarget(card: CardData): string | null {
  if (card.hasPartnerWith) return card.hasPartnerWith.trim().toLowerCase();
  // Allow commas in legendary partner names (e.g. "Pir, Imaginative Rascal" / "Toothy, Imaginary Friend")
  const match = (card.oracleText ?? '').match(/partner with ([^(\n.]+)/i);
  return match ? match[1].trim().toLowerCase() : null;
}

function hasChooseABackground(card: CardData): boolean {
  if (card.hasChooseABackground) return true;
  return /choose a background/i.test(card.oracleText ?? '');
}

function isBackgroundCard(card: CardData): boolean {
  if (card.isBackground) return true;
  const tl = card.typeLine.toLowerCase();
  return tl.includes('legendary') && tl.includes('background');
}

function hasFriendsForever(card: CardData): boolean {
  return (
    card.keywords.some((k) => k.toLowerCase() === 'friends forever') ||
    /friends forever/i.test(card.oracleText ?? '')
  );
}

function isValidCommanderPair(a: CardData, b: CardData): boolean {
  // 1. Both have generic Partner
  if (hasGenericPartner(a) && hasGenericPartner(b)) return true;

  // 2. Mutual "Partner with <Name>"
  const aTarget = getPartnerWithTarget(a);
  const bTarget = getPartnerWithTarget(b);
  if (
    aTarget &&
    bTarget &&
    aTarget === b.name.trim().toLowerCase() &&
    bTarget === a.name.trim().toLowerCase()
  ) {
    return true;
  }

  // 3. Choose a Background + Legendary Background
  if (hasChooseABackground(a) && isBackgroundCard(b)) return true;
  if (hasChooseABackground(b) && isBackgroundCard(a)) return true;

  // 4. Friends Forever
  if (hasFriendsForever(a) && hasFriendsForever(b)) return true;

  // 5. Doctor's Companion + Time Lord Doctor
  const isDoc = (c: CardData) =>
    c.typeLine.toLowerCase().includes('time lord') && c.typeLine.toLowerCase().includes('doctor');
  const isComp = (c: CardData) => /doctor's companion/i.test(c.oracleText ?? '');
  if ((isDoc(a) && isComp(b)) || (isDoc(b) && isComp(a))) return true;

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
    const normName = entry.cardName.trim().toLowerCase();
    const existing = countsByName.get(normName);
    if (existing) {
      existing.count += entry.quantity;
    } else {
      countsByName.set(normName, { count: entry.quantity, sampleEntry: entry });
    }

    // Banlist check
    const isBannedByList = COMMANDER_BANLIST.has(normName);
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
