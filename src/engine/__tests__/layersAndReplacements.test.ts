import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, GameState, ZoneType } from '@/types';
import {
  evaluateCardCharacteristics,
  evaluateContinuousEffects,
  getLayerSummaryForCard,
} from '../layers';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  applyTokenReplacements,
  applyZoneChangeReplacements,
  evaluateEnteredTapped,
  isPhasedOut,
  shouldPermanentEnterTapped,
} from '../replacements';
import { CARDS, makeCard } from './testHelpers';

// ---------------------------------------------------------------------------
// Minimal deterministic GameState builder (pure, zero side effects)
// ---------------------------------------------------------------------------

function makeEmptyGameState(playerCount = 2): GameState {
  const players = Array.from({ length: playerCount }, (_, i) => ({
    id: `p${i + 1}`,
    uid: `u${i + 1}`,
    name: `Player ${i + 1}`,
    isBot: false,
    seatIndex: i,
    life: 40,
    poison: 0,
    commanderDamageTaken: {},
    commanderTax: {},
    manaPool: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 },
    landPlaysRemaining: 1,
    mulliganCount: 0,
    hasKeptHand: true,
    eliminated: false,
    commanders: [],
    autoPass: false,
    holdFullControl: false,
    cardsCastThisGame: {},
  }));

  const libraries: Record<string, string[]> = {};
  const hands: Record<string, string[]> = {};
  const graveyards: Record<string, string[]> = {};
  const command: Record<string, string[]> = {};
  for (const p of players) {
    libraries[p.id] = [];
    hands[p.id] = [];
    graveyards[p.id] = [];
    command[p.id] = [];
  }

  return {
    gameId: 'test-layers-replacements',
    format: 'commander',
    settings: {
      startingLife: 40,
      commanderDamageThreshold: 21,
      poisonThreshold: 10,
      freeFirstMulligan: true,
      allowUndo: true,
      softLegalityWarnings: true,
      format: 'commander',
    },
    status: 'playing',
    turnNumber: 4,
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    passedPriorityPlayerIds: [],
    phase: 'precombat_main',
    step: 'precombat_main',
    players,
    cards: {},
    zones: {
      libraries,
      hands,
      battlefield: [],
      graveyards,
      exile: [],
      command,
    },
    stack: [],
    combat: { active: false, attackers: [], blockers: [], damageAssigned: false },
    pendingChoice: null,
    log: [],
    rngSeed: 12345,
    actionSequence: 1,
    startedAt: '2026-01-01T00:00:00Z',
  };
}

let testInstanceSeq = 0;

function addCardToState(
  state: GameState,
  card: CardData,
  opts: {
    instanceId?: string;
    ownerId?: string;
    controllerId?: string;
    zone?: ZoneType;
    enteredBattlefieldTurn?: number;
    counters?: Record<string, number>;
    powerMod?: number;
    toughnessMod?: number;
    tempPowerMod?: number;
    tempToughnessMod?: number;
    attachedTo?: string;
    isToken?: boolean;
    grantedKeywords?: string[];
    tempGrantedKeywords?: string[];
    notes?: string;
  } = {}
): CardInstance {
  testInstanceSeq += 1;
  const instanceId = opts.instanceId ?? `inst_${testInstanceSeq}`;
  const ownerId = opts.ownerId ?? 'p1';
  const controllerId = opts.controllerId ?? ownerId;
  const zone: ZoneType = opts.zone ?? 'battlefield';

  const inst: CardInstance = {
    instanceId,
    card,
    ownerId,
    controllerId,
    zone,
    tapped: false,
    summoningSick: false,
    damageMarked: 0,
    counters: { ...(opts.counters ?? {}) },
    powerMod: opts.powerMod ?? 0,
    toughnessMod: opts.toughnessMod ?? 0,
    tempPowerMod: opts.tempPowerMod ?? 0,
    tempToughnessMod: opts.tempToughnessMod ?? 0,
    attachedTo: opts.attachedTo,
    isCommander: false,
    isToken: opts.isToken ?? false,
    automationTier: 'scripted',
    grantedKeywords: [...(opts.grantedKeywords ?? [])],
    tempGrantedKeywords: opts.tempGrantedKeywords ? [...opts.tempGrantedKeywords] : undefined,
    enteredBattlefieldTurn: opts.enteredBattlefieldTurn ?? 1,
    notes: opts.notes,
  };

  state.cards[instanceId] = inst;
  switch (zone) {
    case 'battlefield':
      state.zones.battlefield.push(instanceId);
      break;
    case 'hand':
      state.zones.hands[ownerId].push(instanceId);
      break;
    case 'graveyard':
      state.zones.graveyards[ownerId].push(instanceId);
      break;
    case 'library':
      state.zones.libraries[ownerId].push(instanceId);
      break;
    case 'exile':
      state.zones.exile.push(instanceId);
      break;
    case 'command':
      state.zones.command[ownerId].push(instanceId);
      break;
    case 'stack':
      break;
  }
  return inst;
}

// ---------------------------------------------------------------------------
// Canonical Card Definitions for Layer 1–7 & Replacement Testing
// ---------------------------------------------------------------------------

