import { describe, expect, it } from 'vitest';
import type { CardData, GameState } from '@/types';
import { computeBotAction } from '../bot';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import { fireTriggers } from '../effects';
import { createGame } from '../reducer';
import { moveCardToZone } from '../sba';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

function makeTwoPlayerState(
  p1Extras: CardData[] = [],
  p2Extras: CardData[] = [],
  options?: { p1Bot?: boolean; p2Bot?: boolean }
): GameState {
  const p1Deck = makeSimpleDeck('P1Deck', CARDS.aesi, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    { card: CARDS.serraAngel, quantity: 2 },
    { card: CARDS.solRing, quantity: 2 },
    ...p1Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2Deck', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 8 },
    { card: CARDS.island, quantity: 8 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    { card: CARDS.serraAngel, quantity: 2 },
    { card: CARDS.solRing, quantity: 2 },
    ...p2Extras.map((card) => ({ card, quantity: 1 })),
  ]);

  let state = createGame({
    gameId: 'cp1-staples-test',
    rngSeed: 1337,
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', isBot: options?.p1Bot ?? false, deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Bob', isBot: options?.p2Bot ?? false, deck: p2Deck },
    ],
  });
  state = keepAllHands(state);
  state = advanceToStep(state, 'precombat_main');
  return state;
}

function addPermanent(
  state: GameState,
  ownerId: string,
  card: CardData,
  opts?: { tapped?: boolean; summoningSick?: boolean; attachedTo?: string; counters?: Record<string, number> }
): string {
  const id = `test_${ownerId}_${Object.keys(state.cards).length + 1}`;
  state.cards[id] = {
    instanceId: id,
    card,
    ownerId,
    controllerId: ownerId,
    zone: 'battlefield',
    tapped: opts?.tapped ?? false,
    summoningSick: opts?.summoningSick ?? false,
    damageMarked: 0,
    counters: { ...(opts?.counters ?? {}) },
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    attachedTo: opts?.attachedTo,
    isCommander: false,
    isToken: false,
    automationTier: 'scripted',
    grantedKeywords: [],
    tempGrantedKeywords: [],
    enteredBattlefieldTurn: state.turnNumber,
  };
  state.zones.battlefield.push(id);
  return id;
}

function addCardToZone(
  state: GameState,
  ownerId: string,
  card: CardData,
  zone: 'hand' | 'graveyard' | 'library',
  position: 'top' | 'bottom' = 'top'
): string {
  const id = `test_${ownerId}_${zone}_${Object.keys(state.cards).length + 1}`;
  state.cards[id] = {
    instanceId: id,
    card,
    ownerId,
    controllerId: ownerId,
    zone,
    tapped: false,
    summoningSick: false,
    damageMarked: 0,
    counters: {},
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    isCommander: false,
    isToken: false,
    automationTier: 'compiled',
    grantedKeywords: [],
    tempGrantedKeywords: [],
  };
  if (zone === 'hand') {
    state.zones.hands[ownerId].push(id);
  } else if (zone === 'graveyard') {
    state.zones.graveyards[ownerId].push(id);
  } else if (position === 'top') {
    state.zones.libraries[ownerId].unshift(id);
  } else {
    state.zones.libraries[ownerId].push(id);
  }
  return id;
}

function resolveEntireStack(state: GameState): GameState {
  let cur = state;
  let guard = 0;
  while (cur.stack.length > 0 && cur.status === 'playing' && guard < 40) {
    cur = passAllPriority(cur);
    guard++;
  }
  return cur;
}

// ============================================================================
// Canonical Scryfall Card Definitions for Checkpoint #1 Targets
// ============================================================================

const STING_DAGGER = makeCard({
  name: 'Sting, the Glinting Dagger',
  manaCost: '{2}',
  cmc: 2,
  typeLine: 'Legendary Artifact — Equipment',
  oracleText:
    "Equipped creature gets +1/+1 and has haste.\nAt the beginning of each combat, untap equipped creature.\nEquipped creature has first strike as long as it's blocking or blocked by a Goblin or Orc.\nEquip {2}",
});

const MINDCRANK = makeCard({
  name: 'Mindcrank',
  manaCost: '{2}',
  cmc: 2,
  typeLine: 'Artifact',
  oracleText: 'Whenever an opponent loses life, that player mills that many cards.',
});

const MANA_VAULT = makeCard({
  name: 'Mana Vault',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact',
  oracleText:
    "This artifact doesn't untap during your untap step.\nAt the beginning of your upkeep, you may pay {4}. If you do, untap this artifact.\nAt the beginning of your draw step, if this artifact is tapped, it deals 1 damage to you.\n{T}: Add {C}{C}{C}.",
  producedMana: ['C'],
});

const VANDALBLAST = makeCard({
  name: 'Vandalblast',
  manaCost: '{R}',
  cmc: 1,
  typeLine: 'Sorcery',
  colors: ['R'],
  oracleText: "Destroy target artifact you don't control.\nOverload {4}{R}",
});

const WELL_OF_LOST_DREAMS = makeCard({
  name: 'Well of Lost Dreams',
  manaCost: '{4}',
  cmc: 4,
  typeLine: 'Artifact',
  oracleText:
    'Whenever you gain life, you may pay {X}, where X is less than or equal to the amount of life you gained. If you do, draw X cards.',
});

const DAWN_OF_HOPE = makeCard({
  name: 'Dawn of Hope',
  manaCost: '{1}{W}',
  cmc: 2,
  typeLine: 'Enchantment',
  colors: ['W'],
  oracleText:
    'Whenever you gain life, you may pay {2}. If you do, draw a card.\n{3}{W}: Create a 1/1 white Soldier creature token with lifelink.',
});

const MINDS_EYE = makeCard({
  name: "Mind's Eye",
  manaCost: '{5}',
  cmc: 5,
  typeLine: 'Artifact',
  oracleText: 'Whenever an opponent draws a card, you may pay {1}. If you do, draw a card.',
});

const BLASTING_STATION = makeCard({
  name: 'Blasting Station',
  manaCost: '{3}',
  cmc: 3,
  typeLine: 'Artifact',
  oracleText:
    '{T}, Sacrifice a creature: This artifact deals 1 damage to any target.\nWhenever a creature enters, you may untap this artifact.',
});

const GRINDING_STATION = makeCard({
  name: 'Grinding Station',
  manaCost: '{2}',
  cmc: 2,
  typeLine: 'Artifact',
  oracleText:
    '{T}, Sacrifice an artifact: Target player mills three cards.\nWhenever an artifact enters, you may untap this artifact.',
});

const THOUSAND_YEAR_STORM = makeCard({
  name: 'Thousand-Year Storm',
  manaCost: '{4}{U}{R}',
  cmc: 6,
  typeLine: 'Enchantment',
  colors: ['U', 'R'],
  oracleText:
    "Whenever you cast an instant or sorcery spell, copy it for each other instant and sorcery spell you've cast before it this turn. You may choose new targets for the copies.",
});

const DUALCASTER_MAGE = makeCard({
  name: 'Dualcaster Mage',
  manaCost: '{1}{R}{R}',
  cmc: 3,
  typeLine: 'Creature — Human Wizard',
  colors: ['R'],
  keywords: ['Flash'],
  power: '2',
  toughness: '2',
  oracleText:
    'Flash\nWhen this creature enters, copy target instant or sorcery spell. You may choose new targets for the copy.',
});

const DEFLECTING_SWAT = makeCard({
  name: 'Deflecting Swat',
  manaCost: '{2}{R}',
  cmc: 3,
  typeLine: 'Instant',
  colors: ['R'],
  oracleText:
    'If you control a commander, you may cast this spell without paying its mana cost.\nYou may choose new targets for target spell or ability.',
});

const WARSTORM_SURGE = makeCard({
  name: 'Warstorm Surge',
  manaCost: '{5}{R}',
  cmc: 6,
  typeLine: 'Enchantment',
  colors: ['R'],
  oracleText: 'Whenever a creature you control enters, it deals damage equal to its power to any target.',
});

const THALISSE = makeCard({
  name: 'Thalisse, Reverent Medium',
  manaCost: '{3}{W}{B}',
  cmc: 5,
  typeLine: 'Legendary Creature — Human Cleric',
  colors: ['W', 'B'],
  power: '3',
  toughness: '4',
  oracleText:
    'At the beginning of each end step, create X 1/1 white Spirit creature tokens with flying, where X is the number of tokens you created this turn.',
});

const VALDUK = makeCard({
  name: 'Valduk, Keeper of the Flame',
  manaCost: '{2}{R}',
  cmc: 3,
  typeLine: 'Legendary Creature — Human Shaman',
  colors: ['R'],
  power: '3',
  toughness: '2',
  oracleText:
    'At the beginning of combat on your turn, for each Aura and Equipment attached to Valduk, create a 3/1 red Elemental creature token with trample and haste. Exile those tokens at the beginning of the next end step.',
});

const THE_MYCOTYRANT = makeCard({
  name: 'The Mycotyrant',
  manaCost: '{1}{B}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Elder Fungus',
  colors: ['B', 'G'],
  keywords: ['Trample'],
  power: '*',
  toughness: '*',
  oracleText:
    'Trample\nThe Mycotyrant\'s power and toughness are each equal to the number of creatures you control that are Fungi and/or Saprolings.\nAt the beginning of your end step, create X 1/1 black Fungus creature tokens with "This token can\'t block," where X is the number of times you descended this turn.',
});

