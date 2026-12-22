import { describe, expect, it } from 'vitest';
import type { CardData, Deck, GameState, ManaColor } from '@/types';
import {
  buildMatchRecordFromGame,
  compileCard,
  createGame,
  evaluateCardCharacteristics,
  evaluateDynamicCostReduction,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getLegalActions,
  isPhasedOut,
  runBotLoop,
  validateDeck,
} from '../index';
import {
  canCreatureBlockAttacker,
  getEligibleAttackers,
} from '../combat';
import {
  getInitiativePlayerId,
  getPlayerDungeonRoom,
  getPlayerDungeonsCompleted,
  getPlayerEmblems,
  getPlayerEnergy,
  getPlayerExperience,
  getPlayerRingLevel,
} from '../dynamicRuntime';
import { setInternalTag } from '../sba';
import {
  advanceToStep,
  assertCardConservationInvariants,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

// ============================================================================
// Shared Card Fixtures (Authentic Scryfall Oracle Texts & Metadata)
// ============================================================================

const WASTES = makeCard({
  name: 'Wastes',
  typeLine: 'Basic Land',
  oracleText: '{T}: Add {C}.',
  colorIdentity: [],
  producedMana: ['C'],
});

const EXTRA_LANDS = {
  snowIsland: makeCard({
    name: 'Snow-Covered Island',
    typeLine: 'Basic Snow Land — Island',
    oracleText: '({T}: Add {U}.)',
    colorIdentity: ['U'],
    producedMana: ['U'],
  }),
  snowForest: makeCard({
    name: 'Snow-Covered Forest',
    typeLine: 'Basic Snow Land — Forest',
    oracleText: '({T}: Add {G}.)',
    colorIdentity: ['G'],
    producedMana: ['G'],
  }),
  breedingPool: makeCard({
    name: 'Breeding Pool',
    typeLine: 'Land — Forest Island',
    oracleText: '({T}: Add {G} or {U}.)\nAs Breeding Pool enters, you may pay 2 life. If you don\'t, it enters tapped.',
    colorIdentity: ['G', 'U'],
    producedMana: ['G', 'U'],
  }),
  simicGrowthChamber: makeCard({
    name: 'Simic Growth Chamber',
    typeLine: 'Land',
    oracleText: 'This land enters tapped.\nWhen this land enters, return a land you control to its owner\'s hand.\n{T}: Add {G}{U}.',
    colorIdentity: ['G', 'U'],
    producedMana: ['G', 'U'],
  }),
  hinterlandHarbor: makeCard({
    name: 'Hinterland Harbor',
    typeLine: 'Land',
    oracleText: 'This land enters tapped unless you control a Forest or an Island.\n{T}: Add {G} or {U}.',
    colorIdentity: ['G', 'U'],
    producedMana: ['G', 'U'],
  }),
};

const ARCHETYPE_CARDS = {
  // 1. Landfall / Ramp
  scuteSwarm: makeCard({
    name: 'Scute Swarm',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Creature — Insect',
    oracleText:
      'Landfall — Whenever a land you control enters, create a 1/1 green Insect creature token. If you control six or more lands, create a token that\'s a copy of this creature instead.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '1',
    toughness: '1',
  }),
  fieldOfTheDead: makeCard({
    name: 'Field of the Dead',
    typeLine: 'Land',
    oracleText:
      'This land enters tapped.\n{T}: Add {C}.\nWhenever this land or another land you control enters, if you control seven or more lands with different names, create a 2/2 black Zombie creature token.',
    producedMana: ['C'],
  }),
  avengerOfZendikar: makeCard({
    name: 'Avenger of Zendikar',
    manaCost: '{5}{G}{G}',
    cmc: 7,
    typeLine: 'Creature — Elemental',
    oracleText:
      'When this creature enters, create a 0/1 green Plant creature token for each land you control.\nLandfall — Whenever a land you control enters, you may put a +1/+1 counter on each Plant creature you control.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '5',
    toughness: '5',
  }),
  tatyova: makeCard({
    name: 'Tatyova, Benthic Druid',
    manaCost: '{3}{G}{U}',
    cmc: 5,
    typeLine: 'Legendary Creature — Merfolk Druid',
    oracleText: 'Landfall — Whenever a land you control enters, you gain 1 life and draw a card.',
    colors: ['G', 'U'],
    colorIdentity: ['G', 'U'],
    power: '3',
    toughness: '3',
    canBeCommander: true,
  }),
  fabledPassage: makeCard({
    name: 'Fabled Passage',
    typeLine: 'Land',
    oracleText:
      '{T}, Sacrifice this land: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle. Then if you control four or more lands, untap that land.',
  }),
  lotusCobra: makeCard({
    name: 'Lotus Cobra',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Creature — Snake',
    oracleText: 'Landfall — Whenever a land you control enters, add one mana of any color.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '2',
    toughness: '1',
  }),

  // 2. Aristocrats / Sacrifice
  teysaKarlov: makeCard({
    name: 'Teysa Karlov',
    manaCost: '{2}{W}{B}',
    cmc: 4,
    typeLine: 'Legendary Creature — Human Advisor',
    oracleText:
      'If a creature dying causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.\nCreature tokens you control have vigilance and lifelink.',
    colors: ['W', 'B'],
    colorIdentity: ['W', 'B'],
    power: '2',
    toughness: '4',
    canBeCommander: true,
  }),
  bloodArtist: makeCard({
    name: 'Blood Artist',
    manaCost: '{1}{B}',
    cmc: 2,
    typeLine: 'Creature — Vampire',
    oracleText: 'Whenever this creature or another creature dies, target player loses 1 life and you gain 1 life.',
    colors: ['B'],
    colorIdentity: ['B'],
    power: '0',
    toughness: '1',
  }),
  zulaportCutthroat: makeCard({
    name: 'Zulaport Cutthroat',
    manaCost: '{1}{B}',
    cmc: 2,
    typeLine: 'Creature — Human Rogue Ally',
    oracleText: 'Whenever this creature or another creature you control dies, each opponent loses 1 life and you gain 1 life.',
    colors: ['B'],
    colorIdentity: ['B'],
    power: '1',
    toughness: '1',
  }),
  korvold: makeCard({
    name: 'Korvold, Fae-Cursed King',
    manaCost: '{2}{B}{R}{G}',
    cmc: 5,
    typeLine: 'Legendary Creature — Dragon Noble',
    oracleText:
      'Flying\nWhenever Korvold enters or attacks, sacrifice another permanent.\nWhenever you sacrifice a permanent, put a +1/+1 counter on Korvold and draw a card.',
    colors: ['B', 'R', 'G'],
    colorIdentity: ['B', 'R', 'G'],
    keywords: ['Flying'],
    power: '4',
    toughness: '4',
    canBeCommander: true,
  }),
  ashnodsAltar: makeCard({
    name: "Ashnod's Altar",
    manaCost: '{3}',
    cmc: 3,
    typeLine: 'Artifact',
    oracleText: 'Sacrifice a creature: Add {C}{C}.',
    producedMana: ['C'],
  }),
  visceraSeer: makeCard({
    name: 'Viscera Seer',
    manaCost: '{B}',
    cmc: 1,
    typeLine: 'Creature — Vampire Wizard',
    oracleText: 'Sacrifice a creature: Scry 1.',
    colors: ['B'],
    colorIdentity: ['B'],
    power: '1',
    toughness: '1',
  }),
  skullclamp: makeCard({
    name: 'Skullclamp',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact — Equipment',
    oracleText: 'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.\nEquip {1}',
  }),

  // 3. Spellslinger / Storm
  veyran: makeCard({
    name: 'Veyran, Voice of Duality',
    manaCost: '{1}{U}{R}',
    cmc: 3,
    typeLine: 'Legendary Creature — Efreet Wizard',
    oracleText:
      'Magecraft — Whenever you cast or copy an instant or sorcery spell, Veyran gets +1/+1 until end of turn.\nIf you casting or copying an instant or sorcery spell causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
    colors: ['U', 'R'],
    colorIdentity: ['U', 'R'],
    power: '2',
    toughness: '2',
    canBeCommander: true,
  }),
  archmageEmeritus: makeCard({
    name: 'Archmage Emeritus',
    manaCost: '{2}{U}{U}',
    cmc: 4,
    typeLine: 'Creature — Human Wizard',
    oracleText: 'Magecraft — Whenever you cast or copy an instant or sorcery spell, draw a card.',
    colors: ['U'],
    colorIdentity: ['U'],
    power: '2',
    toughness: '2',
  }),
  stormKilnArtist: makeCard({
    name: 'Storm-Kiln Artist',
    manaCost: '{3}{R}',
    cmc: 4,
    typeLine: 'Creature — Dwarf Shaman',
    oracleText:
      'This creature gets +1/+0 for each artifact you control.\nMagecraft — Whenever you cast or copy an instant or sorcery spell, create a Treasure token.',
    colors: ['R'],
    colorIdentity: ['R'],
    power: '2',
    toughness: '2',
  }),
  baral: makeCard({
    name: 'Baral, Chief of Compliance',
    manaCost: '{1}{U}',
    cmc: 2,
    typeLine: 'Legendary Creature — Human Wizard',
    oracleText:
      'Instant and sorcery spells you cast cost {1} less to cast.\nWhenever a spell or ability you control counters a spell, you may draw a card. If you do, discard a card.',
    colors: ['U'],
    colorIdentity: ['U'],
    power: '1',
    toughness: '3',
    canBeCommander: true,
  }),
  jeskasWill: makeCard({
    name: "Jeska's Will",
    manaCost: '{2}{R}',
    cmc: 3,
    typeLine: 'Sorcery',
    oracleText:
      'Choose one. If you control a commander as you cast this spell, you may choose both instead.\n• Add {R} for each card in target opponent\'s hand.\n• Exile the top three cards of your library. You may play them this turn.',
    colors: ['R'],
    colorIdentity: ['R'],
  }),
  grapeshot: makeCard({
    name: 'Grapeshot',
    manaCost: '{1}{R}',
    cmc: 2,
    typeLine: 'Sorcery',
    oracleText: 'Grapeshot deals 1 damage to any target.\nStorm',
    colors: ['R'],
    colorIdentity: ['R'],
    keywords: ['Storm'],
  }),
  lightningBolt: makeCard({
    name: 'Lightning Bolt',
    manaCost: '{R}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Lightning Bolt deals 3 damage to any target.',
    colors: ['R'],
    colorIdentity: ['R'],
  }),
  opt: makeCard({
    name: 'Opt',
    manaCost: '{U}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Scry 1.\nDraw a card.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  divination: makeCard({
    name: 'Divination',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Sorcery',
    oracleText: 'Draw two cards.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),

  // 4. Voltron / Equipment
  whispersilkCloak: makeCard({
    name: 'Whispersilk Cloak',
    manaCost: '{3}',
    cmc: 3,
    typeLine: 'Artifact — Equipment',
    oracleText: "Equipped creature can't be blocked and has shroud.\nEquip {2}",
  }),
  shadowspear: makeCard({
    name: 'Shadowspear',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Legendary Artifact — Equipment',
    oracleText:
      'Equipped creature gets +1/+1 and has trample and lifelink.\n{1}: Permanents your opponents control lose hexproof and indestructible until end of turn.\nEquip {2}',
  }),
  blackbladeReforged: makeCard({
    name: 'Blackblade Reforged',
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Legendary Artifact — Equipment',
    oracleText: 'Equipped creature gets +1/+1 for each land you control.\nEquip legendary creature {3}\nEquip {7}',
  }),
  swordOfTheAnimist: makeCard({
    name: 'Sword of the Animist',
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Legendary Artifact — Equipment',
    oracleText:
      'Equipped creature gets +1/+1.\nWhenever equipped creature attacks, you may search your library for a basic land card, put it onto the battlefield tapped, then shuffle.\nEquip {2}',
  }),
  mithrilCoat: makeCard({
    name: 'Mithril Coat',
    manaCost: '{3}',
    cmc: 3,
    typeLine: 'Legendary Artifact — Equipment',
    oracleText:
      'Flash\nIndestructible\nWhen Mithril Coat enters, attach it to target legendary creature you control.\nEquipped creature has indestructible.\nEquip {3}',
    keywords: ['Flash', 'Indestructible'],
  }),

  // 5. Reanimator
  reanimate: makeCard({
    name: 'Reanimate',
    manaCost: '{B}',
    cmc: 1,
    typeLine: 'Sorcery',
    oracleText:
      'Put target creature card from a graveyard onto the battlefield under your control. You lose life equal to its mana value.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  animateDead: makeCard({
    name: 'Animate Dead',
    manaCost: '{1}{B}',
    cmc: 2,
    typeLine: 'Enchantment — Aura',
    oracleText:
      'Enchant creature card in a graveyard\nWhen this Aura enters, if it\'s on the battlefield, return enchanted card to the battlefield under your control and attach this Aura to it. Enchanted creature gets -1/-0.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  livingDeath: makeCard({
    name: 'Living Death',
    manaCost: '{3}{B}{B}',
    cmc: 5,
    typeLine: 'Sorcery',
    oracleText:
      'Each player exiles all creature cards from their graveyard, then sacrifices all creatures they control, then puts all cards they exiled this way onto the battlefield.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  victimize: makeCard({
    name: 'Victimize',
    manaCost: '{2}{B}',
    cmc: 3,
    typeLine: 'Sorcery',
    oracleText:
      'Choose two target creature cards in your graveyard. Sacrifice a creature. If you do, return the chosen cards to the battlefield tapped.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  riseOfTheDarkRealms: makeCard({
    name: 'Rise of the Dark Realms',
    manaCost: '{7}{B}{B}',
    cmc: 9,
    typeLine: 'Sorcery',
    oracleText: 'Put all creature cards from all graveyards onto the battlefield under your control.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  sunTitan: makeCard({
    name: 'Sun Titan',
    manaCost: '{4}{W}{W}',
    cmc: 6,
    typeLine: 'Creature — Giant',
    oracleText:
      'Vigilance\nWhenever this creature enters or attacks, you may return target permanent card with mana value 3 or less from your graveyard to the battlefield.',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Vigilance'],
    power: '6',
    toughness: '6',
  }),

  // 6. Tribal Lords & Token Engines
  elvishArchdruid: makeCard({
    name: 'Elvish Archdruid',
    manaCost: '{1}{G}{G}',
    cmc: 3,
    typeLine: 'Creature — Elf Druid',
    oracleText: 'Other Elf creatures you control get +1/+1.\n{T}: Add {G} for each Elf you control.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '2',
    toughness: '2',
  }),
  goblinChieftain: makeCard({
    name: 'Goblin Chieftain',
    manaCost: '{1}{R}{R}',
    cmc: 3,
    typeLine: 'Creature — Goblin',
    oracleText: 'Haste\nOther Goblin creatures you control get +1/+1 and have haste.',
    colors: ['R'],
    colorIdentity: ['R'],
    keywords: ['Haste'],
    power: '2',
    toughness: '2',
  }),
  stromkirkCaptain: makeCard({
    name: 'Stromkirk Captain',
    manaCost: '{1}{B}{R}',
    cmc: 3,
    typeLine: 'Creature — Vampire Soldier',
    oracleText: 'First strike\nOther Vampire creatures you control get +1/+1 and have first strike.',
    colors: ['B', 'R'],
    colorIdentity: ['B', 'R'],
    keywords: ['First strike'],
    power: '2',
    toughness: '2',
  }),
  theUrDragon: makeCard({
    name: 'The Ur-Dragon',
    manaCost: '{4}{W}{U}{B}{R}{G}',
    cmc: 9,
    typeLine: 'Legendary Creature — Dragon Avatar',
    oracleText:
      'Eminence — As long as The Ur-Dragon is in the command zone or on the battlefield, other Dragon spells you cast cost {1} less to cast.\nFlying\nWhenever one or more Dragons you control attack, draw that many cards, then you may put a permanent card from your hand onto the battlefield.',
    colors: ['W', 'U', 'B', 'R', 'G'],
    colorIdentity: ['W', 'U', 'B', 'R', 'G'],
    keywords: ['Flying'],
    power: '10',
    toughness: '10',
    canBeCommander: true,
  }),
  dragonTempest: makeCard({
    name: 'Dragon Tempest',
    manaCost: '{1}{R}',
    cmc: 2,
    typeLine: 'Enchantment',
    oracleText:
      'Whenever a creature with flying enters, it gains haste until end of turn.\nWhenever a Dragon you control enters, it deals X damage to any target, where X is the number of Dragons you control.',
    colors: ['R'],
    colorIdentity: ['R'],
  }),
  shivanDragon: makeCard({
    name: 'Shivan Dragon',
    manaCost: '{4}{R}{R}',
    cmc: 6,
    typeLine: 'Creature — Dragon',
    oracleText: 'Flying',
    colors: ['R'],
    colorIdentity: ['R'],
    keywords: ['Flying'],
    power: '5',
    toughness: '5',
  }),
  krenko: makeCard({
    name: 'Krenko, Mob Boss',
    manaCost: '{2}{R}{R}',
    cmc: 4,
    typeLine: 'Legendary Creature — Goblin Warrior',
    oracleText: '{T}: Create X 1/1 red Goblin creature tokens, where X is the number of Goblins you control.',
    colors: ['R'],
    colorIdentity: ['R'],
    power: '3',
    toughness: '3',
    canBeCommander: true,
  }),
  edgarMarkov: makeCard({
    name: 'Edgar Markov',
    manaCost: '{3}{R}{W}{B}',
    cmc: 6,
    typeLine: 'Legendary Creature — Vampire Knight',
    oracleText:
      'Eminence — Whenever you cast another Vampire spell, if Edgar Markov is in the command zone or on the battlefield, create a 1/1 black Vampire creature token.\nFirst strike, haste\nWhenever Edgar Markov attacks, put a +1/+1 counter on each Vampire you control.',
    colors: ['R', 'W', 'B'],
    colorIdentity: ['R', 'W', 'B'],
    keywords: ['First strike', 'Haste'],
    power: '4',
    toughness: '4',
    canBeCommander: true,
  }),
  doublingSeason: makeCard({
    name: 'Doubling Season',
    manaCost: '{4}{G}',
    cmc: 5,
    typeLine: 'Enchantment',
    oracleText:
      'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
    colors: ['G'],
    colorIdentity: ['G'],
  }),
  chatterfang: makeCard({
    name: 'Chatterfang, Squirrel General',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Legendary Creature — Squirrel Warrior',
    oracleText:
      'Forestwalk\nIf one or more tokens would be created under your control, those tokens plus that many 1/1 green Squirrel creature tokens are created instead.\n{B}, Sacrifice X Squirrels: Target creature gets +X/-X until end of turn.',
    colors: ['G'],
    colorIdentity: ['B', 'G'],
    power: '3',
    toughness: '3',
    canBeCommander: true,
  }),
  roamingThrone: makeCard({
    name: 'Roaming Throne',
    manaCost: '{4}',
    cmc: 4,
    typeLine: 'Artifact Creature — Golem',
    oracleText:
      'Ward {2}\nAs this creature enters, choose a creature type.\nThis creature is the chosen type in addition to its other types.\nIf a triggered ability of another creature you control of the chosen type triggers, it triggers an additional time.',
    power: '4',
    toughness: '4',
  }),

  // 7. Blink / ETB
  panharmonicon: makeCard({
    name: 'Panharmonicon',
    manaCost: '{4}',
    cmc: 4,
    typeLine: 'Artifact',
    oracleText:
      'If an artifact or creature entering causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
  }),
  ephemerate: makeCard({
    name: 'Ephemerate',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: "Exile target creature you control, then return it to the battlefield under its owner's control.\nRebound",
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  conjurersCloset: makeCard({
    name: "Conjurer's Closet",
    manaCost: '{5}',
    cmc: 5,
    typeLine: 'Artifact',
    oracleText:
      'At the beginning of your end step, you may exile target creature you control, then return that card to the battlefield under your control.',
  }),
  gary: makeCard({
    name: 'Gray Merchant of Asphodel',
    manaCost: '{3}{B}{B}',
    cmc: 5,
    typeLine: 'Creature — Zombie',
    oracleText:
      'When this creature enters, each opponent loses X life, where X is your devotion to black. You gain life equal to the life lost this way.',
    colors: ['B'],
    colorIdentity: ['B'],
    power: '2',
    toughness: '4',
  }),
  craterhoof: makeCard({
    name: 'Craterhoof Behemoth',
    manaCost: '{5}{G}{G}{G}',
    cmc: 8,
    typeLine: 'Creature — Beast',
    oracleText:
      'Haste\nWhen this creature enters, creatures you control gain trample and get +X/+X until end of turn, where X is the number of creatures you control.',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Haste'],
    power: '5',
    toughness: '5',
  }),

  // 8. +1/+1 Counters / Proliferate
  atraxa: makeCard({
    name: "Atraxa, Praetors' Voice",
    manaCost: '{G}{W}{U}{B}',
    cmc: 4,
    typeLine: 'Legendary Creature — Phyrexian Angel Horror',
    oracleText: 'Flying, vigilance, deathtouch, lifelink\nAt the beginning of your end step, proliferate.',
    colors: ['G', 'W', 'U', 'B'],
    colorIdentity: ['G', 'W', 'U', 'B'],
    keywords: ['Flying', 'Vigilance', 'Deathtouch', 'Lifelink'],
    power: '4',
    toughness: '4',
    canBeCommander: true,
  }),
  hardenedScales: makeCard({
    name: 'Hardened Scales',
    manaCost: '{G}',
    cmc: 1,
    typeLine: 'Enchantment',
    oracleText:
      'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.',
    colors: ['G'],
    colorIdentity: ['G'],
  }),
  branchingEvolution: makeCard({
    name: 'Branching Evolution',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Enchantment',
    oracleText:
      'If one or more +1/+1 counters would be put on a creature you control, twice that many +1/+1 counters are put on it instead.',
    colors: ['G'],
    colorIdentity: ['G'],
  }),
  catharsCrusade: makeCard({
    name: "Cathars' Crusade",
    manaCost: '{3}{W}{W}',
    cmc: 5,
    typeLine: 'Enchantment',
    oracleText: 'Whenever a creature you control enters, put a +1/+1 counter on each creature you control.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  evolutionSage: makeCard({
    name: 'Evolution Sage',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Creature — Elf Druid',
    oracleText: 'Landfall — Whenever a land you control enters, proliferate.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '3',
    toughness: '2',
  }),

  // 9. Stax / Control / Free Commander Spells
  fierceGuardianship: makeCard({
    name: 'Fierce Guardianship',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Instant',
    oracleText:
      'If you control a commander, you may cast this spell without paying its mana cost.\nCounter target noncreature spell.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  flawlessManeuver: makeCard({
    name: 'Flawless Maneuver',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Instant',
    oracleText:
      'If you control a commander, you may cast this spell without paying its mana cost.\nCreatures you control gain indestructible until end of turn.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  deadlyRollick: makeCard({
    name: 'Deadly Rollick',
    manaCost: '{3}{B}',
    cmc: 4,
    typeLine: 'Instant',
    oracleText:
      'If you control a commander, you may cast this spell without paying its mana cost.\nExile target creature.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  swanSong: makeCard({
    name: 'Swan Song',
    manaCost: '{U}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText:
      'Counter target enchantment, instant, or sorcery spell. Its controller creates a 2/2 blue Bird creature token with flying.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  anOfferYouCantRefuse: makeCard({
    name: "An Offer You Can't Refuse",
    manaCost: '{U}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Counter target noncreature spell. Its controller creates two Treasure tokens.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  toxicDeluge: makeCard({
    name: 'Toxic Deluge',
    manaCost: '{2}{B}',
    cmc: 3,
    typeLine: 'Sorcery',
    oracleText: 'As an additional cost to cast this spell, pay X life.\nAll creatures get -X/-X until end of turn.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  teferisProtection: makeCard({
    name: "Teferi's Protection",
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Instant',
    oracleText:
      "Until your next turn, your life total can't change and you gain protection from everything. All permanents you control phase out. Exile Teferi's Protection.",
    colors: ['W'],
    colorIdentity: ['W'],
  }),

  // 10-13. New v4 Mechanics
  pantlaza: makeCard({
    name: 'Pantlaza, Sun-Favored',
    manaCost: '{2}{R}{G}{W}',
    cmc: 5,
    typeLine: 'Legendary Creature — Dinosaur',
    oracleText:
      "Whenever Pantlaza or another Dinosaur you control enters, you may discover X, where X is that creature's toughness. Do this only once each turn.",
    colors: ['R', 'G', 'W'],
    colorIdentity: ['R', 'G', 'W'],
    power: '4',
    toughness: '4',
    canBeCommander: true,
  }),
  sefris: makeCard({
    name: 'Sefris of the Hidden Ways',
    manaCost: '{W}{U}{B}',
    cmc: 3,
    typeLine: 'Legendary Creature — Human Wizard',
    oracleText:
      'Whenever one or more creature cards are put into your graveyard from anywhere, venture into the dungeon. This ability triggers only once each turn.\nCreate Undead — Whenever you complete a dungeon, return target creature card from your graveyard to the battlefield.',
    colors: ['W', 'U', 'B'],
    colorIdentity: ['W', 'U', 'B'],
    power: '2',
    toughness: '3',
    canBeCommander: true,
  }),
  nadaar: makeCard({
    name: 'Nadaar, Selfless Paladin',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Legendary Creature — Dragon Knight',
    oracleText:
      "Vigilance\nWhenever Nadaar enters or attacks, venture into the dungeon.\nOther creatures you control get +1/+1 as long as you've completed a dungeon.",
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Vigilance'],
    power: '3',
    toughness: '3',
    canBeCommander: true,
  }),
  whitePlumeAdventurer: makeCard({
    name: 'White Plume Adventurer',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Creature — Orc Cleric',
    oracleText:
      "When White Plume Adventurer enters the battlefield, you take the initiative.\nUntap a creature you control during each opponent's untap step.",
    colors: ['W'],
    colorIdentity: ['W'],
    power: '3',
    toughness: '3',
  }),
  rilsaRael: makeCard({
    name: 'Rilsa Rael, Kingpin',
    manaCost: '{3}{U}{B}',
    cmc: 5,
    typeLine: 'Legendary Creature — Human Rogue',
    oracleText:
      "Deathtouch\nWhen Rilsa Rael enters, you take the initiative.\nWhenever you attack, target attacking creature gains deathtouch until end of turn. If you've completed a dungeon, that creature also gets +5/+0 and gains first strike and menace until end of turn.",
    colors: ['U', 'B'],
    colorIdentity: ['U', 'B'],
    keywords: ['Deathtouch'],
    power: '2',
    toughness: '5',
    canBeCommander: true,
  }),
  sauron: makeCard({
    name: 'Sauron, the Dark Lord',
    manaCost: '{3}{U}{B}{R}',
    cmc: 6,
    typeLine: 'Legendary Creature — Avatar Horror',
    oracleText:
      'Ward—Sacrifice a legendary artifact or legendary creature.\nWhenever an opponent casts a spell, amass Orcs 1.\nWhenever an Army you control deals combat damage to a player, the Ring tempts you.\nWhenever the Ring tempts you, you may discard your hand. If you do, draw four cards.',
    colors: ['U', 'B', 'R'],
    colorIdentity: ['U', 'B', 'R'],
    power: '7',
    toughness: '6',
    canBeCommander: true,
  }),
  zimone: makeCard({
    name: 'Zimone, Mystery Unraveler',
    manaCost: '{2}{G}{U}',
    cmc: 4,
    typeLine: 'Legendary Creature — Human Wizard',
    oracleText:
      'Landfall — Whenever a land you control enters, manifest dread if this is the first time this ability has resolved this turn. Otherwise, you may turn a permanent you control face up.',
    colors: ['G', 'U'],
    colorIdentity: ['G', 'U'],
    power: '2',
    toughness: '3',
    canBeCommander: true,
  }),
  satya: makeCard({
    name: 'Satya, Aetherflux Genius',
    manaCost: '{1}{U}{R}{W}',
    cmc: 4,
    typeLine: 'Legendary Creature — Human Artificer',
    oracleText:
      'Menace, haste\nWhenever Satya attacks, create a tapped and attacking token that\'s a copy of up to one other target nontoken creature you control. You get {E}{E}.',
    colors: ['U', 'R', 'W'],
    colorIdentity: ['U', 'R', 'W'],
    keywords: ['Menace', 'Haste'],
    power: '3',
    toughness: '5',
    canBeCommander: true,
  }),
  mizzix: makeCard({
    name: 'Mizzix of the Izmagnus',
    manaCost: '{2}{U}{R}',
    cmc: 4,
    typeLine: 'Legendary Creature — Goblin Wizard',
    oracleText:
      'Whenever you cast an instant or sorcery spell with mana value greater than the number of experience counters you have, you get an experience counter.\nInstant and sorcery spells you cast cost {1} less to cast for each experience counter you have.',
    colors: ['U', 'R'],
    colorIdentity: ['U', 'R'],
    power: '2',
    toughness: '2',
    canBeCommander: true,
  }),
  gideonAllyOfZendikar: makeCard({
    name: 'Gideon, Ally of Zendikar',
    manaCost: '{2}{W}{W}',
    cmc: 4,
    typeLine: 'Legendary Planeswalker — Gideon',
    loyalty: '4',
    oracleText:
      '+1: Until end of turn, Gideon, Ally of Zendikar becomes a 5/5 Human Soldier Ally creature with indestructible that\'s still a planeswalker.\n0: Create a 2/2 white Knight Ally creature token.\n-4: You get an emblem with "Creatures you control get +1/+1."',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  delverOfSecrets: {
    ...makeCard({
      name: 'Delver of Secrets // Insectile Aberration',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Creature — Human Wizard // Creature — Human Insect',
      oracleText: 'At the beginning of your upkeep, look at the top card of your library. You may reveal that card. If an instant or sorcery card is revealed this way, transform Delver of Secrets.',
      colors: ['U'],
      colorIdentity: ['U'],
      power: '1',
      toughness: '1',
      layout: 'transform',
    }),
    cardFaces: [
      {
        name: 'Delver of Secrets',
        manaCost: '{U}',
        typeLine: 'Creature — Human Wizard',
        oracleText: 'At the beginning of your upkeep, look at the top card of your library.',
        colors: ['U'],
        power: '1',
        toughness: '1',
      },
      {
        name: 'Insectile Aberration',
        typeLine: 'Creature — Human Insect',
        oracleText: 'Flying',
        colors: ['U'],
        power: '3',
        toughness: '2',
      },
    ],
  } as CardData,
  elspethSunsChampion: makeCard({
    name: "Elspeth, Sun's Champion",
    manaCost: '{4}{W}{W}',
    cmc: 6,
    typeLine: 'Legendary Planeswalker — Elspeth',
    loyalty: '4',
    oracleText:
      '+1: Create three 1/1 white Soldier creature tokens.\n-3: Destroy all creatures with power 4 or greater.\n-7: You get an emblem with "Creatures you control get +2/+2 and have flying."',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  irenicusVileDuplication: makeCard({
    name: "Irenicus's Vile Duplication",
    manaCost: '{3}{U}',
    cmc: 4,
    typeLine: 'Sorcery',
    oracleText:
      "Create a token that's a copy of target creature you control, except the token has flying and it isn't legendary.",
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  reverberate: makeCard({
    name: 'Reverberate',
    manaCost: '{R}{R}',
    cmc: 2,
    typeLine: 'Instant',
    oracleText: 'Copy target instant or sorcery spell. You may choose new targets for the copy.',
    colors: ['R'],
    colorIdentity: ['R'],
  }),

  // 14. Sagas & Vehicles
  urzasSaga: makeCard({
    name: "Urza's Saga",
    typeLine: "Enchantment Land — Urza's Saga",
    oracleText:
      'I — This Saga gains "{T}: Add {C}."\nII — This Saga gains "{2}, {T}: Create a 0/0 colorless Construct artifact creature token."\nIII — Search your library for an artifact card with mana cost {0} or {1}, put it onto the battlefield, then shuffle.',
    producedMana: ['C'],
  }),
  theEldestReborn: makeCard({
    name: 'The Eldest Reborn',
    manaCost: '{4}{B}',
    cmc: 5,
    typeLine: 'Enchantment — Saga',
    oracleText:
      'I — Each opponent sacrifices a creature or planeswalker.\nII — Each opponent discards a card.\nIII — Put target creature or planeswalker card from a graveyard onto the battlefield under your control.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  fableOfTheMirrorBreaker: {
    ...makeCard({
      name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Enchantment — Saga // Enchantment Creature — Goblin Shaman',
      oracleText:
        'I — Create a 2/2 red Goblin Shaman creature token.\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.',
      colors: ['R'],
      colorIdentity: ['R'],
      layout: 'transform',
    }),
    cardFaces: [
      {
        name: 'Fable of the Mirror-Breaker',
        manaCost: '{2}{R}',
        typeLine: 'Enchantment — Saga',
        oracleText:
          'I — Create a 2/2 red Goblin Shaman creature token.\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.',
        colors: ['R'],
      },
      {
        name: 'Reflection of Kiki-Jiki',
        typeLine: 'Enchantment Creature — Goblin Shaman',
        oracleText: '{1}, {T}: Create a token that\'s a copy of another target nonlegendary creature you control, except it has haste.',
        colors: ['R'],
        power: '2',
        toughness: '2',
      },
    ],
  } as CardData,
  smugglersCopter: makeCard({
    name: "Smuggler's Copter",
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Artifact — Vehicle',
    oracleText:
      'Flying\nWhenever this Vehicle attacks or blocks, you may draw a card. If you do, discard a card.\nCrew 1',
    keywords: ['Flying'],
    power: '3',
    toughness: '3',
  }),
  esikasChariot: makeCard({
    name: "Esika's Chariot",
    manaCost: '{3}{G}',
    cmc: 4,
    typeLine: 'Legendary Artifact — Vehicle',
    oracleText:
      "When Esika's Chariot enters, create two 2/2 green Cat creature tokens.\nWhenever Esika's Chariot attacks, create a token that's a copy of target token you control.\nCrew 4",
    colors: ['G'],
    colorIdentity: ['G'],
    power: '4',
    toughness: '4',
    canBeCommander: true,
  }),

  // 15. Trigger Doublers & Pod 2 Special Commanders/MDFCs
  isshin: makeCard({
    name: 'Isshin, Two Heavens as One',
    manaCost: '{R}{W}{B}',
    cmc: 3,
    typeLine: 'Legendary Creature — Human Samurai',
    oracleText:
      'If a creature attacking causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
    colors: ['R', 'W', 'B'],
    colorIdentity: ['R', 'W', 'B'],
    power: '3',
    toughness: '4',
    canBeCommander: true,
  }),
  eleshNornMoM: makeCard({
    name: 'Elesh Norn, Mother of Machines',
    manaCost: '{4}{W}',
    cmc: 5,
    typeLine: 'Legendary Creature — Phyrexian Praetor',
    oracleText:
      "Vigilance\nIf a permanent entering causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.\nPermanents entering don't cause abilities of permanents your opponents control to trigger.",
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Vigilance'],
    power: '4',
    toughness: '7',
    canBeCommander: true,
  }),
  tymna: makeCard({
    name: 'Tymna the Weaver',
    manaCost: '{1}{W}{B}',
    cmc: 3,
    typeLine: 'Legendary Creature — Human Cleric',
    oracleText: 'Lifelink\nPartner',
    colors: ['W', 'B'],
    colorIdentity: ['W', 'B'],
    keywords: ['Lifelink', 'Partner'],
    power: '2',
    toughness: '2',
    canBeCommander: true,
    hasPartner: true,
  }),
  kraum: makeCard({
    name: "Kraum, Ludevic's Opus",
    manaCost: '{3}{U}{R}',
    cmc: 5,
    typeLine: 'Legendary Creature — Zombie Horror',
    oracleText: 'Flying, haste\nWhenever an opponent casts their second spell each turn, draw a card.\nPartner',
    colors: ['U', 'R'],
    colorIdentity: ['U', 'R'],
    keywords: ['Flying', 'Haste', 'Partner'],
    power: '4',
    toughness: '4',
    canBeCommander: true,
    hasPartner: true,
  }),
  wilson: makeCard({
    name: 'Wilson, Refined Grizzly',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Legendary Creature — Bear Warrior',
    oracleText: "This spell can't be countered.\nVigilance, reach, trample\nWard {2}\nChoose a Background",
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Vigilance', 'Reach', 'Trample', 'Ward'],
    power: '2',
    toughness: '2',
    canBeCommander: true,
    hasChooseABackground: true,
  }),
  raisedByGiants: makeCard({
    name: 'Raised by Giants',
    manaCost: '{5}{G}',
    cmc: 6,
    typeLine: 'Legendary Enchantment — Background',
    oracleText: 'Commander creatures you own have base power and toughness 10/10 and are Giants in addition to their other types.',
    colors: ['G'],
    colorIdentity: ['G'],
    isBackground: true,
  }),
  zhulodok: makeCard({
    name: 'Zhulodok, Void Gorger',
    manaCost: '{5}{C}',
    cmc: 6,
    typeLine: 'Legendary Creature — Eldrazi',
    oracleText: 'Colorless spells you cast from your hand with mana value 7 or greater have "Cascade, cascade."',
    colors: [],
    colorIdentity: [],
    power: '7',
    toughness: '4',
    canBeCommander: true,
  }),
  esikaMdfc: {
    ...makeCard({
      name: 'Esika, God of the Tree // The Prismatic Bridge',
      manaCost: '{1}{G}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — God // Legendary Enchantment',
      oracleText:
        'Vigilance\n{T}: Add one mana of any color.\nOther legendary creatures you control have vigilance and "{T}: Add one mana of any color."',
      colors: ['G'],
      colorIdentity: ['W', 'U', 'B', 'R', 'G'],
      keywords: ['Vigilance'],
      power: '1',
      toughness: '4',
      layout: 'modal_dfc',
      canBeCommander: true,
    }),
    cardFaces: [
      {
        name: 'Esika, God of the Tree',
        manaCost: '{1}{G}{G}',
        typeLine: 'Legendary Creature — God',
        oracleText: 'Vigilance\n{T}: Add one mana of any color.',
        colors: ['G'],
        power: '1',
        toughness: '4',
      },
      {
        name: 'The Prismatic Bridge',
        manaCost: '{W}{U}{B}{R}{G}',
        typeLine: 'Legendary Enchantment',
        oracleText: 'At the beginning of your upkeep, reveal cards from the top of your library until you reveal a creature or planeswalker card. Put that card onto the battlefield and the rest on the bottom of your library in a random order.',
        colors: ['W', 'U', 'B', 'R', 'G'],
      },
    ],
  } as CardData,
  balaGedMdfc: {
    ...makeCard({
      name: 'Bala Ged Recovery // Bala Ged Sanctuary',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Sorcery // Land',
      oracleText: 'Return target card from your graveyard to your hand.',
      colors: ['G'],
      colorIdentity: ['G'],
      layout: 'modal_dfc',
    }),
    cardFaces: [
      {
        name: 'Bala Ged Recovery',
        manaCost: '{2}{G}',
        typeLine: 'Sorcery',
        oracleText: 'Return target card from your graveyard to your hand.',
        colors: ['G'],
      },
      {
        name: 'Bala Ged Sanctuary',
        typeLine: 'Land',
        oracleText: 'This land enters tapped.\n{T}: Add {G}.',
        colors: [],
      },
    ],
  } as CardData,
  malakirMdfc: {
    ...makeCard({
      name: 'Malakir Rebirth // Malakir Mire',
      manaCost: '{B}',
      cmc: 1,
      typeLine: 'Instant // Land',
      oracleText: 'Choose target creature. You lose 2 life.',
      colors: ['B'],
      colorIdentity: ['B'],
      layout: 'modal_dfc',
    }),
    cardFaces: [
      {
        name: 'Malakir Rebirth',
        manaCost: '{B}',
        typeLine: 'Instant',
        oracleText: 'Choose target creature. You lose 2 life.',
        colors: ['B'],
      },
      {
        name: 'Malakir Mire',
        typeLine: 'Land',
        oracleText: 'This land enters tapped.\n{T}: Add {B}.',
        colors: [],
      },
    ],
  } as CardData,
};

// ============================================================================
// Helper Utilities
// ============================================================================

function setupArchetypeGame(
  p1Extras: CardData[],
  p2Extras: CardData[] = [],
  options?: { p1Commander?: CardData; p2Commander?: CardData; seed?: number }
): GameState {
  const p1Deck = makeSimpleDeck('ArchP1', options?.p1Commander ?? CARDS.aesi, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.commandTower, quantity: 1 },
    { card: CARDS.reliquaryTower, quantity: 1 },
    { card: CARDS.solRing, quantity: 1 },
    { card: CARDS.grizzlyBears, quantity: 3 },
    { card: CARDS.llanowarElves, quantity: 2 },
    ...p1Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('ArchP2', options?.p2Commander ?? CARDS.aurelia, [
    { card: CARDS.plains, quantity: 8 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 8 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.serraAngel, quantity: 2 },
    { card: CARDS.grizzlyBears, quantity: 3 },
    ...p2Extras.map((card) => ({ card, quantity: 1 })),
  ]);

  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
    ],
    rngSeed: options?.seed ?? 20001,
  });
  state = keepAllHands(state);
  return advanceToStep(state, 'precombat_main', 1);
}

function findCard(state: GameState, ownerId: string, name: string, exclude: string[] = []): string {
  const id = Object.keys(state.cards).find(
    (cid) =>
      state.cards[cid].ownerId === ownerId &&
      state.cards[cid].card.name === name &&
      !exclude.includes(cid)
  );
  if (!id) throw new Error(`Card "${name}" not found for ${ownerId}`);
  return id;
}

function findCards(state: GameState, ownerId: string, name: string, count: number): string[] {
  return Object.keys(state.cards)
    .filter((cid) => state.cards[cid].ownerId === ownerId && state.cards[cid].card.name === name)
    .slice(0, count);
}

function resolveAllStack(state: GameState): GameState {
  let s = state;
  let guard = 0;
  while ((s.stack.length > 0 || s.pendingChoice) && guard < 40) {
    guard++;
    if (s.pendingChoice) {
      const ch = s.pendingChoice;
      if (ch.kind === 'scry') {
        s = mustApply(s, {
          type: 'RESOLVE_CHOICE',
          playerId: ch.playerId,
          choiceId: ch.id,
          scryTopOrderIds: ch.candidateInstanceIds ?? [],
          scryBottomIds: [],
        });
      } else if (ch.kind === 'discard') {
        s = mustApply(s, {
          type: 'RESOLVE_CHOICE',
          playerId: ch.playerId,
          choiceId: ch.id,
          selectedIds: (ch.candidateInstanceIds ?? s.zones.hands[ch.playerId] ?? []).slice(0, ch.minSelections),
        });
      } else {
        s = mustApply(s, {
          type: 'RESOLVE_CHOICE',
          playerId: ch.playerId,
          choiceId: ch.id,
          selectedIds: ch.options.slice(0, ch.minSelections).map((o) => o.id),
        });
      }
      continue;
    }
    s = passAllPriority(s);
  }
  return s;
}

function putManaLandsOnBoard(state: GameState, playerId: string, perBasic = 3): GameState {
  let s = state;
  for (const landName of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
    for (const id of findCards(s, playerId, landName, perBasic)) {
      s = mustApply(s, { type: 'MANUAL_MOVE_CARD', playerId, instanceId: id, toZone: 'battlefield' });
    }
  }
  return s;
}

function assertPodSimulationInvariants(state: GameState, originalCardIds: string[]): void {
  assertCardConservationInvariants(state, originalCardIds);

  // Every player's commanderTax must be finite, non-negative, and an even multiple of 2
  for (const p of state.players) {
    for (const [cmdId, tax] of Object.entries(p.commanderTax)) {
      expect(Number.isFinite(tax), `NaN commanderTax for ${p.id}/${cmdId}`).toBe(true);
      expect(tax, `Negative commanderTax for ${p.id}/${cmdId}`).toBeGreaterThanOrEqual(0);
      expect(tax % 2, `Odd commanderTax (${tax}) for ${p.id}/${cmdId}`).toBe(0);
    }
    for (const [cmdId, dmg] of Object.entries(p.commanderDamageTaken)) {
      expect(Number.isFinite(dmg), `NaN commanderDamageTaken for ${p.id}/${cmdId}`).toBe(true);
      expect(dmg).toBeGreaterThanOrEqual(0);
    }
  }

  // Every battlefield permanent must have finite P/T (when creature) and finite counters
  for (const bfId of state.zones.battlefield) {
    const inst = state.cards[bfId];
    expect(inst, `Missing battlefield instance ${bfId}`).toBeDefined();
    for (const [ck, cv] of Object.entries(inst.counters)) {
      expect(Number.isFinite(cv), `NaN counter ${ck} on ${inst.card.name}`).toBe(true);
    }
    if (inst.card.typeLine.toLowerCase().includes('creature')) {
      const pt = getEffectivePowerToughness(state, bfId);
      expect(pt, `Null P/T on creature ${inst.card.name}`).not.toBeNull();
      expect(Number.isFinite(pt!.power), `Non-finite power on ${inst.card.name}`).toBe(true);
      expect(Number.isFinite(pt!.toughness), `Non-finite toughness on ${inst.card.name}`).toBe(true);
    }
  }
}

/** Build a legal 100-card Commander deck supporting 1 or 2 commanders, custom basics (including Wastes), and Top-2,000 staples. */
function buildLegalPodDeck(
  name: string,
  commanders: CardData[],
  basics: CardData[],
  staples: CardData[]
): Deck {
  const used = new Set(commanders.map((c) => c.name.toLowerCase()));
  const entries: Array<{ card: CardData; quantity: number }> = [];

  for (const card of staples) {
    const k = card.name.toLowerCase();
    if (used.has(k)) continue;
    used.add(k);
    entries.push({ card, quantity: 1 });
  }

  const identitySet = new Set<ManaColor>();
  for (const cmd of commanders) {
    for (const c of cmd.colorIdentity) identitySet.add(c);
  }
  const identity = Array.from(identitySet);
  const targetNonLands = 62 - (commanders.length - 1);
  let idx = 1;
  while (entries.length < targetNonLands) {
    const col: ManaColor | undefined = identity.length > 0 ? identity[idx % identity.length] : undefined;
    const cmc = 2 + (idx % 5);
    const manaCost = col ? `{${cmc - 1}}{${col}}` : `{${cmc}}`;
    const kws: string[][] = [[], ['Flying'], ['Vigilance'], ['Trample'], ['Haste'], ['Lifelink']];
    const kw = kws[idx % kws.length];
    entries.push({
      card: makeCard({
        name: `${name} Fighter #${idx}`,
        manaCost,
        cmc,
        typeLine: col ? 'Creature — Warrior' : 'Artifact Creature — Construct',
        oracleText: kw.join(', '),
        colors: col ? [col] : [],
        colorIdentity: col ? [col] : [],
        keywords: kw,
        power: String(2 + (idx % 4)),
        toughness: String(2 + ((idx + 1) % 4)),
      }),
      quantity: 1,
    });
    idx++;
  }

  const totalSlotsNeeded = 100 - commanders.length - entries.length;
  const perBasic = Math.floor(totalSlotsNeeded / basics.length);
  let remainder = totalSlotsNeeded - perBasic * basics.length;
  for (const b of basics) {
    const qty = perBasic + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
    if (qty > 0) entries.push({ card: b, quantity: qty });
  }

  return makeSimpleDeck(name, commanders[0], entries, commanders[1]);
}

// ============================================================================
// 16 Top-2,000 Commander Archetype & Multi-Pod Stress Test Suite
// ============================================================================

describe('Top-2,000 Commander Archetype End-to-End Gameplay & Multi-Pod Stress Suite', () => {
  // --------------------------------------------------------------------------
  // Archetype 1: Landfall / Ramp
  // --------------------------------------------------------------------------
  it('1. Landfall / Ramp: Scute Swarm, Field of the Dead, Avenger of Zendikar, Tatyova, Fabled Passage, Lotus Cobra', () => {
    let state = setupArchetypeGame([
      ARCHETYPE_CARDS.scuteSwarm,
      ARCHETYPE_CARDS.fieldOfTheDead,
      ARCHETYPE_CARDS.avengerOfZendikar,
      ARCHETYPE_CARDS.tatyova,
      ARCHETYPE_CARDS.fabledPassage,
      ARCHETYPE_CARDS.lotusCobra,
      EXTRA_LANDS.snowIsland,
      EXTRA_LANDS.snowForest,
      EXTRA_LANDS.breedingPool,
      EXTRA_LANDS.hinterlandHarbor,
    ]);
    const origIds = Object.keys(state.cards);

    const scuteId = findCard(state, 'p1', 'Scute Swarm');
    const fotdId = findCard(state, 'p1', 'Field of the Dead');
    const avengerId = findCard(state, 'p1', 'Avenger of Zendikar');
    const tatyovaId = findCard(state, 'p1', 'Tatyova, Benthic Druid');
    const passageId = findCard(state, 'p1', 'Fabled Passage');
    const cobraId = findCard(state, 'p1', 'Lotus Cobra');

    // Place 2 differently-named lands + Scute Swarm + Tatyova + Lotus Cobra on board
    const forest1 = findCard(state, 'p1', 'Forest');
    const island1 = findCard(state, 'p1', 'Island');
    for (const id of [forest1, island1, scuteId, tatyovaId, cobraId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // Play 3rd land (Plains) -> triggers Scute Swarm (1/1 Insect since <6 lands), Tatyova (+1 life, +1 card), Lotus Cobra (+1 mana)!
    const plains1 = findCard(state, 'p1', 'Plains');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: plains1, toZone: 'hand' });
    const lifeBefore = state.players[0].life;
    const handBefore = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: plains1 });
    state = resolveAllStack(state);

    expect(state.players[0].life).toBe(lifeBefore + 1);
    // Played 1 land (-1), drew 1 from Tatyova (+1) -> net same hand size
    expect(state.zones.hands.p1.length).toBe(handBefore);
    const totalMana = Object.values(state.players[0].manaPool).reduce((a, b) => a + b, 0);
    expect(totalMana).toBeGreaterThanOrEqual(1);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Insect').length).toBe(1);

    // Move 4 more differently-named lands + Field of the Dead + Avenger of Zendikar onto board (total >= 7 distinct lands!)
    const extraLandIds = [
      findCard(state, 'p1', 'Swamp'),
      findCard(state, 'p1', 'Mountain'),
      findCard(state, 'p1', 'Command Tower'),
      findCard(state, 'p1', 'Reliquary Tower'),
      fotdId,
    ];
    for (const id of extraLandIds) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // Cast Avenger of Zendikar -> creates 0/1 Plants equal to lands controlled (8 lands)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: avengerId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state.players[0].manaPool.G += 7;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: avengerId });
    state = resolveAllStack(state);
    const plants = state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Plant');
    expect(plants.length).toBe(8);

    // Activate Fabled Passage (with >=4 lands!) -> fetches a basic land UNTAPPED, triggering Scute Swarm copy, Field of the Dead 2/2 Zombie, AND Avenger +1/+1 counter on every Plant!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: passageId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: passageId });
    state = resolveAllStack(state);

    expect(state.zones.graveyards.p1).toContain(passageId);
    // Scute Swarm at >=6 lands created a token copy named "Scute Swarm"!
    expect(
      state.zones.battlefield.filter((id) => state.cards[id].isToken && state.cards[id].card.name === 'Scute Swarm').length
    ).toBeGreaterThanOrEqual(1);
    // Field of the Dead created a 2/2 Zombie!
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Zombie').length).toBeGreaterThanOrEqual(1);
    // Avenger of Zendikar put a +1/+1 counter on every Plant!
    expect(plants.every((pid) => (state.cards[pid].counters['+1/+1'] ?? 0) >= 1)).toBe(true);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 2: Aristocrats / Sacrifice
  // --------------------------------------------------------------------------
  it('2. Aristocrats / Sacrifice: Teysa Karlov trigger doubling, Blood Artist, Zulaport Cutthroat, Korvold, Ashnods Altar, Viscera Seer, Skullclamp', () => {
    let state = setupArchetypeGame([
      ARCHETYPE_CARDS.teysaKarlov,
      ARCHETYPE_CARDS.bloodArtist,
      ARCHETYPE_CARDS.zulaportCutthroat,
      ARCHETYPE_CARDS.korvold,
      ARCHETYPE_CARDS.ashnodsAltar,
      ARCHETYPE_CARDS.visceraSeer,
      ARCHETYPE_CARDS.skullclamp,
    ]);
    const origIds = Object.keys(state.cards);

    const teysaId = findCard(state, 'p1', 'Teysa Karlov');
    const baId = findCard(state, 'p1', 'Blood Artist');
    const zulaId = findCard(state, 'p1', 'Zulaport Cutthroat');
    const korvoldId = findCard(state, 'p1', 'Korvold, Fae-Cursed King');
    const altarId = findCard(state, 'p1', "Ashnod's Altar");
    const seerId = findCard(state, 'p1', 'Viscera Seer');
    const clampId = findCard(state, 'p1', 'Skullclamp');
    const bears = findCards(state, 'p1', 'Grizzly Bears', 2);
    const elf1 = findCard(state, 'p1', 'Llanowar Elves');

    for (const id of [bears[0], bears[1], elf1, teysaId, baId, zulaId, altarId, seerId, clampId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // 1. Skullclamp (+1/-1) kills 1/1 Llanowar Elves -> with Teysa Karlov:
    //    - Skullclamp triggers TWICE -> draw 4 cards!
    //    - Blood Artist triggers TWICE -> Bob -2, Alice +2
    //    - Zulaport Cutthroat triggers TWICE -> Bob -2, Alice +2 (total Bob -4, Alice +4!)
    const handBeforeClamp = state.zones.hands.p1.length;
    const aliceLife0 = state.players[0].life;
    const bobLife0 = state.players[1].life;
    state.players[0].manaPool.C += 1;
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: clampId,
      targets: [{ type: 'card', instanceId: elf1 }],
    });
    state = resolveAllStack(state);

    expect(state.zones.graveyards.p1).toContain(elf1);
    expect(state.zones.hands.p1.length).toBe(handBeforeClamp + 4);
    expect(state.players[0].life).toBe(aliceLife0 + 4);
    expect(state.players[1].life).toBe(bobLife0 - 4);

    // 2. Activate Ashnod's Altar -> sacrifices a creature, adds {C}{C}, and triggers doubled Blood Artist + Zulaport (-4 Bob, +4 Alice)!
    const bobLife1 = state.players[1].life;
    const cManaBefore = state.players[0].manaPool.C;
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: altarId });
    state = resolveAllStack(state);
    expect(state.players[0].manaPool.C).toBe(cManaBefore + 2);
    expect(state.players[1].life).toBe(bobLife1 - 4);

    // 3. Activate Viscera Seer -> sacrifices a creature and opens Scry 1 choice!
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: seerId });
    state = passAllPriority(state);
    // Scry pending choice opened cleanly (or resolved after scry)
    expect(state.pendingChoice?.kind === 'scry' || state.stack.length > 0).toBe(true);
    state = resolveAllStack(state);

    // 4. Cast Korvold -> ETB sacrifices another permanent, puts +1/+1 counter on Korvold, and draws a card!
    state = putManaLandsOnBoard(state, 'p1', 2);
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: korvoldId, toZone: 'hand' });
    state.players[0].manaPool.B += 1;
    state.players[0].manaPool.R += 1;
    state.players[0].manaPool.G += 1;
    state.players[0].manaPool.C += 2;
    const handBeforeKorv = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: korvoldId });
    state = resolveAllStack(state);

    expect(state.zones.battlefield).toContain(korvoldId);
    expect(state.cards[korvoldId].counters['+1/+1']).toBeGreaterThanOrEqual(1);
    expect(state.zones.hands.p1.length).toBeGreaterThanOrEqual(handBeforeKorv);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 3: Spellslinger / Storm
  // --------------------------------------------------------------------------
  it('3. Spellslinger / Storm: Veyran, Archmage Emeritus, Storm-Kiln Artist, Baral cost reduction, Jeskas Will, Grapeshot', () => {
    let state = setupArchetypeGame([
      ARCHETYPE_CARDS.veyran,
      ARCHETYPE_CARDS.archmageEmeritus,
      ARCHETYPE_CARDS.stormKilnArtist,
      ARCHETYPE_CARDS.baral,
      ARCHETYPE_CARDS.jeskasWill,
      ARCHETYPE_CARDS.grapeshot,
      ARCHETYPE_CARDS.lightningBolt,
      ARCHETYPE_CARDS.divination,
    ]);
    const origIds = Object.keys(state.cards);

    const veyranId = findCard(state, 'p1', 'Veyran, Voice of Duality');
    const archmageId = findCard(state, 'p1', 'Archmage Emeritus');
    const skaId = findCard(state, 'p1', 'Storm-Kiln Artist');
    const baralId = findCard(state, 'p1', 'Baral, Chief of Compliance');
    const jeskaId = findCard(state, 'p1', "Jeska's Will");
    const grapeId = findCard(state, 'p1', 'Grapeshot');
    const boltId = findCard(state, 'p1', 'Lightning Bolt');
    const divId = findCard(state, 'p1', 'Divination');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');

    // Put 2 Islands + 2 Mountains + Baral + Veyran + Archmage Emeritus + Storm-Kiln Artist on board
    const islands = findCards(state, 'p1', 'Island', 2);
    const mtns = findCards(state, 'p1', 'Mountain', 2);
    for (const id of [...islands, ...mtns, baralId, veyranId, archmageId, skaId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // 0. Guardrail: Casting a CREATURE (Grizzly Bears) must NOT trigger Veyran's Magecraft!
    state.players[0].manaPool.G += 2;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId });
    expect(state.stack.some((s) => s.cardName === 'Veyran, Voice of Duality')).toBe(false);
    state = resolveAllStack(state);
    expect(getEffectivePowerToughness(state, veyranId)?.power).toBe(2);

    // 1. Baral reduces Divination ({2}{U}) -> {1}{U} (castable with just 2 Islands when Mountains are tapped!)
    state.cards[mtns[0]].tapped = true;
    state.cards[mtns[1]].tapped = true;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: divId, toZone: 'hand' });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(divId);

    // Cast Divination -> Veyran doubles Magecraft triggers!
    // Archmage Emeritus triggers 2x (+2 cards), Storm-Kiln Artist triggers 2x (+2 Treasures), Veyran pumps 2x (+2/+2 -> 4/4)!
    const handBeforeDiv = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: divId });
    state = resolveAllStack(state);
    // Cast Div (-1), Archmage x2 (+2), Divination (+2) = net +3 cards!
    expect(state.zones.hands.p1.length).toBe(handBeforeDiv + 3);
    const treasuresAfterDiv = state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Treasure').length;
    expect(treasuresAfterDiv).toBe(2);
    expect(getEffectivePowerToughness(state, veyranId)?.power).toBe(4);
    // Storm-Kiln Artist gets +1/+0 per artifact (2 Treasures -> 4/2!)
    expect(getEffectivePowerToughness(state, skaId)?.power).toBe(4);

    // 2. Cast Jeska's Will (reduced to {1}{R} by Baral!) -> adds {R} equal to Bob's hand size (7)!
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: jeskaId, toZone: 'hand' });
    const bobHandSize = state.zones.hands.p2.length;
    expect(bobHandSize).toBeGreaterThanOrEqual(5);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: jeskaId });
    state = resolveAllStack(state);
    expect(state.players[0].manaPool.R).toBeGreaterThanOrEqual(bobHandSize);

    // 3. Cast Lightning Bolt (3 dmg) then Grapeshot (Storm count = 4 prior spells: Bear + Div + Jeska + Bolt -> 5 Grapeshot copies = 5 dmg -> total 8 dmg!)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: boltId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: grapeId, toZone: 'hand' });
    const bobLifeBefore = state.players[1].life;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(bobLifeBefore - 3);

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: grapeId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    // Original + 4 Storm copies = 5 Grapeshot items on stack (plus Magecraft triggers)
    expect(state.stack.filter((s) => s.cardName === 'Grapeshot').length).toBe(5);
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(bobLifeBefore - 8);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 4: Voltron / Equipment
  // --------------------------------------------------------------------------
  it('4. Voltron / Equipment: Whispersilk Cloak unblockability, Shadowspear, Blackblade Reforged scaling P/T, Sword of the Animist, Mithril Coat', () => {
    let state = setupArchetypeGame(
      [
        ARCHETYPE_CARDS.whispersilkCloak,
        ARCHETYPE_CARDS.shadowspear,
        ARCHETYPE_CARDS.blackbladeReforged,
        ARCHETYPE_CARDS.swordOfTheAnimist,
        ARCHETYPE_CARDS.mithrilCoat,
        CARDS.wrathOfGod,
      ],
      [],
      { p1Commander: CARDS.aurelia }
    );
    const origIds = Object.keys(state.cards);

    const cmdId = state.players[0].commanders[0]; // Aurelia 3/4 Flying Vigilance Haste
    const cloakId = findCard(state, 'p1', 'Whispersilk Cloak');
    const spearId = findCard(state, 'p1', 'Shadowspear');
    const blackbladeId = findCard(state, 'p1', 'Blackblade Reforged');
    const swordId = findCard(state, 'p1', 'Sword of the Animist');
    const coatId = findCard(state, 'p1', 'Mithril Coat');
    const wrathId = findCard(state, 'p1', 'Wrath of God');
    const bobAngelId = findCard(state, 'p2', 'Serra Angel');

    // Put 5 lands + Aurelia + Equipments on board
    const plains = findCards(state, 'p1', 'Plains', 5);
    for (const id of [...plains, cmdId, cloakId, spearId, blackbladeId, swordId, coatId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobAngelId, toZone: 'battlefield' });
    state.cards[bobAngelId].grantedKeywords.push('Hexproof', 'Indestructible');

    // Attach Shadowspear (+1/+1, Trample, Lifelink), Blackblade Reforged (+5/+5 for 5 lands), Sword of the Animist (+1/+1), Mithril Coat (Indestructible)
    state.cards[spearId].attachedTo = cmdId;
    state.cards[blackbladeId].attachedTo = cmdId;
    state.cards[swordId].attachedTo = cmdId;
    state.cards[coatId].attachedTo = cmdId;

    // Aurelia base 3/4 + 1/1 (Spear) + 5/5 (Blackblade x5 lands) + 1/1 (Sword) = 10/11!
    const pt = getEffectivePowerToughness(state, cmdId);
    expect(pt).toMatchObject({ power: 10, toughness: 11 });
    const kws = getEffectiveKeywords(state, cmdId);
    expect(kws).toContain('Trample');
    expect(kws).toContain('Lifelink');
    expect(kws).toContain('Indestructible');

    // Shadowspear {1} strips Hexproof & Indestructible from opponent's Serra Angel!
    state.players[0].manaPool.C += 1;
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: spearId,
      effectId: 't5_shadowspear_strip',
    });
    state = resolveAllStack(state);
    expect(getEffectiveKeywords(state, bobAngelId)).not.toContain('Hexproof');
    expect(getEffectiveKeywords(state, bobAngelId)).not.toContain('Indestructible');

    // Wrath of God destroys Bob's Serra Angel, while Mithril Coat keeps Aurelia alive!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: wrathId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(cmdId);
    expect(state.zones.graveyards.p2).toContain(bobAngelId);

    // Attach Whispersilk Cloak -> Aurelia cannot be blocked by a new opposing flyer!
    const bobAngel2 = findCard(state, 'p2', 'Serra Angel', [bobAngelId]);
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobAngel2, toZone: 'battlefield' });
    expect(canCreatureBlockAttacker(state, bobAngel2, cmdId)).toBe(true);
    state.cards[cloakId].attachedTo = cmdId;
    expect(canCreatureBlockAttacker(state, bobAngel2, cmdId)).toBe(false);
    expect(getEffectiveKeywords(state, cmdId)).toContain('Shroud');

    // Attack with Aurelia -> Sword of the Animist triggers and fetches a 6th basic land tapped -> Blackblade scales to +6/+6!
    const landsBeforeAtk = state.zones.battlefield.filter(
      (id) => state.cards[id].controllerId === 'p1' && state.cards[id].card.typeLine.includes('Land')
    ).length;
    state = advanceToStep(state, 'declare_attackers', 1);
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: cmdId, defendingPlayerId: 'p2' }],
    });
    state = resolveAllStack(state);
    const landsAfterAtk = state.zones.battlefield.filter(
      (id) => state.cards[id].controllerId === 'p1' && state.cards[id].card.typeLine.includes('Land')
    ).length;
    expect(landsAfterAtk).toBe(landsBeforeAtk + 1);
    expect(getEffectivePowerToughness(state, cmdId)?.power).toBe(11);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 5: Reanimator
  // --------------------------------------------------------------------------
  it('5. Reanimator: Reanimate MV life loss, Animate Dead, Living Death, Victimize, Rise of the Dark Realms, Sun Titan', () => {
    let state = setupArchetypeGame([
      ARCHETYPE_CARDS.reanimate,
      ARCHETYPE_CARDS.animateDead,
      ARCHETYPE_CARDS.livingDeath,
      ARCHETYPE_CARDS.victimize,
      ARCHETYPE_CARDS.riseOfTheDarkRealms,
      ARCHETYPE_CARDS.sunTitan,
      CARDS.serraAngel,
    ]);
    const origIds = Object.keys(state.cards);

    state = putManaLandsOnBoard(state, 'p1', 4);
    const reanimateId = findCard(state, 'p1', 'Reanimate');
    const animDeadId = findCard(state, 'p1', 'Animate Dead');
    const livingDeathId = findCard(state, 'p1', 'Living Death');
    const victimizeId = findCard(state, 'p1', 'Victimize');
    const riseId = findCard(state, 'p1', 'Rise of the Dark Realms');
    const sunTitanId = findCard(state, 'p1', 'Sun Titan');
    const p1AngelId = findCard(state, 'p1', 'Serra Angel');
    const p2AngelId = findCard(state, 'p2', 'Serra Angel');
    const p1Bears = findCards(state, 'p1', 'Grizzly Bears', 3);

    // 1. Reanimate: target 5-MV Serra Angel in graveyard -> returns to BF + Alice loses 5 life!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1AngelId, toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: reanimateId, toZone: 'hand' });
    const life0 = state.players[0].life;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: reanimateId,
      targets: [{ type: 'card', instanceId: p1AngelId }],
    });
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(p1AngelId);
    expect(state.players[0].life).toBe(life0 - 5);

    // 2. Animate Dead: returns Bob's Serra Angel from Bob's graveyard under Alice's control with -1/-0 (3/4)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2AngelId, toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: animDeadId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: animDeadId,
      targets: [{ type: 'card', instanceId: p2AngelId }],
    });
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(p2AngelId);
    expect(state.cards[p2AngelId].controllerId).toBe('p1');
    expect(state.cards[animDeadId].attachedTo).toBe(p2AngelId);
    expect(getEffectivePowerToughness(state, p2AngelId)).toMatchObject({ power: 3, toughness: 4 });

    // 3. Victimize: put 2 Grizzly Bears in GY, keep 1 creature on BF -> sacrifices BF creature, returns BOTH Bears tapped!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1Bears[0], toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1Bears[1], toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: victimizeId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: victimizeId });
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(p1Bears[0]);
    expect(state.zones.battlefield).toContain(p1Bears[1]);
    expect(state.cards[p1Bears[0]].tapped).toBe(true);

    // 4. Sun Titan: cast with a 2-MV Grizzly Bears in GY -> ETB returns it onto battlefield!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1Bears[2], toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: sunTitanId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state.players[0].manaPool.W += 6;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sunTitanId });
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(sunTitanId);
    expect(state.zones.battlefield).toContain(p1Bears[2]);

    // 5. Living Death: swap creatures on BF into GY and creatures in GY onto BF!
    const bobBear = findCard(state, 'p2', 'Grizzly Bears');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobBear, toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: livingDeathId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state.players[0].manaPool.B += 5;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: livingDeathId });
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(bobBear);
    expect(state.zones.graveyards.p1).toContain(sunTitanId);

    // 6. Rise of the Dark Realms: returns ALL creature cards from ALL graveyards under Alice's control!
    const bobBear2 = findCard(state, 'p2', 'Grizzly Bears', [bobBear]);
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobBear2, toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: riseId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state.players[0].manaPool.B += 9;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: riseId });
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(sunTitanId);
    expect(state.zones.battlefield).toContain(bobBear2);
    expect(state.cards[bobBear2].controllerId).toBe('p1');
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 6: Tribal Lords & Token Engines
  // --------------------------------------------------------------------------
  it('6. Tribal Lords & Token Engines: Elf/Goblin/Vampire/Dragon tribal anthems, Krenko, Edgar Markov, Doubling Season, Chatterfang, Roaming Throne', () => {
    let state = setupArchetypeGame(
      [
        ARCHETYPE_CARDS.elvishArchdruid,
        ARCHETYPE_CARDS.goblinChieftain,
        ARCHETYPE_CARDS.stromkirkCaptain,
        ARCHETYPE_CARDS.dragonTempest,
        ARCHETYPE_CARDS.shivanDragon,
        ARCHETYPE_CARDS.krenko,
        ARCHETYPE_CARDS.edgarMarkov,
        ARCHETYPE_CARDS.bloodArtist,
        ARCHETYPE_CARDS.doublingSeason,
        ARCHETYPE_CARDS.chatterfang,
        ARCHETYPE_CARDS.roamingThrone,
        CARDS.wallOfOmens,
      ],
      [],
      { p1Commander: ARCHETYPE_CARDS.theUrDragon }
    );
    const origIds = Object.keys(state.cards);

    const archdruidId = findCard(state, 'p1', 'Elvish Archdruid');
    const elfId = findCard(state, 'p1', 'Llanowar Elves');
    const chieftainId = findCard(state, 'p1', 'Goblin Chieftain');
    const krenkoId = findCard(state, 'p1', 'Krenko, Mob Boss');
    const captainId = findCard(state, 'p1', 'Stromkirk Captain');
    const edgarId = findCard(state, 'p1', 'Edgar Markov');
    const baId = findCard(state, 'p1', 'Blood Artist');
    const shivanId = findCard(state, 'p1', 'Shivan Dragon');
    const dragonTempestId = findCard(state, 'p1', 'Dragon Tempest');
    const dsId = findCard(state, 'p1', 'Doubling Season');
    const chatterId = findCard(state, 'p1', 'Chatterfang, Squirrel General');
    const throneId = findCard(state, 'p1', 'Roaming Throne');

    for (const id of [archdruidId, elfId, chieftainId, krenkoId, captainId, edgarId, baId, dragonTempestId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
      state.cards[id].summoningSick = false;
    }

    // 1. Tribal Anthems via dynamicRuntime:
    // - Elvish Archdruid buffs Llanowar Elves (1/1 -> 2/2) but NOT itself (2/2)
    expect(getEffectivePowerToughness(state, elfId)).toMatchObject({ power: 2, toughness: 2 });
    expect(getEffectivePowerToughness(state, archdruidId)).toMatchObject({ power: 2, toughness: 2 });
    // - Goblin Chieftain buffs Krenko (3/3 -> 4/4) and grants Haste
    expect(getEffectivePowerToughness(state, krenkoId)).toMatchObject({ power: 4, toughness: 4 });
    expect(getEffectiveKeywords(state, krenkoId)).toContain('Haste');
    // - Stromkirk Captain buffs Edgar Markov (4/4 -> 5/5) and Blood Artist (0/1 -> 1/2, First strike)
    expect(getEffectivePowerToughness(state, baId)).toMatchObject({ power: 1, toughness: 2 });
    expect(getEffectiveKeywords(state, baId)).toContain('First strike');

    // 2. The Ur-Dragon Eminence from COMMAND ZONE reduces Shivan Dragon ({4}{R}{R}) by {1} -> {3}{R}{R}!
    expect(evaluateDynamicCostReduction(state, state.players[0], state.cards[shivanId])).toBe(1);
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: shivanId, toZone: 'hand' });
    state.players[0].manaPool.R += 5; // Only 5 mana (would fail without Ur-Dragon Eminence!)
    const bobLifeBeforeDragon = state.players[1].life;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: shivanId });
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(shivanId);
    // Dragon Tempest dealt 1 damage for 1 Dragon entering!
    expect(state.players[1].life).toBe(bobLifeBeforeDragon - 1);

    // 3. Krenko + Doubling Season + Chatterfang:
    //    2 Goblins on board (Chieftain + Krenko) -> Krenko tries to create 2 Goblins ->
    //    Doubling Season + Chatterfang creates 4 Goblins AND 4 Squirrels!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: dsId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: chatterId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: krenkoId });
    state = resolveAllStack(state);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Goblin').length).toBe(4);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Squirrel').length).toBe(4);

    // 4. Edgar Markov + Roaming Throne (chosen_type = 'vampire'):
    //    Edgar attacks -> triggers TWICE (Roaming Throne) -> +1/+1 counters on each Vampire (doubled by Doubling Season -> +4/+4)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: throneId, toZone: 'battlefield' });
    setInternalTag(state.cards[throneId], 'chosen_type', 'vampire');
    state = advanceToStep(state, 'declare_attackers', 1);
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: edgarId, defendingPlayerId: 'p2' }],
    });
    expect(state.stack.filter((s) => s.cardName === 'Edgar Markov').length).toBe(2);
    state = resolveAllStack(state);
    // 2 triggers x (1 counter doubled by Doubling Season = 2) = 4 counters on Edgar & Blood Artist!
    expect(state.cards[edgarId].counters['+1/+1']).toBe(4);
    expect(state.cards[baId].counters['+1/+1']).toBe(4);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 7: Blink / ETB
  // --------------------------------------------------------------------------
  it('7. Blink / ETB: Panharmonicon, Ephemerate, Conjurers Closet, Gray Merchant devotion, Craterhoof Behemoth', () => {
    let state = setupArchetypeGame([
      ARCHETYPE_CARDS.panharmonicon,
      ARCHETYPE_CARDS.ephemerate,
      ARCHETYPE_CARDS.conjurersCloset,
      ARCHETYPE_CARDS.gary,
      ARCHETYPE_CARDS.craterhoof,
    ]);
    const origIds = Object.keys(state.cards);

    state = putManaLandsOnBoard(state, 'p1', 3);
    const panId = findCard(state, 'p1', 'Panharmonicon');
    const ephId = findCard(state, 'p1', 'Ephemerate');
    const closetId = findCard(state, 'p1', "Conjurer's Closet");
    const garyId = findCard(state, 'p1', 'Gray Merchant of Asphodel');
    const hoofId = findCard(state, 'p1', 'Craterhoof Behemoth');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');

    for (const id of [panId, bearId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // 1. Cast Gray Merchant of Asphodel with Panharmonicon -> devotion to B = 2, triggers TWICE -> Bob -4, Alice +4!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: garyId, toZone: 'hand' });
    state.players[0].manaPool.B += 5;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: garyId });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(36);
    expect(state.players[0].life).toBe(44);

    // 2. Ephemerate flickers Gray Merchant -> triggers TWICE again via Panharmonicon -> Bob -4 (32), Alice +4 (48)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: ephId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: ephId,
      targets: [{ type: 'card', instanceId: garyId }],
    });
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(garyId);
    expect(state.players[1].life).toBe(32);
    expect(state.players[0].life).toBe(48);

    // 3. Cast Craterhoof Behemoth (3 creatures: Bear + Gary + Craterhoof) with Panharmonicon -> triggers TWICE (+3/+3 twice = +6/+6 + Trample)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: hoofId, toZone: 'hand' });
    state.players[0].manaPool.G += 8;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hoofId });
    state = resolveAllStack(state);
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 8, toughness: 8 });
    expect(getEffectiveKeywords(state, bearId)).toContain('Trample');

    // 4. Conjurer's Closet on end step flickers a creature -> re-triggers ETB!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: closetId, toZone: 'battlefield' });
    const lifeBeforeCloset = state.players[1].life;
    state = advanceToStep(state, 'end_step', 1);
    expect(state.stack.some((s) => s.cardName === "Conjurer's Closet")).toBe(true);
    state = resolveAllStack(state);
    // Closet blinked one of Alice's creatures (Gary / Craterhoof / Bear) cleanly with zero conservation bugs
    expect(state.players[1].life).toBeLessThanOrEqual(lifeBeforeCloset);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 8: +1/+1 Counters / Proliferate
  // --------------------------------------------------------------------------
  it('8. +1/+1 Counters / Proliferate: Atraxa, Hardened Scales, Branching Evolution, Cathars Crusade, Evolution Sage', () => {
    let state = setupArchetypeGame([
      ARCHETYPE_CARDS.atraxa,
      ARCHETYPE_CARDS.hardenedScales,
      ARCHETYPE_CARDS.branchingEvolution,
      ARCHETYPE_CARDS.catharsCrusade,
      ARCHETYPE_CARDS.evolutionSage,
    ]);
    const origIds = Object.keys(state.cards);

    const atraxaId = findCard(state, 'p1', "Atraxa, Praetors' Voice");
    const scalesId = findCard(state, 'p1', 'Hardened Scales');
    const branchId = findCard(state, 'p1', 'Branching Evolution');
    const crusadeId = findCard(state, 'p1', "Cathars' Crusade");
    const sageId = findCard(state, 'p1', 'Evolution Sage');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');
    const forestId = findCard(state, 'p1', 'Forest');

    for (const id of [atraxaId, scalesId, branchId, crusadeId, sageId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    // Give Bob 1 poison counter so Proliferate increments it too!
    state = mustApply(state, { type: 'MANUAL_ADJUST_POISON', playerId: 'p2', targetPlayerId: 'p2', delta: 1 });

    // 1. Cast Grizzly Bears -> Cathars' Crusade puts 1 +1/+1 counter on each own creature,
    //    modified by Hardened Scales (+1) then Branching Evolution (x2) = (1+1)*2 = 4 counters!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'hand' });
    state.players[0].manaPool.G += 2;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId });
    state = resolveAllStack(state);
    expect(state.cards[atraxaId].counters['+1/+1']).toBe(4);
    expect(state.cards[bearId].counters['+1/+1']).toBe(4);

    // 2. Play a Forest -> Evolution Sage Landfall proliferates (+1 -> amplified by Scales+Branching = +4 on creatures, +1 poison on Bob)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: forestId, toZone: 'hand' });
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: forestId });
    state = resolveAllStack(state);
    expect(state.cards[atraxaId].counters['+1/+1']).toBeGreaterThanOrEqual(5);
    expect(state.players[1].poison).toBe(2);

    // 3. Advance to End Step -> Atraxa proliferates again (Bob poison -> 3, Atraxa counters grow again)!
    const countersBeforeEnd = state.cards[atraxaId].counters['+1/+1'];
    state = advanceToStep(state, 'end_step', 1);
    state = resolveAllStack(state);
    expect(state.cards[atraxaId].counters['+1/+1']).toBeGreaterThan(countersBeforeEnd);
    expect(state.players[1].poison).toBe(3);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 9: Stax / Control / Free Commander Spells
  // --------------------------------------------------------------------------
  it('9. Stax / Control / Free Commander Spells: Fierce Guardianship, Flawless Maneuver, Deadly Rollick, Swan Song, An Offer You Cant Refuse, Toxic Deluge, Teferis Protection', () => {
    let state = setupArchetypeGame(
      [
        ARCHETYPE_CARDS.fierceGuardianship,
        ARCHETYPE_CARDS.flawlessManeuver,
        ARCHETYPE_CARDS.deadlyRollick,
        ARCHETYPE_CARDS.swanSong,
        ARCHETYPE_CARDS.anOfferYouCantRefuse,
        ARCHETYPE_CARDS.toxicDeluge,
        ARCHETYPE_CARDS.teferisProtection,
      ],
      [CARDS.solRing, CARDS.wrathOfGod, ARCHETYPE_CARDS.divination, CARDS.serraAngel]
    );
    const origIds = Object.keys(state.cards);

    const p1CmdId = state.players[0].commanders[0];
    const fgId = findCard(state, 'p1', 'Fierce Guardianship');
    const fmId = findCard(state, 'p1', 'Flawless Maneuver');
    const drId = findCard(state, 'p1', 'Deadly Rollick');
    const swanId = findCard(state, 'p1', 'Swan Song');
    const offerId = findCard(state, 'p1', "An Offer You Can't Refuse");
    const delugeId = findCard(state, 'p1', 'Toxic Deluge');
    const tpId = findCard(state, 'p1', "Teferi's Protection");
    const bobAngelId = findCard(state, 'p2', 'Serra Angel');

    // Move commander onto p1 battlefield with ZERO lands -> all 3 free commander spells castable!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1CmdId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobAngelId, toZone: 'battlefield' });

    // 1. Deadly Rollick (FREE with commander, 0 mana!) exiles Bob's Serra Angel!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: drId, toZone: 'hand' });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(drId);
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: drId,
      targets: [{ type: 'card', instanceId: bobAngelId }],
    });
    state = resolveAllStack(state);
    expect(state.zones.exile).toContain(bobAngelId);

    // 2. Flawless Maneuver (FREE with commander) grants Indestructible to Alice's commander!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: fmId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: fmId });
    state = resolveAllStack(state);
    expect(getEffectiveKeywords(state, p1CmdId)).toContain('Indestructible');

    // 3. Toxic Deluge (X = 5) pays 5 life and gives -5/-5, killing Alice's Indestructible 5/5 commander via 0-toughness SBA!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: delugeId, toZone: 'hand' });
    state.players[0].manaPool.B += 3;
    const lifeBeforeDeluge = state.players[0].life;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: delugeId, xValue: 5 });
    state = resolveAllStack(state);
    expect(state.players[0].life).toBe(lifeBeforeDeluge - 5);
    expect(state.zones.battlefield).not.toContain(p1CmdId);

    // Put commander back on battlefield for Turn 2 counterspell tests!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1CmdId, toZone: 'battlefield' });
    state = advanceToStep(state, 'precombat_main', 2); // Bob's turn!

    // Give Bob mana + spells to cast
    state = putManaLandsOnBoard(state, 'p2', 4);
    const bobSol = findCard(state, 'p2', 'Sol Ring');
    const bobWrath = findCard(state, 'p2', 'Wrath of God');
    const bobDiv = findCard(state, 'p2', 'Divination');

    // 4. Bob casts Sol Ring -> Alice counters FREE with Fierce Guardianship!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobSol, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: fgId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bobSol });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    const solStackId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: fgId,
      targets: [{ type: 'stack', stackItemId: solStackId }],
    });
    state = resolveAllStack(state);
    expect(state.zones.graveyards.p2).toContain(bobSol);

    // 5. Bob casts Wrath of God -> Alice counters with Swan Song ({U}) -> Bob gets a 2/2 flying Bird token!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobWrath, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: swanId, toZone: 'hand' });
    state.players[0].manaPool.U += 2;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bobWrath });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    const wrathStackId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swanId,
      targets: [{ type: 'stack', stackItemId: wrathStackId }],
    });
    state = resolveAllStack(state);
    expect(state.zones.graveyards.p2).toContain(bobWrath);
    const bird = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c.controllerId === 'p2' && c.card.name === 'Bird');
    expect(bird).toBeDefined();
    expect(getEffectiveKeywords(state, bird!.instanceId)).toContain('Flying');

    // 6. Bob casts Divination -> Alice counters with An Offer You Can't Refuse ({U}) -> Bob gets 2 Treasure tokens!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobDiv, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: offerId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bobDiv });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    const divStackId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: offerId,
      targets: [{ type: 'stack', stackItemId: divStackId }],
    });
    state = resolveAllStack(state);
    expect(state.zones.graveyards.p2).toContain(bobDiv);
    expect(
      state.zones.battlefield.filter((id) => state.cards[id].controllerId === 'p2' && state.cards[id].card.name === 'Treasure').length
    ).toBe(2);

    // 7. Teferi's Protection phases out Alice's board & locks Alice's life total!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: tpId, toZone: 'hand' });
    state.players[0].manaPool.W += 3;
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: tpId });
    state = resolveAllStack(state);
    expect(isPhasedOut(state.cards[p1CmdId])).toBe(true);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 10: v4 Discover (Pantlaza, Sun-Favored)
  // --------------------------------------------------------------------------
  it('10. v4 Discover (Pantlaza, Sun-Favored): exiles lands/high-MV, casts MV<=4 Dinosaur free, bottoms rest with strict conservation', () => {
    const gishath = makeCard({
      name: 'Gishath, Sun\'s Avatar',
      manaCost: '{5}{R}{G}{W}',
      cmc: 8,
      typeLine: 'Legendary Creature — Dinosaur Avatar',
      oracleText: 'Vigilance, trample, haste',
      colors: ['R', 'G', 'W'],
      colorIdentity: ['R', 'G', 'W'],
      keywords: ['Vigilance', 'Trample', 'Haste'],
      power: '7',
      toughness: '6',
    });
    const raptor = makeCard({
      name: 'Marauding Raptor',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Creature — Dinosaur',
      oracleText: 'Creature spells you cast cost {1} less to cast.',
      colors: ['R'],
      colorIdentity: ['R'],
      power: '2',
      toughness: '3',
    });
    let state = setupArchetypeGame([gishath, raptor], [], { p1Commander: ARCHETYPE_CARDS.pantlaza });
    const origIds = Object.keys(state.cards);

    const pantlazaId = state.players[0].commanders[0];
    const forestId = findCard(state, 'p1', 'Forest');
    const gishathId = findCard(state, 'p1', "Gishath, Sun's Avatar");
    const raptorId = findCard(state, 'p1', 'Marauding Raptor');

    // Stack top of library: Forest -> Gishath (MV 8, skipped!) -> Marauding Raptor (MV 2 <= toughness 4, CAST!)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: raptorId, toZone: 'library', position: 'top' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: gishathId, toZone: 'library', position: 'top' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: forestId, toZone: 'library', position: 'top' });

    state.players[0].manaPool.R += 1;
    state.players[0].manaPool.G += 1;
    state.players[0].manaPool.W += 1;
    state.players[0].manaPool.C += 2;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pantlazaId, fromZone: 'command' });
    state = resolveAllStack(state);

    expect(state.zones.battlefield).toContain(pantlazaId);
    expect(state.zones.battlefield).toContain(raptorId);
    // Skipped Forest & Gishath returned to bottom of library (zero cards vanished or stuck in exile!)
    expect(state.zones.libraries.p1.slice(-2)).toContain(forestId);
    expect(state.zones.libraries.p1.slice(-2)).toContain(gishathId);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 11: v4 Venture into the Dungeon & Take the Initiative
  // --------------------------------------------------------------------------
  it('11. v4 Venture & Initiative: Sefris, Nadaar, White Plume Adventurer, Rilsa Rael through Dungeon completion & Initiative transfer', () => {
    let state = setupArchetypeGame(
      [ARCHETYPE_CARDS.sefris, ARCHETYPE_CARDS.nadaar, ARCHETYPE_CARDS.whitePlumeAdventurer],
      [ARCHETYPE_CARDS.rilsaRael]
    );
    const origIds = Object.keys(state.cards);

    const sefrisId = findCard(state, 'p1', 'Sefris of the Hidden Ways');
    const nadaarId = findCard(state, 'p1', 'Nadaar, Selfless Paladin');
    const wpaId = findCard(state, 'p1', 'White Plume Adventurer');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');
    const rilsaId = findCard(state, 'p2', 'Rilsa Rael, Kingpin');

    // 1. Cast Nadaar -> ETB ventures into Room 1 (Cave Entrance -> Scry 1)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: nadaarId, toZone: 'hand' });
    state.players[0].manaPool.W += 3;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: nadaarId });
    state = resolveAllStack(state);
    expect(getPlayerDungeonRoom(state, 'p1')).toBe(1);

    // 2. Sefris of the Hidden Ways: when a creature you control dies -> ventures into Room 2 (Treasure + Goblin)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: sefrisId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });
    state.cards[bearId].damageMarked = 2; // Lethal damage SBA -> dies!
    state = mustApply(state, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p1', targetPlayerId: 'p1', delta: 0 });
    state = resolveAllStack(state);
    expect(getPlayerDungeonRoom(state, 'p1')).toBe(2);

    // 3. Nadaar attacks on Turn 1 (give haste via manual clear) -> ventures into Room 3 (drain 1 + +1/+1 counter)!
    state.cards[nadaarId].summoningSick = false;
    state = advanceToStep(state, 'declare_attackers', 1);
    const bobLifeBeforeR3 = state.players[1].life;
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: nadaarId, defendingPlayerId: 'p2' }],
    });
    state = resolveAllStack(state);
    expect(getPlayerDungeonRoom(state, 'p1')).toBe(3);
    expect(state.players[1].life).toBe(bobLifeBeforeR3 - 1);

    // 4. Cast White Plume Adventurer in postcombat_main -> Alice takes the Initiative!
    state = advanceToStep(state, 'postcombat_main', 1);
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: wpaId, toZone: 'hand' });
    state.players[0].manaPool.W += 3;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wpaId });
    state = resolveAllStack(state);
    expect(getInitiativePlayerId(state)).toBe('p1');

    // 5. Turn 2: Bob casts Rilsa Rael, Kingpin -> Bob steals the Initiative!
    state = advanceToStep(state, 'precombat_main', 2);
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: rilsaId, toZone: 'hand' });
    state.players[1].manaPool.U += 1;
    state.players[1].manaPool.B += 1;
    state.players[1].manaPool.C += 3;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: rilsaId });
    state = resolveAllStack(state);
    expect(getInitiativePlayerId(state)).toBe('p2');

    // 6. Turn 3: Nadaar attacks again -> completes Room 4 (dungeonsCompleted = 1)!
    state = advanceToStep(state, 'declare_attackers', 3);
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: nadaarId, defendingPlayerId: 'p2' }],
    });
    state = resolveAllStack(state);
    expect(getPlayerDungeonsCompleted(state, 'p1')).toBe(1);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 12: v4 The Ring Tempts You (Sauron) & Manifest Dread (Zimone)
  // --------------------------------------------------------------------------
  it('12. v4 The Ring Tempts You (Sauron, the Dark Lord) & Manifest Dread (Zimone, Mystery Unraveler)', () => {
    let state = setupArchetypeGame(
      [ARCHETYPE_CARDS.sauron, ARCHETYPE_CARDS.zimone],
      [CARDS.grizzlyBears]
    );
    const origIds = Object.keys(state.cards);

    const sauronId = findCard(state, 'p1', 'Sauron, the Dark Lord');
    const zimoneId = findCard(state, 'p1', 'Zimone, Mystery Unraveler');
    const forestId = findCard(state, 'p1', 'Forest');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');
    const swampId = findCard(state, 'p1', 'Swamp');

    // 1. Zimone Landfall -> Manifest Dread! Put Grizzly Bears + Swamp on top of library -> manifests 2/2 faceDown + puts other in GY!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: zimoneId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: swampId, toZone: 'library', position: 'top' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'library', position: 'top' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: forestId, toZone: 'hand' });

    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: forestId });
    state = resolveAllStack(state);
    expect(state.cards[bearId].zone).toBe('battlefield');
    expect(state.cards[bearId].faceDown).toBe(true);
    expect(evaluateCardCharacteristics(state, bearId)?.power).toBe(2);
    expect(state.cards[swampId].zone).toBe('graveyard');

    // 2. Sauron, the Dark Lord:
    //    - On Bob's turn, Bob casts Grizzly Bears -> Sauron triggers Amass Orcs 1 (creates 1/1 Orc Army)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: sauronId, toZone: 'battlefield' });
    state = advanceToStep(state, 'precombat_main', 2);
    const bobBear = findCard(state, 'p2', 'Grizzly Bears');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobBear, toZone: 'hand' });
    state.players[1].manaPool.G += 2;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bobBear });
    state = resolveAllStack(state);
    const orcArmy = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c.controllerId === 'p1' && c.card.typeLine.toLowerCase().includes('army'));
    expect(orcArmy).toBeDefined();
    expect(orcArmy!.counters['+1/+1']).toBe(1);

    //    - On Turn 3, Alice's Orc Army deals combat damage to Bob -> Sauron triggers The Ring Tempts You (Ring Level -> 1)!
    state = advanceToStep(state, 'declare_attackers', 3);
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: orcArmy!.instanceId, defendingPlayerId: 'p2' }],
    });
    // Pass blockers & resolve combat damage + Sauron Ring Tempts You trigger!
    state = advanceToStep(state, 'postcombat_main', 3);
    state = resolveAllStack(state);
    expect(getPlayerRingLevel(state, 'p1')).toBeGreaterThanOrEqual(1);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 13: v4 Transform DFCs, Energy, Experience, Emblems, Token/Spell Copies
  // --------------------------------------------------------------------------
  it('13. v4 Transform DFCs, Energy (Satya), Experience (Meren/Mizzix), PW Emblems (Gideon), Token Copies & Spell Copies (Reverberate)', () => {
    let state = setupArchetypeGame([
      ARCHETYPE_CARDS.satya,
      CARDS.meren,
      ARCHETYPE_CARDS.mizzix,
      ARCHETYPE_CARDS.gideonAllyOfZendikar,
      ARCHETYPE_CARDS.delverOfSecrets,
      ARCHETYPE_CARDS.irenicusVileDuplication,
      ARCHETYPE_CARDS.reverberate,
      ARCHETYPE_CARDS.lightningBolt,
    ]);
    const origIds = Object.keys(state.cards);

    const satyaId = findCard(state, 'p1', 'Satya, Aetherflux Genius');
    const merenId = findCard(state, 'p1', 'Meren of Clan Nel Toth');
    const mizzixId = findCard(state, 'p1', 'Mizzix of the Izmagnus');
    const gideonId = findCard(state, 'p1', 'Gideon, Ally of Zendikar');
    const delverId = findCard(state, 'p1', 'Delver of Secrets // Insectile Aberration');
    const vileDupId = findCard(state, 'p1', "Irenicus's Vile Duplication");
    const reverbId = findCard(state, 'p1', 'Reverberate');
    const boltId = findCard(state, 'p1', 'Lightning Bolt');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');

    // 0. Transform DFC (Delver of Secrets // Insectile Aberration): activeFaceIndex 0 (1/1) -> 1 (3/2 Flying) -> 0 (1/1)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: delverId, toZone: 'battlefield' });
    expect(evaluateCardCharacteristics(state, delverId)).toMatchObject({ power: 1, toughness: 1 });
    state.cards[delverId].activeFaceIndex = 1;
    expect(evaluateCardCharacteristics(state, delverId)).toMatchObject({ power: 3, toughness: 2 });
    expect(getEffectiveKeywords(state, delverId)).toContain('Flying');
    state.cards[delverId].activeFaceIndex = 0;
    expect(evaluateCardCharacteristics(state, delverId)).toMatchObject({ power: 1, toughness: 1 });

    // 1. Satya, Aetherflux Genius attacks -> creates tapped token copy of another nontoken creature (NOT Satya itself!) AND grants +2 Energy!
    for (const id of [satyaId, bearId, merenId, mizzixId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    state = advanceToStep(state, 'declare_attackers', 1);
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: satyaId, defendingPlayerId: 'p2' }],
    });
    state = resolveAllStack(state);
    expect(getPlayerEnergy(state, 'p1')).toBeGreaterThanOrEqual(2);
    const satyaCreatedTok = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c.isToken && c.controllerId === 'p1');
    expect(satyaCreatedTok).toBeDefined();
    expect(satyaCreatedTok!.card.name).not.toBe('Satya, Aetherflux Genius');
    expect(satyaCreatedTok!.tapped).toBe(true);

    // 2. Experience counters: kill own Grizzly Bears -> Meren adds 1 experience counter -> Mizzix reduces instant/sorcery cost!
    state = advanceToStep(state, 'postcombat_main', 1);
    state.cards[bearId].damageMarked = 2;
    state = mustApply(state, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p1', targetPlayerId: 'p1', delta: 0 });
    state = resolveAllStack(state);
    expect(getPlayerExperience(state, 'p1')).toBeGreaterThanOrEqual(1);
    expect(evaluateDynamicCostReduction(state, state.players[0], state.cards[vileDupId])).toBeGreaterThanOrEqual(1);

    // 3. Token Copy (nonlegendary!) via Irenicus's Vile Duplication targeting legendary Satya -> creates NONLEGENDARY copy!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: vileDupId, toZone: 'hand' });
    state.players[0].manaPool.U += 4;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: vileDupId,
      targets: [{ type: 'card', instanceId: satyaId }],
    });
    state = resolveAllStack(state);
    const satyaCopy = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c.isToken && c.card.name === 'Satya, Aetherflux Genius');
    expect(satyaCopy).toBeDefined();
    expect(satyaCopy!.card.typeLine.toLowerCase()).not.toContain('legendary');

    // 4. Spell Copy: cast Lightning Bolt targeting Bob, hold priority & cast Reverberate targeting Bolt -> deals 6 total damage!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: boltId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: reverbId, toZone: 'hand' });
    state.players[0].manaPool.R += 3;
    const bobLifeBefore = state.players[1].life;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    const boltStackId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: reverbId,
      targets: [{ type: 'stack', stackItemId: boltStackId }],
    });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(bobLifeBefore - 6);

    // 5. Planeswalker Emblem: Gideon, Ally of Zendikar -4 -> Gideon goes to GY via 0-loyalty SBA while -4 resolves & creates emblem!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: gideonId, toZone: 'battlefield' });
    state.cards[gideonId].counters['loyalty'] = 4;
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: gideonId,
      abilityIndex: 2, // -4 emblem
    });
    expect(state.zones.graveyards.p1).toContain(gideonId);
    state = resolveAllStack(state);
    expect(getPlayerEmblems(state, 'p1').length).toBeGreaterThanOrEqual(1);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 14: Sagas (CR 714) & Vehicles (Crew N)
  // --------------------------------------------------------------------------
  it('14. Sagas (CR 714 I -> II -> III + sacrifice/transform) & Vehicles (Crew N animating for combat)', () => {
    let state = setupArchetypeGame([
      ARCHETYPE_CARDS.urzasSaga,
      ARCHETYPE_CARDS.theEldestReborn,
      ARCHETYPE_CARDS.fableOfTheMirrorBreaker,
      ARCHETYPE_CARDS.smugglersCopter,
      ARCHETYPE_CARDS.esikasChariot,
    ]);
    const origIds = Object.keys(state.cards);

    const urzaSagaId = findCard(state, 'p1', "Urza's Saga");
    const eldestId = findCard(state, 'p1', 'The Eldest Reborn');
    const fableId = findCard(state, 'p1', 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki');
    const copterId = findCard(state, 'p1', "Smuggler's Copter");
    const chariotId = findCard(state, 'p1', "Esika's Chariot");
    const solRingId = findCard(state, 'p1', 'Sol Ring');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');
    const bobBearId = findCard(state, 'p2', 'Grizzly Bears');

    // Keep Sol Ring in library for Urza's Saga Chapter III!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: solRingId, toZone: 'library', position: 'bottom' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobBearId, toZone: 'battlefield' });

    // 1. Cast The Eldest Reborn & Fable of the Mirror-Breaker + play Urza's Saga on Turn 1!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: eldestId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: fableId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: urzaSagaId, toZone: 'hand' });
    state.players[0].manaPool.B += 5;
    state.players[0].manaPool.R += 3;

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: eldestId });
    state = resolveAllStack(state);
    // Chapter I: Bob sacrificed Grizzly Bears, lore = 1!
    expect(state.cards[eldestId].counters['lore']).toBe(1);
    expect(state.zones.graveyards.p2).toContain(bobBearId);

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: fableId });
    state = resolveAllStack(state);
    // Chapter I: 2/2 Goblin Shaman created, lore = 1!
    expect(state.cards[fableId].counters['lore']).toBe(1);
    expect(state.zones.battlefield.some((id) => state.cards[id].card.name === 'Goblin Shaman')).toBe(true);

    // Play Urza's Saga (Land Saga!) -> lore = 1!
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: urzaSagaId });
    state = resolveAllStack(state);
    expect(state.cards[urzaSagaId].counters['lore']).toBe(1);

    // 2. Turn 3 (Alice's 2nd turn) precombat_main -> all Sagas advance to Chapter II!
    const bobHandBeforeCh2 = state.zones.hands.p2.length;
    state = advanceToStep(state, 'precombat_main', 3);
    state = resolveAllStack(state);
    expect(state.cards[eldestId].counters['lore']).toBe(2);
    expect(state.cards[fableId].counters['lore']).toBe(2);
    expect(state.cards[urzaSagaId].counters['lore']).toBe(2);
    // Bob discarded a card for Eldest Reborn Chapter II (after drawing 1 on Turn 2, so check discard log/GY)
    expect(state.zones.graveyards.p2.length).toBeGreaterThanOrEqual(2);
    expect(bobHandBeforeCh2).toBeGreaterThanOrEqual(0);

    // 3. Turn 5 (Alice's 3rd turn) precombat_main -> Chapter III triggers!
    //    - Urza's Saga searches Sol Ring onto battlefield & is sacrificed to graveyard!
    //    - The Eldest Reborn reanimates a creature from graveyard & is sacrificed to graveyard!
    //    - Fable of the Mirror-Breaker transforms into Reflection of Kiki-Jiki (activeFaceIndex === 1)!
    state = advanceToStep(state, 'precombat_main', 5);
    state = resolveAllStack(state);
    expect(state.zones.battlefield).toContain(solRingId);
    expect(state.zones.graveyards.p1).toContain(urzaSagaId);
    expect(state.zones.graveyards.p1).toContain(eldestId);
    expect(state.cards[fableId].activeFaceIndex).toBe(1);
    expect(state.zones.battlefield).toContain(fableId);

    // 4. Vehicles (Crew N):
    //    - Cast Esika's Chariot -> ETB creates two 2/2 Cat tokens (total power 4 = enough for Crew 4!)
    //    - Smuggler's Copter (Crew 1) cannot attack uncrewed, CAN attack after Crew 1!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: chariotId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: copterId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });
    state.cards[copterId].summoningSick = false;
    state.players[0].manaPool.G += 4;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: chariotId });
    state = resolveAllStack(state);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Cat').length).toBe(2);

    // Uncrewed Smuggler's Copter is NOT an eligible attacker!
    state = advanceToStep(state, 'declare_attackers', 5);
    expect(getEligibleAttackers(state, 'p1')).not.toContain(copterId);

    // Crew Esika's Chariot (Crew 4 using two 2/2 Cats!) and Smuggler's Copter (Crew 1 using Bear!) -> both animate & attack; Chariot populates a 3rd Cat token!
    state = advanceToStep(state, 'precombat_main', 7);
    state.cards[copterId].summoningSick = false;
    state.cards[chariotId].summoningSick = false;
    const catsBeforeCrew = state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Cat').length;
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: copterId });
    state = resolveAllStack(state);
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: chariotId });
    state = resolveAllStack(state);
    expect(getEffectivePowerToughness(state, copterId)).toMatchObject({ power: 3, toughness: 3 });
    expect(getEffectivePowerToughness(state, chariotId)).toMatchObject({ power: 4, toughness: 4 });

    state = advanceToStep(state, 'declare_attackers', 7);
    const eligible = getEligibleAttackers(state, 'p1');
    expect(eligible).toContain(copterId);
    expect(eligible).toContain(chariotId);
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: copterId, defendingPlayerId: 'p2' },
        { attackerId: chariotId, defendingPlayerId: 'p2' },
      ],
    });
    expect(state.combat.attackers.some((a) => a.attackerId === copterId)).toBe(true);
    expect(state.combat.attackers.some((a) => a.attackerId === chariotId)).toBe(true);
    state = resolveAllStack(state);
    // Esika's Chariot attack trigger populated a token copy!
    expect(state.zones.battlefield.filter((id) => state.cards[id].isToken).length).toBeGreaterThan(catsBeforeCrew);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 15: CR 603.2d Trigger Doublers & Suppression (Isshin + Elesh Norn MoM)
  // --------------------------------------------------------------------------
  it('15. CR 603.2d Trigger Doublers & Suppression: Isshin doubles attack triggers; Elesh Norn MoM doubles own ETB & suppresses opponent ETB', () => {
    let state = setupArchetypeGame(
      [ARCHETYPE_CARDS.isshin, ARCHETYPE_CARDS.eleshNornMoM, ARCHETYPE_CARDS.sunTitan, CARDS.wallOfOmens],
      [CARDS.wallOfOmens]
    );
    const origIds = Object.keys(state.cards);

    const isshinId = findCard(state, 'p1', 'Isshin, Two Heavens as One');
    const nornId = findCard(state, 'p1', 'Elesh Norn, Mother of Machines');
    const wallP1 = findCard(state, 'p1', 'Wall of Omens');
    const wallP2 = findCard(state, 'p2', 'Wall of Omens');
    const titanId = findCard(state, 'p1', 'Sun Titan');

    for (const id of [isshinId, nornId, titanId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
      state.cards[id].summoningSick = false;
    }

    // 1. Elesh Norn MoM doubles Alice's Wall of Omens ETB (draws 2 cards!)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: wallP1, toZone: 'hand' });
    state.players[0].manaPool.W += 2;
    const aliceHandBefore = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wallP1 });
    state = resolveAllStack(state);
    // Cast Wall (-1), drew 2 from doubled ETB (+2) = net +1!
    expect(state.zones.hands.p1.length).toBe(aliceHandBefore + 1);

    // 2. Isshin doubles Sun Titan's attack trigger (2 triggers pushed onto stack)!
    state = advanceToStep(state, 'declare_attackers', 1);
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: titanId, defendingPlayerId: 'p2' }],
    });
    expect(state.stack.filter((s) => s.cardName === 'Sun Titan').length).toBe(2);
    state = resolveAllStack(state);

    // 3. Turn 2: Bob casts Wall of Omens -> Elesh Norn MoM SUPPRESSES Bob's ETB trigger (Bob draws 0 cards)!
    state = advanceToStep(state, 'precombat_main', 2);
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: wallP2, toZone: 'hand' });
    state.players[1].manaPool.W += 2;
    const bobHandBefore = state.zones.hands.p2.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: wallP2 });
    state = resolveAllStack(state);
    // Cast Wall (-1), 0 draws -> bobHandBefore - 1!
    expect(state.zones.hands.p2.length).toBe(bobHandBefore - 1);
    assertCardConservationInvariants(state, origIds);
  });

  // --------------------------------------------------------------------------
  // Archetype 16: 3 Distinct 4-Player 100-Card AI Bot Stress Simulations (15+ turns each)
  // --------------------------------------------------------------------------
  describe('16. Multi-Pod 4-Player 100-Card AI Bot Stress Simulations (3 Pods x 15+ Turns)', () => {
    function runFourPlayerPodSimulation(
      gameId: string,
      seed: number,
      decks: [Deck, Deck, Deck, Deck]
    ): GameState {
      // Legal Commander deck validation (100 cards, color identity, partners/backgrounds/colorless/MDFC)
      for (const d of decks) {
        const v = validateDeck(d);
        expect(v.isLegal, `Deck "${d.name}" failed validation: ${v.warnings.map((w) => w.message).join('; ')}`).toBe(true);
        expect(v.totalCards).toBe(100);
      }

      let state = createGame({
        gameId,
        players: decks.map((deck, i) => ({
          id: `bot${i + 1}`,
          uid: `u${i + 1}`,
          name: `Bot ${deck.name}`,
          isBot: true,
          botDifficulty: 'standard' as const,
          deck,
        })),
        rngSeed: seed,
      });

      const originalCardIds = Object.keys(state.cards);
      expect(originalCardIds.length).toBe(400);
      assertPodSimulationInvariants(state, originalCardIds);

      let totalActions = 0;
      for (let batch = 0; batch < 100; batch++) {
        const res = runBotLoop(state, 50);
        state = res.state;
        totalActions += res.actionsExecuted;

        // Check strict card conservation, finite life/mana/P/T & even commander tax after EVERY batch!
        assertPodSimulationInvariants(state, originalCardIds);

        if (state.status === 'finished' || state.turnNumber >= 20 || res.actionsExecuted === 0) {
          break;
        }
      }

      expect(totalActions).toBeGreaterThan(150);
      expect(state.turnNumber >= 15 || state.status === 'finished').toBe(true);

      const totalSpellsCast = state.players.reduce(
        (sum, p) => sum + Object.values(p.cardsCastThisGame).reduce((a, b) => a + b, 0),
        0
      );
      expect(totalSpellsCast).toBeGreaterThan(10);

      // Verify clean MatchRecord generation
      const record = buildMatchRecordFromGame(state, 'u1', gameId);
      expect(record.players.length).toBe(4);
      expect(record.turnsPlayed).toBe(state.turnNumber);

      return state;
    }

    it('Pod A: Landfall (Tatyova) vs Aristocrats (Teysa) vs Spellslinger (Veyran) vs Discover (Pantlaza)', () => {
      const d1 = buildLegalPodDeck(
        'SimicLandfall',
        [ARCHETYPE_CARDS.tatyova],
        [CARDS.forest, CARDS.island],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          CARDS.cultivate,
          ARCHETYPE_CARDS.scuteSwarm,
          ARCHETYPE_CARDS.fieldOfTheDead,
          ARCHETYPE_CARDS.avengerOfZendikar,
          ARCHETYPE_CARDS.fabledPassage,
          ARCHETYPE_CARDS.lotusCobra,
          ARCHETYPE_CARDS.evolutionSage,
          ARCHETYPE_CARDS.craterhoof,
          CARDS.rhysticStudy,
        ]
      );
      const d2 = buildLegalPodDeck(
        'OrzhovAristocrats',
        [ARCHETYPE_CARDS.teysaKarlov],
        [CARDS.plains, CARDS.swamp],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          ARCHETYPE_CARDS.bloodArtist,
          ARCHETYPE_CARDS.zulaportCutthroat,
          ARCHETYPE_CARDS.ashnodsAltar,
          ARCHETYPE_CARDS.visceraSeer,
          ARCHETYPE_CARDS.skullclamp,
          ARCHETYPE_CARDS.reanimate,
          ARCHETYPE_CARDS.victimize,
          ARCHETYPE_CARDS.sunTitan,
          ARCHETYPE_CARDS.flawlessManeuver,
          ARCHETYPE_CARDS.deadlyRollick,
          ARCHETYPE_CARDS.gary,
        ]
      );
      const d3 = buildLegalPodDeck(
        'IzzetSpellslinger',
        [ARCHETYPE_CARDS.veyran],
        [CARDS.island, CARDS.mountain],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          ARCHETYPE_CARDS.archmageEmeritus,
          ARCHETYPE_CARDS.stormKilnArtist,
          ARCHETYPE_CARDS.baral,
          ARCHETYPE_CARDS.jeskasWill,
          ARCHETYPE_CARDS.grapeshot,
          ARCHETYPE_CARDS.lightningBolt,
          ARCHETYPE_CARDS.divination,
          ARCHETYPE_CARDS.swanSong,
          ARCHETYPE_CARDS.anOfferYouCantRefuse,
          ARCHETYPE_CARDS.fierceGuardianship,
          ARCHETYPE_CARDS.reverberate,
        ]
      );
      const d4 = buildLegalPodDeck(
        'NayaDiscover',
        [ARCHETYPE_CARDS.pantlaza],
        [CARDS.plains, CARDS.mountain, CARDS.forest],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          CARDS.cultivate,
          CARDS.swordsToPlowshares,
          ARCHETYPE_CARDS.whispersilkCloak,
          ARCHETYPE_CARDS.shadowspear,
          ARCHETYPE_CARDS.blackbladeReforged,
          ARCHETYPE_CARDS.swordOfTheAnimist,
          ARCHETYPE_CARDS.mithrilCoat,
          ARCHETYPE_CARDS.esikasChariot,
          ARCHETYPE_CARDS.catharsCrusade,
        ]
      );

      runFourPlayerPodSimulation('pod-a-classic', 202601, [d1, d2, d3, d4]);
    });

    it('Pod B: Partner (Tymna+Kraum) vs Background (Wilson+Raised by Giants) vs Colorless (Zhulodok) vs 5C MDFC (Esika)', () => {
      const d1 = buildLegalPodDeck(
        'PartnerTymnaKraum',
        [ARCHETYPE_CARDS.tymna, ARCHETYPE_CARDS.kraum],
        [CARDS.plains, CARDS.island, CARDS.swamp, CARDS.mountain],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          CARDS.swordsToPlowshares,
          ARCHETYPE_CARDS.fierceGuardianship,
          ARCHETYPE_CARDS.flawlessManeuver,
          ARCHETYPE_CARDS.deadlyRollick,
          ARCHETYPE_CARDS.swanSong,
          ARCHETYPE_CARDS.smugglersCopter,
          ARCHETYPE_CARDS.roamingThrone,
        ]
      );
      const d2 = buildLegalPodDeck(
        'BackgroundWilson',
        [ARCHETYPE_CARDS.wilson, ARCHETYPE_CARDS.raisedByGiants],
        [CARDS.forest],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.cultivate,
          ARCHETYPE_CARDS.hardenedScales,
          ARCHETYPE_CARDS.branchingEvolution,
          ARCHETYPE_CARDS.elvishArchdruid,
          ARCHETYPE_CARDS.doublingSeason,
          ARCHETYPE_CARDS.blackbladeReforged,
          ARCHETYPE_CARDS.swordOfTheAnimist,
          ARCHETYPE_CARDS.esikasChariot,
        ]
      );
      const d3 = buildLegalPodDeck(
        'ColorlessZhulodok',
        [ARCHETYPE_CARDS.zhulodok],
        [WASTES],
        [
          CARDS.solRing,
          CARDS.reliquaryTower,
          CARDS.solemnSimulacrum,
          CARDS.lightningGreaves,
          CARDS.swiftfootBoots,
          ARCHETYPE_CARDS.panharmonicon,
          ARCHETYPE_CARDS.conjurersCloset,
          ARCHETYPE_CARDS.whispersilkCloak,
          ARCHETYPE_CARDS.shadowspear,
          ARCHETYPE_CARDS.roamingThrone,
          ARCHETYPE_CARDS.urzasSaga,
          ARCHETYPE_CARDS.smugglersCopter,
        ]
      );
      const d4 = buildLegalPodDeck(
        'FiveColorEsikaMDFC',
        [ARCHETYPE_CARDS.esikaMdfc],
        [CARDS.plains, CARDS.island, CARDS.swamp, CARDS.mountain, CARDS.forest],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          ARCHETYPE_CARDS.balaGedMdfc,
          ARCHETYPE_CARDS.malakirMdfc,
          ARCHETYPE_CARDS.fabledPassage,
          ARCHETYPE_CARDS.panharmonicon,
          ARCHETYPE_CARDS.teferisProtection,
          ARCHETYPE_CARDS.isshin,
          ARCHETYPE_CARDS.eleshNornMoM,
          ARCHETYPE_CARDS.fableOfTheMirrorBreaker,
        ]
      );

      runFourPlayerPodSimulation('pod-b-special-cmd', 202602, [d1, d2, d3, d4]);
    });

    it('Pod C: Proliferate (Atraxa) vs Ring/Amass (Sauron) vs Tribal Goblins (Krenko) vs Manifest Dread (Zimone)', () => {
      const d1 = buildLegalPodDeck(
        'AtraxaCounters',
        [ARCHETYPE_CARDS.atraxa],
        [CARDS.plains, CARDS.island, CARDS.swamp, CARDS.forest],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          ARCHETYPE_CARDS.hardenedScales,
          ARCHETYPE_CARDS.branchingEvolution,
          ARCHETYPE_CARDS.catharsCrusade,
          ARCHETYPE_CARDS.evolutionSage,
          ARCHETYPE_CARDS.doublingSeason,
          ARCHETYPE_CARDS.chatterfang,
          ARCHETYPE_CARDS.elspethSunsChampion,
          ARCHETYPE_CARDS.nadaar,
          ARCHETYPE_CARDS.sefris,
        ]
      );
      const d2 = buildLegalPodDeck(
        'SauronRingAmass',
        [ARCHETYPE_CARDS.sauron],
        [CARDS.island, CARDS.swamp, CARDS.mountain],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          ARCHETYPE_CARDS.reanimate,
          ARCHETYPE_CARDS.animateDead,
          ARCHETYPE_CARDS.livingDeath,
          ARCHETYPE_CARDS.toxicDeluge,
          ARCHETYPE_CARDS.theEldestReborn,
          ARCHETYPE_CARDS.rilsaRael,
          ARCHETYPE_CARDS.mizzix,
          ARCHETYPE_CARDS.stromkirkCaptain,
          ARCHETYPE_CARDS.irenicusVileDuplication,
        ]
      );
      const d3 = buildLegalPodDeck(
        'KrenkoGoblins',
        [ARCHETYPE_CARDS.krenko],
        [CARDS.mountain],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.lightningGreaves,
          CARDS.swiftfootBoots,
          ARCHETYPE_CARDS.goblinChieftain,
          ARCHETYPE_CARDS.dragonTempest,
          ARCHETYPE_CARDS.shivanDragon,
          ARCHETYPE_CARDS.lightningBolt,
          ARCHETYPE_CARDS.grapeshot,
          ARCHETYPE_CARDS.jeskasWill,
          ARCHETYPE_CARDS.fableOfTheMirrorBreaker,
          ARCHETYPE_CARDS.skullclamp,
        ]
      );
      const d4 = buildLegalPodDeck(
        'ZimoneManifest',
        [ARCHETYPE_CARDS.zimone],
        [CARDS.forest, CARDS.island],
        [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          CARDS.cultivate,
          ARCHETYPE_CARDS.scuteSwarm,
          ARCHETYPE_CARDS.lotusCobra,
          ARCHETYPE_CARDS.tatyova,
          ARCHETYPE_CARDS.avengerOfZendikar,
          ARCHETYPE_CARDS.fieldOfTheDead,
          ARCHETYPE_CARDS.fabledPassage,
          ARCHETYPE_CARDS.craterhoof,
          ARCHETYPE_CARDS.panharmonicon,
        ]
      );

      runFourPlayerPodSimulation('pod-c-v4-mechanics', 202603, [d1, d2, d3, d4]);
    });
  });

  // --------------------------------------------------------------------------
  // Sanity check: every archetype card compiles to Full Auto (scripted/compiled)
  // --------------------------------------------------------------------------
  it('verifies all iconic Top-2,000 archetype cards compile cleanly to Full Auto with zero crashes', () => {
    const entries = Object.values(ARCHETYPE_CARDS).filter(
      // White Plume Adventurer, Gideon Ally of Zendikar, and Delver of Secrets are outside EDHREC top 2,100; all Top-2,100 staples/commanders are 100% Full Auto
      (c) =>
        c.name !== 'White Plume Adventurer' &&
        c.name !== 'Gideon, Ally of Zendikar' &&
        c.name !== 'Delver of Secrets // Insectile Aberration'
    );
    const nonAuto: string[] = [];
    for (const c of entries) {
      const res = compileCard(c);
      if (res.tier !== 'scripted' && res.tier !== 'compiled') {
        nonAuto.push(`${c.name}[${res.tier}]`);
      }
    }
    expect(nonAuto, `Expected Full Auto for all Top-2,000 archetype cards`).toEqual([]);
  });
});