const TEST_CARDS = {
  bloodMoon: makeCard({
    name: 'Blood Moon',
    manaCost: '{2}{R}',
    cmc: 3,
    typeLine: 'Enchantment',
    oracleText: 'Nonbasic lands are Mountains.',
    colors: ['R'],
  }),
  magusOfTheMoon: makeCard({
    name: 'Magus of the Moon',
    manaCost: '{2}{R}',
    cmc: 3,
    typeLine: 'Creature — Human Wizard',
    oracleText: 'Nonbasic lands are Mountains.',
    colors: ['R'],
    power: '2',
    toughness: '2',
  }),
  urborg: makeCard({
    name: 'Urborg, Tomb of Yawgmoth',
    typeLine: 'Legendary Land',
    oracleText: 'Each land is a Swamp in addition to its other land types.',
  }),
  yavimaya: makeCard({
    name: 'Yavimaya, Cradle of Growth',
    typeLine: 'Legendary Land',
    oracleText: 'Each land is a Forest in addition to its other land types.',
  }),
  dryadOfTheIlysianGrove: makeCard({
    name: 'Dryad of the Ilysian Grove',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Enchantment Creature — Nymph Dryad',
    oracleText:
      'You may play an additional land on each of your turns.\nLands you control are every basic land type in addition to their other types.',
    colors: ['G'],
    power: '2',
    toughness: '4',
  }),
  chromaticLantern: makeCard({
    name: 'Chromatic Lantern',
    manaCost: '{3}',
    cmc: 3,
    typeLine: 'Artifact',
    oracleText: 'Lands you control have "{T}: Add one mana of any color."\n{T}: Add one mana of any color.',
  }),
  ashaya: makeCard({
    name: 'Ashaya, Soul of the Wild',
    manaCost: '{3}{G}{G}',
    cmc: 5,
    typeLine: 'Legendary Creature — Elemental',
    oracleText:
      "Ashaya, Soul of the Wild's power and toughness are each equal to the number of lands you control.\nNontoken creatures you control are Forest lands in addition to their other types.",
    colors: ['G'],
    power: '*',
    toughness: '*',
  }),
  mycosynthLattice: makeCard({
    name: 'Mycosynth Lattice',
    manaCost: '{6}',
    cmc: 6,
    typeLine: 'Artifact',
    oracleText:
      "All permanents are artifacts in addition to their other types.\nAll cards that aren't on the battlefield, spells, and permanents are colorless.",
  }),
  enchantedEvening: makeCard({
    name: 'Enchanted Evening',
    manaCost: '{3}{W/U}{W/U}',
    cmc: 5,
    typeLine: 'Enchantment',
    oracleText: 'All permanents are enchantments in addition to their other types.',
    colors: ['W', 'U'],
  }),
  breedingPool: makeCard({
    name: 'Breeding Pool',
    typeLine: 'Land — Forest Island',
    oracleText:
      '({T}: Add {G} or {U}.)\nAs Breeding Pool enters the battlefield, you may pay 2 life. If you don\'t, it enters the battlefield tapped.',
    producedMana: ['G', 'U'],
  }),
  bojukaBog: makeCard({
    name: 'Bojuka Bog',
    typeLine: 'Land',
    oracleText: 'Bojuka Bog enters the battlefield tapped.\n{T}: Add {B}.',
    producedMana: ['B'],
  }),
  dragonskullSummit: makeCard({
    name: 'Dragonskull Summit',
    typeLine: 'Land',
    oracleText:
      'Dragonskull Summit enters the battlefield tapped unless you control a Swamp or a Mountain.\n{T}: Add {B} or {R}.',
    producedMana: ['B', 'R'],
  }),
  humility: makeCard({
    name: 'Humility',
    manaCost: '{2}{W}{W}',
    cmc: 4,
    typeLine: 'Enchantment',
    oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
    colors: ['W'],
  }),
  dressDown: makeCard({
    name: 'Dress Down',
    manaCost: '{1}{U}',
    cmc: 2,
    typeLine: 'Enchantment',
    oracleText: 'Flash\nAll creatures lose all abilities.',
    colors: ['U'],
    keywords: ['Flash'],
  }),
  godheadOfAwe: makeCard({
    name: 'Godhead of Awe',
    manaCost: '{W/U}{W/U}{W/U}{W/U}{W/U}',
    cmc: 5,
    typeLine: 'Creature — Spirit Avatar',
    oracleText: 'Flying\nOther creatures have base power and toughness 1/1.',
    colors: ['W', 'U'],
    keywords: ['Flying'],
    power: '4',
    toughness: '4',
  }),
  overwhelmingSplendor: makeCard({
    name: 'Overwhelming Splendor',
    manaCost: '{6}{W}{W}',
    cmc: 8,
    typeLine: 'Enchantment — Aura Curse',
    oracleText:
      'Enchant player\nCreatures enchanted player controls lose all abilities and have base power and toughness 1/1.',
    colors: ['W'],
  }),
  archetypeOfImagination: makeCard({
    name: 'Archetype of Imagination',
    manaCost: '{4}{U}{U}',
    cmc: 6,
    typeLine: 'Enchantment Creature — Human Wizard',
    oracleText:
      "Creatures you control have flying.\nCreatures your opponents control lose flying and can't have or gain flying.",
    colors: ['U'],
    power: '3',
    toughness: '2',
  }),
  levitation: makeCard({
    name: 'Levitation',
    manaCost: '{2}{U}{U}',
    cmc: 4,
    typeLine: 'Enchantment',
    oracleText: 'Creatures you control have flying.',
    colors: ['U'],
  }),
  akromasMemorial: makeCard({
    name: "Akroma's Memorial",
    manaCost: '{7}',
    cmc: 7,
    typeLine: 'Legendary Artifact',
    oracleText:
      'Creatures you control have flying, first strike, vigilance, trample, haste, and protection from black and from red.',
  }),
  eldraziMonument: makeCard({
    name: 'Eldrazi Monument',
    manaCost: '{5}',
    cmc: 5,
    typeLine: 'Artifact',
    oracleText: 'Creatures you control get +1/+1 and have flying and indestructible.',
  }),
  gloriousAnthem: makeCard({
    name: 'Glorious Anthem',
    manaCost: '{1}{W}{W}',
    cmc: 3,
    typeLine: 'Enchantment',
    oracleText: 'Creatures you control get +1/+1.',
    colors: ['W'],
  }),
  eleshNorn: makeCard({
    name: 'Elesh Norn, Grand Cenobite',
    manaCost: '{5}{W}{W}',
    cmc: 7,
    typeLine: 'Legendary Creature — Phyrexian Praetor',
    oracleText:
      'Vigilance\nOther creatures you control get +2/+2.\nCreatures your opponents control get -2/-2.',
    colors: ['W'],
    keywords: ['Vigilance'],
    power: '4',
    toughness: '7',
  }),
  tarmogoyf: makeCard({
    name: 'Tarmogoyf',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Creature — Lhurgoyf',
    oracleText:
      "Tarmogoyf's power is equal to the number of card types among cards in all graveyards and its toughness is equal to that number plus 1.",
    colors: ['G'],
    power: '*',
    toughness: '1+*',
  }),
  serraAvatar: makeCard({
    name: 'Serra Avatar',
    manaCost: '{4}{W}{W}{W}',
    cmc: 7,
    typeLine: 'Creature — Avatar',
    oracleText: "Serra Avatar's power and toughness are each equal to your life total.",
    colors: ['W'],
    power: '*',
    toughness: '*',
  }),
  maro: makeCard({
    name: 'Maro',
    manaCost: '{2}{G}{G}',
    cmc: 4,
    typeLine: 'Creature — Elemental',
    oracleText: "Maro's power and toughness are each equal to the number of cards in your hand.",
    colors: ['G'],
    power: '*',
    toughness: '*',
  }),
  jacePlaneswalker: makeCard({
    name: 'Jace, the Mind Sculptor',
    manaCost: '{2}{U}{U}',
    cmc: 4,
    typeLine: 'Legendary Planeswalker — Jace',
    oracleText: '+2: Look at the top card of target player\'s library.\n0: Draw three cards.',
    colors: ['U'],
    loyalty: '3',
  }),
  doublingSeason: makeCard({
    name: 'Doubling Season',
    manaCost: '{4}{G}',
    cmc: 5,
    typeLine: 'Enchantment',
    oracleText:
      'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
    colors: ['G'],
  }),
  parallelLives: makeCard({
    name: 'Parallel Lives',
    manaCost: '{3}{G}',
    cmc: 4,
    typeLine: 'Enchantment',
    oracleText:
      'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
    colors: ['G'],
  }),
  anointedProcession: makeCard({
    name: 'Anointed Procession',
    manaCost: '{3}{W}',
    cmc: 4,
    typeLine: 'Enchantment',
    oracleText:
      'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
    colors: ['W'],
  }),
  mondrak: makeCard({
    name: 'Mondrak, Glory Dominus',
    manaCost: '{2}{W}{W}',
    cmc: 4,
    typeLine: 'Legendary Creature — Phyrexian Horror',
    oracleText:
      'If one or more tokens would be created under your control, twice that many of those tokens are created instead.',
    colors: ['W'],
    power: '4',
    toughness: '4',
  }),
  ojerTaq: makeCard({
    name: 'Ojer Taq, Deepest Foundation',
    manaCost: '{4}{W}{W}',
    cmc: 6,
    typeLine: 'Legendary Creature — God',
    oracleText:
      'Vigilance\nIf one or more creature tokens would be created under your control, three times that many of those tokens are created instead.',
    colors: ['W'],
    keywords: ['Vigilance'],
    power: '6',
    toughness: '6',
  }),
  chatterfang: makeCard({
    name: 'Chatterfang, Squirrel General',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Legendary Creature — Squirrel Warrior',
    oracleText:
      'Forestwalk\nIf one or more tokens would be created under your control, those tokens plus that many 1/1 green Squirrel creature tokens are created instead.',
    colors: ['G'],
    power: '3',
    toughness: '3',
  }),
  primalVigor: makeCard({
    name: 'Primal Vigor',
    manaCost: '{4}{G}',
    cmc: 5,
    typeLine: 'Enchantment',
    oracleText:
      'If one or more tokens would be created, twice that many of those tokens are created instead.\nIf one or more +1/+1 counters would be put on a creature, twice that many +1/+1 counters are put on that creature instead.',
    colors: ['G'],
  }),
  hardenedScales: makeCard({
    name: 'Hardened Scales',
    manaCost: '{G}',
    cmc: 1,
    typeLine: 'Enchantment',
    oracleText:
      'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.',
    colors: ['G'],
  }),
  branchingEvolution: makeCard({
    name: 'Branching Evolution',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Enchantment',
    oracleText:
      'If one or more +1/+1 counters would be put on a creature you control, twice that many +1/+1 counters are put on it instead.',
    colors: ['G'],
  }),
  vorinclex: makeCard({
    name: 'Vorinclex, Monstrous Raider',
    manaCost: '{4}{G}{G}',
    cmc: 6,
    typeLine: 'Legendary Creature — Phyrexian Praetor',
    oracleText:
      'Trample, haste\nIf you would put one or more counters on a permanent or player, put twice that many of each of those kinds of counters on that permanent or player instead.\nIf an opponent would put one or more counters on a permanent or player, put half that many of each of those kinds of counters on that permanent or player instead, rounded down.',
    colors: ['G'],
    keywords: ['Trample', 'Haste'],
    power: '6',
    toughness: '6',
  }),
  corpsejackMenace: makeCard({
    name: 'Corpsejack Menace',
    manaCost: '{2}{B}{G}',
    cmc: 4,
    typeLine: 'Creature — Fungus',
    oracleText:
      'If one or more +1/+1 counters would be put on a creature you control, twice that many +1/+1 counters are put on it instead.',
    colors: ['B', 'G'],
    power: '4',
    toughness: '4',
  }),
  pir: makeCard({
    name: 'Pir, Imaginative Rascal',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Legendary Creature — Human',
    oracleText:
      'If one or more counters would be put on a permanent your team controls, that many plus one of each of those kinds of counters are put on that permanent instead.',
    colors: ['G'],
    power: '1',
    toughness: '1',
  }),
  windingConstrictor: makeCard({
    name: 'Winding Constrictor',
    manaCost: '{B}{G}',
    cmc: 2,
    typeLine: 'Creature — Snake',
    oracleText:
      'If one or more counters would be put on an artifact or creature you control, that many plus one of each of those kinds of counters are put on that permanent instead.',
    colors: ['B', 'G'],
    power: '2',
    toughness: '3',
  }),
  restInPeace: makeCard({
    name: 'Rest in Peace',
    manaCost: '{1}{W}',
    cmc: 2,
    typeLine: 'Enchantment',
    oracleText: 'If a card or token would be put into a graveyard from anywhere, exile it instead.',
    colors: ['W'],
  }),
  leylineOfTheVoid: makeCard({
    name: 'Leyline of the Void',
    manaCost: '{2}{B}{B}',
    cmc: 4,
    typeLine: 'Enchantment',
    oracleText: "If a card would be put into an opponent's graveyard from anywhere, exile it instead.",
    colors: ['B'],
  }),
  dauthiVoidwalker: makeCard({
    name: 'Dauthi Voidwalker',
    manaCost: '{B}{B}',
    cmc: 2,
    typeLine: 'Creature — Dauthi Rogue',
    oracleText:
      "Shadow\nIf a card would be put into an opponent's graveyard from anywhere, instead exile it with a void counter on it.",
    colors: ['B'],
    power: '3',
    toughness: '2',
  }),
  kalitas: makeCard({
    name: 'Kalitas, Traitor of Ghet',
    manaCost: '{2}{B}{B}',
    cmc: 4,
    typeLine: 'Legendary Creature — Vampire Warrior',
    oracleText:
      'Lifelink\nIf a nontoken creature an opponent controls would die, instead exile that card and create a 2/2 black Zombie creature token.',
    colors: ['B'],
    keywords: ['Lifelink'],
    power: '3',
    toughness: '4',
  }),
  wheelOfSunAndMoon: makeCard({
    name: 'Wheel of Sun and Moon',
    manaCost: '{G/W}{G/W}',
    cmc: 2,
    typeLine: 'Enchantment — Aura',
    oracleText:
      "Enchant player\nIf a card would be put into enchanted player's graveyard from anywhere, instead that card is revealed and put on the bottom of that player's library.",
    colors: ['G', 'W'],
  }),
  blightsteelColossus: makeCard({
    name: 'Blightsteel Colossus',
    manaCost: '{12}',
    cmc: 12,
    typeLine: 'Artifact Creature — Phyrexian Golem',
    oracleText:
      "Trample, infect, indestructible\nIf Blightsteel Colossus would be put into a graveyard from anywhere, reveal Blightsteel Colossus and shuffle it into its owner's library instead.",
    keywords: ['Trample', 'Infect', 'Indestructible'],
    power: '11',
    toughness: '11',
  }),
  emrakul: makeCard({
    name: 'Emrakul, the Aeons Torn',
    manaCost: '{15}',
    cmc: 15,
    typeLine: 'Legendary Creature — Eldrazi',
    oracleText:
      'Flying, protection from spells that are one or more colors, annihilator 6\nWhen Emrakul, the Aeons Torn is put into a graveyard from anywhere, its owner shuffles their graveyard into their library.',
    keywords: ['Flying'],
    power: '15',
    toughness: '15',
  }),
  fieryEmancipation: makeCard({
    name: 'Fiery Emancipation',
    manaCost: '{3}{R}{R}{R}',
    cmc: 6,
    typeLine: 'Enchantment',
    oracleText:
      'If a source you control would deal damage to a permanent or player, it deals triple that damage instead.',
    colors: ['R'],
  }),
  cityOnFire: makeCard({
    name: 'City on Fire',
    manaCost: '{5}{R}{R}{R}',
    cmc: 8,
    typeLine: 'Enchantment',
    oracleText:
      'Convoke\nIf a source you control would deal damage to a permanent or player, it deals triple that damage instead.',
    colors: ['R'],
  }),
  furnaceOfRath: makeCard({
    name: 'Furnace of Rath',
    manaCost: '{1}{R}{R}{R}',
    cmc: 4,
    typeLine: 'Enchantment',
    oracleText:
      'If a source would deal damage to a permanent or player, it deals double that damage to that permanent or player instead.',
    colors: ['R'],
  }),
  gratuitousViolence: makeCard({
    name: 'Gratuitous Violence',
    manaCost: '{2}{R}{R}{R}',
    cmc: 5,
    typeLine: 'Enchantment',
    oracleText:
      'If a creature you control would deal damage to a permanent or player, it deals double that damage to that permanent or player instead.',
    colors: ['R'],
  }),
  torbran: makeCard({
    name: 'Torbran, Thane of Red Fell',
    manaCost: '{1}{R}{R}{R}',
    cmc: 4,
    typeLine: 'Legendary Creature — Dwarf Noble',
    oracleText:
      'If a red source you control would deal damage to an opponent or a permanent an opponent controls, it deals that much damage plus 2 instead.',
    colors: ['R'],
    power: '2',
    toughness: '4',
  }),
  solphim: makeCard({
    name: 'Solphim, Mayhem Dominus',
    manaCost: '{2}{R}{R}',
    cmc: 4,
    typeLine: 'Legendary Creature — Phyrexian Horror',
    oracleText:
      'If a source you control would deal noncombat damage to an opponent or a permanent an opponent controls, it deals double that damage instead.',
    colors: ['R'],
    power: '5',
    toughness: '4',
  }),
  lightningBolt: makeCard({
    name: 'Lightning Bolt',
    manaCost: '{R}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Lightning Bolt deals 3 damage to any target.',
    colors: ['R'],
  }),
  redCreature: makeCard({
    name: 'Goblin Guide',
    manaCost: '{R}',
    cmc: 1,
    typeLine: 'Creature — Goblin Scout',
    oracleText: 'Haste',
    colors: ['R'],
    keywords: ['Haste'],
    power: '2',
    toughness: '2',
  }),
  platinumEmperion: makeCard({
    name: 'Platinum Emperion',
    manaCost: '{8}',
    cmc: 8,
    typeLine: 'Artifact Creature — Golem',
    oracleText: "Your life total can't change.",
    power: '8',
    toughness: '8',
  }),
  erebos: makeCard({
    name: 'Erebos, God of the Dead',
    manaCost: '{3}{B}',
    cmc: 4,
    typeLine: 'Legendary Enchantment Creature — God',
    oracleText: "Indestructible\nYour opponents can't gain life.",
    colors: ['B'],
    keywords: ['Indestructible'],
    power: '5',
    toughness: '7',
  }),
  sulfuricVortex: makeCard({
    name: 'Sulfuric Vortex',
    manaCost: '{1}{R}{R}',
    cmc: 3,
    typeLine: 'Enchantment',
    oracleText:
      'At the beginning of each player\'s upkeep, Sulfuric Vortex deals 2 damage to that player.\nIf a player would gain life, that player gains no life instead.',
    colors: ['R'],
  }),
  rhoxFaithmender: makeCard({
    name: 'Rhox Faithmender',
    manaCost: '{3}{W}',
    cmc: 4,
    typeLine: 'Creature — Rhino Monk',
    oracleText: 'Lifelink\nIf you would gain life, you gain twice that much life instead.',
    colors: ['W'],
    keywords: ['Lifelink'],
    power: '1',
    toughness: '5',
  }),
  boonReflection: makeCard({
    name: 'Boon Reflection',
    manaCost: '{4}{W}',
    cmc: 5,
    typeLine: 'Enchantment',
    oracleText: 'If you would gain life, you gain twice that much life instead.',
    colors: ['W'],
  }),
  alhammarretsArchive: makeCard({
    name: "Alhammarret's Archive",
    manaCost: '{5}',
    cmc: 5,
    typeLine: 'Legendary Artifact',
    oracleText: 'If you would gain life, you gain twice that much life instead.',
  }),
  blindObedience: makeCard({
    name: 'Blind Obedience',
    manaCost: '{1}{W}',
    cmc: 2,
    typeLine: 'Enchantment',
    oracleText: 'Extort\nArtifacts and creatures your opponents control enter the battlefield tapped.',
    colors: ['W'],
  }),
  kismet: makeCard({
    name: 'Kismet',
    manaCost: '{3}{W}',
    cmc: 4,
    typeLine: 'Enchantment',
    oracleText: 'Artifacts, creatures, and lands your opponents control enter the battlefield tapped.',
    colors: ['W'],
  }),
  frozenAether: makeCard({
    name: 'Frozen Aether',
    manaCost: '{3}{U}',
    cmc: 4,
    typeLine: 'Enchantment',
    oracleText: 'Artifacts, creatures, and lands your opponents control enter the battlefield tapped.',
    colors: ['U'],
  }),
  amuletOfVigor: makeCard({
    name: 'Amulet of Vigor',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact',
    oracleText: 'Whenever a permanent enters the battlefield tapped and under your control, untap it.',
  }),
  soldierToken: makeCard({
    name: 'Soldier',
    typeLine: 'Token Creature — Soldier',
    oracleText: '',
    colors: ['W'],
    power: '1',
    toughness: '1',
  }),
};