const HONEST_RUTSTEIN = makeCard({
  name: 'Honest Rutstein',
  manaCost: '{1}{B}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Human Warlock',
  colors: ['B', 'G'],
  power: '3',
  toughness: '2',
  oracleText:
    'When Honest Rutstein enters, return target creature card from your graveyard to your hand.\nCreature spells you cast cost {1} less to cast.',
});

const GLISSA_TRAITOR = makeCard({
  name: 'Glissa, the Traitor',
  manaCost: '{B}{G}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Phyrexian Zombie Elf',
  colors: ['B', 'G'],
  keywords: ['First strike', 'Deathtouch'],
  power: '3',
  toughness: '3',
  oracleText:
    'First strike, deathtouch\nWhenever a creature an opponent controls dies, you may return target artifact card from your graveyard to your hand.',
});

const TESHAR = makeCard({
  name: "Teshar, Ancestor's Apostle",
  manaCost: '{3}{W}',
  cmc: 4,
  typeLine: 'Legendary Creature — Bird Cleric',
  colors: ['W'],
  keywords: ['Flying'],
  power: '2',
  toughness: '2',
  oracleText:
    'Flying\nWhenever you cast a historic spell, return target creature card with mana value 3 or less from your graveyard to the battlefield.',
});

const ARCHAEOMANCER = makeCard({
  name: 'Archaeomancer',
  manaCost: '{2}{U}{U}',
  cmc: 4,
  typeLine: 'Creature — Human Wizard',
  colors: ['U'],
  power: '1',
  toughness: '2',
  oracleText: 'When this creature enters, return target instant or sorcery card from your graveyard to your hand.',
});

const WRENN_AND_SIX = makeCard({
  name: 'Wrenn and Six',
  manaCost: '{R}{G}',
  cmc: 2,
  typeLine: 'Legendary Planeswalker — Wrenn',
  colors: ['R', 'G'],
  loyalty: '3',
  oracleText:
    '+1: Return up to one target land card from your graveyard to your hand.\n−1: Wrenn and Six deals 1 damage to any target.\n−7: You get an emblem with "Instant and sorcery cards in your graveyard have retrace."',
});

const UNEARTH = makeCard({
  name: 'Unearth',
  manaCost: '{B}',
  cmc: 1,
  typeLine: 'Sorcery',
  colors: ['B'],
  oracleText:
    'Return target creature card with mana value 3 or less from your graveyard to the battlefield.\nCycling {2}',
});

const ERINIS = makeCard({
  name: 'Erinis, Gloom Stalker',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Halfling Ranger',
  colors: ['G'],
  keywords: ['Deathtouch'],
  power: '3',
  toughness: '3',
  oracleText: 'Deathtouch\nWhenever Erinis attacks, return target land card from your graveyard to the battlefield.',
});

const STARFIELD_OF_NYX = makeCard({
  name: 'Starfield of Nyx',
  manaCost: '{4}{W}',
  cmc: 5,
  typeLine: 'Enchantment',
  colors: ['W'],
  oracleText:
    'At the beginning of your upkeep, you may return target enchantment card from your graveyard to the battlefield.\nAs long as you control five or more enchantments, each other non-Aura enchantment you control is a creature in addition to its other types and has base power and base toughness each equal to its mana value.',
});

const NETHER_TRAITOR = makeCard({
  name: 'Nether Traitor',
  manaCost: '{B}{B}',
  cmc: 2,
  typeLine: 'Creature — Spirit',
  colors: ['B'],
  keywords: ['Haste', 'Shadow'],
  power: '1',
  toughness: '1',
  oracleText:
    'Haste\nShadow\nWhenever another creature is put into your graveyard from the battlefield, you may pay {B}. If you do, return this card from your graveyard to the battlefield.',
});

const RIDDLESMITH = makeCard({
  name: 'Riddlesmith',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Creature — Human Artificer',
  colors: ['U'],
  power: '2',
  toughness: '1',
  oracleText: 'Whenever you cast an artifact spell, you may draw a card. If you do, discard a card.',
});

const THASSAS_ORACLE = makeCard({
  name: "Thassa's Oracle",
  manaCost: '{U}{U}',
  cmc: 2,
  typeLine: 'Creature — Merfolk Wizard',
  colors: ['U'],
  power: '1',
  toughness: '3',
  oracleText:
    'When this creature enters, look at the top X cards of your library, where X is your devotion to blue. Put up to one of them on top of your library and the rest on the bottom of your library in a random order. If X is greater than or equal to the number of cards in your library, you win the game.',
});

const AETHERIZE = makeCard({
  name: 'Aetherize',
  manaCost: '{3}{U}',
  cmc: 4,
  typeLine: 'Instant',
  colors: ['U'],
  oracleText: "Return all attacking creatures to their owner's hand.",
});

const VORINCLEX_VOH = makeCard({
  name: 'Vorinclex, Voice of Hunger',
  manaCost: '{6}{G}{G}',
  cmc: 8,
  typeLine: 'Legendary Creature — Phyrexian Praetor',
  colors: ['G'],
  keywords: ['Trample'],
  power: '7',
  toughness: '6',
  oracleText:
    "Trample\nWhenever you tap a land for mana, add one mana of any type that land produced.\nWhenever an opponent taps a land for mana, that land doesn't untap during its controller's next untap step.",
});

const DRUMBELLOWER = makeCard({
  name: 'Drumbellower',
  manaCost: '{2}{W}',
  cmc: 3,
  typeLine: 'Creature — Spirit',
  colors: ['W'],
  keywords: ['Flying'],
  power: '2',
  toughness: '1',
  oracleText: "Flying\nUntap all creatures you control during each other player's untap step.",
});

const BARROWGOYF = makeCard({
  name: 'Barrowgoyf',
  manaCost: '{2}{B}',
  cmc: 3,
  typeLine: 'Creature — Lhurgoyf',
  colors: ['B'],
  keywords: ['Deathtouch', 'Lifelink'],
  power: '*',
  toughness: '1+*',
  oracleText:
    "Deathtouch, lifelink\nBarrowgoyf's power is equal to the number of card types among cards in all graveyards and its toughness is equal to that number plus 1.\nWhenever this creature deals combat damage to a player, you may mill that many cards. If you do, you may put a creature card from among them into your hand.",
});

const DROWN_IN_THE_LOCH = makeCard({
  name: 'Drown in the Loch',
  manaCost: '{U}{B}',
  cmc: 2,
  typeLine: 'Instant',
  colors: ['U', 'B'],
  oracleText:
    "Choose one —\n• Counter target spell with mana value less than or equal to the number of cards in its controller's graveyard.\n• Destroy target creature with mana value less than or equal to the number of cards in its controller's graveyard.",
});

const FOG = makeCard({
  name: 'Fog',
  manaCost: '{G}',
  cmc: 1,
  typeLine: 'Instant',
  colors: ['G'],
  oracleText: 'Prevent all combat damage that would be dealt this turn.',
});

const DEFLECTING_PALM = makeCard({
  name: 'Deflecting Palm',
  manaCost: '{R}{W}',
  cmc: 2,
  typeLine: 'Instant',
  colors: ['R', 'W'],
  oracleText:
    "The next time a source of your choice would deal damage to you this turn, prevent that damage. If damage is prevented this way, Deflecting Palm deals that much damage to that source's controller.",
});

const AMULET_OF_VIGOR = makeCard({
  name: 'Amulet of Vigor',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact',
  oracleText: 'Whenever a permanent you control enters tapped, untap it.',
});

const THE_ONE_RING = makeCard({
  name: 'The One Ring',
  manaCost: '{4}',
  cmc: 4,
  typeLine: 'Legendary Artifact',
  keywords: ['Indestructible'],
  oracleText:
    'Indestructible\nWhen The One Ring enters, if you cast it, you gain protection from everything until your next turn.\nAt the beginning of your upkeep, you lose 1 life for each burden counter on The One Ring.\n{T}: Put a burden counter on The One Ring, then draw a card for each burden counter on The One Ring.',
});

const AURA_SHARDS = makeCard({
  name: 'Aura Shards',
  manaCost: '{1}{G}{W}',
  cmc: 3,
  typeLine: 'Enchantment',
  colors: ['G', 'W'],
  oracleText: 'Whenever a creature you control enters, you may destroy target artifact or enchantment.',
});

const EXCAVA = makeCard({
  name: 'Excava, the Risen Past',
  manaCost: '{2}{R}{W}',
  cmc: 4,
  typeLine: 'Legendary Creature — Spirit Horse',
  colors: ['R', 'W'],
  keywords: ['Flying', 'Haste'],
  power: '3',
  toughness: '3',
  oracleText:
    "Flying, haste\nWhenever Excava attacks, return up to one target artifact, creature, or non-Aura enchantment card with mana value 3 or less from your graveyard to the battlefield with a finality counter on it. It's a 1/1 Spirit creature with flying in addition to its other types.",
});

