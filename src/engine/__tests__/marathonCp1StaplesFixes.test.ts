import { describe, expect, it } from 'vitest';
import type { CardData, GameState } from '@/types';
import { computeBotAction } from '../bot';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import { getEligibleBlockers } from '../combat';
import { compileCard } from '../compiler';
import { executeDynamicScriptedHandler } from '../dynamicRuntime';
import { drawCardsForPlayer, fireTriggers, getRequiredTargetKind } from '../effects';
import { evaluateCardCharacteristics } from '../layers';
import { applyAction, createGame, getLegalActions } from '../reducer';
import { moveCardToZone, runStateBasedActions, setInternalTag } from '../sba';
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

function resolveEntireStack(state: GameState, maxPasses = 40): GameState {
  let cur = state;
  let guard = 0;
  while (cur.stack.length > 0 && cur.status === 'playing' && guard < maxPasses) {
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

    // 2. Overload cast REQUIRES {4}{R} — rejected with only 1 untapped Mountain!
    const oppSol3 = addPermanent(state, 'p2', CARDS.solRing);
    const v2 = addCardToZone(state, 'p1', VANDALBLAST, 'hand');
    const overloadUnderfunded = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: v2,
    });
    expect(overloadUnderfunded.ok).toBe(false);
    expect(state.cards[v2].zone).toBe('hand');
    expect(state.cards[oppSol2].zone).toBe('battlefield');

    // Supply 4 more untapped Mountains (total 5 red sources >= {4}{R}) -> Overload succeeds and destroys ALL opposing artifacts while sparing ownSol!
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.mountain);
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

  it("Well of Lost Dreams, Dawn of Hope, and Mind's Eye auto-tap mana, respect caps, and decline at 0 mana", () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', WELL_OF_LOST_DREAMS);
    addPermanent(state, 'p1', DAWN_OF_HOPE);
    addPermanent(state, 'p1', MINDS_EYE);
    const plainsIds: string[] = [];
    for (let i = 0; i < 6; i++) plainsIds.push(addPermanent(state, 'p1', CARDS.plains));

    const p1HandBefore = state.zones.hands['p1'].length;
    const salveId = addCardToZone(state, 'p1', LIFE_GAIN_SPELL, 'hand');
    // Cast Healing Salve (gain 3 life) -> triggers Well of Lost Dreams (pay up to 3, draw 3) AND Dawn of Hope (pay 2, draw 1)
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: salveId });
    state = resolveEntireStack(state);
    // 6 lands - 1 (Salve) = 5 untapped lands -> 3 paid for Well (draw 3) + 2 paid for Dawn of Hope (draw 1) = +4 cards, ALL 6 tapped!
    expect(state.zones.hands['p1'].length).toBe(p1HandBefore + 4);
    expect(plainsIds.filter((id) => state.cards[id].tapped).length).toBe(6);

    // Negative check: with 0 untapped lands, healing again pays 0 and draws 0 for both Well & Dawn of Hope!
    const handAtZeroMana = state.zones.hands['p1'].length;
    state.players[0].manaPool.W = 1; // just enough for Salve, 0 left over
    const salve2 = addCardToZone(state, 'p1', LIFE_GAIN_SPELL, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: salve2 });
    state = resolveEntireStack(state);
    expect(state.zones.hands['p1'].length).toBe(handAtZeroMana);

    // Well of Lost Dreams X cap check: 5 untapped lands, gain 3 life -> pays ONLY 3 (leaves 2 untapped!) and draws 3!
    let sWell = makeTwoPlayerState();
    addPermanent(sWell, 'p1', WELL_OF_LOST_DREAMS);
    const wellPlains: string[] = [];
    for (let i = 0; i < 6; i++) wellPlains.push(addPermanent(sWell, 'p1', CARDS.plains));
    const handWell0 = sWell.zones.hands['p1'].length;
    const salveWell = addCardToZone(sWell, 'p1', LIFE_GAIN_SPELL, 'hand');
    sWell = mustApply(sWell, { type: 'CAST_SPELL', playerId: 'p1', instanceId: salveWell });
    sWell = resolveEntireStack(sWell);
    expect(sWell.zones.hands['p1'].length).toBe(handWell0 + 3);
    expect(wellPlains.filter((id) => sWell.cards[id].tapped).length).toBe(4); // 1 for Salve + 3 for Well (2 untouched!)

    // Now test Mind's Eye: pays {1} and taps Island on opp draw, and declines at 0 mana on next opp draw!
    state.zones.hands['p1'] = state.zones.hands['p1'].slice(0, 4);
    state.zones.hands['p2'] = state.zones.hands['p2'].slice(0, 4);
    const eyeIsland = addPermanent(state, 'p1', CARDS.island);
    const handBeforeOppDraw = state.zones.hands['p1'].length;
    const startTurn = state.turnNumber;
    let guard = 0;
    while ((state.turnNumber === startTurn || state.step !== 'precombat_main') && guard < 80) {
      state = passAllPriority(state);
      guard++;
    }
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.zones.hands['p1'].length).toBe(handBeforeOppDraw + 1);
    expect(state.cards[eyeIsland].tapped).toBe(true);

    // Mind's Eye at 0 mana: Bob draws another card -> Alice cannot pay {1} -> draws 0!
    const handZeroEye = state.zones.hands['p1'].length;
    drawCardsForPlayer(state, 'p2', 1, []);
    state = resolveEntireStack(state);
    expect(state.zones.hands['p1'].length).toBe(handZeroEye);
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

    // 3. Nether Traitor IN GRAVEYARD triggers when another own creature dies, pays {B}, taps Swamp, and returns to battlefield!
    moveCardToZone(state, traitorBf, 'graveyard', { events: evs });
    expect(state.cards[traitorBf].zone).toBe('graveyard');
    const untappedSwampsBefore = state.zones.battlefield.filter(
      (id) => state.cards[id]?.card.name === 'Swamp' && !state.cards[id].tapped
    ).length;
    const bear2 = addPermanent(state, 'p1', CARDS.grizzlyBears);
    moveCardToZone(state, bear2, 'graveyard', {
      events: evs,
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, evs),
    });
    expect(state.stack.some((s) => s.cardName === 'Nether Traitor')).toBe(true);
    state = resolveEntireStack(state);
    expect(state.cards[traitorBf].zone).toBe('battlefield');
    const untappedSwampsAfter = state.zones.battlefield.filter(
      (id) => state.cards[id]?.card.name === 'Swamp' && !state.cards[id].tapped
    ).length;
    expect(untappedSwampsAfter).toBe(untappedSwampsBefore - 1);

    // 4. Nether Traitor IN GRAVEYARD with 0 mana declines and stays in graveyard!
    moveCardToZone(state, traitorBf, 'graveyard', { events: evs });
    for (const id of state.zones.battlefield) {
      if (state.cards[id]?.controllerId === 'p1') state.cards[id].tapped = true;
    }
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const bear3 = addPermanent(state, 'p1', CARDS.grizzlyBears);
    moveCardToZone(state, bear3, 'graveyard', {
      events: evs,
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, evs),
    });
    state = resolveEntireStack(state);
    expect(state.cards[traitorBf].zone).toBe('graveyard');

    // 5. CR 113.6m simultaneous SBA death: Nether Traitor + Grizzly Bears dying TOGETHER MUST NOT trigger Nether Traitor from GY!
    let sSim = makeTwoPlayerState();
    addPermanent(sSim, 'p1', CARDS.swamp);
    const simTraitor = addPermanent(sSim, 'p1', NETHER_TRAITOR);
    const simBear = addPermanent(sSim, 'p1', CARDS.grizzlyBears);
    sSim.cards[simTraitor].damageMarked = 5;
    sSim.cards[simBear].damageMarked = 5;
    const simEvs: string[] = [];
    runStateBasedActions(sSim, simEvs, (deadId, deadCtrl, prevFace) =>
      fireTriggers(sSim, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, simEvs)
    );
    expect(sSim.cards[simTraitor].zone).toBe('graveyard');
    expect(sSim.stack.some((s) => s.cardName === 'Nether Traitor')).toBe(false);
  });

  it('Blasting Station and Grinding Station activate via ACTIVATE_ABILITY (sacrifice cost + damage/mill) and untap on creature/artifact ETB', () => {
    let state = makeTwoPlayerState();
    const blastId = addPermanent(state, 'p1', BLASTING_STATION);
    const grindId = addPermanent(state, 'p1', GRINDING_STATION);
    const sacBear = addPermanent(state, 'p1', CARDS.grizzlyBears);
    const sacSol = addPermanent(state, 'p1', CARDS.solRing);
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.forest);

    // 1. Activate Blasting Station via ACTIVATE_ABILITY -> taps, sacrifices Grizzly Bears, deals 1 damage to Bob!
    expect(getLegalActions(state, 'p1').activatablePermanentIds).toContain(blastId);
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: blastId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(state.cards[blastId].tapped).toBe(true);
    expect(state.cards[sacBear].zone).toBe('graveyard');
    state = resolveEntireStack(state);
    expect(state.players[1].life).toBe(39);

    // 2. Activate Grinding Station via ACTIVATE_ABILITY -> taps, sacrifices Sol Ring (not self!), mills Bob 3!
    const bobLibBefore = state.zones.libraries['p2'].length;
    expect(getLegalActions(state, 'p1').activatablePermanentIds).toContain(grindId);
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: grindId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(state.cards[grindId].tapped).toBe(true);
    expect(state.cards[sacSol].zone).toBe('graveyard');
    state = resolveEntireStack(state);
    expect(state.zones.libraries['p2'].length).toBe(bobLibBefore - 3);

    // 3. Cast Grizzly Bears (creature) -> untaps Blasting Station (Grinding Station stays tapped!)
    const bearHand = addCardToZone(state, 'p1', CARDS.grizzlyBears, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearHand });
    state = resolveEntireStack(state);
    expect(state.cards[blastId].tapped).toBe(false);
    expect(state.cards[grindId].tapped).toBe(true);

    // 4. Cast Sol Ring (artifact) -> untaps Grinding Station cleanly with zero loop!
    const solHand = addCardToZone(state, 'p1', CARDS.solRing, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: solHand });
    state = resolveEntireStack(state);
    expect(state.cards[grindId].tapped).toBe(false);
    expect(state.stack.length).toBe(0);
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
    // Put non-permanents (Lightning Bolts) on top of library so handSol is guaranteed to be the cheated permanent!
    addCardToZone(s4, 'p1', LIGHTNING_BOLT, 'library', 'top');
    addCardToZone(s4, 'p1', LIGHTNING_BOLT, 'library', 'top');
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
    // Explicitly assert handSol entered the battlefield (no tautology!)
    expect(s4.cards[handSol].zone).toBe('battlefield');
    expect(s4.zones.battlefield.length).toBe(bfCountBefore);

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

    // 4. Excava, the Risen Past: attacking returns MV<=3 creature with finality counter as 1/1 flying Spirit,
    // Layer 4 grants Spirit subtype, and CR 122.1h finality counter EXILES it if it would die!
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
    expect(evaluateCardCharacteristics(s2, gyBear2)?.subtypes).toContain('Spirit');
    // CR 122.1h: dying with a finality counter exiles it instead of putting it into graveyard!
    moveCardToZone(s2, gyBear2, 'graveyard');
    expect(s2.cards[gyBear2].zone).toBe('exile');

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

    // Advance into Bob's 1st untap/upkeep -> p2Island MUST still be tapped & cantUntapNextUntap cleared!
    state.zones.hands['p1'] = state.zones.hands['p1'].slice(0, 4);
    state.zones.hands['p2'] = state.zones.hands['p2'].slice(0, 4);
    const startTurn = state.turnNumber;
    let guard = 0;
    while ((state.turnNumber === startTurn || state.step !== 'upkeep') && guard < 80) {
      state = passAllPriority(state);
      guard++;
    }
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.cards[p2Island].tapped).toBe(true);
    expect(state.cards[p2Island].cantUntapNextUntap).toBe(false);

    // Advance to Bob's 2nd untap/upkeep -> p2Island MUST now untap cleanly!
    state.zones.hands['p1'] = state.zones.hands['p1'].slice(0, 4);
    state.zones.hands['p2'] = state.zones.hands['p2'].slice(0, 4);
    const turnBob1 = state.turnNumber;
    guard = 0;
    while ((state.turnNumber < turnBob1 + 2 || state.step !== 'upkeep') && guard < 160) {
      state = passAllPriority(state);
      guard++;
    }
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.cards[p2Island].tapped).toBe(false);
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

    // Rejects destroying a creature whose MV > controller's graveyard size (0 cards in Bob's GY vs MV 5 Serra Angel)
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

    // Mode 0 negative test: rejects countering a spell whose MV (2) > controller's graveyard size (0)!
    sEmpty.zones.hands['p1'] = sEmpty.zones.hands['p1'].slice(0, 4);
    sEmpty.zones.hands['p2'] = sEmpty.zones.hands['p2'].slice(0, 4);
    addPermanent(sEmpty, 'p1', CARDS.island);
    addPermanent(sEmpty, 'p1', CARDS.swamp);
    addPermanent(sEmpty, 'p2', CARDS.forest);
    addPermanent(sEmpty, 'p2', CARDS.forest);
    const p2BearHand = addCardToZone(sEmpty, 'p2', CARDS.grizzlyBears, 'hand'); // MV 2
    const drownFailCounter = addCardToZone(sEmpty, 'p1', DROWN_IN_THE_LOCH, 'hand');
    // Advance to Bob's turn so Bob can cast sorcery-speed Grizzly Bears
    const t0 = sEmpty.turnNumber;
    let g0 = 0;
    while ((sEmpty.turnNumber === t0 || sEmpty.step !== 'precombat_main') && g0 < 80) {
      sEmpty = passAllPriority(sEmpty);
      g0++;
    }
    sEmpty = mustApply(sEmpty, { type: 'CAST_SPELL', playerId: 'p2', instanceId: p2BearHand });
    const bearStkId = sEmpty.stack[sEmpty.stack.length - 1].id;
    sEmpty = mustApply(sEmpty, { type: 'PASS_PRIORITY', playerId: 'p2' });
    sEmpty = mustApply(sEmpty, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: drownFailCounter,
      chosenModes: [0],
      targets: [{ type: 'stack', stackItemId: bearStkId }],
    });
    sEmpty = resolveEntireStack(sEmpty);
    expect(sEmpty.cards[p2BearHand].zone).toBe('battlefield'); // NOT countered because MV 2 > 0 GY!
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