// ===========================================================================
// 1. LAYER 4 & LAYER 5 (Type-Changing, Color-Changing & CR 613.8 Dependencies)
// ===========================================================================

describe('CR 613 Layer 4 & Layer 5 — Type-changing, Color-changing & Dependencies', () => {
  it('Blood Moon turns nonbasic lands into Mountains ({T}: Add {R}) while leaving Basic Lands untouched', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.bloodMoon, { ownerId: 'p1', enteredBattlefieldTurn: 2 });
    const tower = addCardToState(state, CARDS.commandTower, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    const pool = addCardToState(state, TEST_CARDS.breedingPool, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    const plains = addCardToState(state, CARDS.plains, { ownerId: 'p2', enteredBattlefieldTurn: 1 });

    const all = evaluateContinuousEffects(state);

    expect(all[tower.instanceId].subtypes).toEqual(['Mountain']);
    expect(all[tower.instanceId].typeLine).toBe('Land — Mountain');
    expect(all[tower.instanceId].producedMana).toEqual(['R']);
    expect(all[tower.instanceId].abilitiesRemoved).toBe(true);

    expect(all[pool.instanceId].subtypes).toEqual(['Mountain']);
    expect(all[pool.instanceId].producedMana).toEqual(['R']);
    expect(all[pool.instanceId].abilitiesRemoved).toBe(true);

    // Basic Plains is completely untouched
    expect(all[plains.instanceId].subtypes).toEqual(['Plains']);
    expect(all[plains.instanceId].producedMana).toEqual(['W']);
    expect(all[plains.instanceId].abilitiesRemoved).toBe(false);
  });

  it('Blood Moon + Urborg, Tomb of Yawgmoth dependency: Blood Moon ALWAYS wins regardless of timestamp', () => {
    for (const [urborgTurn, moonTurn] of [
      [1, 3], // Urborg entered earlier
      [3, 1], // Urborg entered AFTER Blood Moon
    ] as const) {
      const state = makeEmptyGameState();
      const urborg = addCardToState(state, TEST_CARDS.urborg, {
        ownerId: 'p1',
        enteredBattlefieldTurn: urborgTurn,
      });
      addCardToState(state, TEST_CARDS.bloodMoon, {
        ownerId: 'p2',
        enteredBattlefieldTurn: moonTurn,
      });
      const plains = addCardToState(state, CARDS.plains, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
      const tower = addCardToState(state, CARDS.commandTower, { ownerId: 'p1', enteredBattlefieldTurn: 2 });

      const all = evaluateContinuousEffects(state);

      // Urborg is nonbasic -> becomes Mountain and loses its ability -> NO lands become Swamps!
      expect(all[urborg.instanceId].typeLine).toBe('Legendary Land — Mountain');
      expect(all[urborg.instanceId].subtypes).toEqual(['Mountain']);
      expect(all[urborg.instanceId].producedMana).toEqual(['R']);
      expect(all[urborg.instanceId].abilitiesRemoved).toBe(true);

      expect(all[plains.instanceId].subtypes).toEqual(['Plains']);
      expect(all[plains.instanceId].producedMana).toEqual(['W']);

      expect(all[tower.instanceId].subtypes).toEqual(['Mountain']);
      expect(all[tower.instanceId].producedMana).toEqual(['R']);
    }
  });

  it('Blood Moon + Yavimaya, Cradle of Growth dependency: Blood Moon ALWAYS wins regardless of timestamp', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.bloodMoon, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    const yavimaya = addCardToState(state, TEST_CARDS.yavimaya, { ownerId: 'p2', enteredBattlefieldTurn: 5 });
    const island = addCardToState(state, CARDS.island, { ownerId: 'p2', enteredBattlefieldTurn: 1 });

    const all = evaluateContinuousEffects(state);
    expect(all[yavimaya.instanceId].subtypes).toEqual(['Mountain']);
    expect(all[yavimaya.instanceId].abilitiesRemoved).toBe(true);
    expect(all[island.instanceId].subtypes).toEqual(['Island']);
    expect(all[island.instanceId].producedMana).toEqual(['U']);
  });

  it('Urborg + Yavimaya (no Blood Moon) make every land both a Swamp and a Forest in addition', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.urborg, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(state, TEST_CARDS.yavimaya, { ownerId: 'p2', enteredBattlefieldTurn: 2 });
    const plains = addCardToState(state, CARDS.plains, { ownerId: 'p1', enteredBattlefieldTurn: 1 });

    const c = evaluateCardCharacteristics(state, plains.instanceId)!;
    expect(c.subtypes).toEqual(['Plains', 'Swamp', 'Forest']);
    expect(c.producedMana).toEqual(['W', 'B', 'G']);
  });

  it('Ashaya turns controller nontoken creatures into Forest lands (excluding tokens & opponents) and counts them in Layer 7a', () => {
    const state = makeEmptyGameState();
    const ashaya = addCardToState(state, TEST_CARDS.ashaya, { ownerId: 'p1', enteredBattlefieldTurn: 3 });
    const bear = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 2 });
    const token = addCardToState(state, TEST_CARDS.soldierToken, {
      ownerId: 'p1',
      isToken: true,
      enteredBattlefieldTurn: 2,
    });
    const oppBear = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p2', enteredBattlefieldTurn: 2 });
    addCardToState(state, CARDS.forest, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(state, CARDS.forest, { ownerId: 'p1', enteredBattlefieldTurn: 2 });

    const all = evaluateContinuousEffects(state);

    // P1's nontoken creatures become Forest Lands
    expect(all[bear.instanceId].isCreature).toBe(true);
    expect(all[bear.instanceId].isLand).toBe(true);
    expect(all[bear.instanceId].subtypes).toContain('Forest');
    expect(all[bear.instanceId].producedMana).toContain('G');

    // Token creature & opponent creature do NOT become lands
    expect(all[token.instanceId].isLand).toBe(false);
    expect(all[oppBear.instanceId].isLand).toBe(false);

    // Ashaya's 7a CDA counts 2 Forests + Grizzly Bears + Ashaya itself = 4 lands -> 4/4!
    expect(all[ashaya.instanceId].power).toBe(4);
    expect(all[ashaya.instanceId].toughness).toBe(4);
  });

  it('Ashaya + Blood Moon dependency (CR 613.8): Ashaya applies first, then Blood Moon turns nontoken creatures into Mountains and blanks Ashaya to 0/0', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.bloodMoon, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    const ashaya = addCardToState(state, TEST_CARDS.ashaya, { ownerId: 'p1', enteredBattlefieldTurn: 4 });
    const elf = addCardToState(state, CARDS.llanowarElves, { ownerId: 'p1', enteredBattlefieldTurn: 2 });
    const token = addCardToState(state, TEST_CARDS.soldierToken, {
      ownerId: 'p1',
      isToken: true,
      enteredBattlefieldTurn: 3,
    });

    const all = evaluateContinuousEffects(state);

    // Llanowar Elves became a nonbasic Forest land via Ashaya, then a Mountain via Blood Moon!
    // Preserves creature type & creature subtypes (Elf Druid), replaces Forest with Mountain, loses {T}: Add {G}
    expect(all[elf.instanceId].isCreature).toBe(true);
    expect(all[elf.instanceId].isLand).toBe(true);
    expect(all[elf.instanceId].subtypes).toEqual(['Elf', 'Druid', 'Mountain']);
    expect(all[elf.instanceId].producedMana).toEqual(['R']);
    expect(all[elf.instanceId].abilitiesRemoved).toBe(true);
    expect(all[elf.instanceId].power).toBe(1);
    expect(all[elf.instanceId].toughness).toBe(1);

    // Ashaya lost its CDA in Layer 4 (CR 305.7) -> 0/0 in Layer 7a!
    expect(all[ashaya.instanceId].subtypes).toEqual(['Elemental', 'Mountain']);
    expect(all[ashaya.instanceId].abilitiesRemoved).toBe(true);
    expect(all[ashaya.instanceId].power).toBe(0);
    expect(all[ashaya.instanceId].toughness).toBe(0);

    // Token was never turned into a land by Ashaya -> untouched by Blood Moon!
    expect(all[token.instanceId].isLand).toBe(false);
    expect(all[token.instanceId].abilitiesRemoved).toBe(false);
  });

  it('Magus of the Moon + Humility (CR 613.6): Layer 4 applies BEFORE Layer 6, so nonbasic lands remain Mountains', () => {
    const state = makeEmptyGameState();
    const magus = addCardToState(state, TEST_CARDS.magusOfTheMoon, { ownerId: 'p1', enteredBattlefieldTurn: 2 });
    addCardToState(state, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    const tower = addCardToState(state, CARDS.commandTower, { ownerId: 'p2', enteredBattlefieldTurn: 1 });

    const all = evaluateContinuousEffects(state);

    expect(all[tower.instanceId].subtypes).toEqual(['Mountain']);
    expect(all[tower.instanceId].producedMana).toEqual(['R']);
    expect(all[magus.instanceId].abilitiesRemoved).toBe(true);
    expect(all[magus.instanceId].power).toBe(1);
    expect(all[magus.instanceId].toughness).toBe(1);
  });

  it('Blood Moon + Dryad of the Ilysian Grove uses timestamp order (no dependency) and Blood Moon + Chromatic Lantern grants WUBRG in Layer 6', () => {
    // Dryad enters AFTER Blood Moon -> gains all 5 basic land types
    const s1 = makeEmptyGameState();
    addCardToState(s1, TEST_CARDS.bloodMoon, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    addCardToState(s1, TEST_CARDS.dryadOfTheIlysianGrove, { ownerId: 'p1', enteredBattlefieldTurn: 3 });
    const tower1 = addCardToState(s1, CARDS.commandTower, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    expect(evaluateCardCharacteristics(s1, tower1.instanceId)!.producedMana).toEqual(['W', 'U', 'B', 'R', 'G']);

    // Blood Moon enters AFTER Dryad -> overwrites to ONLY Mountain
    const s2 = makeEmptyGameState();
    addCardToState(s2, TEST_CARDS.dryadOfTheIlysianGrove, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(s2, TEST_CARDS.bloodMoon, { ownerId: 'p2', enteredBattlefieldTurn: 3 });
    const tower2 = addCardToState(s2, CARDS.commandTower, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    expect(evaluateCardCharacteristics(s2, tower2.instanceId)!.subtypes).toEqual(['Mountain']);
    expect(evaluateCardCharacteristics(s2, tower2.instanceId)!.producedMana).toEqual(['R']);

    // Chromatic Lantern acts in Layer 6 AFTER Blood Moon's Layer 4 -> nonbasic Mountain taps for any color!
    const s3 = makeEmptyGameState();
    addCardToState(s3, TEST_CARDS.chromaticLantern, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(s3, TEST_CARDS.bloodMoon, { ownerId: 'p2', enteredBattlefieldTurn: 4 });
    const tower3 = addCardToState(s3, CARDS.commandTower, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    const c3 = evaluateCardCharacteristics(s3, tower3.instanceId)!;
    expect(c3.subtypes).toEqual(['Mountain']);
    expect(c3.producedMana).toEqual(['W', 'U', 'B', 'R', 'G']);
  });

  it('Mycosynth Lattice + Enchanted Evening add Artifact & Enchantment in Layer 4 and make everything colorless in Layer 5', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.mycosynthLattice, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(state, TEST_CARDS.enchantedEvening, { ownerId: 'p2', enteredBattlefieldTurn: 2 });
    const angel = addCardToState(state, CARDS.serraAngel, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    const boltInHand = addCardToState(state, TEST_CARDS.lightningBolt, { ownerId: 'p1', zone: 'hand' });

    const all = evaluateContinuousEffects(state);
    expect(all[angel.instanceId].isCreature).toBe(true);
    expect(all[angel.instanceId].isArtifact).toBe(true);
    expect(all[angel.instanceId].isEnchantment).toBe(true);
    expect(all[angel.instanceId].colors).toEqual([]);
    // Layer 5 Mycosynth Lattice makes non-battlefield cards colorless too
    expect(all[boltInHand.instanceId].colors).toEqual([]);
  });

  it('DFC / MDFC / Split "//" typeLines (CR 712.8a / 709.4): Search for Azcanta is NOT a Land under Blood Moon on front face, and Tarmogoyf counts front-face DFC vs both-halves Split in GY', () => {
    const searchForAzcantaWithFaces: CardData = {
      ...makeCard({
        name: 'Search for Azcanta // Azcanta, the Sunken Ruin',
        manaCost: '{1}{U}',
        cmc: 2,
        typeLine: 'Legendary Enchantment // Legendary Land',
        oracleText: 'At the beginning of your upkeep, surveil 1.',
        colors: ['U'],
        layout: 'transform',
      }),
      cardFaces: [
        {
          name: 'Search for Azcanta',
          manaCost: '{1}{U}',
          typeLine: 'Legendary Enchantment',
          oracleText: 'At the beginning of your upkeep, surveil 1.',
          colors: ['U'],
        },
        {
          name: 'Azcanta, the Sunken Ruin',
          typeLine: 'Legendary Land',
          oracleText: '{T}: Add {U}.',
          colors: [],
        },
      ],
    };
    const searchForAzcantaFlat = makeCard({
      name: 'Search for Azcanta // Azcanta, the Sunken Ruin',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Legendary Enchantment // Legendary Land',
      oracleText: 'At the beginning of your upkeep, surveil 1.',
      colors: ['U'],
      layout: 'transform',
    });
    const splitCard = makeCard({
      name: 'Discovery // Dispersal',
      manaCost: '{1}{U/B} // {3}{U}{B}',
      cmc: 7,
      typeLine: 'Sorcery // Instant',
      oracleText: 'Surveil 2, then draw a card.',
      colors: ['U', 'B'],
      layout: 'split',
    });

    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.bloodMoon, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    // Front face (activeFaceIndex undefined) — BOTH with and without cardFaces
    const azcantaFront = addCardToState(state, searchForAzcantaWithFaces, { ownerId: 'p1' });
    const azcantaFlat = addCardToState(state, searchForAzcantaFlat, { ownerId: 'p1' });
    // Transformed back face (activeFaceIndex: 1) IS a nonbasic Land -> Mountain under Blood Moon!
    const azcantaBack = addCardToState(state, searchForAzcantaWithFaces, { ownerId: 'p1' });
    azcantaBack.activeFaceIndex = 1;

    const all = evaluateContinuousEffects(state);
    expect(all[azcantaFront.instanceId].isEnchantment).toBe(true);
    expect(all[azcantaFront.instanceId].isLand).toBe(false);
    expect(all[azcantaFront.instanceId].cardTypes).toEqual(['Enchantment']);
    expect(all[azcantaFront.instanceId].abilitiesRemoved).toBe(false);

    expect(all[azcantaFlat.instanceId].isEnchantment).toBe(true);
    expect(all[azcantaFlat.instanceId].isLand).toBe(false);
    expect(all[azcantaFlat.instanceId].cardTypes).toEqual(['Enchantment']);
    expect(all[azcantaFlat.instanceId].abilitiesRemoved).toBe(false);

    expect(all[azcantaBack.instanceId].isLand).toBe(true);
    expect(all[azcantaBack.instanceId].subtypes).toEqual(['Mountain']);
    expect(all[azcantaBack.instanceId].producedMana).toEqual(['R']);
    expect(all[azcantaBack.instanceId].abilitiesRemoved).toBe(true);

    // Tarmogoyf in GY check: DFC counts ONLY front face (Enchantment = 1, CR 712.8a);
    // Split card counts BOTH halves (Sorcery + Instant = +2 -> total 3, CR 709.4)!
    const sGoyf = makeEmptyGameState();
    const goyf = addCardToState(sGoyf, TEST_CARDS.tarmogoyf, { ownerId: 'p1' });
    addCardToState(sGoyf, searchForAzcantaWithFaces, { ownerId: 'p1', zone: 'graveyard' });
    expect(evaluateCardCharacteristics(sGoyf, goyf.instanceId)!.power).toBe(1);
    expect(evaluateCardCharacteristics(sGoyf, goyf.instanceId)!.toughness).toBe(2);

    addCardToState(sGoyf, splitCard, { ownerId: 'p2', zone: 'graveyard' });
    expect(evaluateCardCharacteristics(sGoyf, goyf.instanceId)!.power).toBe(3);
    expect(evaluateCardCharacteristics(sGoyf, goyf.instanceId)!.toughness).toBe(4);
  });
});

// ===========================================================================
// 2. LAYER 6 (Ability Adding/Removing, Timestamps, Dependency & "Can't")
// ===========================================================================

describe('CR 613 Layer 6 — Ability Adding/Removing, Timestamps & Archetype Interactions', () => {
  it('Humility + Equipment (Lightning Greaves) respects timestamp order AND CR 613.7d attachment timestamp', () => {
    // Case A: Greaves equipped T1 BEFORE Humility T2 -> Humility strips Haste & Shroud!
    const sA = makeEmptyGameState();
    const bearA = addCardToState(sA, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(sA, CARDS.lightningGreaves, {
      ownerId: 'p1',
      enteredBattlefieldTurn: 1,
      attachedTo: bearA.instanceId,
    });
    addCardToState(sA, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 2 });

    const resA = evaluateCardCharacteristics(sA, bearA.instanceId)!;
    expect(resA.keywords).toEqual([]);
    expect(resA.abilitiesRemoved).toBe(true);
    expect(resA.power).toBe(1);
    expect(resA.toughness).toBe(1);

    // Case B: Humility T1 BEFORE Greaves equipped T2 -> creature HAS Haste & Shroud!
    const sB = makeEmptyGameState();
    addCardToState(sB, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    const bearB = addCardToState(sB, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(sB, CARDS.lightningGreaves, {
      ownerId: 'p1',
      enteredBattlefieldTurn: 2,
      attachedTo: bearB.instanceId,
    });

    const resB = evaluateCardCharacteristics(sB, bearB.instanceId)!;
    expect(resB.keywords).toEqual(['Haste', 'Shroud']);
    expect(resB.power).toBe(1);
    expect(resB.toughness).toBe(1);

    // Case C: Greaves entered T1, Humility entered T2, Greaves RE-EQUIPPED on T3 (CR 613.7d)!
    const sC = makeEmptyGameState();
    const bearC = addCardToState(sC, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(sC, CARDS.lightningGreaves, {
      ownerId: 'p1',
      enteredBattlefieldTurn: 1,
      attachedTo: bearC.instanceId,
      counters: { __attached_turn: 3 },
    });
    addCardToState(sC, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 2 });

    const resC = evaluateCardCharacteristics(sC, bearC.instanceId)!;
    expect(resC.keywords).toEqual(['Haste', 'Shroud']);
  });

  it("Humility + Akroma's Memorial & Eldrazi Monument respect Layer 6 timestamps while Monument's +1/+1 still applies in Layer 7c", () => {
    // Memorial T1 -> Humility T2: all keywords wiped
    const s1 = makeEmptyGameState();
    addCardToState(s1, TEST_CARDS.akromasMemorial, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(s1, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 2 });
    const bear1 = addCardToState(s1, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    expect(evaluateCardCharacteristics(s1, bear1.instanceId)!.keywords).toEqual([]);

    // Humility T1 -> Memorial T2: all 7 Akroma keywords granted!
    const s2 = makeEmptyGameState();
    addCardToState(s2, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    addCardToState(s2, TEST_CARDS.akromasMemorial, { ownerId: 'p1', enteredBattlefieldTurn: 2 });
    const bear2 = addCardToState(s2, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    expect(evaluateCardCharacteristics(s2, bear2.instanceId)!.keywords).toEqual([
      'Flying',
      'First strike',
      'Vigilance',
      'Trample',
      'Haste',
      'Protection from black',
      'Protection from red',
    ]);

    // Eldrazi Monument T1 -> Humility T2: loses Flying/Indestructible in Layer 6, STILL gets +1/+1 in Layer 7c -> 2/2!
    const s3 = makeEmptyGameState();
    addCardToState(s3, TEST_CARDS.eldraziMonument, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(s3, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 2 });
    const bear3 = addCardToState(s3, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    const res3 = evaluateCardCharacteristics(s3, bear3.instanceId)!;
    expect(res3.keywords).toEqual([]);
    expect(res3.power).toBe(2);
    expect(res3.toughness).toBe(2);
  });

  it("Archetype of Imagination grants Flying to controller, strips & blocks opponents' Flying even against later Akroma's Memorial (CR 101.2)", () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.archetypeOfImagination, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    const p1Bear = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 2 });
    const p2Angel = addCardToState(state, CARDS.serraAngel, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    // P2 plays Akroma's Memorial AFTER P1's Archetype of Imagination
    addCardToState(state, TEST_CARDS.akromasMemorial, { ownerId: 'p2', enteredBattlefieldTurn: 3 });

    const all = evaluateContinuousEffects(state);

    expect(all[p1Bear.instanceId].keywords).toContain('Flying');
    // P2's Serra Angel loses Flying and CANNOT gain Flying even from later Akroma's Memorial,
    // while still gaining the other keywords!
    expect(all[p2Angel.instanceId].keywords).not.toContain('Flying');
    expect(all[p2Angel.instanceId].cantHaveKeywords).toContain('flying');
    expect(all[p2Angel.instanceId].keywords).toContain('First strike');
    expect(all[p2Angel.instanceId].keywords).toContain('Haste');
  });

  it('Two opposing Archetype of Imaginations cancel Flying for ALL creatures (CR 101.2)', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.archetypeOfImagination, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(state, TEST_CARDS.archetypeOfImagination, { ownerId: 'p2', enteredBattlefieldTurn: 2 });
    const p1Angel = addCardToState(state, CARDS.serraAngel, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    const p2Angel = addCardToState(state, CARDS.serraAngel, { ownerId: 'p2', enteredBattlefieldTurn: 1 });

    const all = evaluateContinuousEffects(state);
    expect(all[p1Angel.instanceId].keywords).not.toContain('Flying');
    expect(all[p2Angel.instanceId].keywords).not.toContain('Flying');
  });

  it('Humility + Archetype of Imagination (Creature) enforces CR 613.8a dependency while Humility + non-creature Enchantment (Levitation) uses timestamps', () => {
    // Archetype of Imagination IS a Creature -> depends on Humility under CR 613.8a -> wiped even if entered AFTER Humility!
    const sDep = makeEmptyGameState();
    addCardToState(sDep, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    addCardToState(sDep, TEST_CARDS.archetypeOfImagination, { ownerId: 'p1', enteredBattlefieldTurn: 3 });
    const p1Bear = addCardToState(sDep, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 2 });
    const p2Angel = addCardToState(sDep, CARDS.serraAngel, { ownerId: 'p2', enteredBattlefieldTurn: 1 });

    const depRes = evaluateContinuousEffects(sDep);
    expect(depRes[p1Bear.instanceId].keywords).not.toContain('Flying');
    expect(depRes[p2Angel.instanceId].cantHaveKeywords).toEqual([]);

    // Non-creature Enchantment Levitation has NO dependency with Humility -> strict timestamp order!
    const sTs1 = makeEmptyGameState();
    addCardToState(sTs1, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    addCardToState(sTs1, TEST_CARDS.levitation, { ownerId: 'p1', enteredBattlefieldTurn: 3 });
    const bearAfter = addCardToState(sTs1, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    expect(evaluateCardCharacteristics(sTs1, bearAfter.instanceId)!.keywords).toContain('Flying');

    const sTs2 = makeEmptyGameState();
    addCardToState(sTs2, TEST_CARDS.levitation, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    addCardToState(sTs2, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 3 });
    const bearBefore = addCardToState(sTs2, CARDS.grizzlyBears, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    expect(evaluateCardCharacteristics(sTs2, bearBefore.instanceId)!.keywords).toEqual([]);
  });

  it('Phased-out Humility does not strip abilities or change P/T (CR 702.26)', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.humility, {
      ownerId: 'p2',
      enteredBattlefieldTurn: 1,
      counters: { __phased_out: 1 },
    });
    const angel = addCardToState(state, CARDS.serraAngel, { ownerId: 'p1', enteredBattlefieldTurn: 1 });

    const res = evaluateCardCharacteristics(state, angel.instanceId)!;
    expect(res.abilitiesRemoved).toBe(false);
    expect(res.keywords).toEqual(['Flying', 'Vigilance']);
    expect(res.power).toBe(4);
    expect(res.toughness).toBe(4);
  });
});

// ===========================================================================
// 3. LAYER 7 (Sublayers 7a -> 7b -> 7c -> 7d & Layer Inspection Summary)
// ===========================================================================

describe('CR 613 Layer 7 — Exact Sublayer 7a -> 7b -> 7c -> 7d Ordering', () => {
  it('CRITICAL RULE: Humility (7b -> 1/1) + two +1/+1 counters (7c) = 3/3 (NOT 1/1!)', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 1 });
    const angel = addCardToState(state, CARDS.serraAngel, {
      ownerId: 'p1',
      enteredBattlefieldTurn: 1,
      counters: { '+1/+1': 2 },
    });

    const res = evaluateCardCharacteristics(state, angel.instanceId)!;
    expect(res.basePower).toBe(1);
    expect(res.baseToughness).toBe(1);
    expect(res.power).toBe(3);
    expect(res.toughness).toBe(3);
    expect(res.keywords).toEqual([]);

    // Adding temp pump (+3/+3) and non-creature Glorious Anthem (+1/+1) stacks in 7c -> 7/7!
    angel.tempPowerMod = 3;
    angel.tempToughnessMod = 3;
    addCardToState(state, TEST_CARDS.gloriousAnthem, { ownerId: 'p1', enteredBattlefieldTurn: 1 });
    const resPumped = evaluateCardCharacteristics(state, angel.instanceId)!;
    expect(resPumped.power).toBe(7);
    expect(resPumped.toughness).toBe(7);

    // Creature anthem (Elesh Norn) loses its ability under Humility in Layer 6, so does NOT apply in 7c!
    addCardToState(state, TEST_CARDS.eleshNorn, { ownerId: 'p1', enteredBattlefieldTurn: 2 });
    const resWithNorn = evaluateCardCharacteristics(state, angel.instanceId)!;
    expect(resWithNorn.power).toBe(7);
    expect(resWithNorn.toughness).toBe(7);
  });

  it('Layer 7a CDAs (Tarmogoyf, Serra Avatar, Maro) work across zones and interact accurately with Dress Down vs Humility', () => {
    const state = makeEmptyGameState();
    state.players[0].life = 37;

    // Put 3 distinct card types into graveyards: Instant, Artifact Creature (2 types! Legendary is a supertype!)
    addCardToState(state, TEST_CARDS.lightningBolt, { ownerId: 'p1', zone: 'graveyard' });
    addCardToState(state, TEST_CARDS.blightsteelColossus, { ownerId: 'p2', zone: 'graveyard' });
    // Put 3 cards in p1's hand for Maro
    addCardToState(state, CARDS.plains, { ownerId: 'p1', zone: 'hand' });
    addCardToState(state, CARDS.forest, { ownerId: 'p1', zone: 'hand' });
    addCardToState(state, CARDS.island, { ownerId: 'p1', zone: 'hand' });

    const goyfBf = addCardToState(state, TEST_CARDS.tarmogoyf, { ownerId: 'p1', zone: 'battlefield' });
    const goyfHand = addCardToState(state, TEST_CARDS.tarmogoyf, { ownerId: 'p1', zone: 'hand' });
    const avatar = addCardToState(state, TEST_CARDS.serraAvatar, { ownerId: 'p1', zone: 'battlefield' });
    const maro = addCardToState(state, TEST_CARDS.maro, { ownerId: 'p1', zone: 'battlefield' });

    const baseAll = evaluateContinuousEffects(state);
    // 3 card types (Instant, Artifact, Creature) -> 3/4 on battlefield AND in hand (CR 604.3)
    expect(baseAll[goyfBf.instanceId].power).toBe(3);
    expect(baseAll[goyfBf.instanceId].toughness).toBe(4);
    expect(baseAll[goyfHand.instanceId].power).toBe(3);
    expect(baseAll[goyfHand.instanceId].toughness).toBe(4);
    expect(baseAll[avatar.instanceId].power).toBe(37);
    expect(baseAll[avatar.instanceId].toughness).toBe(37);
    // 3 lands + goyfHand = 4 cards in p1's hand -> Maro is 4/4!
    expect(baseAll[maro.instanceId].power).toBe(4);
    expect(baseAll[maro.instanceId].toughness).toBe(4);

    // Under Dress Down: battlefield Tarmogoyf loses CDA -> 0/1 (CR 208.2a!), Serra Avatar -> 0/0,
    // while Tarmogoyf in HAND still has its CDA -> 3/4!
    addCardToState(state, TEST_CARDS.dressDown, { ownerId: 'p2', enteredBattlefieldTurn: 2 });
    const ddAll = evaluateContinuousEffects(state);
    expect(ddAll[goyfBf.instanceId].power).toBe(0);
    expect(ddAll[goyfBf.instanceId].toughness).toBe(1);
    expect(ddAll[avatar.instanceId].power).toBe(0);
    expect(ddAll[avatar.instanceId].toughness).toBe(0);
    expect(ddAll[goyfHand.instanceId].power).toBe(3);
    expect(ddAll[goyfHand.instanceId].toughness).toBe(4);

    // Under Humility as well: Layer 7b sets both battlefield creatures to 1/1!
    addCardToState(state, TEST_CARDS.humility, { ownerId: 'p2', enteredBattlefieldTurn: 3 });
    const humAll = evaluateContinuousEffects(state);
    expect(humAll[goyfBf.instanceId].power).toBe(1);
    expect(humAll[goyfBf.instanceId].toughness).toBe(1);
    expect(humAll[avatar.instanceId].power).toBe(1);
    expect(humAll[avatar.instanceId].toughness).toBe(1);
  });

  it('Layer 7b Godhead of Awe sets OTHER creatures to 1/1 (keeping itself 4/4), and Overwhelming Splendor curses only target player', () => {
    const state = makeEmptyGameState();
    const godhead = addCardToState(state, TEST_CARDS.godheadOfAwe, { ownerId: 'p1' });
    const p1Angel = addCardToState(state, CARDS.serraAngel, { ownerId: 'p1', counters: { '+1/+1': 1 } });
    const p2Angel = addCardToState(state, CARDS.serraAngel, { ownerId: 'p2' });

    const all = evaluateContinuousEffects(state);
    expect(all[godhead.instanceId].power).toBe(4);
    expect(all[godhead.instanceId].toughness).toBe(4);
    expect(all[p1Angel.instanceId].power).toBe(2); // 1/1 + 1 counter
    expect(all[p1Angel.instanceId].toughness).toBe(2);
    expect(all[p2Angel.instanceId].power).toBe(1);
    expect(all[p2Angel.instanceId].toughness).toBe(1);

    // Overwhelming Splendor cursing p2 only affects p2's creatures
    const sCurse = makeEmptyGameState();
    addCardToState(sCurse, TEST_CARDS.overwhelmingSplendor, { ownerId: 'p1', attachedTo: 'p2' });
    const ownAngel = addCardToState(sCurse, CARDS.serraAngel, { ownerId: 'p1' });
    const cursedAngel = addCardToState(sCurse, CARDS.serraAngel, { ownerId: 'p2' });

    const cAll = evaluateContinuousEffects(sCurse);
    expect(cAll[ownAngel.instanceId].power).toBe(4);
    expect(cAll[ownAngel.instanceId].keywords).toEqual(['Flying', 'Vigilance']);
    expect(cAll[cursedAngel.instanceId].power).toBe(1);
    expect(cAll[cursedAngel.instanceId].toughness).toBe(1);
    expect(cAll[cursedAngel.instanceId].keywords).toEqual([]);
    expect(cAll[cursedAngel.instanceId].abilitiesRemoved).toBe(true);
  });

  it('Layer 7d P/T switching applies strictly AFTER 7b and 7c (and double switching cancels out)', () => {
    const state = makeEmptyGameState();
    const wall = addCardToState(state, CARDS.wallOfOmens, {
      ownerId: 'p1',
      counters: { '+1/+1': 1, __switch_pt: 1 },
      tempPowerMod: 2,
      tempToughnessMod: 0,
    });
    // Base 0/4 -> 7c (+1/+1 counter, +2/+0 pump) = 3/5 -> 7d switch = 5/3!
    const switched = evaluateCardCharacteristics(state, wall.instanceId)!;
    expect(switched.power).toBe(5);
    expect(switched.toughness).toBe(3);

    // Double switch cancels back to 3/5
    wall.counters['__switch_pt'] = 2;
    const doubleSwitched = evaluateCardCharacteristics(state, wall.instanceId)!;
    expect(doubleSwitched.power).toBe(3);
    expect(doubleSwitched.toughness).toBe(5);

    // Notes-based __switch_pt strictly rejects :0 / :false while accepting | -separated truthy tags
    wall.counters['__switch_pt'] = 0;
    wall.notes = '__goaded_by:p2 | __switch_pt:0';
    expect(evaluateCardCharacteristics(state, wall.instanceId)!.power).toBe(3);
    wall.notes = '__goaded_by:p2 | __switch_pt:false';
    expect(evaluateCardCharacteristics(state, wall.instanceId)!.power).toBe(3);
    wall.notes = '__goaded_by:p2 | __switch_pt:1';
    expect(evaluateCardCharacteristics(state, wall.instanceId)!.power).toBe(5);
    expect(evaluateCardCharacteristics(state, wall.instanceId)!.toughness).toBe(3);

    // Inspection summary buckets applied effects cleanly by layer
    const summary = getLayerSummaryForCard(state, wall.instanceId)!;
    expect(summary.cardName).toBe('Wall of Omens');
    expect(summary.effectsByLayer['7c'].length).toBeGreaterThanOrEqual(2);
    expect(summary.effectsByLayer['7d'].length).toBe(1);
  });
});

// ===========================================================================
// 4. CR 614 TOKEN REPLACEMENTS
// ===========================================================================

describe('CR 614 Token Creation Replacements', () => {
  it('stacks Doubling Season + Parallel Lives + Anointed Procession multiplicatively (2x -> 4x -> 8x)', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.doublingSeason, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.parallelLives, { ownerId: 'p1' });

    const r4 = applyTokenReplacements(state, 'p1', 1);
    expect(r4.finalCount).toBe(4);
    expect(r4.appliedSources).toEqual(['Doubling Season', 'Parallel Lives']);

    // Opponents do not get P1's Doubling Season / Parallel Lives
    expect(applyTokenReplacements(state, 'p2', 1).finalCount).toBe(1);

    addCardToState(state, TEST_CARDS.anointedProcession, { ownerId: 'p1' });
    expect(applyTokenReplacements(state, 'p1', 2).finalCount).toBe(16);
  });

  it('Ojer Taq triples CREATURE tokens ONLY (does NOT triple Treasure tokens) & stacks with Chatterfang + Doubling Season', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.ojerTaq, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.doublingSeason, { ownerId: 'p1' });

    // Creature token: 1 * 2 * 3 = 6
    const creaRes = applyTokenReplacements(state, 'p1', 1, { isCreatureToken: true });
    expect(creaRes.finalCount).toBe(6);

    // Noncreature token (Treasure): Ojer Taq does NOT triple Treasures -> 1 * 2 = 2
    const treasureRes = applyTokenReplacements(state, 'p1', 1, { isCreatureToken: false });
    expect(treasureRes.finalCount).toBe(2);
    expect(treasureRes.appliedSources).toEqual(['Doubling Season']);

    // Add Chatterfang: 1 Treasure -> 2 Treasures + 6 Squirrel creature tokens (tripled by Ojer Taq!)
    addCardToState(state, TEST_CARDS.chatterfang, { ownerId: 'p1' });
    const chatterRes = applyTokenReplacements(state, 'p1', 1, { isCreatureToken: false });
    expect(chatterRes.finalCount).toBe(2);
    expect(chatterRes.extraTokens).toHaveLength(1);
    expect(chatterRes.extraTokens![0].name).toBe('Squirrel');
    expect(chatterRes.extraTokens![0].count).toBe(6);
  });

  it('Primal Vigor doubles tokens for ALL players; creature doublers (Mondrak) are disabled under Humility', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.primalVigor, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.mondrak, { ownerId: 'p1' });

    expect(applyTokenReplacements(state, 'p1', 1).finalCount).toBe(4);
    expect(applyTokenReplacements(state, 'p2', 1).finalCount).toBe(2);

    // Humility blanks Mondrak (Creature), while Primal Vigor (Enchantment) remains active
    addCardToState(state, TEST_CARDS.humility, { ownerId: 'p2' });
    const afterHumility = applyTokenReplacements(state, 'p1', 1);
    expect(afterHumility.finalCount).toBe(2);
    expect(afterHumility.appliedSources).toEqual(['Primal Vigor']);
  });
});

// ===========================================================================
// 5. CR 614 COUNTER REPLACEMENTS
// ===========================================================================

describe('CR 614 Counter Replacements', () => {
  it('CRITICAL MTG RULE: Doubling Season doubles Planeswalker ETB loyalty & effect counters, NEVER activation cost loyalty!', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.doublingSeason, { ownerId: 'p1' });
    const jace = addCardToState(state, TEST_CARDS.jacePlaneswalker, { ownerId: 'p1' });

    // Planeswalker ETB starting loyalty (3 -> 6)
    const etbRes = applyCounterReplacements(state, jace.instanceId, 'loyalty', 3, 'etb');
    expect(etbRes.finalAmount).toBe(6);
    expect(etbRes.appliedSources).toEqual(['Doubling Season']);

    // Effect adding loyalty counters (e.g. Proliferate / Kaya's Ghostform effect) -> doubled (2 -> 4)
    const effRes = applyCounterReplacements(state, jace.instanceId, 'loyalty', 2, 'effect');
    expect(effRes.finalAmount).toBe(4);

    // Activating +2 loyalty ability is a COST -> Doubling Season MUST NOT double it!
    const costRes = applyCounterReplacements(state, jace.instanceId, 'loyalty', 2, 'cost');
    expect(costRes.finalAmount).toBe(2);
    expect(costRes.appliedSources).toEqual([]);
  });

  it('Vorinclex, Monstrous Raider doubles OWN counters (including loyalty cost!) and rounds DOWN (floor(n/2)) on opponents', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.vorinclex, { ownerId: 'p1' });
    const p1Jace = addCardToState(state, TEST_CARDS.jacePlaneswalker, { ownerId: 'p1' });
    const p2Jace = addCardToState(state, TEST_CARDS.jacePlaneswalker, { ownerId: 'p2' });
    const p2Bear = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p2' });

    // Own +1 loyalty activation cost IS doubled by Vorinclex!
    expect(applyCounterReplacements(state, p1Jace.instanceId, 'loyalty', 1, 'cost').finalAmount).toBe(2);
    // Own ETB 3 loyalty -> 6
    expect(applyCounterReplacements(state, p1Jace.instanceId, 'loyalty', 3, 'etb').finalAmount).toBe(6);

    // Opponent's counters are halved ROUNDED DOWN: 1 -> 0, 3 -> 1, 5 -> 2, 4 -> 2
    expect(applyCounterReplacements(state, p2Jace.instanceId, 'loyalty', 1, 'cost').finalAmount).toBe(0);
    expect(applyCounterReplacements(state, p2Jace.instanceId, 'loyalty', 3, 'etb').finalAmount).toBe(1);
    expect(applyCounterReplacements(state, p2Bear.instanceId, '+1/+1', 5, 'effect').finalAmount).toBe(2);
    expect(applyCounterReplacements(state, p2Bear.instanceId, '+1/+1', 4, 'effect').finalAmount).toBe(2);

    // Negative counter deltas (e.g. -3 loyalty cost) are not putting counters -> unchanged
    expect(applyCounterReplacements(state, p1Jace.instanceId, 'loyalty', -3, 'cost').finalAmount).toBe(-3);
  });

  it('CR 616.1 optimal ordering & scoping for Hardened Scales, Branching Evolution, Corpsejack Menace, Pir, Winding Constrictor, Primal Vigor', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.hardenedScales, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.doublingSeason, { ownerId: 'p1' });
    const p1Bear = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p1' });
    const p1Jace = addCardToState(state, TEST_CARDS.jacePlaneswalker, { ownerId: 'p1' });
    const p1SolRing = addCardToState(state, CARDS.solRing, { ownerId: 'p1' });
    const p2Bear = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p2' });

    // Hardened Scales (+1) applied BEFORE Doubling Season (2x) -> (1 + 1) * 2 = 4!
    expect(applyCounterReplacements(state, p1Bear.instanceId, '+1/+1', 1, 'effect').finalAmount).toBe(4);
    // Hardened Scales does NOT apply to Planeswalker loyalty
    expect(applyCounterReplacements(state, p1Jace.instanceId, 'loyalty', 2, 'etb').finalAmount).toBe(4);

    // Pir applies to ANY permanent & ANY counter type (including Planeswalker loyalty cost!)
    addCardToState(state, TEST_CARDS.pir, { ownerId: 'p1' });
    expect(applyCounterReplacements(state, p1Jace.instanceId, 'loyalty', 1, 'cost').finalAmount).toBe(2);

    // Winding Constrictor applies to artifacts & creatures (Sol Ring charge counters -> +1 +1 then 2x = 6)
    addCardToState(state, TEST_CARDS.windingConstrictor, { ownerId: 'p1' });
    expect(applyCounterReplacements(state, p1SolRing.instanceId, 'charge', 1, 'effect').finalAmount).toBe(6);

    // Branching Evolution, Corpsejack Menace, Primal Vigor (affects opponent too!)
    addCardToState(state, TEST_CARDS.branchingEvolution, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.corpsejackMenace, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.primalVigor, { ownerId: 'p1' });

    // Opponent benefits from Primal Vigor on +1/+1 counters
    expect(applyCounterReplacements(state, p2Bear.instanceId, '+1/+1', 2, 'effect').finalAmount).toBe(4);
    // P1: (1 + 1 Scales + 1 Pir + 1 Constrictor) * 2 DS * 2 Branching * 2 Corpsejack * 2 Primal = 4 * 16 = 64!
    expect(applyCounterReplacements(state, p1Bear.instanceId, '+1/+1', 1, 'effect').finalAmount).toBe(64);

    // CR 616.1 DP optimality: Hardened Scales (+1) + opposing Vorinclex (floor / 2)
    const sOpt = makeEmptyGameState();
    addCardToState(sOpt, TEST_CARDS.hardenedScales, { ownerId: 'p1' });
    addCardToState(sOpt, TEST_CARDS.vorinclex, { ownerId: 'p2' });
    const bearOpt = addCardToState(sOpt, CARDS.grizzlyBears, { ownerId: 'p1' });

    // base=1: Scales first -> floor((1+1)/2) = 1 (vs Vorinclex first -> 0)
    expect(applyCounterReplacements(sOpt, bearOpt.instanceId, '+1/+1', 1, 'effect').finalAmount).toBe(1);
    // base=2: Vorinclex first -> floor(2/2) + 1 = 2 (vs Scales first -> floor(3/2) = 1)!
    expect(applyCounterReplacements(sOpt, bearOpt.instanceId, '+1/+1', 2, 'effect').finalAmount).toBe(2);
    // base=2 + Doubling Season: Vorinclex (1) -> Scales (2) -> Doubling Season (4)!
    addCardToState(sOpt, TEST_CARDS.doublingSeason, { ownerId: 'p1' });
    expect(applyCounterReplacements(sOpt, bearOpt.instanceId, '+1/+1', 2, 'effect').finalAmount).toBe(4);
  });
});