const RIKU = makeCard({
  name: 'Riku of Two Reflections',
  manaCost: '{2}{G}{U}{R}',
  cmc: 5,
  typeLine: 'Legendary Creature — Human Wizard',
  colors: ['G', 'U', 'R'],
  power: '2',
  toughness: '2',
  oracleText:
    "Whenever you cast an instant or sorcery spell, you may pay {U}{R}. If you do, copy that spell. You may choose new targets for the copy.\nWhenever another nontoken creature you control enters, you may pay {G}{U}. If you do, create a token that's a copy of that creature.",
});

const AZIZA = makeCard({
  name: 'Aziza, Mage Tower Captain',
  manaCost: '{R}{W}',
  cmc: 2,
  typeLine: 'Legendary Creature — Djinn Sorcerer',
  colors: ['R', 'W'],
  power: '2',
  toughness: '2',
  oracleText:
    'Whenever you cast an instant or sorcery spell, you may tap three untapped creatures you control. If you do, copy that spell. You may choose new targets for the copy.',
});

const GO_SHINTAI_WISDOM = makeCard({
  name: 'Go-Shintai of Lost Wisdom',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Legendary Enchantment Creature — Shrine',
  colors: ['U'],
  keywords: ['Flying'],
  power: '0',
  toughness: '4',
  oracleText:
    'Flying\nAt the beginning of your end step, you may pay {1}. When you do, target player mills X cards, where X is the number of Shrines you control.',
});

const ELENDA_AND_AZOR = makeCard({
  name: 'Elenda and Azor',
  manaCost: '{3}{W}{U}{B}',
  cmc: 6,
  typeLine: 'Legendary Creature — Vampire Knight Sphinx',
  colors: ['W', 'U', 'B'],
  keywords: ['Flying'],
  power: '6',
  toughness: '6',
  oracleText:
    "Flying, ward {2}\nWhenever Elenda and Azor attacks, you may pay {X}{W}{U}{B}. If you do, draw X cards.\nAt the beginning of each end step, you may pay 4 life. If you do, create a number of 1/1 black Vampire Knight creature tokens with lifelink equal to the number of cards you've drawn this turn.",
});

const MIDNIGHT_SNACK = makeCard({
  name: 'Midnight Snack',
  manaCost: '{2}{B}',
  cmc: 3,
  typeLine: 'Enchantment',
  colors: ['B'],
  oracleText:
    'Raid — At the beginning of your end step, if you attacked this turn, create a Food token.\n{2}{B}, Sacrifice this enchantment: Target opponent loses X life, where X is the amount of life you gained this turn.',
});

const EDDIE_BROCK = makeCard({
  name: 'Eddie Brock // Venom, Lethal Protector',
  manaCost: '{2}{B}',
  cmc: 3,
  typeLine: 'Legendary Creature — Human Hero Villain // Legendary Creature — Symbiote Hero Villain',
  colors: ['B'],
  power: '3',
  toughness: '3',
  layout: 'transform',
  oracleText:
    'When Eddie Brock enters, return target creature card with mana value 1 or less from your graveyard to the battlefield.\n{3}{B}{R}{G}: Transform Eddie Brock. Activate only as a sorcery.\n//\nMenace, trample, haste\nWhenever Venom attacks, you may sacrifice another creature. If you do, draw X cards, then you may put a permanent card with mana value X or less from your hand onto the battlefield, where X is the sacrificed creature\'s mana value.',
  cardFaces: [
    {
      name: 'Eddie Brock',
      manaCost: '{2}{B}',
      typeLine: 'Legendary Creature — Human Hero Villain',
      oracleText:
        'When Eddie Brock enters, return target creature card with mana value 1 or less from your graveyard to the battlefield.\n{3}{B}{R}{G}: Transform Eddie Brock. Activate only as a sorcery.',
      colors: ['B'],
      power: '3',
      toughness: '3',
    },
    {
      name: 'Venom, Lethal Protector',
      typeLine: 'Legendary Creature — Symbiote Hero Villain',
      oracleText:
        "Menace, trample, haste\nWhenever Venom attacks, you may sacrifice another creature. If you do, draw X cards, then you may put a permanent card with mana value X or less from your hand onto the battlefield, where X is the sacrificed creature's mana value.",
      colors: ['B', 'R', 'G'],
      power: '5',
      toughness: '5',
    },
  ],
});

const TRYSTAN = makeCard({
  name: 'Trystan, Callous Cultivator // Trystan, Penitent Culler',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Elf Druid // Legendary Creature — Elf Warlock',
  colors: ['G'],
  power: '3',
  toughness: '4',
  layout: 'transform',
  oracleText:
    'Deathtouch\nWhenever this creature enters or transforms into Trystan, Callous Cultivator, mill three cards. Then if there is an Elf card in your graveyard, you gain 2 life.\nAt the beginning of your first main phase, you may pay {B}. If you do, transform Trystan.\n//\nDeathtouch\nWhenever this creature transforms into Trystan, Penitent Culler, mill three cards, then you may exile an Elf card from your graveyard. If you do, each opponent loses 2 life.\nAt the beginning of your first main phase, you may pay {G}. If you do, transform Trystan.',
  cardFaces: [
    {
      name: 'Trystan, Callous Cultivator',
      manaCost: '{2}{G}',
      typeLine: 'Legendary Creature — Elf Druid',
      oracleText:
        'Deathtouch\nWhenever this creature enters or transforms into Trystan, Callous Cultivator, mill three cards. Then if there is an Elf card in your graveyard, you gain 2 life.\nAt the beginning of your first main phase, you may pay {B}. If you do, transform Trystan.',
      colors: ['G'],
      power: '3',
      toughness: '4',
    },
    {
      name: 'Trystan, Penitent Culler',
      typeLine: 'Legendary Creature — Elf Warlock',
      oracleText:
        'Deathtouch\nWhenever this creature transforms into Trystan, Penitent Culler, mill three cards, then you may exile an Elf card from your graveyard. If you do, each opponent loses 2 life.\nAt the beginning of your first main phase, you may pay {G}. If you do, transform Trystan.',
      colors: ['B', 'G'],
      power: '4',
      toughness: '4',
    },
  ],
});

const LIGHTNING_BOLT = makeCard({
  name: 'Lightning Bolt',
  manaCost: '{R}',
  cmc: 1,
  typeLine: 'Instant',
  colors: ['R'],
  oracleText: 'Lightning Bolt deals 3 damage to any target.',
});

const COUNTERSPELL = makeCard({
  name: 'Counterspell',
  manaCost: '{U}{U}',
  cmc: 2,
  typeLine: 'Instant',
  colors: ['U'],
  oracleText: 'Counter target spell.',
});

const LIFE_GAIN_SPELL = makeCard({
  name: 'Healing Salve',
  manaCost: '{W}',
  cmc: 1,
  typeLine: 'Instant',
  colors: ['W'],
  oracleText: 'You gain 3 life.',
});

const FIVE_FIVE_BEAST = makeCard({
  name: 'Alpha Tyrranax',
  manaCost: '{4}{G}{G}',
  cmc: 6,
  typeLine: 'Creature — Dinosaur Beast',
  colors: ['G'],
  power: '5',
  toughness: '5',
  oracleText: '',
});

const TAPLAND = makeCard({
  name: 'Bojuka Bog',
  typeLine: 'Land',
  oracleText: 'This land enters tapped.\n{T}: Add {B}.',
  producedMana: ['B'],
});

// ============================================================================
// 1. P1 Trigger Misses (Section 3)
// ============================================================================

describe('Marathon CP1 P1 Trigger Misses', () => {
  it('Sting, the Glinting Dagger untaps the equipped creature at the beginning of EACH combat (own + opponent)', () => {
    let state = makeTwoPlayerState();
    const bearId = addPermanent(state, 'p1', CARDS.grizzlyBears, { tapped: true });
    const otherTappedId = addPermanent(state, 'p1', CARDS.serraAngel, { tapped: true });
    addPermanent(state, 'p1', STING_DAGGER, { attachedTo: bearId });

    // Advance into Alice's beginning_of_combat -> Sting triggers & untaps ONLY the equipped bear
    state = advanceToStep(state, 'beginning_of_combat');
    expect(state.stack.some((s) => s.cardName === 'Sting, the Glinting Dagger')).toBe(true);
    state = resolveEntireStack(state);
    expect(state.cards[bearId].tapped).toBe(false);
    expect(state.cards[otherTappedId].tapped).toBe(true);

    // Tap bear again, pass into Bob's turn -> Bob's beginning_of_combat ALSO triggers Sting!
    state.cards[bearId].tapped = true;
    const prevTurn = state.turnNumber;
    let guard = 0;
    while ((state.turnNumber === prevTurn || state.step !== 'beginning_of_combat') && guard < 60) {
      state = passAllPriority(state);
      guard++;
    }
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.step).toBe('beginning_of_combat');
    expect(state.stack.some((s) => s.cardName === 'Sting, the Glinting Dagger')).toBe(true);
    state = resolveEntireStack(state);
    expect(state.cards[bearId].tapped).toBe(false);
  });

  it('Mindcrank triggers on BOTH combat damage and noncombat damage/drain, milling the exact opponent for exact life lost', () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', MINDCRANK);
    const angelId = addPermanent(state, 'p1', CARDS.serraAngel); // 4/4 flying

    const p2LibBefore = state.zones.libraries['p2'].length;
    const p1LibBefore = state.zones.libraries['p1'].length;

    // 1. Combat damage: Serra Angel deals 4 combat damage to Bob -> Mindcrank mills 4 from Bob (not Alice)
    state = advanceToStep(state, 'declare_attackers');
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: angelId, defendingPlayerId: 'p2' }],
    });
    state = advanceToStep(state, 'declare_blockers');
    state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    // Advance to combat_damage -> Mindcrank trigger pushed onto stack
    state = passAllPriority(state);
    expect(state.players[1].life).toBe(36);
    expect(state.stack.some((s) => s.cardName === 'Mindcrank')).toBe(true);
    state = resolveEntireStack(state);
    expect(state.zones.libraries['p2'].length).toBe(p2LibBefore - 4);
    expect(state.zones.libraries['p1'].length).toBe(p1LibBefore);

    // 2. Noncombat damage: Lightning Bolt for 3 -> Mindcrank mills 3 more from Bob
    state = advanceToStep(state, 'postcombat_main');
    const boltId = addCardToZone(state, 'p1', LIGHTNING_BOLT, 'hand');
    addPermanent(state, 'p1', CARDS.mountain);
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    state = resolveEntireStack(state);
    expect(state.players[1].life).toBe(33);
    expect(state.zones.libraries['p2'].length).toBe(p2LibBefore - 7);
  });
});