// ============================================================================
// 7. Round 1 Adversarial Audit Regressions (All 20 Review Findings!)
// ============================================================================

describe('Marathon CP1 Round 1 Adversarial Audit Regressions', () => {
  it('3-player Mindcrank: lethal elimination of P2 does NOT fall back to mill P3', () => {
    const mkDeck = (name: string) =>
      makeSimpleDeck(name, CARDS.aesi, [
        { card: CARDS.mountain, quantity: 10 },
        { card: CARDS.island, quantity: 10 },
        { card: CARDS.grizzlyBears, quantity: 8 },
      ]);
    let state = createGame({
      gameId: 'cp1-mindcrank-3p',
      rngSeed: 42,
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: mkDeck('P1') },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: mkDeck('P2') },
        { id: 'p3', uid: 'u3', name: 'Carol', deck: mkDeck('P3') },
      ],
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main');
    addPermanent(state, 'p1', MINDCRANK);
    addPermanent(state, 'p1', CARDS.mountain);
    // Drop Bob to 3 life so Lightning Bolt kills Bob (eliminated by SBA BEFORE Mindcrank trigger resolves!)
    state.players[1].life = 3;
    const p3LibBefore = state.zones.libraries['p3'].length;
    const boltId = addCardToZone(state, 'p1', LIGHTNING_BOLT, 'hand');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    state = resolveEntireStack(state);
    expect(state.players[1].eliminated).toBe(true);
    expect(state.players[2].eliminated).toBe(false);
    // Carol MUST NOT be milled when Bob is already eliminated!
    expect(state.zones.libraries['p3'].length).toBe(p3LibBefore);
  });

  it('The One Ring grants protection ONLY when cast (NOT on blink/reanimate), and protection expires next turn', () => {
    // 1. Cast The One Ring -> grants protection (Bolt deals 0), then expires on Alice's next turn (Bolt deals 3)!
    let state = makeTwoPlayerState();
    state.zones.hands['p1'] = state.zones.hands['p1'].slice(0, 4);
    state.zones.hands['p2'] = state.zones.hands['p2'].slice(0, 4);
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.island);
    addPermanent(state, 'p2', CARDS.mountain);
    addPermanent(state, 'p2', CARDS.mountain);
    const ringHand = addCardToZone(state, 'p1', THE_ONE_RING, 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ringHand });
    state = resolveEntireStack(state);

    // Bob bolts Alice while protected -> 0 damage!
    const bolt1 = addCardToZone(state, 'p2', LIGHTNING_BOLT, 'hand');
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: bolt1,
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    state = resolveEntireStack(state);
    expect(state.players[0].life).toBe(40);

    // Advance to Alice's next turn -> protection expires -> Bob's 2nd Bolt deals 3 damage!
    const t0 = state.turnNumber;
    let g = 0;
    while ((state.turnNumber < t0 + 2 || state.step !== 'precombat_main') && g < 160) {
      state = passAllPriority(state);
      g++;
    }
    const bolt2 = addCardToZone(state, 'p2', LIGHTNING_BOLT, 'hand');
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: bolt2,
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    state = resolveEntireStack(state);
    expect(state.players[0].life).toBe(37);

    // 2. Blink / reanimate The One Ring (NOT cast!) -> ETB protection MUST NOT trigger!
    let s2 = makeTwoPlayerState();
    const gyRing = addCardToZone(s2, 'p1', THE_ONE_RING, 'graveyard');
    const evs: string[] = [];
    moveCardToZone(s2, gyRing, 'battlefield', {
      toOwnerId: 'p1',
      events: evs,
      onEnteredBattlefield: (enteredId) =>
        fireTriggers(s2, 'etb', { sourceInstanceId: enteredId, actorPlayerId: 'p1' }, evs),
    });
    expect(s2.stack.some((s) => s.cardName === 'The One Ring')).toBe(false);
    addPermanent(s2, 'p2', CARDS.mountain);
    const bolt3 = addCardToZone(s2, 'p2', LIGHTNING_BOLT, 'hand');
    s2 = mustApply(s2, { type: 'PASS_PRIORITY', playerId: 'p1' });
    s2 = mustApply(s2, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: bolt3,
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    s2 = resolveEntireStack(s2);
    expect(s2.players[0].life).toBe(37);
  });

  it('Warstorm Surge honors CR 608.2h live power on pump/shrink, LKI on early removal, and entering creature Lifelink as damage source', () => {
    // 1. Live power when pumped before resolution (+3/+3 -> deals 8 instead of 5)
    let s1 = makeTwoPlayerState();
    addPermanent(s1, 'p1', WARSTORM_SURGE);
    for (let i = 0; i < 6; i++) addPermanent(s1, 'p1', CARDS.forest);
    const dino1 = addCardToZone(s1, 'p1', FIVE_FIVE_BEAST, 'hand');
    s1 = mustApply(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dino1 });
    // Resolve creature spell onto battlefield -> Warstorm Surge trigger goes on stack
    s1 = passAllPriority(s1);
    expect(s1.cards[dino1].zone).toBe('battlefield');
    expect(s1.stack.some((s) => s.cardName === 'Warstorm Surge')).toBe(true);
    // Pump dino +3/+3 before Warstorm Surge trigger resolves!
    s1.cards[dino1].tempPowerMod += 3;
    s1 = resolveEntireStack(s1);
    expect(s1.players[1].life).toBe(32); // 40 - 8 = 32!

    // 2. LKI power when entering creature is removed before trigger resolves -> still deals 5!
    let s2 = makeTwoPlayerState();
    addPermanent(s2, 'p1', WARSTORM_SURGE);
    for (let i = 0; i < 6; i++) addPermanent(s2, 'p1', CARDS.forest);
    const dino2 = addCardToZone(s2, 'p1', FIVE_FIVE_BEAST, 'hand');
    s2 = mustApply(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dino2 });
    s2 = passAllPriority(s2);
    moveCardToZone(s2, dino2, 'graveyard');
    expect(s2.cards[dino2].zone).toBe('graveyard');
    s2 = resolveEntireStack(s2);
    expect(s2.players[1].life).toBe(35); // LKI power 5!

    // 3. Entering creature IS the damage source -> Lifelink on entering creature gains Alice 4 life!
    let s3 = makeTwoPlayerState();
    addPermanent(s3, 'p1', WARSTORM_SURGE);
    for (let i = 0; i < 5; i++) addPermanent(s3, 'p1', CARDS.plains);
    const lifelinkAngel = makeCard({
      name: 'Baneslayer Test',
      manaCost: '{3}{W}{W}',
      cmc: 5,
      typeLine: 'Creature — Angel',
      oracleText: 'Flying, lifelink',
      keywords: ['Flying', 'Lifelink'],
      colors: ['W'],
      colorIdentity: ['W'],
      power: '4',
      toughness: '4',
    });
    const angelHand = addCardToZone(s3, 'p1', lifelinkAngel, 'hand');
    s3 = mustApply(s3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: angelHand });
    s3 = resolveEntireStack(s3);
    expect(s3.players[1].life).toBe(36);
    expect(s3.players[0].life).toBe(44); // Lifelink triggered because entering creature dealt the damage!
  });

  it('optional_do: rejects compound costs at 0 mana, preserves parameterized lose_life/draw 2, and does NOT hijack pay_x_u / pay_x_life', () => {
    const cb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: (
        st: GameState,
        cond: 'etb' | 'dies' | 'landfall' | 'gain_life',
        ctx: { sourceInstanceId?: string; actorPlayerId?: string; xValue?: number },
        evs: string[]
      ) => fireTriggers(st, cond, ctx, evs),
    };

    // 1. Compound optional cost (`pay_1_and_discard_a_card`) at 0 mana -> fails closed with ZERO discard and ZERO draw!
    const s1 = makeTwoPlayerState();
    const handBefore = s1.zones.hands['p1'].length;
    const gyBefore = s1.zones.graveyards['p1'].length;
    const evs: string[] = [];
    executeDynamicScriptedHandler(
      s1,
      'optional_do:pay_1_and_discard_a_card->v4:draw:self:2',
      {
        id: 'stk_comp_1',
        kind: 'triggered_ability',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: 'Compound Test',
        targets: [],
        automationTier: 'compiled',
        createdAtTurn: s1.turnNumber,
      },
      evs,
      cb
    );
    expect(s1.zones.hands['p1'].length).toBe(handBefore);
    expect(s1.zones.graveyards['p1'].length).toBe(gyBefore);

    // 2. Parameterized `optional_do:` compiler serialization preserves opponent lose_life & draw 2!
    const oppDrainCard = makeCard({
      name: 'Optional Drain Test',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'At the beginning of your upkeep, you may pay {1}. If you do, each opponent loses 2 life.',
      colors: ['B'],
      colorIdentity: ['B'],
    });
    const compiledDrain = compileCard(oppDrainCard);
    const drainScript = compiledDrain.effects[0]?.actions[0];
    expect(drainScript?.type).toBe('scripted_handler');
    if (drainScript?.type === 'scripted_handler') {
      expect(drainScript.scriptId).toBe('optional_do:pay_1->v4:life:each_opponent:-2');
    }
    let s2 = makeTwoPlayerState();
    addPermanent(s2, 'p1', oppDrainCard);
    addPermanent(s2, 'p1', CARDS.swamp);
    fireTriggers(s2, 'upkeep', { actorPlayerId: 'p1' }, []);
    s2 = resolveEntireStack(s2);
    expect(s2.players[0].life).toBe(40); // Controller did NOT lose life!
    expect(s2.players[1].life).toBe(38); // Opponent lost 2 life!

    // 3. `pay_x_u` requires actual {U} mana (NOT hijacked into colorless life-gain X!) and `pay_x_life` pays life (NOT mana!)
    const s3 = makeTwoPlayerState();
    addPermanent(s3, 'p1', CARDS.mountain);
    addPermanent(s3, 'p1', CARDS.mountain);
    const handS3 = s3.zones.hands['p1'].length;
    executeDynamicScriptedHandler(
      s3,
      'optional_do:pay_x_u->v4:draw:self:x',
      {
        id: 'stk_pxu',
        kind: 'triggered_ability',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: 'Blue X Test',
        targets: [],
        xValue: 2,
        automationTier: 'compiled',
        createdAtTurn: s3.turnNumber,
      },
      [],
      cb
    );
    // No blue source available -> MUST NOT cast/draw!
    expect(s3.zones.hands['p1'].length).toBe(handS3);

    // `pay_x_life`: spends life (3) instead of tapping lands, draws 3!
    const s4 = makeTwoPlayerState();
    const handS4 = s4.zones.hands['p1'].length;
    executeDynamicScriptedHandler(
      s4,
      'optional_do:pay_x_life->v4:draw:self:x',
      {
        id: 'stk_pxl',
        kind: 'triggered_ability',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: 'Life X Test',
        targets: [],
        xValue: 3,
        automationTier: 'compiled',
        createdAtTurn: s4.turnNumber,
      },
      [],
      cb
    );
    expect(s4.players[0].life).toBe(37);
    expect(s4.zones.hands['p1'].length).toBe(handS4 + 3);
  });

  it('Riku declines payment and fizzles cleanly when original spell is countered before trigger resolves', () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', RIKU);
    const p1Isl = addPermanent(state, 'p1', CARDS.island);
    const p1Mtn1 = addPermanent(state, 'p1', CARDS.mountain);
    const p1Mtn2 = addPermanent(state, 'p1', CARDS.mountain);
    addPermanent(state, 'p2', CARDS.island);
    addPermanent(state, 'p2', CARDS.island);

    const boltId = addCardToZone(state, 'p1', LIGHTNING_BOLT, 'hand');
    const csId = addCardToZone(state, 'p2', COUNTERSPELL, 'hand');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    const boltStkId = state.stack.find((s) => s.cardName === 'Lightning Bolt')!.id;
    // Pass priority to Bob; Bob counters Lightning Bolt BEFORE Riku trigger resolves!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: csId,
      targets: [{ type: 'stack', stackItemId: boltStkId }],
    });
    state = resolveEntireStack(state);
    // Bolt was countered; Riku trigger saw explicit stackRef gone -> paid 0 mana (Island + 2nd Mountain stayed untapped!) and Bob took 0!
    expect(state.players[1].life).toBe(40);
    expect(state.cards[p1Isl].tapped).toBe(false);
    expect([state.cards[p1Mtn1].tapped, state.cards[p1Mtn2].tapped].filter((t) => !t).length).toBe(1);
  });

  it('Dualcaster Mage + Twinflame loop terminates safely at the per-turn spell-copy safety cap (zero hang)', () => {
    let state = makeTwoPlayerState();
    for (let i = 0; i < 6; i++) addPermanent(state, 'p1', CARDS.mountain);
    const bearId = addPermanent(state, 'p1', CARDS.grizzlyBears);
    const twinflame = makeCard({
      name: 'Twinflame',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Create a token that\'s a copy of target creature you control. It gains haste. Exile it at the beginning of the next end step.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const twinHand = addCardToZone(state, 'p1', twinflame, 'hand');
    const dualHand = addCardToZone(state, 'p1', DUALCASTER_MAGE, 'hand');

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: twinHand,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dualHand });
    // Resolving MUST terminate cleanly without hanging!
    state = resolveEntireStack(state, 120);
    expect(state.stack.length).toBe(0);
    expect(state.log.some((l) => l.message.includes('copies Twinflame'))).toBe(true);
  });

  it('Fog allows noncombat damage and expires on next turn; Deflecting Palm is one-shot and reflects noncombat damage', () => {
    // 1. Fog: noncombat Bolt still deals 3 damage during Fogged turn, AND Fog expires on next turn!
    let s1 = makeTwoPlayerState();
    s1.zones.hands['p1'] = s1.zones.hands['p1'].slice(0, 4);
    s1.zones.hands['p2'] = s1.zones.hands['p2'].slice(0, 4);
    const angel = addPermanent(s1, 'p1', CARDS.serraAngel);
    addPermanent(s1, 'p1', CARDS.mountain);
    addPermanent(s1, 'p2', CARDS.forest);
    const fogHand = addCardToZone(s1, 'p2', FOG, 'hand');
    const boltHand = addCardToZone(s1, 'p1', LIGHTNING_BOLT, 'hand');
    s1 = mustApply(s1, { type: 'PASS_PRIORITY', playerId: 'p1' });
    s1 = mustApply(s1, { type: 'CAST_SPELL', playerId: 'p2', instanceId: fogHand });
    s1 = resolveEntireStack(s1);
    // Noncombat Lightning Bolt during Fogged turn STILL deals 3!
    s1 = mustApply(s1, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltHand,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    s1 = resolveEntireStack(s1);
    expect(s1.players[1].life).toBe(37);
    // Advance to Alice's next turn -> Fog has expired -> Serra Angel combat damage hits for 4!
    const tFog = s1.turnNumber;
    let gFog = 0;
    while ((s1.turnNumber < tFog + 2 || s1.step !== 'declare_attackers') && gFog < 160) {
      s1 = passAllPriority(s1);
      gFog++;
    }
    s1 = mustApply(s1, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: angel, defendingPlayerId: 'p2' }],
    });
    s1 = advanceToStep(s1, 'declare_blockers');
    s1 = mustApply(s1, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    s1 = passAllPriority(s1);
    expect(s1.players[1].life).toBe(33); // 37 - 4!

    // 2. Deflecting Palm: one-shot consumption (2nd attacker NOT prevented) + noncombat Bolt reflection!
    let s2 = makeTwoPlayerState();
    const atkBig = addPermanent(s2, 'p1', FIVE_FIVE_BEAST); // 5/5 (chosen by Deflecting Palm)
    const atkSmall = addPermanent(s2, 'p1', CARDS.grizzlyBears); // 2/2 (NOT prevented!)
    addPermanent(s2, 'p2', CARDS.mountain);
    addPermanent(s2, 'p2', CARDS.plains);
    const palm1 = addCardToZone(s2, 'p2', DEFLECTING_PALM, 'hand');
    s2 = advanceToStep(s2, 'declare_attackers');
    s2 = mustApply(s2, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: atkBig, defendingPlayerId: 'p2' },
        { attackerId: atkSmall, defendingPlayerId: 'p2' },
      ],
    });
    s2 = mustApply(s2, { type: 'PASS_PRIORITY', playerId: 'p1' });
    s2 = mustApply(s2, { type: 'CAST_SPELL', playerId: 'p2', instanceId: palm1 });
    s2 = resolveEntireStack(s2);
    s2 = advanceToStep(s2, 'declare_blockers');
    s2 = mustApply(s2, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    s2 = passAllPriority(s2);
    expect(s2.players[0].life).toBe(35); // Alice took 5 reflected!
    expect(s2.players[1].life).toBe(38); // Bob still took 2 from Grizzly Bears (one-shot shield consumed)!

    // Noncombat reflection: Alice bolts Bob -> Bob responds with Deflecting Palm -> Bob takes 0, Alice takes 3!
    let s3 = makeTwoPlayerState();
    addPermanent(s3, 'p1', CARDS.mountain);
    addPermanent(s3, 'p2', CARDS.mountain);
    addPermanent(s3, 'p2', CARDS.plains);
    const bolt3 = addCardToZone(s3, 'p1', LIGHTNING_BOLT, 'hand');
    const palm2 = addCardToZone(s3, 'p2', DEFLECTING_PALM, 'hand');
    s3 = mustApply(s3, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: bolt3,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    s3 = mustApply(s3, { type: 'PASS_PRIORITY', playerId: 'p1' });
    s3 = mustApply(s3, { type: 'CAST_SPELL', playerId: 'p2', instanceId: palm2 });
    s3 = resolveEntireStack(s3);
    expect(s3.players[1].life).toBe(40);
    expect(s3.players[0].life).toBe(37);
  });

  it('Hideaway land / Arid Archway ETB regression + Amulet of Vigor untaps Shroud permanent and self under Blind Obedience', () => {
    let state = makeTwoPlayerState();
    const aridArchway = makeCard({
      name: 'Arid Archway',
      manaCost: '',
      cmc: 0,
      typeLine: 'Land — Desert',
      oracleText:
        "Arid Archway enters tapped.\nWhen Arid Archway enters, return a land you control to its owner's hand. If a Desert was returned this way, surveil 1.\n{T}: Add {C}{C}.",
      colors: [],
      colorIdentity: [],
      producedMana: ['C'],
    });
    const mosswortBridge = makeCard({
      name: 'Mosswort Bridge',
      manaCost: '',
      cmc: 0,
      typeLine: 'Land',
      oracleText:
        'Hideaway 4 (When this land enters, look at the top four cards of your library, exile one face down, then put the rest on the bottom in a random order.)\nThis land enters tapped.\n{T}: Add {G}.',
      colors: [],
      colorIdentity: ['G'],
      producedMana: ['G'],
    });
    const secondTapland = makeCard({
      name: 'Guildgate Tapland',
      manaCost: '',
      cmc: 0,
      typeLine: 'Land — Gate',
      oracleText: 'Guildgate Tapland enters tapped.\n{T}: Add {G} or {W}.',
      colors: [],
      colorIdentity: ['G', 'W'],
      producedMana: ['G', 'W'],
    });
    // Put BOTH Arid Archway and Mosswort Bridge on the battlefield, then actually play a SECOND tapped land!
    addPermanent(state, 'p1', aridArchway);
    addPermanent(state, 'p1', mosswortBridge);
    const secondTapHand = addCardToZone(state, 'p1', secondTapland, 'hand');
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: secondTapHand });
    expect(state.cards[secondTapHand].zone).toBe('battlefield');
    expect(state.cards[secondTapHand].tapped).toBe(true);
    // NEITHER Arid Archway nor Mosswort Bridge may trigger when a second tapped land enters!
    expect(state.stack.some((s) => s.cardName === 'Arid Archway')).toBe(false);
    expect(state.stack.some((s) => s.cardName === 'Mosswort Bridge')).toBe(false);

    // Arid Archway itself STILL triggers its OWN ETB when played!
    let s1b = makeTwoPlayerState();
    const ownPlains = addPermanent(s1b, 'p1', CARDS.plains);
    const archwayHand = addCardToZone(s1b, 'p1', aridArchway, 'hand');
    s1b = mustApply(s1b, { type: 'PLAY_LAND', playerId: 'p1', instanceId: archwayHand });
    expect(s1b.stack.some((s) => s.cardName === 'Arid Archway')).toBe(true);
    s1b = resolveEntireStack(s1b);
    expect(s1b.cards[ownPlains].zone === 'hand' || s1b.cards[archwayHand].zone === 'hand').toBe(true);

    // Amulet of Vigor untaps a Shroud permanent entering tapped...
    let s2 = makeTwoPlayerState();
    addPermanent(s2, 'p1', AMULET_OF_VIGOR);
    const shroudTapland = makeCard({
      name: 'Shroud Tapland',
      manaCost: '',
      cmc: 0,
      typeLine: 'Land',
      oracleText: 'Shroud\nShroud Tapland enters tapped.\n{T}: Add {U}.',
      keywords: ['Shroud'],
      colors: [],
      colorIdentity: ['U'],
      producedMana: ['U'],
    });
    const shroudHand = addCardToZone(s2, 'p1', shroudTapland, 'hand');
    s2 = mustApply(s2, { type: 'PLAY_LAND', playerId: 'p1', instanceId: shroudHand });
    expect(s2.cards[shroudHand].tapped).toBe(true);
    expect(s2.stack.some((s) => s.cardName === 'Amulet of Vigor')).toBe(true);
    s2 = resolveEntireStack(s2);
    expect(s2.cards[shroudHand].tapped).toBe(false); // Untapped despite Shroud!

    // ...AND casting Amulet of Vigor with opposing Blind Obedience on BF enters tapped, triggers ITSELF, and untaps ITSELF!
    let s3 = makeTwoPlayerState();
    const blindObedience = makeCard({
      name: 'Blind Obedience',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText: 'Extort\nArtifacts and creatures your opponents control enter tapped.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    addPermanent(s3, 'p2', blindObedience);
    addPermanent(s3, 'p1', CARDS.plains);
    const amuletHand = addCardToZone(s3, 'p1', AMULET_OF_VIGOR, 'hand');
    s3 = mustApply(s3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: amuletHand });
    // Resolve Amulet of Vigor spell -> enters tapped due to Blind Obedience, pushing its OWN untap trigger onto stack!
    s3 = passAllPriority(s3);
    expect(s3.cards[amuletHand].zone).toBe('battlefield');
    expect(s3.cards[amuletHand].tapped).toBe(true);
    expect(s3.stack.some((s) => s.cardName === 'Amulet of Vigor')).toBe(true);
    s3 = resolveEntireStack(s3);
    expect(s3.cards[amuletHand].tapped).toBe(false);
  });

  it('DFC active-face gating: transformed back-face Ojer Taq self-dies does NOT fire front-face dies trigger; reminder text DFC gated cleanly', () => {
    const ojerTaq = makeCard({
      name: 'Ojer Taq, Deepest Foundation // Temple of Civilization',
      manaCost: '{4}{W}{W}',
      cmc: 6,
      typeLine: 'Legendary Creature — God // Land',
      oracleText:
        'Vigilance\nIf one or more creature tokens would be created under your control, three times that many of those tokens are created instead.\nWhen Ojer Taq dies, return it to the battlefield tapped and transformed under its owner\'s control.\n//\n{T}: Add {W}.\n{2}{W}, {T}: Transform Temple of Civilization. Activate only if you attacked with three or more creatures this turn and only as a sorcery.',
      colors: ['W'],
      colorIdentity: ['W'],
      power: '6',
      toughness: '6',
      cardFaces: [
        {
          name: 'Ojer Taq, Deepest Foundation',
          manaCost: '{4}{W}{W}',
          typeLine: 'Legendary Creature — God',
          oracleText:
            'Vigilance\nIf one or more creature tokens would be created under your control, three times that many of those tokens are created instead.\nWhen Ojer Taq dies, return it to the battlefield tapped and transformed under its owner\'s control.',
          colors: ['W'],
          power: '6',
          toughness: '6',
        },
        {
          name: 'Temple of Civilization',
          manaCost: '',
          typeLine: 'Land',
          oracleText:
            '{T}: Add {W}.\n{2}{W}, {T}: Transform Temple of Civilization. Activate only if you attacked with three or more creatures this turn and only as a sorcery.',
          colors: [],
        },
      ],
    });
    const state = makeTwoPlayerState();
    const ojerId = addPermanent(state, 'p1', ojerTaq);
    // Transformed to back face (Temple of Civilization — Land, index 1)
    state.cards[ojerId].activeFaceIndex = 1;
    const evs: string[] = [];
    moveCardToZone(state, ojerId, 'graveyard', {
      events: evs,
      onDied: (deadId, deadCtrl, prevFace) =>
        fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, evs),
    });
    // Back face dying MUST NOT trigger front face's "When Ojer Taq dies..."!
    expect(state.stack.some((s) => s.cardName.includes('Ojer Taq'))).toBe(false);

    // DFC with reminder text & Unicode minus: back face trigger does NOT fire while on front face!
    const reminderDfc = makeCard({
      name: 'Front Scholar // Back Shade',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Creature — Human // Creature — Shade',
      oracleText:
        'At the beginning of your upkeep, draw a card.\n//\nAt the beginning of your upkeep, each opponent loses 2 life. (Reminder text with −2 minus.)',
      colors: ['B'],
      colorIdentity: ['B'],
      power: '2',
      toughness: '2',
      cardFaces: [
        {
          name: 'Front Scholar',
          manaCost: '{1}{B}',
          typeLine: 'Creature — Human',
          oracleText: 'At the beginning of your upkeep, draw a card.',
          colors: ['B'],
          power: '2',
          toughness: '2',
        },
        {
          name: 'Back Shade',
          manaCost: '',
          typeLine: 'Creature — Shade',
          oracleText: 'At the beginning of your upkeep, each opponent loses 2 life. (Reminder text with −2 minus.)',
          colors: ['B'],
          power: '3',
          toughness: '3',
        },
      ],
    });
    const s2 = makeTwoPlayerState();
    addPermanent(s2, 'p1', reminderDfc); // front face (activeFaceIndex undefined -> 0)
    fireTriggers(s2, 'upkeep', { actorPlayerId: 'p1' }, []);
    expect(s2.stack.length).toBe(1);
    expect(s2.stack[0].abilityText?.toLowerCase()).toContain('draw a card');
  });

  it('Deflecting Swat legally targets an activated ability on the stack and redirects it cleanly', () => {
    let state = makeTwoPlayerState();
    for (let i = 0; i < 4; i++) addPermanent(state, 'p1', CARDS.mountain);
    const bobBlast = addPermanent(state, 'p2', BLASTING_STATION);
    addPermanent(state, 'p2', CARDS.grizzlyBears);
    const swatHand = addCardToZone(state, 'p1', DEFLECTING_SWAT, 'hand');

    // Bob activates Blasting Station targeting Alice!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p2',
      instanceId: bobBlast,
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    const abStkId = state.stack[state.stack.length - 1].id;
    expect(state.stack[state.stack.length - 1].kind).toBe('activated_ability');

    // Alice responds with Deflecting Swat targeting the ACTIVATED ABILITY on the stack -> redirects 1 damage back to Bob!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swatHand,
      targets: [{ type: 'stack', stackItemId: abStkId }],
    });
    state = resolveEntireStack(state);
    expect(state.players[0].life).toBe(40);
    expect(state.players[1].life).toBe(39);
  });

  it("Mycotyrant Fungus tokens can't block; Seedborn Muse untaps Mana Vault on opponent's untap; Dungeon Geists untaps normally", () => {
    // 1. Mycotyrant Fungus tokens cannot block!
    let s1 = makeTwoPlayerState();
    addPermanent(s1, 'p2', THE_MYCOTYRANT);
    const p2Bear = addPermanent(s1, 'p2', CARDS.grizzlyBears);
    moveCardToZone(s1, p2Bear, 'graveyard');
    fireTriggers(s1, 'end_step', { actorPlayerId: 'p2' }, []);
    s1 = resolveEntireStack(s1);
    const fungusId = s1.zones.battlefield.find((id) => s1.cards[id]?.card.name === 'Fungus')!;
    expect(fungusId).toBeTruthy();
    const p1Atk = addPermanent(s1, 'p1', CARDS.grizzlyBears);
    s1 = advanceToStep(s1, 'declare_attackers');
    s1 = mustApply(s1, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: p1Atk, defendingPlayerId: 'p2' }],
    });
    s1 = advanceToStep(s1, 'declare_blockers');
    expect(getEligibleBlockers(s1, 'p2')).not.toContain(fungusId);

    // 2. Seedborn Muse untaps Mana Vault on opponent's untap step, and Dungeon Geists untaps normally on own untap step!
    let s2 = makeTwoPlayerState();
    s2.zones.hands['p1'] = s2.zones.hands['p1'].slice(0, 4);
    s2.zones.hands['p2'] = s2.zones.hands['p2'].slice(0, 4);
    const seedborn = makeCard({
      name: 'Seedborn Muse',
      manaCost: '{3}{G}{G}',
      cmc: 5,
      typeLine: 'Creature — Spirit',
      oracleText: "Untap all permanents you control during each other player's untap step.",
      colors: ['G'],
      colorIdentity: ['G'],
      power: '2',
      toughness: '4',
    });
    const dungeonGeists = makeCard({
      name: 'Dungeon Geists',
      manaCost: '{2}{U}{U}',
      cmc: 4,
      typeLine: 'Creature — Spirit',
      oracleText:
        "Flying\nWhen Dungeon Geists enters, tap target creature an opponent controls. That creature doesn't untap during its controller's untap step for as long as you control Dungeon Geists.",
      keywords: ['Flying'],
      colors: ['U'],
      colorIdentity: ['U'],
      power: '3',
      toughness: '3',
    });
    addPermanent(s2, 'p1', seedborn);
    const vaultId = addPermanent(s2, 'p1', MANA_VAULT, { tapped: true });
    const geistsId = addPermanent(s2, 'p2', dungeonGeists, { tapped: true });

    // Advance into Bob's turn -> Seedborn Muse untaps Alice's Mana Vault, AND Bob's own Dungeon Geists untaps normally!
    const t0 = s2.turnNumber;
    let g = 0;
    while ((s2.turnNumber === t0 || s2.step !== 'upkeep') && g < 80) {
      s2 = passAllPriority(s2);
      g++;
    }
    expect(s2.players[s2.activePlayerIndex].id).toBe('p2');
    expect(s2.cards[vaultId].tapped).toBe(false);
    expect(s2.cards[geistsId].tapped).toBe(false);
  });

  // =========================================================================
  // Round 2 Adversarial Audit Regression Tests (Items 1-11)
  // =========================================================================

  it('R2-1: Transformed back-face Ojer Taq dying via v4:destroy, Beast Within, Legend Rule SBA, or optional_do:sacrifice NEVER fires front-face dies trigger', () => {
    const ojerTaq = makeCard({
      name: 'Ojer Taq, Deepest Foundation // Temple of Civilization',
      manaCost: '{4}{W}{W}',
      cmc: 6,
      typeLine: 'Legendary Creature — God // Legendary Land',
      oracleText:
        "Vigilance\nIf one or more creature tokens would be created under your control, three times that many of those tokens are created instead.\nWhen Ojer Taq dies, return it to the battlefield tapped and transformed under its owner's control.\n//\n{T}: Add {W}.\n{2}{W}, {T}: Transform Temple of Civilization.",
      colors: ['W'],
      colorIdentity: ['W'],
      power: '6',
      toughness: '6',
      cardFaces: [
        {
          name: 'Ojer Taq, Deepest Foundation',
          manaCost: '{4}{W}{W}',
          typeLine: 'Legendary Creature — God',
          oracleText:
            "Vigilance\nIf one or more creature tokens would be created under your control, three times that many of those tokens are created instead.\nWhen Ojer Taq dies, return it to the battlefield tapped and transformed under its owner's control.",
          colors: ['W'],
          power: '6',
          toughness: '6',
        },
        {
          name: 'Temple of Civilization',
          manaCost: '',
          typeLine: 'Legendary Land',
          oracleText: '{T}: Add {W}.\n{2}{W}, {T}: Transform Temple of Civilization.',
          colors: [],
        },
      ],
    });
    const cb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: (st: GameState, cond: 'etb' | 'dies' | 'landfall' | 'gain_life', ctx: any, evs: string[]) =>
        fireTriggers(st, cond, ctx, evs),
    };

    // (a) v4:destroy
    const s1 = makeTwoPlayerState();
    const ojer1 = addPermanent(s1, 'p2', ojerTaq);
    s1.cards[ojer1].activeFaceIndex = 1;
    executeDynamicScriptedHandler(
      s1,
      'v4:destroy:target_permanent',
      {
        id: 'stk_v4d',
        kind: 'spell',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: 'Test Destroy',
        targets: [{ type: 'card', instanceId: ojer1 }],
        automationTier: 'compiled',
        createdAtTurn: s1.turnNumber,
      },
      [],
      cb
    );
    expect(s1.cards[ojer1].zone).toBe('graveyard');
    expect(s1.cards[ojer1].activeFaceIndex).toBeUndefined();
    expect(s1.stack.some((s) => s.cardName.includes('Ojer Taq'))).toBe(false);

    // (b) Beast Within
    let s2 = makeTwoPlayerState();
    for (let i = 0; i < 3; i++) addPermanent(s2, 'p1', CARDS.forest);
    const ojer2 = addPermanent(s2, 'p2', ojerTaq);
    s2.cards[ojer2].activeFaceIndex = 1;
    const beastWithinCard = makeCard({
      name: 'Beast Within',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    const bwHand = addCardToZone(s2, 'p1', beastWithinCard, 'hand');
    s2 = mustApply(s2, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: bwHand,
      targets: [{ type: 'card', instanceId: ojer2 }],
    });
    s2 = passAllPriority(s2);
    expect(s2.cards[ojer2].zone).toBe('graveyard');
    expect(s2.stack.some((s) => s.cardName.includes('Ojer Taq'))).toBe(false);

    // (c) Legend Rule SBA
    const s3 = makeTwoPlayerState();
    const ojer3a = addPermanent(s3, 'p1', ojerTaq);
    const ojer3b = addPermanent(s3, 'p1', ojerTaq);
    s3.cards[ojer3a].activeFaceIndex = 1;
    s3.cards[ojer3b].activeFaceIndex = 1;
    const evs3: string[] = [];
    runStateBasedActions(s3, evs3, (deadId, deadCtrl, prevFace) =>
      fireTriggers(s3, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, evs3)
    );
    expect(s3.cards[ojer3a].zone).toBe('graveyard');
    expect(s3.stack.some((s) => s.cardName.includes('Ojer Taq'))).toBe(false);

    // (d) optional_do:sacrifice_a_permanent->draw
    const s4 = makeTwoPlayerState();
    const ojer4 = addPermanent(s4, 'p1', ojerTaq);
    s4.cards[ojer4].activeFaceIndex = 1;
    executeDynamicScriptedHandler(
      s4,
      'optional_do:sacrifice_a_permanent->draw',
      {
        id: 'stk_optsac',
        kind: 'triggered_ability',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: 'Sac Trigger',
        targets: [],
        automationTier: 'compiled',
        createdAtTurn: s4.turnNumber,
      },
      [],
      cb
    );
    expect(s4.cards[ojer4].zone).toBe('graveyard');
    expect(s4.stack.some((s) => s.cardName.includes('Ojer Taq'))).toBe(false);
  });

  it('R2-2: Nether Traitor CR 113.6m does NOT trigger on simultaneous v4:destroy:all_creatures or Vandalblast Overload mass destroy', () => {
    const cb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: (st: GameState, cond: 'etb' | 'dies' | 'landfall' | 'gain_life', ctx: any, evs: string[]) =>
        fireTriggers(st, cond, ctx, evs),
    };

    // 1. v4:destroy:all_creatures killing Nether Traitor + Grizzly Bears simultaneously
    const s1 = makeTwoPlayerState();
    const nt1 = addPermanent(s1, 'p1', NETHER_TRAITOR);
    const bear1 = addPermanent(s1, 'p1', CARDS.grizzlyBears);
    executeDynamicScriptedHandler(
      s1,
      'v4:destroy:all_creatures',
      {
        id: 'stk_wipe',
        kind: 'spell',
        sourceInstanceId: '',
        controllerId: 'p2',
        cardName: 'Day of Judgment',
        targets: [],
        automationTier: 'compiled',
        createdAtTurn: s1.turnNumber,
      },
      [],
      cb
    );
    expect(s1.cards[nt1].zone).toBe('graveyard');
    expect(s1.cards[bear1].zone).toBe('graveyard');
    expect(s1.stack.some((s) => s.cardName === 'Nether Traitor')).toBe(false);

    // 2. Vandalblast Overload killing opposing artifact Nether Traitor + artifact creature simultaneously
    let s2 = makeTwoPlayerState();
    for (let i = 0; i < 5; i++) addPermanent(s2, 'p1', CARDS.mountain);
    const artNetherTraitor = makeCard({
      ...NETHER_TRAITOR,
      typeLine: 'Artifact Creature — Spirit',
    });
    const artBear = makeCard({
      name: 'Myr Enforcer',
      manaCost: '{7}',
      cmc: 7,
      typeLine: 'Artifact Creature — Myr',
      oracleText: '',
      colors: [],
      colorIdentity: [],
      power: '4',
      toughness: '4',
    });
    const nt2 = addPermanent(s2, 'p2', artNetherTraitor);
    const myr2 = addPermanent(s2, 'p2', artBear);
    const vbHand = addCardToZone(s2, 'p1', VANDALBLAST, 'hand');
    s2 = mustApply(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: vbHand, targets: [] });
    s2 = passAllPriority(s2);
    expect(s2.cards[nt2].zone).toBe('graveyard');
    expect(s2.cards[myr2].zone).toBe('graveyard');
    expect(s2.stack.some((s) => s.cardName === 'Nether Traitor')).toBe(false);
  });

  it('R2-3 & R2-4: tryPayOptionalCost blocks double-tapping a single Llanowar Elves AND blocks pain-land + pay-life CR 119.4 violation', () => {
    const cb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: (st: GameState, cond: 'etb' | 'dies' | 'landfall' | 'gain_life', ctx: any, evs: string[]) =>
        fireTriggers(st, cond, ctx, evs),
    };
    const llanowarElves = makeCard({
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
    });
    const ancientTomb = makeCard({
      name: 'Ancient Tomb',
      manaCost: '',
      cmc: 0,
      typeLine: 'Land',
      oracleText: '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.',
      colors: [],
      colorIdentity: [],
      producedMana: ['C'],
    });

    // R2-3a: Only ONE Llanowar Elves -> CANNOT pay BOTH `{1}` AND "tap an untapped creature"!
    const s1 = makeTwoPlayerState();
    const elf1 = addPermanent(s1, 'p1', llanowarElves);
    const handBefore1 = s1.zones.hands.p1.length;
    executeDynamicScriptedHandler(
      s1,
      'optional_do:pay_1_and_tap_an_untapped_creature->draw',
      {
        id: 'stk_dork1',
        kind: 'triggered_ability',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: 'Double Tap Test',
        targets: [],
        automationTier: 'compiled',
        createdAtTurn: s1.turnNumber,
      },
      [],
      cb
    );
    expect(s1.cards[elf1].tapped).toBe(false);
    expect(s1.zones.hands.p1.length).toBe(handBefore1);

    // R2-3b: TWO Llanowar Elves -> succeeds cleanly, tapping BOTH and drawing 1!
    const elf2 = addPermanent(s1, 'p1', llanowarElves);
    executeDynamicScriptedHandler(
      s1,
      'optional_do:pay_1_and_tap_an_untapped_creature->draw',
      {
        id: 'stk_dork2',
        kind: 'triggered_ability',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: 'Double Tap Test',
        targets: [],
        automationTier: 'compiled',
        createdAtTurn: s1.turnNumber,
      },
      [],
      cb
    );
    expect(s1.cards[elf1].tapped).toBe(true);
    expect(s1.cards[elf2].tapped).toBe(true);
    expect(s1.zones.hands.p1.length).toBe(handBefore1 + 1);

    // R2-4: P1 at 3 life with ONLY Ancient Tomb -> CANNOT pay `{2}` (2 pain) + `2 life` (would drop to -1)!
    const s2 = makeTwoPlayerState();
    s2.players[0].life = 3;
    const tomb = addPermanent(s2, 'p1', ancientTomb);
    const handBefore2 = s2.zones.hands.p1.length;
    executeDynamicScriptedHandler(
      s2,
      'optional_do:pay_2_and_pay_2_life->draw',
      {
        id: 'stk_tomb',
        kind: 'triggered_ability',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: 'Ancient Tomb Life Test',
        targets: [],
        automationTier: 'compiled',
        createdAtTurn: s2.turnNumber,
      },
      [],
      cb
    );
    expect(s2.cards[tomb].tapped).toBe(false);
    expect(s2.players[0].life).toBe(3);
    expect(s2.zones.hands.p1.length).toBe(handBefore2);
  });

  it('R2-6: Bot does NOT waste Deflecting Swat on untargeted Wrath/Rhystic Study; Deflecting Swat on Abrade Mode 1 respects active mode', () => {
    // 1. Competitive bot holding Deflecting Swat (with commander on BF so free!) does NOT cast it on untargeted Wrath of God!
    let s1 = makeTwoPlayerState([], [], { p2Bot: true });
    const botCmdId = s1.zones.command.p2[0];
    moveCardToZone(s1, botCmdId, 'battlefield', { toOwnerId: 'p2' });
    addCardToZone(s1, 'p2', DEFLECTING_SWAT, 'hand');
    for (let i = 0; i < 4; i++) addPermanent(s1, 'p1', CARDS.plains);
    const wrath = makeCard({
      name: 'Wrath of God',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Sorcery',
      oracleText: "Destroy all creatures. They can't be regenerated.",
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const wrathHand = addCardToZone(s1, 'p1', wrath, 'hand');
    s1 = mustApply(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathHand });
    s1 = mustApply(s1, { type: 'PASS_PRIORITY', playerId: 'p1' });
    s1.players[1].botDifficulty = 'competitive';
    const botAct = computeBotAction(s1, 'p2');
    expect(botAct?.type).toBe('PASS_PRIORITY');

    // 2. Deflecting Swat targeting Abrade Mode 1 ("Destroy target artifact") does NOT illegally redirect onto non-artifact Grizzly Bears!
    let s2 = makeTwoPlayerState();
    for (let i = 0; i < 4; i++) addPermanent(s2, 'p1', CARDS.mountain);
    for (let i = 0; i < 2; i++) addPermanent(s2, 'p2', CARDS.mountain);
    const p1Ring = addPermanent(s2, 'p1', CARDS.solRing);
    const p2Bear = addPermanent(s2, 'p2', CARDS.grizzlyBears);
    const abrade = makeCard({
      name: 'Abrade',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Choose one —\n• Abrade deals 3 damage to target creature.\n• Destroy target artifact.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const abradeHand = addCardToZone(s2, 'p2', abrade, 'hand');
    const swatHand = addCardToZone(s2, 'p1', DEFLECTING_SWAT, 'hand');
    s2 = mustApply(s2, { type: 'PASS_PRIORITY', playerId: 'p1' });
    s2 = mustApply(s2, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: abradeHand,
      chosenModes: [1],
      targets: [{ type: 'card', instanceId: p1Ring }],
    });
    const abradeStkId = s2.stack[s2.stack.length - 1].id;
    s2 = mustApply(s2, { type: 'PASS_PRIORITY', playerId: 'p2' });
    s2 = mustApply(s2, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swatHand,
      targets: [{ type: 'stack', stackItemId: abradeStkId }],
    });
    s2 = passAllPriority(s2); // Resolve Deflecting Swat
    const abradeOnStack = s2.stack.find((s) => s.id === abradeStkId);
    expect(abradeOnStack).toBeDefined();
    // Abrade Mode 1 MUST NOT have been redirected onto Bob's non-artifact Grizzly Bears!
    expect(abradeOnStack?.targets).not.toContainEqual({ type: 'card', instanceId: p2Bear });
  });

  it('R2-7: Thousand-Year Storm CR 707.10b LKI copy of a countered modal Abrade Mode 1 preserves chosenModes and destroys artifact', () => {
    let state = makeTwoPlayerState();
    for (let i = 0; i < 6; i++) {
      addPermanent(state, 'p1', CARDS.mountain);
      addPermanent(state, 'p1', CARDS.island);
    }
    for (let i = 0; i < 2; i++) addPermanent(state, 'p2', CARDS.island);
    addPermanent(state, 'p1', THOUSAND_YEAR_STORM);
    const bobRing = addPermanent(state, 'p2', CARDS.solRing);
    const bobBear = addPermanent(state, 'p2', CARDS.grizzlyBears);

    const boltCard = makeCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const abradeCard = makeCard({
      name: 'Abrade',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Choose one —\n• Abrade deals 3 damage to target creature.\n• Destroy target artifact.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const counterspellCard = makeCard({
      name: 'Counterspell',
      manaCost: '{U}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Counter target spell.',
      colors: ['U'],
      colorIdentity: ['U'],
    });

    // 1. Cast Lightning Bolt (instant #1) targeting Bob and resolve it
    const boltHand = addCardToZone(state, 'p1', boltCard, 'hand');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltHand,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    state = resolveEntireStack(state);

    // 2. Cast Abrade Mode 1 ("Destroy target artifact") targeting Bob's Sol Ring -> triggers TYS (priorCount = 1)
    const abradeHand = addCardToZone(state, 'p1', abradeCard, 'hand');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: abradeHand,
      chosenModes: [1],
      targets: [{ type: 'card', instanceId: bobRing }],
    });
    const abradeStkId = state.stack.find((s) => s.cardName === 'Abrade')!.id;

    // 3. Bob counters the original Abrade BEFORE TYS resolves!
    const csHand = addCardToZone(state, 'p2', counterspellCard, 'hand');
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: csHand,
      targets: [{ type: 'stack', stackItemId: abradeStkId }],
    });
    state = resolveEntireStack(state);

    // TYS LKI copy MUST preserve Mode 1: Sol Ring is destroyed, Grizzly Bears took 0 damage!
    expect(state.cards[bobRing].zone).toBe('graveyard');
    expect(state.cards[bobBear].zone).toBe('battlefield');
    expect(state.cards[bobBear].damageMarked).toBe(0);
  });

  it('R2-8: Excava finality counter exiles Eldrazi shuffler & Humility-stripped Blightsteel; Spirit tribal trigger sees reanimated Spirit', () => {
    // 1. Kozilek (Eldrazi triggered shuffler) with finality counter dies -> EXILED (NOT library)!
    const s1 = makeTwoPlayerState();
    const kozilek = makeCard({
      name: 'Kozilek, Butcher of Truth',
      manaCost: '{10}',
      cmc: 10,
      typeLine: 'Legendary Creature — Eldrazi',
      oracleText: 'When Kozilek, Butcher of Truth is put into a graveyard from anywhere, its owner shuffles their graveyard into their library.',
      colors: [],
      colorIdentity: [],
      power: '12',
      toughness: '12',
    });
    const kozId = addPermanent(s1, 'p1', kozilek);
    s1.cards[kozId].counters['finality'] = 1;
    moveCardToZone(s1, kozId, 'graveyard');
    expect(s1.cards[kozId].zone).toBe('exile');

    // 2. Blightsteel Colossus under Humility with finality counter dies -> EXILED!
    const s2 = makeTwoPlayerState();
    const humility = makeCard({
      name: 'Humility',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const blightsteel = makeCard({
      name: 'Blightsteel Colossus',
      manaCost: '{12}',
      cmc: 12,
      typeLine: 'Artifact Creature — Phyrexian Golem',
      oracleText:
        'Trample, infect, indestructible\nIf Blightsteel Colossus would be put into a graveyard from anywhere, reveal Blightsteel Colossus and shuffle it into its owner\'s library instead.',
      keywords: ['Trample', 'Infect', 'Indestructible'],
      colors: [],
      colorIdentity: [],
      power: '11',
      toughness: '11',
    });
    addPermanent(s2, 'p2', humility);
    const bsId = addPermanent(s2, 'p1', blightsteel);
    s2.cards[bsId].counters['finality'] = 1;
    moveCardToZone(s2, bsId, 'graveyard');
    expect(s2.cards[bsId].zone).toBe('exile');

    // 3. Spirit tribal ETB trigger sees Excava's reanimated permanent (which gained `__granted_subtypes:Spirit`)!
    const s3 = makeTwoPlayerState();
    const spiritWatcher = makeCard({
      name: 'Spirit Watcher',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever a Spirit enters under your control, draw a card.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    addPermanent(s3, 'p1', spiritWatcher);
    const gyBear = addCardToZone(s3, 'p1', CARDS.grizzlyBears, 'graveyard');
    const cb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: (st: GameState, cond: 'etb' | 'dies' | 'landfall' | 'gain_life', ctx: any, evs: string[]) =>
        fireTriggers(st, cond, ctx, evs),
    };
    executeDynamicScriptedHandler(
      s3,
      'v4:excava_reanimate',
      {
        id: 'stk_excava',
        kind: 'triggered_ability',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: 'Excava',
        targets: [{ type: 'card', instanceId: gyBear }],
        automationTier: 'scripted',
        createdAtTurn: s3.turnNumber,
      },
      [],
      cb
    );
    expect(s3.cards[gyBear].zone).toBe('battlefield');
    expect(s3.stack.some((s) => s.cardName === 'Spirit Watcher')).toBe(true);
  });

  it('R2-9: Dualcaster Mage / executeSpellCopy does NOT redirect Essence Scatter onto itself, and bot does NOT flash Dualcaster Mage on Essence Scatter', () => {
    let state = makeTwoPlayerState([], [], { p1Bot: true });
    for (let i = 0; i < 4; i++) {
      addPermanent(state, 'p1', CARDS.forest);
      addPermanent(state, 'p1', CARDS.mountain);
    }
    for (let i = 0; i < 2; i++) addPermanent(state, 'p2', CARDS.island);
    const essenceScatter = makeCard({
      name: 'Essence Scatter',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Counter target creature spell.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const bearHand = addCardToZone(state, 'p1', CARDS.grizzlyBears, 'hand');
    const esHand = addCardToZone(state, 'p2', essenceScatter, 'hand');
    const dmHand = addCardToZone(state, 'p1', DUALCASTER_MAGE, 'hand');

    // Alice casts Grizzly Bears; Bob casts Essence Scatter targeting Grizzly Bears
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearHand });
    const bearStkId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: esHand,
      targets: [{ type: 'stack', stackItemId: bearStkId }],
    });
    const esStkId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });

    // 1. Bot Alice MUST NOT flash Dualcaster Mage on Essence Scatter (since a copy of Essence Scatter cannot target Essence Scatter!)
    state.players[0].botDifficulty = 'competitive';
    const botAct = computeBotAction(state, 'p1');
    expect(botAct?.type).toBe('PASS_PRIORITY');

    // 2. Even if Alice manually casts Dualcaster Mage copying Essence Scatter, the copy MUST NOT target Essence Scatter itself!
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dmHand });
    state = passAllPriority(state); // Dualcaster Mage resolves -> ETB trigger on stack
    state = passAllPriority(state); // ETB trigger resolves -> pushes Copy of Essence Scatter
    const copyItem = state.stack.find((s) => s.isCopy && s.cardName === 'Essence Scatter');
    expect(copyItem).toBeDefined();
    expect(copyItem?.targets).not.toContainEqual({ type: 'stack', stackItemId: esStkId });
  });

  it('R2-10: CR 118.9a free-cast exile CANNOT cast Vandalblast Overloaded for {0} without paying {4}{R}', () => {
    let state = makeTwoPlayerState();
    addPermanent(state, 'p2', CARDS.solRing);
    addPermanent(state, 'p2', AMULET_OF_VIGOR);
    const vbExile = addCardToZone(state, 'p1', VANDALBLAST, 'hand');
    moveCardToZone(state, vbExile, 'exile');
    setInternalTag(state.cards[vbExile], 'free_cast_exile', 'p1@forever');

    // Attempting to cast Overloaded (targets: []) with 0 mana MUST be rejected!
    const failRes = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: vbExile,
      targets: [],
    });
    expect(failRes.ok).toBe(false);

    // Casting the normal single-target mode from free-cast exile DOES work for {0}!
    const singleTargetId = state.zones.battlefield.find((id) => state.cards[id]?.card.name === 'Sol Ring')!;
    const okSingle = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: vbExile,
      targets: [{ type: 'card', instanceId: singleTargetId }],
    });
    expect(okSingle.ok).toBe(true);
  });

  it('R2-11: Grinding Station requires player target (getRequiredTargetKind + ACTIVATE_ABILITY validation) AND Warstorm Surge uses LKI if entering creature phases out', () => {
    // 1. Grinding Station `getRequiredTargetKind` returns 'player' and ACTIVATE_ABILITY rejects a non-player target!
    const gsCompiled = compileCard(GRINDING_STATION);
    expect(getRequiredTargetKind(gsCompiled.effects, false, true)).toBe('player');
    const gsState = makeTwoPlayerState();
    const gsId = addPermanent(gsState, 'p1', GRINDING_STATION);
    addPermanent(gsState, 'p1', CARDS.solRing);
    const bobBear = addPermanent(gsState, 'p2', CARDS.grizzlyBears);
    const badAct = applyAction(gsState, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: gsId,
      targets: [{ type: 'card', instanceId: bobBear }],
    });
    expect(badAct.ok).toBe(false);

    // 2. Warstorm Surge: entering 5/5 creature phases out before trigger resolves -> deals 5 LKI damage (NOT 0)!
    let state = makeTwoPlayerState();
    addPermanent(state, 'p1', WARSTORM_SURGE);
    const bigBear = makeCard({
      name: 'Phasing Beast',
      manaCost: '{3}{G}',
      cmc: 4,
      typeLine: 'Creature — Beast',
      oracleText: '',
      colors: ['G'],
      colorIdentity: ['G'],
      power: '5',
      toughness: '5',
    });
    const beastId = addPermanent(state, 'p1', bigBear);
    fireTriggers(state, 'etb', { sourceInstanceId: beastId, actorPlayerId: 'p1' }, []);
    expect(state.stack.some((s) => s.cardName === 'Warstorm Surge')).toBe(true);
    // Creature phases out AND gets bumped to 99 power? No, phased-out object doesn't exist (CR 702.26b), so LKI 5 applies even if powerMod changed!
    state.cards[beastId].powerMod = 10;
    state.cards[beastId].phasedOut = true;
    state = resolveEntireStack(state);
    expect(state.players[1].life).toBe(35); // Exact 5 LKI damage (NOT 15 live, NOT 0)!
  });
});