// ===========================================================================
// 6. CR 614 ZONE-CHANGE REPLACEMENTS
// ===========================================================================

describe('CR 614 Zone-Change Replacements', () => {
  it('Rest in Peace exiles ALL players cards & tokens from anywhere; Leyline of the Void & Dauthi Voidwalker exile ONLY opponents nontoken cards', () => {
    // Rest in Peace
    const sRip = makeEmptyGameState();
    addCardToState(sRip, TEST_CARDS.restInPeace, { ownerId: 'p1' });
    const p1Bear = addCardToState(sRip, CARDS.grizzlyBears, { ownerId: 'p1' });
    const p2Token = addCardToState(sRip, TEST_CARDS.soldierToken, { ownerId: 'p2', isToken: true });
    const p1HandCard = addCardToState(sRip, TEST_CARDS.lightningBolt, { ownerId: 'p1', zone: 'hand' });

    expect(applyZoneChangeReplacements(sRip, p1Bear.instanceId, 'battlefield', 'graveyard')).toEqual({
      finalZone: 'exile',
      appliedSource: 'Rest in Peace',
    });
    expect(applyZoneChangeReplacements(sRip, p2Token.instanceId, 'battlefield', 'graveyard')).toEqual({
      finalZone: 'exile',
      appliedSource: 'Rest in Peace',
    });
    expect(applyZoneChangeReplacements(sRip, p1HandCard.instanceId, 'hand', 'graveyard')).toEqual({
      finalZone: 'exile',
      appliedSource: 'Rest in Peace',
    });

    // Leyline of the Void (opponent-only, cards-only -> tokens & controller's own cards still hit GY!)
    const sLey = makeEmptyGameState();
    addCardToState(sLey, TEST_CARDS.leylineOfTheVoid, { ownerId: 'p1' });
    const ownCard = addCardToState(sLey, CARDS.grizzlyBears, { ownerId: 'p1' });
    const oppCard = addCardToState(sLey, CARDS.grizzlyBears, { ownerId: 'p2' });
    const oppToken = addCardToState(sLey, TEST_CARDS.soldierToken, { ownerId: 'p2', isToken: true });

    expect(applyZoneChangeReplacements(sLey, ownCard.instanceId, 'battlefield', 'graveyard').finalZone).toBe(
      'graveyard'
    );
    expect(applyZoneChangeReplacements(sLey, oppCard.instanceId, 'battlefield', 'graveyard')).toEqual({
      finalZone: 'exile',
      appliedSource: 'Leyline of the Void',
    });
    expect(applyZoneChangeReplacements(sLey, oppToken.instanceId, 'battlefield', 'graveyard').finalZone).toBe(
      'graveyard'
    );

    // Dauthi Voidwalker (opponent-only nontoken cards -> exile with voidCounter: true; disabled under Humility!)
    const sDauthi = makeEmptyGameState();
    addCardToState(sDauthi, TEST_CARDS.dauthiVoidwalker, { ownerId: 'p1' });
    const dOwn = addCardToState(sDauthi, CARDS.grizzlyBears, { ownerId: 'p1' });
    const dOpp = addCardToState(sDauthi, CARDS.grizzlyBears, { ownerId: 'p2' });
    expect(applyZoneChangeReplacements(sDauthi, dOwn.instanceId, 'hand', 'graveyard').finalZone).toBe('graveyard');
    const dRes = applyZoneChangeReplacements(sDauthi, dOpp.instanceId, 'hand', 'graveyard');
    expect(dRes.finalZone).toBe('exile');
    expect(dRes.voidCounter).toBe(true);
    expect(dRes.appliedSource).toBe('Dauthi Voidwalker');

    addCardToState(sDauthi, TEST_CARDS.humility, { ownerId: 'p2' });
    expect(applyZoneChangeReplacements(sDauthi, dOpp.instanceId, 'hand', 'graveyard').finalZone).toBe('graveyard');
  });

  it('Kalitas exiles dying opponent nontoken creatures with Zombie metadata (ignores discard/tokens/own creatures)', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.kalitas, { ownerId: 'p1' });
    const oppCreature = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p2', zone: 'battlefield' });
    const oppDiscard = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p2', zone: 'hand' });
    const oppToken = addCardToState(state, TEST_CARDS.soldierToken, {
      ownerId: 'p2',
      zone: 'battlefield',
      isToken: true,
    });
    const ownCreature = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p1', zone: 'battlefield' });

    const dieRes = applyZoneChangeReplacements(state, oppCreature.instanceId, 'battlefield', 'graveyard');
    expect(dieRes.finalZone).toBe('exile');
    expect(dieRes.appliedSource).toBe('Kalitas, Traitor of Ghet');
    expect(dieRes.extraTokens?.[0].name).toBe('Zombie');
    expect(dieRes.extraTokens?.[0].power).toBe(2);

    // Discarding from hand is NOT dying
    expect(applyZoneChangeReplacements(state, oppDiscard.instanceId, 'hand', 'graveyard').finalZone).toBe('graveyard');
    // Tokens & own creatures unaffected
    expect(applyZoneChangeReplacements(state, oppToken.instanceId, 'battlefield', 'graveyard').finalZone).toBe(
      'graveyard'
    );
    expect(applyZoneChangeReplacements(state, ownCreature.instanceId, 'battlefield', 'graveyard').finalZone).toBe(
      'graveyard'
    );

    // CR 616.1: With Leyline of the Void also out, affected opponent chooses Leyline over Kalitas to deny Zombie!
    addCardToState(state, TEST_CARDS.leylineOfTheVoid, { ownerId: 'p1' });
    const conflictRes = applyZoneChangeReplacements(state, oppCreature.instanceId, 'battlefield', 'graveyard');
    expect(conflictRes.finalZone).toBe('exile');
    expect(conflictRes.appliedSource).toBe('Leyline of the Void');
    expect(conflictRes.extraTokens).toBeUndefined();
  });

  it('Wheel of Sun and Moon, Blightsteel Colossus (incl. Humility interaction), and old Eldrazi shuffle replacements', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.wheelOfSunAndMoon, { ownerId: 'p1', attachedTo: 'p1' });
    const p1Card = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p1', zone: 'hand' });
    const p2Card = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p2', zone: 'hand' });

    expect(applyZoneChangeReplacements(state, p1Card.instanceId, 'hand', 'graveyard')).toEqual({
      finalZone: 'library',
      appliedSource: 'Wheel of Sun and Moon',
      libraryPosition: 'bottom',
    });
    expect(applyZoneChangeReplacements(state, p2Card.instanceId, 'hand', 'graveyard').finalZone).toBe('graveyard');

    // Wheel of Sun and Moon with unrelated notes tag still falls back to controllerId
    const sWheelFallback = makeEmptyGameState();
    addCardToState(sWheelFallback, TEST_CARDS.wheelOfSunAndMoon, {
      ownerId: 'p1',
      notes: '__custom_tag:abc',
    });
    const wfCard = addCardToState(sWheelFallback, CARDS.grizzlyBears, { ownerId: 'p1', zone: 'hand' });
    expect(applyZoneChangeReplacements(sWheelFallback, wfCard.instanceId, 'hand', 'graveyard').finalZone).toBe(
      'library'
    );

    // Blightsteel Colossus shuffles into library from anywhere; under Humility it loses replacement when dying from BF!
    const sBlight = makeEmptyGameState();
    const blightBf = addCardToState(sBlight, TEST_CARDS.blightsteelColossus, {
      ownerId: 'p1',
      zone: 'battlefield',
    });
    const blightHand = addCardToState(sBlight, TEST_CARDS.blightsteelColossus, {
      ownerId: 'p1',
      zone: 'hand',
    });
    const emrakul = addCardToState(sBlight, TEST_CARDS.emrakul, { ownerId: 'p1', zone: 'hand' });

    expect(applyZoneChangeReplacements(sBlight, blightBf.instanceId, 'battlefield', 'graveyard')).toEqual({
      finalZone: 'library',
      appliedSource: 'Blightsteel Colossus',
      libraryPosition: 'shuffle',
    });
    expect(applyZoneChangeReplacements(sBlight, emrakul.instanceId, 'hand', 'graveyard')).toEqual({
      finalZone: 'library',
      appliedSource: 'Emrakul, the Aeons Torn',
      libraryPosition: 'shuffle',
    });

    // Rest in Peace beats old Eldrazi trigger (never hits GY), while owner chooses Blightsteel replacement -> library
    addCardToState(sBlight, TEST_CARDS.restInPeace, { ownerId: 'p2' });
    expect(applyZoneChangeReplacements(sBlight, emrakul.instanceId, 'hand', 'graveyard').finalZone).toBe('exile');
    expect(applyZoneChangeReplacements(sBlight, blightHand.instanceId, 'hand', 'graveyard').finalZone).toBe('library');

    // Humility removes Blightsteel's ability on the battlefield -> exiled by Rest in Peace (or GY without RIP)
    addCardToState(sBlight, TEST_CARDS.humility, { ownerId: 'p2' });
    expect(applyZoneChangeReplacements(sBlight, blightBf.instanceId, 'battlefield', 'graveyard').finalZone).toBe(
      'exile'
    );
  });
});