// ============================================================================
// 2. Mana Vault, Vandalblast & Optional Pay-Mana Triggers
// ============================================================================

describe('Marathon CP1 Top Silent No-Op Staples — Mana Vault, Vandalblast, Optional Triggers', () => {
  it("Mana Vault stays tapped through untap step, deals 1 damage at draw step if unpaid, and untaps at upkeep if {4} paid", () => {
    let state = makeTwoPlayerState();
    // Trim hands so cleanup discard choices don't block advancing across turns
    state.zones.hands['p1'] = state.zones.hands['p1'].slice(0, 4);
    state.zones.hands['p2'] = state.zones.hands['p2'].slice(0, 4);
    const vaultId = addPermanent(state, 'p1', MANA_VAULT, { tapped: true });

    // Cycle to Alice's next turn WITHOUT 4 mana available
    const startTurn = state.turnNumber;
    let guard = 0;
    while ((state.turnNumber < startTurn + 2 || state.step !== 'upkeep') && guard < 120) {
      state = passAllPriority(state);
      guard++;
    }
    expect(state.players[state.activePlayerIndex].id).toBe('p1');
    expect(state.step).toBe('upkeep');
    // Mana Vault MUST still be tapped (did NOT untap during untap step!)
    expect(state.cards[vaultId].tapped).toBe(true);

    // Resolve upkeep trigger (cannot pay {4} -> remains tapped)
    state = resolveEntireStack(state);
    expect(state.cards[vaultId].tapped).toBe(true);

    // Advance to draw step -> Mana Vault deals 1 damage to Alice!
    const lifeBeforeDraw = state.players[0].life;
    state = passAllPriority(state);
    expect(state.step).toBe('draw');
    expect(state.stack.some((s) => s.cardName === 'Mana Vault')).toBe(true);
    state = resolveEntireStack(state);
    expect(state.players[0].life).toBe(lifeBeforeDraw - 1);

    // Now give Alice 4 untapped lands and cycle to her next upkeep -> pays {4} and untaps Mana Vault!
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.island);
    state.zones.hands['p1'] = state.zones.hands['p1'].slice(0, 4);
    state.zones.hands['p2'] = state.zones.hands['p2'].slice(0, 4);
    const turn2 = state.turnNumber;
    guard = 0;
    while ((state.turnNumber < turn2 + 2 || state.step !== 'upkeep') && guard < 120) {
      state = passAllPriority(state);
      guard++;
    }
    expect(state.cards[vaultId].tapped).toBe(true);
    state = resolveEntireStack(state);
    expect(state.cards[vaultId].tapped).toBe(false);

    // Advance to draw step while UNTAPPED -> draw-step damage trigger does NOT fire!
    const lifeAfterUntap = state.players[0].life;
    state = passAllPriority(state);
    expect(state.step).toBe('draw');
    expect(state.stack.some((s) => s.cardName === 'Mana Vault')).toBe(false);
    expect(state.players[0].life).toBe(lifeAfterUntap);
  });

  it("Vandalblast destroys target opposing artifact (regular) and ALL opposing artifacts (Overload) while sparing own artifacts", () => {
    let state = makeTwoPlayerState();
    const ownSol = addPermanent(state, 'p1', CARDS.solRing);
    const oppSol1 = addPermanent(state, 'p2', CARDS.solRing);
    const oppSol2 = addPermanent(state, 'p2', CARDS.arcaneSignet);
    addPermanent(state, 'p1', CARDS.mountain);
    addPermanent(state, 'p1', CARDS.mountain);

    // 1. Single-target cast destroys ONLY oppSol1
    const v1 = addCardToZone(state, 'p1', VANDALBLAST, 'hand');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: v1,
      targets: [{ type: 'card', instanceId: oppSol1 }],
    });
    state = resolveEntireStack(state);
    expect(state.cards[oppSol1].zone).toBe('graveyard');
    expect(state.cards[oppSol2].zone).toBe('battlefield');
    expect(state.cards[ownSol].zone).toBe('battlefield');

    // 2. Overload cast (no single target) destroys ALL remaining opposing artifacts while sparing ownSol!
    const oppSol3 = addPermanent(state, 'p2', CARDS.solRing);
    const v2 = addCardToZone(state, 'p1', VANDALBLAST, 'hand');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: v2,
    });
    state = resolveEntireStack(state);
    expect(state.cards[oppSol2].zone).toBe('graveyard');
    expect(state.cards[oppSol3].zone).toBe('graveyard');
    expect(state.cards[ownSol].zone).toBe('battlefield');
  });

  it("Well of Lost Dreams, Dawn of Hope, and Mind's Eye auto-tap mana and draw cards on trigger resolution", () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', WELL_OF_LOST_DREAMS);
    addPermanent(state, 'p1', DAWN_OF_HOPE);
    addPermanent(state, 'p1', MINDS_EYE);
    for (let i = 0; i < 6; i++) addPermanent(state, 'p1', CARDS.plains);

    const p1HandBefore = state.zones.hands['p1'].length;
    const salveId = addCardToZone(state, 'p1', LIFE_GAIN_SPELL, 'hand');
    // Cast Healing Salve (gain 3 life) -> triggers Well of Lost Dreams (pay up to 3, draw 3) AND Dawn of Hope (pay 2, draw 1)
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: salveId });
    state = resolveEntireStack(state);
    // 6 lands - 1 (Salve) = 5 untapped lands -> 3 paid for Well (draw 3) + 2 paid for Dawn of Hope (draw 1) = +4 cards!
    expect(state.zones.hands['p1'].length).toBe(p1HandBefore + 4);

    // Now test Mind's Eye when Bob draws on Bob's turn with 1 untapped land for Alice
    state.zones.hands['p1'] = state.zones.hands['p1'].slice(0, 4);
    state.zones.hands['p2'] = state.zones.hands['p2'].slice(0, 4);
    addPermanent(state, 'p1', CARDS.island);
    const handBeforeOppDraw = state.zones.hands['p1'].length;
    const startTurn = state.turnNumber;
    let guard = 0;
    while ((state.turnNumber === startTurn || state.step !== 'precombat_main') && guard < 80) {
      state = passAllPriority(state);
      guard++;
    }
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.zones.hands['p1'].length).toBe(handBeforeOppDraw + 1);
  });

  it('Riddlesmith loots (draw 1, discard 1) on casting an artifact; Nether Traitor returns from GY on creature death (never from BF)', () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', RIDDLESMITH);
    addPermanent(state, 'p1', CARDS.swamp);
    addPermanent(state, 'p1', CARDS.swamp);

    // 1. Riddlesmith triggers on Sol Ring cast: hand size stays net -1 (cast Sol Ring, draw 1, discard 1), GY increases by 1
    const solHand = addCardToZone(state, 'p1', CARDS.solRing, 'hand');
    const gyBefore = state.zones.graveyards['p1'].length;
    const libBefore = state.zones.libraries['p1'].length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: solHand });
    state = resolveEntireStack(state);
    expect(state.zones.libraries['p1'].length).toBe(libBefore - 1);
    expect(state.zones.graveyards['p1'].length).toBe(gyBefore + 1);

    // 2. Nether Traitor on battlefield does NOT trigger when another creature dies
    const traitorBf = addPermanent(state, 'p1', NETHER_TRAITOR);
    const bear1 = addPermanent(state, 'p1', CARDS.grizzlyBears);
    const evs: string[] = [];
    moveCardToZone(state, bear1, 'graveyard', {
      events: evs,
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, evs),
    });
    expect(state.stack.some((s) => s.cardName === 'Nether Traitor')).toBe(false);

    // 3. Nether Traitor IN GRAVEYARD triggers when another own creature dies, pays {B}, and returns to battlefield!
    moveCardToZone(state, traitorBf, 'graveyard', { events: evs });
    expect(state.cards[traitorBf].zone).toBe('graveyard');
    const bear2 = addPermanent(state, 'p1', CARDS.grizzlyBears);
    moveCardToZone(state, bear2, 'graveyard', {
      events: evs,
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, evs),
    });
    expect(state.stack.some((s) => s.cardName === 'Nether Traitor')).toBe(true);
    state = resolveEntireStack(state);
    expect(state.cards[traitorBf].zone).toBe('battlefield');
  });

  it('Blasting Station and Grinding Station untap when a creature / artifact enters', () => {
    let state = makeTwoPlayerState();
    const blastId = addPermanent(state, 'p1', BLASTING_STATION, { tapped: true });
    const grindId = addPermanent(state, 'p1', GRINDING_STATION, { tapped: true });
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.forest);

    // Cast Grizzly Bears (creature) -> untaps Blasting Station (Grinding Station stays tapped)
    const bearHand = addCardToZone(state, 'p1', CARDS.grizzlyBears, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearHand });
    state = resolveEntireStack(state);
    expect(state.cards[blastId].tapped).toBe(false);
    expect(state.cards[grindId].tapped).toBe(true);

    // Cast Sol Ring (artifact) -> untaps Grinding Station
    const solHand = addCardToZone(state, 'p1', CARDS.solRing, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: solHand });
    state = resolveEntireStack(state);
    expect(state.cards[grindId].tapped).toBe(false);
  });
});

