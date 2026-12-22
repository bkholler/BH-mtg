import type { CardData, Deck, DeckCardEntry, GameAction, GameState, ManaColor } from '@/types';
import { applyAction } from '../reducer';

export function makeCard(overrides: Partial<CardData> & { name: string }): CardData {
  const slug = overrides.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return {
    id: overrides.id ?? `id-${slug}`,
    oracleId: overrides.oracleId ?? `oracle-${slug}`,
    name: overrides.name,
    manaCost: overrides.manaCost ?? '',
    cmc: overrides.cmc ?? 0,
    typeLine: overrides.typeLine ?? 'Creature — Human',
    oracleText: overrides.oracleText ?? '',
    colors: overrides.colors ?? [],
    colorIdentity: overrides.colorIdentity ?? overrides.colors ?? [],
    keywords: overrides.keywords ?? [],
    power: overrides.power,
    toughness: overrides.toughness,
    loyalty: overrides.loyalty,
    imageUris: overrides.imageUris,
    legalities: overrides.legalities ?? { commander: 'legal' },
    set: overrides.set ?? 'tst',
    collectorNumber: overrides.collectorNumber ?? '1',
    layout: overrides.layout ?? 'normal',
    producedMana: overrides.producedMana,
    canBeCommander: overrides.canBeCommander,
    hasPartner: overrides.hasPartner,
    hasPartnerWith: overrides.hasPartnerWith,
    hasChooseABackground: overrides.hasChooseABackground,
    isBackground: overrides.isBackground,
  };
}