// ===========================================================================
// 7. CR 614 & 615 DAMAGE & LIFE CHANGE REPLACEMENTS
// ===========================================================================

describe('CR 614 & 615 Damage & Life Change Replacements / Prevention', () => {
  it("Teferi's Protection prevents all damage and blocks BOTH life gain and life loss; Fog prevents combat damage only", () => {
    const state = makeEmptyGameState();
    const bolt = addCardToState(state, TEST_CARDS.lightningBolt, { ownerId: 'p1', zone: 'stack' });
    const guide = addCardToState(state, TEST_CARDS.redCreature, { ownerId: 'p1', zone: 'battlefield' });

    // Mark p2 as protected by Teferi's Protection
    (state.players[1] as typeof state.players[1] & { teferisProtection?: boolean }).teferisProtection = true;

    const dmgRes = applyDamageReplacements(state, bolt.instanceId, { kind: 'player', id: 'p2' }, 3, false);
    expect(dmgRes).toEqual({ finalAmount: 0, prevented: true, appliedSources: ["Teferi's Protection"] });

    expect(applyLifeChangeReplacements(state, 'p2', -10)).toEqual({
      finalDelta: 0,
      blocked: true,
      appliedSources: ["Teferi's Protection"],
    });
    expect(applyLifeChangeReplacements(state, 'p2', 5)).toEqual({
      finalDelta: 0,
      blocked: true,
      appliedSources: ["Teferi's Protection"],
    });

    // Fog prevents combat damage (isCombat: true) to p1, but NOT noncombat Lightning Bolt (isCombat: false)!
    (state as GameState & { preventCombatDamageThisTurn?: boolean }).preventCombatDamageThisTurn = true;
    const fogCombat = applyDamageReplacements(state, guide.instanceId, { kind: 'player', id: 'p1' }, 2, true);
    expect(fogCombat.prevented).toBe(true);
    expect(fogCombat.finalAmount).toBe(0);

    const fogNonCombat = applyDamageReplacements(state, bolt.instanceId, { kind: 'player', id: 'p1' }, 3, false);
    expect(fogNonCombat.prevented).toBe(false);
    expect(fogNonCombat.finalAmount).toBe(3);

    // Falsy __fog:0 / __fog:false note tags MUST NOT prevent combat damage
    const sFogFalse = makeEmptyGameState();
    const gFalse = addCardToState(sFogFalse, TEST_CARDS.redCreature, {
      ownerId: 'p1',
      notes: '__other:1 | __fog:0 | __prevent_combat_damage:false',
    });
    const noFogRes = applyDamageReplacements(sFogFalse, gFalse.instanceId, { kind: 'player', id: 'p2' }, 2, true);
    expect(noFogRes.prevented).toBe(false);
    expect(noFogRes.finalAmount).toBe(2);
  });

  it('CRITICAL CR 616.1 RULE: Fiery Emancipation (3x) + Torbran (+2) applies multiplier BEFORE +2 -> (3 * 3) + 2 = 11!', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.fieryEmancipation, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.torbran, { ownerId: 'p1' });
    const bolt = addCardToState(state, TEST_CARDS.lightningBolt, { ownerId: 'p1', zone: 'stack' });
    const whiteAngel = addCardToState(state, CARDS.serraAngel, { ownerId: 'p1' });

    // Red Lightning Bolt (3 dmg) to opponent: affected player chooses (3 * 3) + 2 = 11 (NOT 15!)
    const boltRes = applyDamageReplacements(state, bolt.instanceId, { kind: 'player', id: 'p2' }, 3, false);
    expect(boltRes.finalAmount).toBe(11);
    expect(boltRes.appliedSources).toEqual(['Fiery Emancipation', 'Torbran, Thane of Red Fell']);

    // White Serra Angel (4 dmg) to opponent: Fiery Emancipation applies (3x = 12), Torbran does NOT (not red!)
    const angelRes = applyDamageReplacements(state, whiteAngel.instanceId, { kind: 'player', id: 'p2' }, 4, true);
    expect(angelRes.finalAmount).toBe(12);
    expect(angelRes.appliedSources).toEqual(['Fiery Emancipation']);

    // Red Bolt hitting SELF (p1): Fiery Emancipation applies (9), Torbran does NOT (opponents only!)
    const selfRes = applyDamageReplacements(state, bolt.instanceId, { kind: 'player', id: 'p1' }, 3, false);
    expect(selfRes.finalAmount).toBe(9);

    // Add Furnace of Rath (2x symmetric): (3 * 3 * 2) + 2 = 20!
    addCardToState(state, TEST_CARDS.furnaceOfRath, { ownerId: 'p2' });
    expect(applyDamageReplacements(state, bolt.instanceId, { kind: 'player', id: 'p2' }, 3, false).finalAmount).toBe(
      20
    );
  });

  it('Gratuitous Violence doubles CREATURES only; Solphim doubles NONCOMBAT opponent damage only; City on Fire triples all own sources', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.gratuitousViolence, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.solphim, { ownerId: 'p1' });
    const bolt = addCardToState(state, TEST_CARDS.lightningBolt, { ownerId: 'p1', zone: 'stack' });
    const guide = addCardToState(state, TEST_CARDS.redCreature, { ownerId: 'p1' });

    // Noncombat Lightning Bolt to opponent: Solphim doubles (6), Gratuitous Violence does NOT!
    const boltRes = applyDamageReplacements(state, bolt.instanceId, { kind: 'player', id: 'p2' }, 3, false);
    expect(boltRes.finalAmount).toBe(6);
    expect(boltRes.appliedSources).toEqual(['Solphim, Mayhem Dominus']);

    // Combat Goblin Guide to opponent: Gratuitous Violence doubles (4), Solphim does NOT!
    const guideCombat = applyDamageReplacements(state, guide.instanceId, { kind: 'player', id: 'p2' }, 2, true);
    expect(guideCombat.finalAmount).toBe(4);
    expect(guideCombat.appliedSources).toEqual(['Gratuitous Violence']);

    // Add City on Fire (3x): noncombat bolt = 3 * 2 * 3 = 18
    addCardToState(state, TEST_CARDS.cityOnFire, { ownerId: 'p1' });
    expect(applyDamageReplacements(state, bolt.instanceId, { kind: 'player', id: 'p2' }, 3, false).finalAmount).toBe(
      18
    );
  });

  it('Platinum Emperion, Erebos, Sulfuric Vortex, Rhox Faithmender, Boon Reflection, and Alhammarrets Archive life replacements', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.platinumEmperion, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.erebos, { ownerId: 'p1' });
    addCardToState(state, TEST_CARDS.rhoxFaithmender, { ownerId: 'p2' });
    addCardToState(state, TEST_CARDS.boonReflection, { ownerId: 'p2' });

    // Platinum Emperion blocks both life loss and life gain for p1
    expect(applyLifeChangeReplacements(state, 'p1', -5).blocked).toBe(true);
    expect(applyLifeChangeReplacements(state, 'p1', 5).blocked).toBe(true);

    // Erebos controlled by p1 blocks p2's life gain (even with Rhox Faithmender + Boon Reflection!)
    expect(applyLifeChangeReplacements(state, 'p2', 4)).toEqual({
      finalDelta: 0,
      blocked: true,
      appliedSources: ['Erebos, God of the Dead'],
    });

    // Removing Erebos (via Humility!) lets p2 double life gain with Boon Reflection (Rhox is a creature -> blanked!)
    addCardToState(state, TEST_CARDS.humility, { ownerId: 'p2' });
    // Now Platinum Emperion is also blanked under Humility -> p1 can lose life again!
    expect(applyLifeChangeReplacements(state, 'p1', -5)).toEqual({
      finalDelta: -5,
      blocked: false,
      appliedSources: [],
    });
    // p2's Boon Reflection (Enchantment) doubles 4 -> 8, while Rhox Faithmender (Creature) is blanked!
    const p2Gain = applyLifeChangeReplacements(state, 'p2', 4);
    expect(p2Gain.finalDelta).toBe(8);
    expect(p2Gain.appliedSources).toEqual(['Boon Reflection']);

    // Add Alhammarret's Archive (Artifact) for p2 -> 4 * 2 * 2 = 16!
    addCardToState(state, TEST_CARDS.alhammarretsArchive, { ownerId: 'p2' });
    expect(applyLifeChangeReplacements(state, 'p2', 4).finalDelta).toBe(16);

    // Sulfuric Vortex blocks ALL players' life gain
    addCardToState(state, TEST_CARDS.sulfuricVortex, { ownerId: 'p2' });
    expect(applyLifeChangeReplacements(state, 'p2', 4).blocked).toBe(true);
    expect(applyLifeChangeReplacements(state, 'p1', 4).blocked).toBe(true);
  });
});