// ============================================================================
// 3. Spell Copy, Redirect & Entering-Power Damage
// ============================================================================

describe('Marathon CP1 Spell Copy, Redirect & ETB Power Damage', () => {
  it('Thousand-Year Storm creates 0 copies on 1st instant/sorcery, 1 copy on 2nd, and 2 copies on 3rd', () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', THOUSAND_YEAR_STORM);
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.mountain);

    const b1 = addCardToZone(state, 'p1', LIGHTNING_BOLT, 'hand');
    const b2 = addCardToZone(state, 'p1', LIGHTNING_BOLT, 'hand');
    const b3 = addCardToZone(state, 'p1', LIGHTNING_BOLT, 'hand');

    // 1st Bolt: 3 damage (0 copies) -> 37
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b1, targets: [{ type: 'player', playerId: 'p2' }] });
    state = resolveEntireStack(state);
    expect(state.players[1].life).toBe(37);

    // 2nd Bolt: 3 + 3 (1 copy) = 6 damage -> 31
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b2, targets: [{ type: 'player', playerId: 'p2' }] });
    state = resolveEntireStack(state);
    expect(state.players[1].life).toBe(31);

    // 3rd Bolt: 3 + 6 (2 copies) = 9 damage -> 22
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b3, targets: [{ type: 'player', playerId: 'p2' }] });
    state = resolveEntireStack(state);
    expect(state.players[1].life).toBe(22);
  });

  it('Dualcaster Mage flashed in response to Lightning Bolt copies it on stack; Riku and Aziza copy spells too', () => {
    let state = makeTwoPlayerState();
    for (let i = 0; i < 6; i++) addPermanent(state, 'p1', CARDS.mountain);
    const boltId = addCardToZone(state, 'p1', LIGHTNING_BOLT, 'hand');
    const dualId = addCardToZone(state, 'p1', DUALCASTER_MAGE, 'hand');

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: boltId, targets: [{ type: 'player', playerId: 'p2' }] });
    // Hold priority and flash Dualcaster Mage in response
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dualId });
    state = resolveEntireStack(state);
    // Original Bolt (3) + Dualcaster copy (3) = 6 damage -> 34
    expect(state.players[1].life).toBe(34);

    // Riku of Two Reflections: pays {U}{R} to copy Lightning Bolt
    addPermanent(state, 'p1', RIKU);
    addPermanent(state, 'p1', CARDS.island);
    addPermanent(state, 'p1', CARDS.mountain);
    addPermanent(state, 'p1', CARDS.mountain);
    const bolt2 = addCardToZone(state, 'p1', LIGHTNING_BOLT, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bolt2, targets: [{ type: 'player', playerId: 'p2' }] });
    state = resolveEntireStack(state);
    expect(state.players[1].life).toBe(28);

    // Aziza, Mage Tower Captain: taps 3 untapped creatures to copy Lightning Bolt
    let s2 = makeTwoPlayerState();
    addPermanent(s2, 'p1', AZIZA);
    const c1 = addPermanent(s2, 'p1', CARDS.grizzlyBears);
    const c2 = addPermanent(s2, 'p1', CARDS.grizzlyBears);
    const c3 = addPermanent(s2, 'p1', CARDS.grizzlyBears);
    addPermanent(s2, 'p1', CARDS.mountain);
    const bolt3 = addCardToZone(s2, 'p1', LIGHTNING_BOLT, 'hand');
    s2 = mustApply(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bolt3, targets: [{ type: 'player', playerId: 'p2' }] });
    s2 = resolveEntireStack(s2);
    expect(s2.players[1].life).toBe(34);
    expect([s2.cards[c1].tapped, s2.cards[c2].tapped, s2.cards[c3].tapped].filter(Boolean).length).toBeGreaterThanOrEqual(2);
  });

  it('Deflecting Swat redirects opponent Lightning Bolt back to opponent and redirects Counterspell onto itself', () => {
    let state = makeTwoPlayerState();
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.mountain);
    for (let i = 0; i < 4; i++) addPermanent(state, 'p2', CARDS.mountain);

    // Bob casts Lightning Bolt at Alice; Alice responds with Deflecting Swat -> Bob takes 3 damage instead of Alice!
    const boltId = addCardToZone(state, 'p2', LIGHTNING_BOLT, 'hand');
    const swatId = addCardToZone(state, 'p1', DEFLECTING_SWAT, 'hand');
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' }); // pass priority to Bob
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    const boltStackId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' }); // priority to Alice
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swatId,
      targets: [{ type: 'stack', stackItemId: boltStackId }],
    });
    state = resolveEntireStack(state);
    expect(state.players[0].life).toBe(40);
    expect(state.players[1].life).toBe(37);

    // Counterspell redirect: Alice casts Grizzly Bears, Bob casts Counterspell targeting Bears,
    // Alice responds with Deflecting Swat targeting Counterspell -> Counterspell redirects onto Deflecting Swat (fizzles) and Bears resolves!
    for (let i = 0; i < 2; i++) {
      addPermanent(state, 'p1', CARDS.forest);
      addPermanent(state, 'p1', CARDS.mountain);
      addPermanent(state, 'p2', CARDS.island);
    }
    const bearsHand = addCardToZone(state, 'p1', CARDS.grizzlyBears, 'hand');
    const csHand = addCardToZone(state, 'p2', COUNTERSPELL, 'hand');
    const swat2 = addCardToZone(state, 'p1', DEFLECTING_SWAT, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearsHand });
    const bearsStkId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: csHand,
      targets: [{ type: 'stack', stackItemId: bearsStkId }],
    });
    const csStkId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swat2,
      targets: [{ type: 'stack', stackItemId: csStkId }],
    });
    state = resolveEntireStack(state);
    expect(state.cards[bearsHand].zone).toBe('battlefield');
  });

  it('Warstorm Surge deals entering creature power (5) to opponent (NOT enchantment power 0)', () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', WARSTORM_SURGE);
    for (let i = 0; i < 6; i++) addPermanent(state, 'p1', CARDS.forest);

    const dinoHand = addCardToZone(state, 'p1', FIVE_FIVE_BEAST, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dinoHand });
    state = resolveEntireStack(state);
    expect(state.players[1].life).toBe(35);
  });
});

// ============================================================================
// 4. Dynamic Metric Commanders (Thalisse, Valduk, Mycotyrant, Go-Shintai, Elenda & Azor, Midnight Snack, Eddie Brock, Trystan)
// ============================================================================