export const CARDS = {
  plains: makeCard({
    name: 'Plains',
    typeLine: 'Basic Land — Plains',
    oracleText: '({T}: Add {W}.)',
    colorIdentity: ['W'],
    producedMana: ['W'],
  }),
  island: makeCard({
    name: 'Island',
    typeLine: 'Basic Land — Island',
    oracleText: '({T}: Add {U}.)',
    colorIdentity: ['U'],
    producedMana: ['U'],
  }),
  swamp: makeCard({
    name: 'Swamp',
    typeLine: 'Basic Land — Swamp',
    oracleText: '({T}: Add {B}.)',
    colorIdentity: ['B'],
    producedMana: ['B'],
  }),
  mountain: makeCard({
    name: 'Mountain',
    typeLine: 'Basic Land — Mountain',
    oracleText: '({T}: Add {R}.)',
    colorIdentity: ['R'],
    producedMana: ['R'],
  }),
  forest: makeCard({
    name: 'Forest',
    typeLine: 'Basic Land — Forest',
    oracleText: '({T}: Add {G}.)',
    colorIdentity: ['G'],
    producedMana: ['G'],
  }),
  commandTower: makeCard({
    name: 'Command Tower',
    typeLine: 'Land',
    oracleText: "{T}: Add one mana of any color in your commander's color identity.",
    producedMana: ['W', 'U', 'B', 'R', 'G'],
  }),
  reliquaryTower: makeCard({
    name: 'Reliquary Tower',
    typeLine: 'Land',
    oracleText: 'You have no maximum hand size.\n{T}: Add {C}.',
    producedMana: ['C'],
  }),
  solRing: makeCard({
    name: 'Sol Ring',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact',
    oracleText: '{T}: Add {C}{C}.',
    producedMana: ['C'],
  }),
  arcaneSignet: makeCard({
    name: 'Arcane Signet',
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Artifact',
    oracleText: "{T}: Add one mana of any color in your commander's color identity.",
    producedMana: ['W', 'U', 'B', 'R', 'G'],
  }),
  borosSignet: makeCard({
    name: 'Boros Signet',
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Artifact',
    oracleText: '{1}, {T}: Add {R}{W}.',
    colorIdentity: ['R', 'W'],
    producedMana: ['R', 'W'],
  }),
  llanowarElves: makeCard({
    name: 'Llanowar Elves',
    manaCost: '{G}',
    cmc: 1,
    typeLine: 'Creature — Elf Druid',
    oracleText: '{T}: Add {G}.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '1',
    toughness: '1',
    producedMana: ['G'],
  }),
  grizzlyBears: makeCard({
    name: 'Grizzly Bears',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Creature — Bear',
    oracleText: '',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '2',
    toughness: '2',
  }),
  serraAngel: makeCard({
    name: 'Serra Angel',
    manaCost: '{3}{W}{W}',
    cmc: 5,
    typeLine: 'Creature — Angel',
    oracleText: 'Flying, vigilance',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Flying', 'Vigilance'],
    power: '4',
    toughness: '4',
  }),
  giantSpider: makeCard({
    name: 'Giant Spider',
    manaCost: '{3}{G}',
    cmc: 4,
    typeLine: 'Creature — Spider',
    oracleText: 'Reach',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Reach'],
    power: '2',
    toughness: '4',
  }),
  wallOfOmens: makeCard({
    name: 'Wall of Omens',
    manaCost: '{1}{W}',
    cmc: 2,
    typeLine: 'Creature — Wall',
    oracleText: 'Defender\nWhen Wall of Omens enters the battlefield, draw a card.',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Defender'],
    power: '0',
    toughness: '4',
  }),
  swordsToPlowshares: makeCard({
    name: 'Swords to Plowshares',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Exile target creature. Its controller gains life equal to its power.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  pathToExile: makeCard({
    name: 'Path to Exile',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText:
      'Exile target creature. Its controller may search their library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  cultivate: makeCard({
    name: 'Cultivate',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Sorcery',
    oracleText:
      'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.',
    colors: ['G'],
    colorIdentity: ['G'],
  }),
  counterspell: makeCard({
    name: 'Counterspell',
    manaCost: '{U}{U}',
    cmc: 2,
    typeLine: 'Instant',
    oracleText: 'Counter target spell.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  negate: makeCard({
    name: 'Negate',
    manaCost: '{1}{U}',
    cmc: 2,
    typeLine: 'Instant',
    oracleText: 'Counter target noncreature spell.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  wrathOfGod: makeCard({
    name: 'Wrath of God',
    manaCost: '{2}{W}{W}',
    cmc: 4,
    typeLine: 'Sorcery',
    oracleText: "Destroy all creatures. They can't be regenerated.",
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  blasphemousAct: makeCard({
    name: 'Blasphemous Act',
    manaCost: '{8}{R}',
    cmc: 9,
    typeLine: 'Sorcery',
    oracleText:
      'This spell costs {1} less to cast for each creature on the battlefield.\nBlasphemous Act deals 13 damage to each creature.',
    colors: ['R'],
    colorIdentity: ['R'],
  }),
  beastWithin: makeCard({
    name: 'Beast Within',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Instant',
    oracleText: 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.',
    colors: ['G'],
    colorIdentity: ['G'],
  }),
  cyclonicRift: makeCard({
    name: 'Cyclonic Rift',
    manaCost: '{1}{U}',
    cmc: 2,
    typeLine: 'Instant',
    oracleText: "Return target nonland permanent you don't control to its owner's hand.",
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  darkRitual: makeCard({
    name: 'Dark Ritual',
    manaCost: '{B}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Add {B}{B}{B}.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  demonicTutor: makeCard({
    name: 'Demonic Tutor',
    manaCost: '{1}{B}',
    cmc: 2,
    typeLine: 'Sorcery',
    oracleText: 'Search your library for a card, put that card into your hand, then shuffle.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  lightningGreaves: makeCard({
    name: 'Lightning Greaves',
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Artifact — Equipment',
    oracleText: 'Equipped creature has haste and shroud.\nEquip {0}',
  }),
  swiftfootBoots: makeCard({
    name: 'Swiftfoot Boots',
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Artifact — Equipment',
    oracleText: 'Equipped creature has hexproof and haste.\nEquip {1}',
  }),
  rhysticStudy: makeCard({
    name: 'Rhystic Study',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Enchantment',
    oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  smotheringTithe: makeCard({
    name: 'Smothering Tithe',
    manaCost: '{3}{W}',
    cmc: 4,
    typeLine: 'Enchantment',
    oracleText: 'Whenever an opponent draws a card, that player may pay {2}. If the player doesn\'t, you create a Treasure token.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  eternalWitness: makeCard({
    name: 'Eternal Witness',
    manaCost: '{1}{G}{G}',
    cmc: 3,
    typeLine: 'Creature — Human Shaman',
    oracleText: 'When Eternal Witness enters the battlefield, you may return target card from your graveyard to your hand.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '2',
    toughness: '1',
  }),
  mulldrifter: makeCard({
    name: 'Mulldrifter',
    manaCost: '{4}{U}',
    cmc: 5,
    typeLine: 'Creature — Elemental',
    oracleText: 'Flying\nWhen Mulldrifter enters the battlefield, draw two cards.',
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Flying'],
    power: '2',
    toughness: '2',
  }),
  solemnSimulacrum: makeCard({
    name: 'Solemn Simulacrum',
    manaCost: '{4}',
    cmc: 4,
    typeLine: 'Artifact Creature — Golem',
    oracleText:
      'When Solemn Simulacrum enters the battlefield, you may search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.\nWhen Solemn Simulacrum dies, you may draw a card.',
    power: '2',
    toughness: '2',
  }),
  aurelia: makeCard({
    name: 'Aurelia, the Warleader',
    manaCost: '{2}{R}{R}{W}{W}',
    cmc: 6,
    typeLine: 'Legendary Creature — Angel',
    oracleText:
      'Flying, vigilance, haste\nWhenever Aurelia, the Warleader attacks for the first time each turn, untap all creatures you control.',
    colors: ['R', 'W'],
    colorIdentity: ['R', 'W'],
    keywords: ['Flying', 'Vigilance', 'Haste'],
    power: '3',
    toughness: '4',
    canBeCommander: true,
  }),
  aesi: makeCard({
    name: 'Aesi, Tyrant of Gyre Strait',
    manaCost: '{4}{G}{U}',
    cmc: 6,
    typeLine: 'Legendary Creature — Serpent',
    oracleText:
      'You may play an additional land on each of your turns.\nWhenever a land enters the battlefield under your control, you may draw a card.',
    colors: ['G', 'U'],
    colorIdentity: ['G', 'U'],
    power: '5',
    toughness: '5',
    canBeCommander: true,
  }),
  meren: makeCard({
    name: 'Meren of Clan Nel Toth',
    manaCost: '{2}{B}{G}',
    cmc: 4,
    typeLine: 'Legendary Creature — Human Shaman',
    oracleText:
      'Whenever another creature you control dies, you get an experience counter.\nAt the beginning of your end step, choose target creature card in your graveyard.',
    colors: ['B', 'G'],
    colorIdentity: ['B', 'G'],
    power: '3',
    toughness: '4',
    canBeCommander: true,
  }),
  nivMizzet: makeCard({
    name: 'Niv-Mizzet, Parun',
    manaCost: '{U}{U}{U}{R}{R}{R}',
    cmc: 6,
    typeLine: 'Legendary Creature — Dragon Wizard',
    oracleText:
      'Flying\nWhenever you draw a card, Niv-Mizzet, Parun deals 1 damage to any target.\nWhenever a player casts an instant or sorcery spell, you draw a card.',
    colors: ['U', 'R'],
    colorIdentity: ['U', 'R'],
    keywords: ['Flying'],
    power: '5',
    toughness: '5',
    canBeCommander: true,
  }),
};

export function makeSimpleDeck(
  name: string,
  commander: CardData,
  cards: Array<{ card: CardData; quantity: number }>,
  extraCommander?: CardData
): Deck {
  const commanders: DeckCardEntry[] = [
    { cardName: commander.name, quantity: 1, categories: ['Commander'], isCommander: true, card: commander },
  ];
  if (extraCommander) {
    commanders.push({
      cardName: extraCommander.name,
      quantity: 1,
      categories: ['Commander'],
      isCommander: true,
      card: extraCommander,
    });
  }
  return {
    id: `deck-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name,
    ownerUid: 'u1',
    ownerName: 'Tester',
    format: 'commander',
    commanders,
    cards: cards.map((c) => ({
      cardName: c.card.name,
      quantity: c.quantity,
      categories: ['Main'],
      card: c.card,
    })),
    customCategories: ['Commander', 'Main'],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

/** Build a complete 100-card Commander-legal deck for realistic testing & simulations. */
export function makeFull100CardDeck(
  name: string,
  commander: CardData,
  primaryBasic: CardData,
  secondaryBasic: CardData,
  staplePool: CardData[] = []
): Deck {
  const entries: Array<{ card: CardData; quantity: number }> = [];
  const usedNames = new Set<string>([commander.name.toLowerCase()]);

  // Add staples (singleton)
  for (const card of staplePool) {
    const key = card.name.toLowerCase();
    if (usedNames.has(key)) continue;
    usedNames.add(key);
    entries.push({ card, quantity: 1 });
  }

  // Generate unique vanilla/keyword creatures matching commander identity up to 62 non-lands
  const identity = commander.colorIdentity;
  const targetNonLands = 62;
  let creatureIdx = 1;
  while (entries.length < targetNonLands) {
    const color: ManaColor | undefined = identity[creatureIdx % Math.max(1, identity.length)];
    const cmc = 2 + (creatureIdx % 4);
    const power = String(2 + (creatureIdx % 4));
    const toughness = String(2 + ((creatureIdx + 1) % 4));
    const manaCost = color ? `{${cmc - 1}}{${color}}` : `{${cmc}}`;
    const kwOptions: string[][] = [[], ['Flying'], ['Vigilance'], ['Trample'], ['Lifelink'], ['Haste']];
    const keywords = kwOptions[creatureIdx % kwOptions.length];
    const cName = `${name} Soldier #${creatureIdx}`;
    entries.push({
      card: makeCard({
        name: cName,
        manaCost,
        cmc,
        typeLine: 'Creature — Soldier',
        oracleText: keywords.join(', '),
        colors: color ? [color] : [],
        colorIdentity: color ? [color] : [],
        keywords,
        power,
        toughness,
      }),
      quantity: 1,
    });
    creatureIdx++;
  }

  // Fill remaining 37 slots with basic lands (total = 1 commander + 62 non-lands + 37 lands = 100)
  const landsNeeded = 99 - entries.length;
  const half = Math.floor(landsNeeded / 2);
  entries.push({ card: primaryBasic, quantity: half });
  entries.push({ card: secondaryBasic, quantity: landsNeeded - half });

  return makeSimpleDeck(name, commander, entries);
}

/** Dispatch an action and throw if it unexpectedly failed. */
export function mustApply(state: GameState, action: GameAction): GameState {
  const res = applyAction(state, action);
  if (!res.ok) {
    throw new Error(`Expected action ${action.type} to succeed, but failed: ${res.error}`);
  }
  return res.state;
}

/** Have all players keep their opening 7 hands to enter Turn 1. */
export function keepAllHands(state: GameState): GameState {
  let s = state;
  for (const p of s.players) {
    if (!p.hasKeptHand) {
      s = mustApply(s, { type: 'KEEP_HAND', playerId: p.id });
    }
  }
  return s;
}

/** Have every alive player pass priority once in APNAP order (resolving top stack or advancing step). */
export function passAllPriority(state: GameState): GameState {
  let s = state;
  const startStep = s.step;
  const startTurn = s.turnNumber;
  const startStackLen = s.stack.length;
  const startTopId = s.stack[s.stack.length - 1]?.id;
  for (let i = 0; i < s.players.length + 2; i++) {
    if (s.status !== 'playing' || s.pendingChoice) break;
    const prio = s.players[s.priorityPlayerIndex];
    s = mustApply(s, { type: 'PASS_PRIORITY', playerId: prio.id });
    const currentTopId = s.stack[s.stack.length - 1]?.id;
    if (
      s.step !== startStep ||
      s.turnNumber !== startTurn ||
      s.stack.length !== startStackLen ||
      currentTopId !== startTopId
    ) {
      break;
    }
  }
  return s;
}

/** Advance by passing priority until `targetStep` (and optional `targetTurn`) is reached. */
export function advanceToStep(
  state: GameState,
  targetStep: GameState['step'],
  targetTurn?: number
): GameState {
  let s = state;
  for (let guard = 0; guard < 160; guard++) {
    if (s.step === targetStep && (targetTurn === undefined || s.turnNumber === targetTurn)) {
      return s;
    }
    if (s.status !== 'playing') break;
    if (s.pendingChoice) {
      if (s.pendingChoice.kind === 'discard' && s.step === 'cleanup') {
        const toDiscard = (s.zones.hands[s.pendingChoice.playerId] ?? []).slice(
          0,
          s.pendingChoice.minSelections
        );
        s = mustApply(s, {
          type: 'RESOLVE_CHOICE',
          playerId: s.pendingChoice.playerId,
          choiceId: s.pendingChoice.id,
          selectedIds: toDiscard,
        });
        continue;
      }
      break;
    }
    const prio = s.players[s.priorityPlayerIndex];
    s = mustApply(s, { type: 'PASS_PRIORITY', playerId: prio.id });
  }
  throw new Error(
    `Failed to reach step ${targetStep} (turn ${targetTurn ?? 'any'}); stuck at turn ${s.turnNumber} ${s.step}`
  );
}

/**
 * Verify strict engine invariants:
 * - Every original non-token card exists in EXACTLY ONE zone array (or on stack)
 * - `state.cards[id].zone` strictly matches that zone
 * - No NaN values in numeric fields, no negative mana pool entries
 */
export function assertCardConservationInvariants(
  state: GameState,
  expectedOriginalIds: string[]
): void {
  const seenCounts = new Map<string, string[]>();
  const record = (id: string, zoneName: string) => {
    const arr = seenCounts.get(id) ?? [];
    arr.push(zoneName);
    seenCounts.set(id, arr);
    const card = state.cards[id];
    if (!card) {
      throw new Error(`Zone "${zoneName}" references missing card instanceId "${id}"`);
    }
    if (card.zone !== zoneName) {
      throw new Error(
        `Zone mismatch for "${id}" (${card.card.name}): resides in "${zoneName}" but card.zone is "${card.zone}"`
      );
    }
  };

  for (const pid of Object.keys(state.zones.libraries)) {
    for (const id of state.zones.libraries[pid]) record(id, 'library');
  }
  for (const pid of Object.keys(state.zones.hands)) {
    for (const id of state.zones.hands[pid]) record(id, 'hand');
  }
  for (const id of state.zones.battlefield) record(id, 'battlefield');
  for (const pid of Object.keys(state.zones.graveyards)) {
    for (const id of state.zones.graveyards[pid]) record(id, 'graveyard');
  }
  for (const id of state.zones.exile) record(id, 'exile');
  for (const pid of Object.keys(state.zones.command)) {
    for (const id of state.zones.command[pid]) record(id, 'command');
  }
  for (const item of state.stack) {
    if (item.kind === 'spell') {
      record(item.sourceInstanceId, 'stack');
    }
  }

  for (const origId of expectedOriginalIds) {
    const zones = seenCounts.get(origId) ?? [];
    if (zones.length !== 1) {
      const card = state.cards[origId];
      throw new Error(
        `Card conservation violated for "${origId}" (${card?.card.name ?? 'missing'}): found in ${zones.length} zone(s): [${zones.join(', ')}]`
      );
    }
  }

  for (const p of state.players) {
    if (!Number.isFinite(p.life) || !Number.isFinite(p.poison)) {
      throw new Error(`Invalid numeric player stats for ${p.id}`);
    }
    for (const val of Object.values(p.manaPool)) {
      if (!Number.isFinite(val) || val < 0) {
        throw new Error(`Invalid mana pool entry (${val}) for ${p.id}`);
      }
    }
  }
}