// ===========================================================================
// 8. ETB TAPPED REPLACEMENTS & PHASING HELPERS
// ===========================================================================

describe('CR 614.12 Enters Tapped Replacements, Amulet of Vigor & Phasing', () => {
  it('Blind Obedience taps opponent artifacts/creatures (not basic lands); Kismet/Frozen Aether also tap opponent lands', () => {
    const state = makeEmptyGameState();
    addCardToState(state, TEST_CARDS.blindObedience, { ownerId: 'p1' });
    const oppBear = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p2', zone: 'hand' });
    const oppSolRing = addCardToState(state, CARDS.solRing, { ownerId: 'p2', zone: 'hand' });
    const oppForest = addCardToState(state, CARDS.forest, { ownerId: 'p2', zone: 'hand' });
    const ownBear = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p1', zone: 'hand' });

    expect(shouldPermanentEnterTapped(state, oppBear.instanceId)).toBe(true);
    expect(shouldPermanentEnterTapped(state, oppSolRing.instanceId)).toBe(true);
    expect(shouldPermanentEnterTapped(state, oppForest.instanceId)).toBe(false);
    expect(shouldPermanentEnterTapped(state, ownBear.instanceId)).toBe(false);

    // Adding Kismet makes opponent's Forest enter tapped too!
    addCardToState(state, TEST_CARDS.kismet, { ownerId: 'p1' });
    expect(shouldPermanentEnterTapped(state, oppForest.instanceId)).toBe(true);

    // Frozen Aether works identically to Kismet
    const sFrozen = makeEmptyGameState();
    addCardToState(sFrozen, TEST_CARDS.frozenAether, { ownerId: 'p1' });
    const fLand = addCardToState(sFrozen, CARDS.plains, { ownerId: 'p2', zone: 'hand' });
    expect(shouldPermanentEnterTapped(sFrozen, fLand.instanceId)).toBe(true);

    // CR 614.12 lookahead: Blind Obedience + Mycosynth Lattice taps opponent's Land from hand!
    const sLat = makeEmptyGameState();
    addCardToState(sLat, TEST_CARDS.blindObedience, { ownerId: 'p1' });
    addCardToState(sLat, TEST_CARDS.mycosynthLattice, { ownerId: 'p1' });
    const latForest = addCardToState(sLat, CARDS.forest, { ownerId: 'p2', zone: 'hand' });
    expect(shouldPermanentEnterTapped(sLat, latForest.instanceId)).toBe(true);
  });

  it('Shocklands, Checklands (with Urborg), Taplands (blanked by Blood Moon), and Amulet of Vigor untap trigger flag (without Amulet itself entering tapped!)', () => {
    const state = makeEmptyGameState();
    const amulet = addCardToState(state, TEST_CARDS.amuletOfVigor, { ownerId: 'p1' });
    const blindOb = addCardToState(state, TEST_CARDS.blindObedience, { ownerId: 'p1' });
    const pool = addCardToState(state, TEST_CARDS.breedingPool, { ownerId: 'p1', zone: 'hand' });
    const bog = addCardToState(state, TEST_CARDS.bojukaBog, { ownerId: 'p1', zone: 'hand' });
    const summit = addCardToState(state, TEST_CARDS.dragonskullSummit, { ownerId: 'p1', zone: 'hand' });
    const modernTapland = addCardToState(
      state,
      makeCard({
        name: 'Abandoned Campground',
        typeLine: 'Land',
        oracleText: 'This land enters tapped.\n{T}: Add {W} or {U}.',
      }),
      { ownerId: 'p1', zone: 'hand' }
    );

    // Regression: Amulet of Vigor ("Whenever a permanent enters tapped...") and Blind Obedience
    // MUST NOT falsely cause themselves to enter tapped!
    expect(shouldPermanentEnterTapped(state, amulet.instanceId)).toBe(false);
    expect(shouldPermanentEnterTapped(state, blindOb.instanceId)).toBe(false);
    // Modern "This land enters tapped." templating DOES enter tapped
    expect(shouldPermanentEnterTapped(state, modernTapland.instanceId)).toBe(true);

    // Shockland unpaid enters tapped + flags Amulet of Vigor trigger!
    const poolEval = evaluateEnteredTapped(state, pool.instanceId);
    expect(poolEval.entersTapped).toBe(true);
    expect(poolEval.hasAmuletOfVigor).toBe(true);

    // Shockland with 2 life paid enters untapped!
    pool.counters['__shock_paid'] = 1;
    expect(shouldPermanentEnterTapped(state, pool.instanceId)).toBe(false);

    // Unconditional tapland enters tapped
    expect(shouldPermanentEnterTapped(state, bog.instanceId)).toBe(true);

    // Checkland enters tapped without Swamp/Mountain, untapped once Urborg turns a Plains into a Swamp!
    expect(shouldPermanentEnterTapped(state, summit.instanceId)).toBe(true);
    addCardToState(state, CARDS.plains, { ownerId: 'p1', zone: 'battlefield' });
    addCardToState(state, TEST_CARDS.urborg, { ownerId: 'p2', zone: 'battlefield' });
    expect(shouldPermanentEnterTapped(state, summit.instanceId)).toBe(false);

    // Under Blood Moon (CR 614.12), nonbasic taplands lose their enters-tapped text -> enter UNTAPPED!
    addCardToState(state, TEST_CARDS.bloodMoon, { ownerId: 'p2', zone: 'battlefield' });
    expect(shouldPermanentEnterTapped(state, bog.instanceId)).toBe(false);
  });

  it('isPhasedOut cleanly recognizes phased-out permanents via property, counter, notes, and mechanics.ts direct/indirect tags', () => {
    const state = makeEmptyGameState();
    const normal = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p1' });
    const byCounter = addCardToState(state, CARDS.grizzlyBears, {
      ownerId: 'p1',
      counters: { __phased_out: 1 },
    });
    const byNote = addCardToState(state, CARDS.grizzlyBears, {
      ownerId: 'p1',
      notes: '__phased_out',
    });
    const byDirectTag = addCardToState(state, CARDS.grizzlyBears, {
      ownerId: 'p1',
      notes: '__phased_out:direct',
    });
    const byIndirectTag = addCardToState(state, CARDS.grizzlyBears, {
      ownerId: 'p1',
      notes: '__goaded_by:p2 | __phased_out:indirect',
    });
    const byProp = addCardToState(state, CARDS.grizzlyBears, { ownerId: 'p1' });
    (byProp as CardInstance & { phasedOut?: boolean }).phasedOut = true;

    expect(isPhasedOut(normal)).toBe(false);
    expect(isPhasedOut(byCounter)).toBe(true);
    expect(isPhasedOut(byNote)).toBe(true);
    expect(isPhasedOut(byDirectTag)).toBe(true);
    expect(isPhasedOut(byIndirectTag)).toBe(true);
    expect(isPhasedOut(byProp)).toBe(true);
  });
});