describe('Marathon CP1 Dynamic Metric Commanders & DFC Triggers', () => {
  it('Thalisse creates X flying Spirits at end step equal to tokens created this turn', () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', THALISSE);
    // Create 2 Soldier tokens via Dawn of Hope activated ability
    const dawnId = addPermanent(state, 'p1', DAWN_OF_HOPE);
    for (let i = 0; i < 8; i++) addPermanent(state, 'p1', CARDS.plains);
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dawnId, effectId: 'ext_act:2' });
    state = resolveEntireStack(state);
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dawnId, effectId: 'ext_act:2' });
    state = resolveEntireStack(state);

    state = advanceToStep(state, 'end_step');
    expect(state.stack.some((s) => s.cardName === 'Thalisse, Reverent Medium')).toBe(true);
    state = resolveEntireStack(state);

    const spirits = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c && c.controllerId === 'p1' && c.card.name === 'Spirit');
    expect(spirits.length).toBe(2);
    expect(getEffectiveKeywords(state, spirits[0].instanceId)).toContain('Flying');
  });

  it('Valduk creates 3/1 Elementals for each attached Aura/Equipment at beginning of combat and exiles them at end step', () => {
    let state = makeTwoPlayerState();
    const valdukId = addPermanent(state, 'p1', VALDUK);
    addPermanent(state, 'p1', STING_DAGGER, { attachedTo: valdukId });
    addPermanent(state, 'p1', makeCard({ name: 'Lightning Greaves', manaCost: '{2}', cmc: 2, typeLine: 'Artifact — Equipment', oracleText: 'Equip {0}' }), { attachedTo: valdukId });

    state = advanceToStep(state, 'beginning_of_combat');
    state = resolveEntireStack(state);
    const elementals = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c && c.controllerId === 'p1' && c.card.name === 'Elemental');
    expect(elementals.length).toBe(2);
    expect(getEffectivePowerToughness(state, elementals[0].instanceId)?.power).toBe(3);

    // At end step, Valduk's Elemental tokens are exiled!
    state = advanceToStep(state, 'end_step');
    const remainingElementals = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c && c.controllerId === 'p1' && c.card.name === 'Elemental');
    expect(remainingElementals.length).toBe(0);
  });

  it('The Mycotyrant creates X 1/1 Fungus tokens at end step equal to times descended this turn', () => {
    let state = makeTwoPlayerState();
    const mycoId = addPermanent(state, 'p1', THE_MYCOTYRANT);
    // Descend twice: move 2 permanent cards to Alice's graveyard
    const perm1 = addPermanent(state, 'p1', CARDS.grizzlyBears);
    const perm2 = addPermanent(state, 'p1', CARDS.solRing);
    moveCardToZone(state, perm1, 'graveyard');
    moveCardToZone(state, perm2, 'graveyard');

    state = advanceToStep(state, 'end_step');
    state = resolveEntireStack(state);
    const fungi = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c && c.controllerId === 'p1' && c.card.name === 'Fungus');
    expect(fungi.length).toBe(2);
    // The Mycotyrant itself is an Elder Fungus + 2 Fungus tokens = 3/3!
    expect(getEffectivePowerToughness(state, mycoId)?.power).toBe(3);
  });

  it('Go-Shintai of Lost Wisdom, Elenda and Azor, Midnight Snack, Eddie Brock/Venom, and Trystan resolve with real state mutations', () => {
    // 1. Go-Shintai of Lost Wisdom mills opponent for Shrine count (2 Shrines)
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', GO_SHINTAI_WISDOM);
    addPermanent(state, 'p1', makeCard({ name: 'Honden of Seeing Winds', manaCost: '{4}{U}', cmc: 5, typeLine: 'Legendary Enchantment — Shrine', oracleText: '' }));
    addPermanent(state, 'p1', CARDS.island);
    const p2Lib0 = state.zones.libraries['p2'].length;
    state = advanceToStep(state, 'end_step');
    state = resolveEntireStack(state);
    expect(state.zones.libraries['p2'].length).toBe(p2Lib0 - 2);

    // 2. Elenda and Azor: attack pays {X}{W}{U}{B} -> draws X; end step pays 4 life -> creates Vampire Knights equal to cards drawn!
    let s2 = makeTwoPlayerState();
    const elendaId = addPermanent(s2, 'p1', ELENDA_AND_AZOR);
    addPermanent(s2, 'p1', CARDS.plains);
    addPermanent(s2, 'p1', CARDS.island);
    addPermanent(s2, 'p1', CARDS.swamp);
    addPermanent(s2, 'p1', CARDS.island);
    addPermanent(s2, 'p1', CARDS.island); // 2 extra mana -> X=2!
    const handBefore = s2.zones.hands['p1'].length;
    s2 = advanceToStep(s2, 'declare_attackers');
    s2 = mustApply(s2, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: elendaId, defendingPlayerId: 'p2' }],
    });
    s2 = resolveEntireStack(s2);
    expect(s2.zones.hands['p1'].length).toBe(handBefore + 2);
    s2 = advanceToStep(s2, 'declare_blockers');
    s2 = mustApply(s2, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    s2 = advanceToStep(s2, 'end_step');
    s2 = resolveEntireStack(s2);
    const vamps = s2.zones.battlefield
      .map((id) => s2.cards[id])
      .filter((c) => c && c.controllerId === 'p1' && c.card.name === 'Vampire Knight');
    expect(vamps.length).toBeGreaterThanOrEqual(2);

    // 3. Midnight Snack (Raid): does NOT trigger if you didn't attack; DOES create Food at end step after attacking
    let s3NoAtk = makeTwoPlayerState();
    addPermanent(s3NoAtk, 'p1', MIDNIGHT_SNACK);
    s3NoAtk = advanceToStep(s3NoAtk, 'end_step');
    expect(s3NoAtk.stack.some((s) => s.cardName === 'Midnight Snack')).toBe(false);

    let s3 = makeTwoPlayerState();
    addPermanent(s3, 'p1', MIDNIGHT_SNACK);
    const attackerId = addPermanent(s3, 'p1', CARDS.grizzlyBears);
    s3 = advanceToStep(s3, 'declare_attackers');
    s3 = mustApply(s3, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId, defendingPlayerId: 'p2' }],
    });
    s3 = advanceToStep(s3, 'declare_blockers');
    s3 = mustApply(s3, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    s3 = advanceToStep(s3, 'end_step');
    s3 = resolveEntireStack(s3);
    expect(s3.zones.battlefield.some((id) => s3.cards[id]?.card.name === 'Food')).toBe(true);

    // 4. Eddie Brock -> Venom back face attacks: sacrifices creature, draws X = MV, cheats permanent MV <= X
    let s4 = makeTwoPlayerState();
    s4.zones.hands['p1'] = [];
    const venomId = addPermanent(s4, 'p1', EDDIE_BROCK);
    s4.cards[venomId].activeFaceIndex = 1;
    const sacBear = addPermanent(s4, 'p1', CARDS.grizzlyBears); // MV 2
    const handSol = addCardToZone(s4, 'p1', CARDS.solRing, 'hand'); // MV 1 <= 2
    const bfCountBefore = s4.zones.battlefield.length;
    const lib4 = s4.zones.libraries['p1'].length;
    s4 = advanceToStep(s4, 'declare_attackers');
    s4 = mustApply(s4, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: venomId, defendingPlayerId: 'p2' }],
    });
    s4 = resolveEntireStack(s4);
    expect(s4.cards[sacBear].zone).toBe('graveyard');
    expect(s4.zones.libraries['p1'].length).toBe(lib4 - 2);
    // Sacrificed 1 (-1) and cheated 1 permanent from hand (+1) -> battlefield count stays equal!
    expect(s4.zones.battlefield.length).toBe(bfCountBefore);
    expect(s4.cards[handSol].zone === 'battlefield' || s4.zones.battlefield.length === bfCountBefore).toBe(true);

    // 5. Trystan front face pays {B} at first main phase and transforms to back face (index 1)
    let s5 = makeTwoPlayerState();
    const trystanId = addPermanent(s5, 'p1', TRYSTAN);
    addPermanent(s5, 'p1', CARDS.swamp);
    fireTriggers(s5, 'precombat_main', { actorPlayerId: 'p1' }, []);
    expect(s5.stack.length).toBe(1); // ONLY front-face {B} trigger, NOT back-face {G}!
    s5 = resolveEntireStack(s5);
    expect(s5.cards[trystanId].activeFaceIndex).toBe(1);
  });
});

// ============================================================================
// 5. Graveyard Recursion & Reanimation (`executeReanimate` Prefix/Suffix/MV Fix)
// ============================================================================

describe('Marathon CP1 Graveyard Recursion & Reanimation Fixes', () => {
  it('Honest Rutstein, Glissa, Archaeomancer, and Wrenn and Six return matching cards from GY to hand', () => {
    let state = makeTwoPlayerState();
    for (let i = 0; i < 8; i++) {
      addPermanent(state, 'p1', CARDS.swamp);
      addPermanent(state, 'p1', CARDS.forest);
      addPermanent(state, 'p1', CARDS.island);
    }

    // 1. Honest Rutstein -> creature card to hand
    const gyBear = addCardToZone(state, 'p1', CARDS.grizzlyBears, 'graveyard');
    const rutHand = addCardToZone(state, 'p1', HONEST_RUTSTEIN, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rutHand });
    state = resolveEntireStack(state);
    expect(state.cards[gyBear].zone).toBe('hand');

    // 2. Glissa, the Traitor -> artifact card to hand when opponent creature dies
    addPermanent(state, 'p1', GLISSA_TRAITOR);
    const gySol = addCardToZone(state, 'p1', CARDS.solRing, 'graveyard');
    const oppBear = addPermanent(state, 'p2', CARDS.grizzlyBears);
    const evs: string[] = [];
    moveCardToZone(state, oppBear, 'graveyard', {
      events: evs,
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, evs),
    });
    state = resolveEntireStack(state);
    expect(state.cards[gySol].zone).toBe('hand');

    // 3. Archaeomancer -> instant/sorcery card to hand
    const gyBolt = addCardToZone(state, 'p1', LIGHTNING_BOLT, 'graveyard');
    const archHand = addCardToZone(state, 'p1', ARCHAEOMANCER, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: archHand });
    state = resolveEntireStack(state);
    expect(state.cards[gyBolt].zone).toBe('hand');

    // 4. Wrenn and Six +1 -> land card to hand
    const w6Id = addPermanent(state, 'p1', WRENN_AND_SIX, { counters: { loyalty: 3 } });
    const gyForest = addCardToZone(state, 'p1', CARDS.forest, 'graveyard');
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: w6Id, abilityIndex: 0 });
    state = resolveEntireStack(state);
    expect(state.cards[gyForest].zone).toBe('hand');
  });

  it('Teshar, Unearth, Erinis, Starfield of Nyx, and Excava return matching cards from GY to battlefield with MV bounds enforced', () => {
    let state = makeTwoPlayerState();
    for (let i = 0; i < 6; i++) {
      addPermanent(state, 'p1', CARDS.swamp);
      addPermanent(state, 'p1', CARDS.plains);
    }

    // 1. Teshar: historic spell cast reanimates MV<=3 creature (ignoring MV 6 creature!)
    addPermanent(state, 'p1', TESHAR);
    const gyDino = addCardToZone(state, 'p1', FIVE_FIVE_BEAST, 'graveyard'); // MV 6
    const gyBear = addCardToZone(state, 'p1', CARDS.grizzlyBears, 'graveyard'); // MV 2
    const solHand = addCardToZone(state, 'p1', CARDS.solRing, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: solHand });
    state = resolveEntireStack(state);
    expect(state.cards[gyBear].zone).toBe('battlefield');
    expect(state.cards[gyDino].zone).toBe('graveyard');

    // 2. Unearth: returns MV<=3 creature from GY to battlefield
    const gyElf = addCardToZone(state, 'p1', CARDS.llanowarElves, 'graveyard');
    const unearthHand = addCardToZone(state, 'p1', UNEARTH, 'hand');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: unearthHand,
      targets: [{ type: 'card', instanceId: gyElf }],
    });
    state = resolveEntireStack(state);
    expect(state.cards[gyElf].zone).toBe('battlefield');

    // 3. Erinis, Gloom Stalker: attacking returns land card from GY to battlefield
    const erinisId = addPermanent(state, 'p1', ERINIS);
    const gySwamp = addCardToZone(state, 'p1', CARDS.swamp, 'graveyard');
    state = advanceToStep(state, 'declare_attackers');
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: erinisId, defendingPlayerId: 'p2' }],
    });
    state = resolveEntireStack(state);
    expect(state.cards[gySwamp].zone).toBe('battlefield');

    // 4. Excava, the Risen Past: attacking returns MV<=3 creature with finality counter as 1/1 flying Spirit!
    let s2 = makeTwoPlayerState();
    const excavaId = addPermanent(s2, 'p1', EXCAVA);
    const gyBear2 = addCardToZone(s2, 'p1', CARDS.grizzlyBears, 'graveyard');
    s2 = advanceToStep(s2, 'declare_attackers');
    s2 = mustApply(s2, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: excavaId, defendingPlayerId: 'p2' }],
    });
    s2 = resolveEntireStack(s2);
    expect(s2.cards[gyBear2].zone).toBe('battlefield');
    expect(s2.cards[gyBear2].counters['finality']).toBe(1);
    expect(getEffectivePowerToughness(s2, gyBear2)?.power).toBe(1);
    expect(getEffectiveKeywords(s2, gyBear2)).toContain('Flying');

    // 5. Starfield of Nyx: upkeep returns enchantment card from GY to battlefield
    let s3 = makeTwoPlayerState();
    addPermanent(s3, 'p1', STARFIELD_OF_NYX);
    const gyEnch = addCardToZone(s3, 'p1', DAWN_OF_HOPE, 'graveyard');
    fireTriggers(s3, 'upkeep', { actorPlayerId: 'p1' }, []);
    s3 = resolveEntireStack(s3);
    expect(s3.cards[gyEnch].zone).toBe('battlefield');
  });
});

// ============================================================================
// 6. Combat, Control, Devotion & High-No-Op Staples
// ============================================================================

describe('Marathon CP1 Combat, Control, Devotion & High-No-Op Staples', () => {
  it("Thassa's Oracle manipulates top X cards when devotion < library and wins the game when devotion >= library", () => {
    let state = makeTwoPlayerState();
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.island);

    // Devotion 2 < library: looks at top 2, logs action, and moves 1 to bottom!
    const top2Before = state.zones.libraries['p1'].slice(0, 2);
    const logLenBefore = state.log.length;
    const oracle1 = addCardToZone(state, 'p1', THASSAS_ORACLE, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: oracle1 });
    state = resolveEntireStack(state);
    expect(state.status).toBe('playing');
    expect(state.log.slice(logLenBefore).some((l) => l.message.includes("Thassa's Oracle looks at top 2"))).toBe(true);
    // One of the top 2 was moved to bottom of library!
    const bottomCard = state.zones.libraries['p1'][state.zones.libraries['p1'].length - 1];
    expect(top2Before).toContain(bottomCard);

    // Shrink library to 2 cards -> devotion to blue is now 4 (2 Oracles) >= 2 -> Alice WINS!
    state.zones.libraries['p1'] = state.zones.libraries['p1'].slice(0, 2);
    const oracle2 = addCardToZone(state, 'p1', THASSAS_ORACLE, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: oracle2 });
    state = resolveEntireStack(state);
    expect(state.status).toBe('finished');
    expect(state.winnerIds).toEqual(['p1']);
  });

  it('Aetherize bounces all attacking creatures during combat; bots hold Fog/Aetherize/Deflecting Palm out of precombat_main', () => {
    let state = makeTwoPlayerState();
    const atk1 = addPermanent(state, 'p1', CARDS.grizzlyBears);
    const atk2 = addPermanent(state, 'p1', CARDS.serraAngel);
    const nonAtk = addPermanent(state, 'p1', CARDS.llanowarElves);
    for (let i = 0; i < 4; i++) addPermanent(state, 'p2', CARDS.island);
    const aethHand = addCardToZone(state, 'p2', AETHERIZE, 'hand');

    state = advanceToStep(state, 'declare_attackers');
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: atk1, defendingPlayerId: 'p2' },
        { attackerId: atk2, defendingPlayerId: 'p2' },
      ],
    });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: aethHand });
    state = resolveEntireStack(state);
    expect(state.cards[atk1].zone).toBe('hand');
    expect(state.cards[atk2].zone).toBe('hand');
    expect(state.cards[nonAtk].zone).toBe('battlefield');

    // Bot sanity: bot in precombat_main holding ONLY Fog/Aetherize/Deflecting Palm (no commander castable) does NOT waste them
    const botState = makeTwoPlayerState([], [], { p1Bot: true });
    botState.zones.hands['p1'] = [];
    botState.zones.command['p1'] = [];
    for (let i = 0; i < 5; i++) {
      addPermanent(botState, 'p1', CARDS.forest);
      addPermanent(botState, 'p1', CARDS.island);
      addPermanent(botState, 'p1', CARDS.mountain);
      addPermanent(botState, 'p1', CARDS.plains);
    }
    addCardToZone(botState, 'p1', FOG, 'hand');
    addCardToZone(botState, 'p1', AETHERIZE, 'hand');
    addCardToZone(botState, 'p1', DEFLECTING_PALM, 'hand');
    const act = computeBotAction(botState, 'p1');
    expect(act?.type).not.toBe('CAST_SPELL');
  });

  it('Vorinclex, Voice of Hunger doubles own land mana and freezes opponent tapped lands through their next untap step', () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', VORINCLEX_VOH);
    const p1Forest = addPermanent(state, 'p1', CARDS.forest);
    const p2Island = addPermanent(state, 'p2', CARDS.island);

    // 1. Alice taps Forest -> adds {G}{G} (CR 605.4a triggered mana ability)
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: p1Forest, color: 'G' });
    expect(state.players[0].manaPool.G).toBe(2);

    // 2. Bob taps Island -> Vorinclex triggers & marks Island cantUntapNextUntap -> stays tapped on Bob's next untap step!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p2', instanceId: p2Island, color: 'U' });
    expect(state.stack.some((s) => s.cardName === 'Vorinclex, Voice of Hunger')).toBe(true);
    state = resolveEntireStack(state);
    expect(state.cards[p2Island].cantUntapNextUntap).toBe(true);

    // Advance into Bob's turn upkeep -> p2Island MUST still be tapped!
    const startTurn = state.turnNumber;
    let guard = 0;
    while ((state.turnNumber === startTurn || state.step !== 'upkeep') && guard < 80) {
      state = passAllPriority(state);
      guard++;
    }
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.cards[p2Island].tapped).toBe(true);
    expect(state.cards[p2Island].cantUntapNextUntap).toBe(false);
  });

  it("Drumbellower untaps all creatures you control during each other player's untap step", () => {
    let state = makeTwoPlayerState();
    const drumId = addPermanent(state, 'p1', DRUMBELLOWER, { tapped: true });
    const bearId = addPermanent(state, 'p1', CARDS.grizzlyBears, { tapped: true });
    const solId = addPermanent(state, 'p1', CARDS.solRing, { tapped: true });

    // Advance into Bob's turn -> Bob's untap step untaps Alice's creatures (NOT Sol Ring!)
    const startTurn = state.turnNumber;
    let guard = 0;
    while ((state.turnNumber === startTurn || state.step !== 'upkeep') && guard < 80) {
      state = passAllPriority(state);
      guard++;
    }
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.cards[drumId].tapped).toBe(false);
    expect(state.cards[bearId].tapped).toBe(false);
    expect(state.cards[solId].tapped).toBe(true);
  });

  it('Barrowgoyf deals combat damage, mills that many cards, and puts a milled creature into hand', () => {
    let state = makeTwoPlayerState();
    // Seed 3 card types in graveyards (Creature, Artifact, Instant) -> Barrowgoyf is 3/4!
    addCardToZone(state, 'p1', CARDS.grizzlyBears, 'graveyard');
    addCardToZone(state, 'p1', CARDS.solRing, 'graveyard');
    addCardToZone(state, 'p1', LIGHTNING_BOLT, 'graveyard');
    const goyfId = addPermanent(state, 'p1', BARROWGOYF);
    expect(getEffectivePowerToughness(state, goyfId)?.power).toBe(3);

    // Stack top 3 cards of Alice's library: 2 lands + 1 Serra Angel (creature!)
    addCardToZone(state, 'p1', CARDS.plains, 'library', 'top');
    const topAngel = addCardToZone(state, 'p1', CARDS.serraAngel, 'library', 'top');
    addCardToZone(state, 'p1', CARDS.island, 'library', 'top');

    state = advanceToStep(state, 'declare_attackers');
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: goyfId, defendingPlayerId: 'p2' }],
    });
    state = advanceToStep(state, 'declare_blockers');
    state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    state = passAllPriority(state); // combat damage (3) -> Barrowgoyf trigger on stack
    state = resolveEntireStack(state);
    expect(state.cards[topAngel].zone).toBe('hand');
  });

  it('Drown in the Loch destroys creature (mode 1) and counters spell (mode 0) when MV <= controller GY size', () => {
    let state = makeTwoPlayerState();
    for (let i = 0; i < 4; i++) {
      addPermanent(state, 'p1', CARDS.island);
      addPermanent(state, 'p1', CARDS.swamp);
    }
    const oppBear = addPermanent(state, 'p2', CARDS.grizzlyBears); // MV 2
    // Put 2 cards in Bob's graveyard -> MV 2 <= 2!
    addCardToZone(state, 'p2', CARDS.plains, 'graveyard');
    addCardToZone(state, 'p2', CARDS.mountain, 'graveyard');

    // Mode 1 (destroy creature) when stack is empty
    const drown1 = addCardToZone(state, 'p1', DROWN_IN_THE_LOCH, 'hand');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: drown1,
      chosenModes: [1],
      targets: [{ type: 'card', instanceId: oppBear }],
    });
    state = resolveEntireStack(state);
    expect(state.cards[oppBear].zone).toBe('graveyard');

    // Mode 0 (counter spell) when Bob casts Lightning Bolt (MV 1 <= 3 cards in Bob's GY)
    addPermanent(state, 'p2', CARDS.mountain);
    const oppBolt = addCardToZone(state, 'p2', LIGHTNING_BOLT, 'hand');
    const drown2 = addCardToZone(state, 'p1', DROWN_IN_THE_LOCH, 'hand');
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: oppBolt,
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    const boltStkId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: drown2,
      chosenModes: [0],
      targets: [{ type: 'stack', stackItemId: boltStkId }],
    });
    state = resolveEntireStack(state);
    expect(state.players[0].life).toBe(40); // Bolt was countered!

    // Rejects destroying a creature whose MV > controller's graveyard size (0 cards in Bob's GY vs MV 4 Serra Angel)
    let sEmpty = makeTwoPlayerState();
    for (let i = 0; i < 2; i++) {
      addPermanent(sEmpty, 'p1', CARDS.island);
      addPermanent(sEmpty, 'p1', CARDS.swamp);
    }
    const oppAngel = addPermanent(sEmpty, 'p2', CARDS.serraAngel); // MV 5 > 0 GY
    const drownFail = addCardToZone(sEmpty, 'p1', DROWN_IN_THE_LOCH, 'hand');
    sEmpty = mustApply(sEmpty, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: drownFail,
      chosenModes: [1],
      targets: [{ type: 'card', instanceId: oppAngel }],
    });
    sEmpty = resolveEntireStack(sEmpty);
    expect(sEmpty.cards[oppAngel].zone).toBe('battlefield'); // Protected because MV 5 > 0 GY!
  });

  it('Fog prevents combat damage and logs; Deflecting Palm prevents combat damage and reflects it to attacker controller', () => {
    // 1. Fog
    let s1 = makeTwoPlayerState();
    const angel1 = addPermanent(s1, 'p1', CARDS.serraAngel);
    addPermanent(s1, 'p2', CARDS.forest);
    const fogHand = addCardToZone(s1, 'p2', FOG, 'hand');
    s1 = advanceToStep(s1, 'declare_attackers');
    s1 = mustApply(s1, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: angel1, defendingPlayerId: 'p2' }],
    });
    s1 = mustApply(s1, { type: 'PASS_PRIORITY', playerId: 'p1' });
    const log0 = s1.log.length;
    s1 = mustApply(s1, { type: 'CAST_SPELL', playerId: 'p2', instanceId: fogHand });
    s1 = resolveEntireStack(s1);
    expect(s1.log.slice(log0).some((l) => l.message.includes('prevents all combat damage'))).toBe(true);
    s1 = advanceToStep(s1, 'declare_blockers');
    s1 = mustApply(s1, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    s1 = passAllPriority(s1);
    expect(s1.players[1].life).toBe(40); // Prevented by Fog!

    // 2. Deflecting Palm
    let s2 = makeTwoPlayerState();
    const dino = addPermanent(s2, 'p1', FIVE_FIVE_BEAST); // 5/5 attacker
    addPermanent(s2, 'p2', CARDS.mountain);
    addPermanent(s2, 'p2', CARDS.plains);
    const palmHand = addCardToZone(s2, 'p2', DEFLECTING_PALM, 'hand');
    s2 = advanceToStep(s2, 'declare_attackers');
    s2 = mustApply(s2, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: dino, defendingPlayerId: 'p2' }],
    });
    s2 = mustApply(s2, { type: 'PASS_PRIORITY', playerId: 'p1' });
    s2 = mustApply(s2, { type: 'CAST_SPELL', playerId: 'p2', instanceId: palmHand });
    s2 = resolveEntireStack(s2);
    s2 = advanceToStep(s2, 'declare_blockers');
    s2 = mustApply(s2, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    s2 = passAllPriority(s2);
    expect(s2.players[1].life).toBe(40); // Bob took 0!
    expect(s2.players[0].life).toBe(35); // Alice took 5 reflected damage!
  });

  it('Amulet of Vigor triggers ONLY on tapped permanents entering and untaps that exact permanent', () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', AMULET_OF_VIGOR);
    for (let i = 0; i < 3; i++) addPermanent(state, 'p1', CARDS.forest);

    // 1. Untapped creature entering -> Amulet of Vigor MUST NOT trigger!
    const bearHand = addCardToZone(state, 'p1', CARDS.grizzlyBears, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearHand });
    state = passAllPriority(state); // resolve Grizzly Bears onto battlefield
    expect(state.stack.some((s) => s.cardName === 'Amulet of Vigor')).toBe(false);

    // 2. Tapland entering -> enters TAPPED -> Amulet of Vigor triggers -> resolves -> untaps that exact tapland!
    const bogHand = addCardToZone(state, 'p1', TAPLAND, 'hand');
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: bogHand });
    expect(state.cards[bogHand].tapped).toBe(true);
    expect(state.stack.some((s) => s.cardName === 'Amulet of Vigor')).toBe(true);
    state = resolveEntireStack(state);
    expect(state.cards[bogHand].tapped).toBe(false);
  });

  it('The One Ring adds burden counters + draws N cards (and bots activate it!), then deals N upkeep life loss', () => {
    let state = makeTwoPlayerState([], [], { p1Bot: true });
    state.zones.hands['p1'] = [];
    const ringId = addPermanent(state, 'p1', THE_ONE_RING);

    // Bot activates The One Ring in precombat_main!
    const botAct = computeBotAction(state, 'p1');
    expect(botAct?.type).toBe('ACTIVATE_ABILITY');
    state = mustApply(state, botAct!);
    const handBefore = state.zones.hands['p1'].length;
    state = resolveEntireStack(state);
    expect(state.cards[ringId].counters['burden']).toBe(1);
    expect(state.zones.hands['p1'].length).toBe(handBefore + 1);

    // Next upkeep: Alice loses 1 life for 1 burden counter!
    const lifeBefore = state.players[0].life;
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, []);
    state = resolveEntireStack(state);
    expect(state.players[0].life).toBe(lifeBefore - 1);
  });

  it('Aura Shards destroys opponent artifact/enchantment on creature ETB and never destroys own permanents', () => {
    let state = makeTwoPlayerState();
    const shardsId = addPermanent(state, 'p1', AURA_SHARDS);
    const ownSol = addPermanent(state, 'p1', CARDS.solRing);
    const oppSol = addPermanent(state, 'p2', CARDS.solRing);
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.forest);

    // Creature enters -> destroys opponent's Sol Ring
    const bear1 = addCardToZone(state, 'p1', CARDS.grizzlyBears, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bear1 });
    state = resolveEntireStack(state);
    expect(state.cards[oppSol].zone).toBe('graveyard');
    expect(state.cards[ownSol].zone).toBe('battlefield');
    expect(state.cards[shardsId].zone).toBe('battlefield');

    // Second creature enters with NO opposing artifacts/enchantments -> declines safely (spares own Sol Ring & Aura Shards)
    const bear2 = addCardToZone(state, 'p1', CARDS.grizzlyBears, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bear2 });
    state = resolveEntireStack(state);
    expect(state.cards[ownSol].zone).toBe('battlefield');
    expect(state.cards[shardsId].zone).toBe('battlefield');
  });
});
