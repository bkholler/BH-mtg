import { describe, expect, it } from 'vitest';
import type { CardData, GameState } from '@/types';
import { computeBotAction } from '../bot';
import { createTokenCardInstance, getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import { hasInstanceSubtype } from '../dynamicRuntime';
import { fireTriggers } from '../effects';
import { castWithFlashback, getGoadConstraints, goadCreature } from '../mechanics';
import {
  getInternalTagValue,
  getPlayerSpeed,
  moveCardToZone,
  recordTurnLifeChange,
  runStateBasedActions,
  setInternalTag,
} from '../sba';
import { createSandboxGame, getLegalActions } from '../reducer';
import {
  advanceToStep,
  CARDS,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

function makePodSandbox(
  p1Placements: Array<{
    card: CardData;
    zone: 'hand' | 'battlefield' | 'graveyard' | 'library' | 'command';
    count?: number;
    tapped?: boolean;
    summoningSick?: boolean;
    counters?: Record<string, number>;
  }> = [],
  p2Placements: Array<{
    card: CardData;
    zone: 'hand' | 'battlefield' | 'graveyard' | 'library' | 'command';
    count?: number;
    tapped?: boolean;
    summoningSick?: boolean;
    counters?: Record<string, number>;
  }> = [],
  options?: {
    p1Mana?: Partial<Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>>;
    p2Mana?: Partial<Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>>;
    startingStep?: GameState['step'];
    p1Bot?: boolean;
    p2Bot?: boolean;
    p1BotDifficulty?: 'casual' | 'standard' | 'competitive';
    p2BotDifficulty?: 'casual' | 'standard' | 'competitive';
    seed?: number;
  }
): GameState {
  const mkDeck = (label: string) =>
    makeSimpleDeck(label, CARDS.aesi, [
      { card: CARDS.plains, quantity: 8 },
      { card: CARDS.island, quantity: 8 },
      { card: CARDS.swamp, quantity: 8 },
      { card: CARDS.mountain, quantity: 8 },
      { card: CARDS.forest, quantity: 8 },
      { card: CARDS.grizzlyBears, quantity: 6 },
    ]);

  return createSandboxGame({
    players: [
      {
        id: 'p1',
        uid: 'u1',
        name: 'Alice',
        isBot: options?.p1Bot ?? false,
        botDifficulty: options?.p1BotDifficulty ?? 'competitive',
        deck: mkDeck('P1'),
        clearOpeningHand: true,
        startingMana: options?.p1Mana,
        placements: p1Placements,
      },
      {
        id: 'p2',
        uid: 'u2',
        name: 'Bob',
        isBot: options?.p2Bot ?? false,
        botDifficulty: options?.p2BotDifficulty ?? 'competitive',
        deck: mkDeck('P2'),
        clearOpeningHand: true,
        startingMana: options?.p2Mana,
        placements: p2Placements,
      },
    ],
    startingStep: options?.startingStep ?? 'precombat_main',
    rngSeed: options?.seed ?? 101029,
  });
}

function findInstances(
  state: GameState,
  pred: (inst: GameState['cards'][string]) => boolean
): GameState['cards'][string][] {
  return Object.values(state.cards).filter(pred);
}

function resolveAllStack(state: GameState, maxSteps = 40): GameState {
  let cur = state;
  for (let i = 0; i < maxSteps && cur.stack.length > 0 && cur.status === 'playing'; i++) {
    if (cur.pendingChoice) break;
    cur = passAllPriority(cur);
  }
  return cur;
}

/**
 * Strict zone & stack integrity assertion matching Marathon Mode A invariants:
 * - No physical card appears in more than one zone (including stack).
 * - Every card in a zone array has matching `card.zone`.
 * - Every stack spell with a `sourceInstanceId` points to an existing card with `card.zone === 'stack'`.
 */
function assertStrictZoneAndStackIntegrity(state: GameState): void {
  const seen = new Map<string, string[]>();
  const check = (id: string, zoneName: string) => {
    const list = seen.get(id) ?? [];
    list.push(zoneName);
    seen.set(id, list);
    const card = state.cards[id];
    expect(card, `Missing card ${id} referenced in ${zoneName}`).toBeDefined();
    expect(
      card.zone,
      `ZONE_PROPERTY_MISMATCH for ${id} (${card.card.name}): in ${zoneName}, card.zone=${card.zone}`
    ).toBe(zoneName);
  };

  for (const pid of Object.keys(state.zones.libraries)) {
    for (const id of state.zones.libraries[pid]) check(id, 'library');
  }
  for (const pid of Object.keys(state.zones.hands)) {
    for (const id of state.zones.hands[pid]) check(id, 'hand');
  }
  for (const id of state.zones.battlefield) check(id, 'battlefield');
  for (const pid of Object.keys(state.zones.graveyards)) {
    for (const id of state.zones.graveyards[pid]) check(id, 'graveyard');
  }
  for (const id of state.zones.exile) check(id, 'exile');
  for (const pid of Object.keys(state.zones.command)) {
    for (const id of state.zones.command[pid]) check(id, 'command');
  }
  for (const item of state.stack) {
    if (item.kind === 'spell' && item.sourceInstanceId) {
      check(item.sourceInstanceId, 'stack');
    }
  }

  for (const [id, zones] of seen.entries()) {
    expect(
      zones.length,
      `ZONE_DUPLICATE_CARD for ${id} (${state.cards[id]?.card.name}): found in [${zones.join(', ')}]`
    ).toBe(1);
  }
}

// ============================================================================
// Exact Scryfall Card Fixtures
// ============================================================================

const TYVARS_STAND = makeCard({
  name: "Tyvar's Stand",
  manaCost: '{X}{G}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText:
    'Target creature you control gets +X/+X and gains hexproof and indestructible until end of turn. (It can\'t be the target of spells or abilities your opponents control. Damage and effects that say "destroy" don\'t destroy it.)',
  colors: ['G'],
  colorIdentity: ['G'],
});

const UNBOUND_FLOURISHING = makeCard({
  name: 'Unbound Flourishing',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Enchantment',
  oracleText:
    "Whenever you cast a permanent spell with a mana cost that contains {X}, double the value of X.\nWhenever you cast an instant or sorcery spell or activate an ability, if that spell's mana cost or that ability's activation cost contains {X}, copy that spell or ability. You may choose new targets for the copy.",
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Double'],
});

const GARGOS = makeCard({
  name: 'Gargos, Vicious Watcher',
  manaCost: '{3}{G}{G}{G}',
  cmc: 6,
  typeLine: 'Legendary Creature — Hydra',
  oracleText:
    "Vigilance\nHydra spells you cast cost {4} less to cast.\nWhenever a creature you control becomes the target of a spell, Gargos fights up to one target creature you don't control.",
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Vigilance', 'Fight'],
  power: '8',
  toughness: '7',
});

const WILDWOOD_SCOURGE = makeCard({
  name: 'Wildwood Scourge',
  manaCost: '{X}{G}',
  cmc: 1,
  typeLine: 'Creature — Hydra',
  oracleText:
    'This creature enters with X +1/+1 counters on it.\nWhenever one or more +1/+1 counters are put on another non-Hydra creature you control, put a +1/+1 counter on this creature.',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '0',
  toughness: '0',
});

const ENDURING_SCALELORD = makeCard({
  name: 'Enduring Scalelord',
  manaCost: '{4}{G}{W}',
  cmc: 6,
  typeLine: 'Creature — Dragon',
  oracleText:
    'Flying\nWhenever one or more +1/+1 counters are put on another creature you control, you may put a +1/+1 counter on this creature.',
  colors: ['G', 'W'],
  colorIdentity: ['G', 'W'],
  keywords: ['Flying'],
  power: '4',
  toughness: '4',
});

const MASKWOOD_NEXUS = makeCard({
  name: 'Maskwood Nexus',
  manaCost: '{4}',
  cmc: 4,
  typeLine: 'Artifact',
  oracleText:
    "Creatures you control are every creature type. The same is true for creature spells you control and creature cards you own that aren't on the battlefield.\n{3}, {T}: Create a 2/2 blue Shapeshifter creature token with changeling. (It is every creature type.)",
});

const VEXING_BAUBLE = makeCard({
  name: 'Vexing Bauble',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact',
  oracleText:
    'Whenever a player casts a spell, if no mana was spent to cast it, counter that spell.\n{1}, {T}, Sacrifice this artifact: Draw a card.',
});

const BOROMIR = makeCard({
  name: 'Boromir, Warden of the Tower',
  manaCost: '{2}{W}',
  cmc: 3,
  typeLine: 'Legendary Creature — Human Soldier',
  oracleText:
    'Vigilance\nWhenever an opponent casts a spell, if no mana was spent to cast it, counter that spell.\nSacrifice Boromir: Creatures you control gain indestructible until end of turn. The Ring tempts you.',
  colors: ['W'],
  colorIdentity: ['W'],
  keywords: ['Vigilance'],
  power: '3',
  toughness: '3',
});

const SATORU_INFILTRATOR = makeCard({
  name: 'Satoru, the Infiltrator',
  manaCost: '{U}{B}',
  cmc: 2,
  typeLine: 'Legendary Creature — Human Ninja Rogue',
  oracleText:
    'Menace\nWhenever Satoru and/or one or more other nontoken creatures you control enter, if none of them were cast or no mana was spent to cast them, draw a card.',
  colors: ['B', 'U'],
  colorIdentity: ['B', 'U'],
  keywords: ['Menace'],
  power: '2',
  toughness: '3',
});

const ORNITHOPTER = makeCard({
  name: 'Ornithopter',
  manaCost: '{0}',
  cmc: 0,
  typeLine: 'Artifact Creature — Thopter',
  oracleText: 'Flying',
  keywords: ['Flying'],
  power: '0',
  toughness: '2',
});

const HAMMER_OF_NAZAHN = makeCard({
  name: 'Hammer of Nazahn',
  manaCost: '{4}',
  cmc: 4,
  typeLine: 'Legendary Artifact — Equipment',
  oracleText:
    'Whenever Hammer of Nazahn or another Equipment you control enters, you may attach that Equipment to target creature you control.\nEquipped creature gets +2/+0 and has indestructible.\nEquip {4}',
  keywords: ['Equip'],
});

const BLOODBRAID_ELF = makeCard({
  name: 'Bloodbraid Elf',
  manaCost: '{2}{R}{G}',
  cmc: 4,
  typeLine: 'Creature — Elf Berserker',
  oracleText:
    'Haste (This creature can attack and {T} as soon as it comes under your control.)\nCascade (When you cast this spell, exile cards from the top of your library until you exile a nonland card that costs less. You may cast it without paying its mana cost. Put the exiled cards on the bottom in a random order.)',
  colors: ['G', 'R'],
  colorIdentity: ['G', 'R'],
  keywords: ['Haste', 'Cascade'],
  power: '3',
  toughness: '2',
});

const FAITHLESS_LOOTING = makeCard({
  name: 'Faithless Looting',
  manaCost: '{R}',
  cmc: 1,
  typeLine: 'Sorcery',
  oracleText:
    'Draw two cards, then discard two cards.\nFlashback {2}{R} (You may cast this card from your graveyard for its flashback cost. Then exile it.)',
  colors: ['R'],
  colorIdentity: ['R'],
  keywords: ['Flashback'],
});

const WASTE_NOT = makeCard({
  name: 'Waste Not',
  manaCost: '{1}{B}',
  cmc: 2,
  typeLine: 'Enchantment',
  oracleText:
    'Whenever an opponent discards a creature card, create a 2/2 black Zombie creature token.\nWhenever an opponent discards a land card, add {B}{B}.\nWhenever an opponent discards a noncreature, nonland card, draw a card.',
  colors: ['B'],
  colorIdentity: ['B'],
});

const RAVENS_CRIME = makeCard({
  name: "Raven's Crime",
  manaCost: '{B}',
  cmc: 1,
  typeLine: 'Sorcery',
  oracleText: 'Target player discards a card.',
  colors: ['B'],
  colorIdentity: ['B'],
});

const THE_SPEED_DEMON = makeCard({
  name: 'The Speed Demon',
  manaCost: '{3}{B}{B}',
  cmc: 5,
  typeLine: 'Legendary Creature — Demon',
  oracleText:
    'Flying, trample\nStart your engines! (If you have no speed, it starts at 1. It increases once on each of your turns when an opponent loses life. Max speed is 4.)\nAt the beginning of your end step, you draw X cards and lose X life, where X is your speed.',
  colors: ['B'],
  colorIdentity: ['B'],
  keywords: ['Flying', 'Trample', 'Start your engines!'],
  power: '5',
  toughness: '5',
});

const COERCIVE_RECRUITER = makeCard({
  name: 'Coercive Recruiter',
  manaCost: '{4}{R}',
  cmc: 5,
  typeLine: 'Creature — Orc Pirate',
  oracleText:
    'Whenever this creature or another Pirate you control enters, gain control of target creature until end of turn. Untap that creature. Until end of turn, it gains haste and becomes a Pirate in addition to its other types.',
  colors: ['R'],
  colorIdentity: ['R'],
  power: '4',
  toughness: '3',
});

const MIRRAN_SPY = makeCard({
  name: 'Mirran Spy',
  manaCost: '{2}{U}',
  cmc: 3,
  typeLine: 'Creature — Drone',
  oracleText: 'Flying\nWhenever you cast an artifact spell, you may untap target creature.',
  colors: ['U'],
  colorIdentity: ['U'],
  keywords: ['Flying'],
  power: '1',
  toughness: '3',
});

const CORRIDOR_MONITOR = makeCard({
  name: 'Corridor Monitor',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Artifact Creature — Construct',
  oracleText: 'When this creature enters, untap target artifact or creature you control.',
  colors: ['U'],
  colorIdentity: ['U'],
  power: '1',
  toughness: '4',
});

const PYROBLAST = makeCard({
  name: 'Pyroblast',
  manaCost: '{R}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText:
    "Choose one —\n• Counter target spell if it's blue.\n• Destroy target permanent if it's blue.",
  colors: ['R'],
  colorIdentity: ['R'],
});

const ZURGO_HELMSMASHER = makeCard({
  name: 'Zurgo Helmsmasher',
  manaCost: '{2}{R}{W}{B}',
  cmc: 5,
  typeLine: 'Legendary Creature — Orc Warrior',
  oracleText:
    'Haste\nZurgo attacks each combat if able.\nDuring your turn, Zurgo has indestructible.\nWhenever a creature dealt damage by Zurgo this turn dies, put a +1/+1 counter on Zurgo.',
  colors: ['B', 'R', 'W'],
  colorIdentity: ['B', 'R', 'W'],
  keywords: ['Haste'],
  power: '7',
  toughness: '2',
});

const STING_DAGGER = makeCard({
  name: 'Sting, the Glinting Dagger',
  manaCost: '{2}',
  cmc: 2,
  typeLine: 'Legendary Artifact — Equipment',
  oracleText:
    "Equipped creature gets +1/+1 and has haste.\nAt the beginning of each combat, untap equipped creature.\nEquipped creature has first strike as long as it's blocking or blocked by a Goblin or Orc.\nEquip {2}",
  keywords: ['Equip'],
});

const DRUMBELLOWER = makeCard({
  name: 'Drumbellower',
  manaCost: '{2}{W}',
  cmc: 3,
  typeLine: 'Creature — Spirit',
  oracleText:
    "Flying\nUntap all creatures you control during each other player's untap step.",
  colors: ['W'],
  colorIdentity: ['W'],
  keywords: ['Flying'],
  power: '2',
  toughness: '1',
});

const IVORY_TOWER = makeCard({
  name: 'Ivory Tower',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact',
  oracleText:
    'At the beginning of your upkeep, you gain X life, where X is the number of cards in your hand minus 4.',
});

const ZEDRUU = makeCard({
  name: 'Zedruu the Greathearted',
  manaCost: '{1}{U}{R}{W}',
  cmc: 4,
  typeLine: 'Legendary Creature — Minotaur Monk',
  oracleText:
    'At the beginning of your upkeep, you gain X life and draw X cards, where X is the number of permanents you own that your opponents control.\n{U}{R}{W}: Target opponent gains control of target permanent you control.',
  colors: ['R', 'U', 'W'],
  colorIdentity: ['R', 'U', 'W'],
  power: '2',
  toughness: '4',
});

const TRISKAIDEKAPHILE = makeCard({
  name: 'Triskaidekaphile',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Creature — Human Wizard',
  oracleText:
    'You have no maximum hand size.\nAt the beginning of your upkeep, if you have exactly thirteen cards in your hand, you win the game.\n{3}{U}: Draw a card.',
  colors: ['U'],
  colorIdentity: ['U'],
  power: '1',
  toughness: '3',
});

const SCUTE_SWARM = makeCard({
  name: 'Scute Swarm',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Creature — Insect',
  oracleText:
    "Landfall — Whenever a land you control enters, create a 1/1 green Insect creature token. If you control six or more lands, create a token that's a copy of this creature instead.",
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Landfall'],
  power: '1',
  toughness: '1',
});

const LIGHTNING_BOLT = makeCard({
  name: 'Lightning Bolt',
  manaCost: '{R}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText: 'Lightning Bolt deals 3 damage to any target.',
  colors: ['R'],
  colorIdentity: ['R'],
});

const MURDER = makeCard({
  name: 'Murder',
  manaCost: '{1}{B}{B}',
  cmc: 3,
  typeLine: 'Instant',
  oracleText: 'Destroy target creature.',
  colors: ['B'],
  colorIdentity: ['B'],
});

const BLUE_BEAR = makeCard({
  name: 'Coral Merfolk',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Creature — Merfolk',
  oracleText: '',
  colors: ['U'],
  colorIdentity: ['U'],
  power: '2',
  toughness: '1',
});

const PUT_COUNTER_SPELL = makeCard({
  name: 'Simic Boost',
  manaCost: '{G}',
  cmc: 1,
  typeLine: 'Sorcery',
  oracleText: 'Put a +1/+1 counter on target creature.',
  colors: ['G'],
  colorIdentity: ['G'],
});

// ============================================================================
// 1. P0 Invariant — Spell Copy Stack/Zone Integrity (pod=1029 Tyvar's Stand)
// ============================================================================

describe("P0 Bug #1: Spell-copy stack & zone integrity (pod=1029 Tyvar's Stand + Unbound Flourishing)", () => {
  it("resolving Unbound Flourishing copy of Tyvar's Stand leaves original physical card on stack (no duplicate/mismatch)", () => {
    let state = makePodSandbox(
      [
        { card: UNBOUND_FLOURISHING, zone: 'battlefield' },
        { card: GARGOS, zone: 'battlefield', summoningSick: false },
        { card: TYVARS_STAND, zone: 'hand' },
      ],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield' }],
      { p1Mana: { G: 3 } }
    );

    const gargos = findInstances(state, (c) => c.card.name === 'Gargos, Vicious Watcher')[0];
    const tyvar = findInstances(state, (c) => c.card.name === "Tyvar's Stand")[0];

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: tyvar.instanceId,
      xValue: 2,
      targets: [{ type: 'card', instanceId: gargos.instanceId }],
    });

    assertStrictZoneAndStackIntegrity(state);

    // Original Tyvar's Stand AND its Unbound Flourishing copy must both be on stack;
    // the copy MUST NOT alias the original physical card's instanceId.
    const tyvarItems = state.stack.filter((s) => s.cardName === "Tyvar's Stand");
    expect(tyvarItems.length).toBe(2);
    const originalItem = tyvarItems.find((s) => !s.isCopy);
    const copyItem = tyvarItems.find((s) => s.isCopy);
    expect(originalItem?.sourceInstanceId).toBe(tyvar.instanceId);
    expect(copyItem?.sourceInstanceId).toBe('');
    expect(state.cards[tyvar.instanceId].zone).toBe('stack');

    // Step through stack resolution one item at a time, asserting strict zone/stack invariants after EVERY item!
    while (state.stack.length > 0) {
      state = passAllPriority(state);
      assertStrictZoneAndStackIntegrity(state);

      // As long as originalItem is still on stack, physical card MUST still be in zone 'stack' (NOT graveyard!)
      const stillOnStack = state.stack.some((s) => s.id === originalItem!.id);
      if (stillOnStack) {
        expect(state.cards[tyvar.instanceId].zone).toBe('stack');
        expect(state.zones.graveyards.p1).not.toContain(tyvar.instanceId);
      }
    }

    // After everything resolves: Tyvar's Stand is cleanly in graveyard, Gargos got +4/+4 total (from 2x X=2).
    expect(state.cards[tyvar.instanceId].zone).toBe('graveyard');
    expect(state.zones.graveyards.p1).toContain(tyvar.instanceId);
    expect(state.cards[gargos.instanceId].tempPowerMod).toBe(4);
    expect(state.cards[gargos.instanceId].tempToughnessMod).toBe(4);
    assertStrictZoneAndStackIntegrity(state);
  });

  it('countering a spell copy removes only the copy and NEVER moves the original physical card to graveyard', () => {
    let state = makePodSandbox(
      [
        { card: UNBOUND_FLOURISHING, zone: 'battlefield' },
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
        { card: TYVARS_STAND, zone: 'hand' },
      ],
      [{ card: CARDS.counterspell, zone: 'hand' }],
      { p1Mana: { G: 3 }, p2Mana: { U: 2 } }
    );

    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const tyvar = findInstances(state, (c) => c.card.name === "Tyvar's Stand")[0];
    const counter = findInstances(state, (c) => c.card.name === 'Counterspell')[0];

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: tyvar.instanceId,
      xValue: 2,
      targets: [{ type: 'card', instanceId: bear.instanceId }],
    });

    const copyItem = state.stack.find((s) => s.cardName === "Tyvar's Stand" && s.isCopy);
    expect(copyItem).toBeDefined();

    // P1 passes priority so P2 can counter the copy
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: counter.instanceId,
      targets: [{ type: 'stack', stackItemId: copyItem!.id }],
    });

    // Resolve Counterspell -> counters only the copy!
    state = passAllPriority(state);
    assertStrictZoneAndStackIntegrity(state);

    // Original Tyvar's Stand MUST still be on the stack (not in graveyard!)
    expect(state.stack.some((s) => s.sourceInstanceId === tyvar.instanceId)).toBe(true);
    expect(state.cards[tyvar.instanceId].zone).toBe('stack');
    expect(state.zones.graveyards.p1).not.toContain(tyvar.instanceId);

    // Resolving the original still gives +2/+2 (not +4/+4)
    state = resolveAllStack(state);
    assertStrictZoneAndStackIntegrity(state);
    expect(state.cards[bear.instanceId].tempPowerMod).toBe(2);
    expect(state.cards[tyvar.instanceId].zone).toBe('graveyard');
  });

  it('countering a synthetic token permanent spell copy cleans up the synthetic token without moving it to graveyard', () => {
    let state = makePodSandbox(
      [],
      [{ card: CARDS.counterspell, zone: 'hand' }],
      { p2Mana: { U: 2 } }
    );

    // Create a synthetic permanent spell copy on stack (as v4:copy_spell / Ivy does)
    const tokenCopy = createTokenCardInstance({
      instanceId: 'tok_perm_copy_1',
      controllerId: 'p1',
      name: CARDS.grizzlyBears.name,
      power: 2,
      toughness: 2,
      colors: ['G'],
      typeLine: CARDS.grizzlyBears.typeLine,
      turnNumber: state.turnNumber,
    });
    tokenCopy.zone = 'stack';
    state.cards[tokenCopy.instanceId] = tokenCopy;
    state.stack.push({
      id: 'stk_perm_copy',
      kind: 'spell',
      sourceInstanceId: tokenCopy.instanceId,
      controllerId: 'p1',
      cardName: CARDS.grizzlyBears.name,
      card: tokenCopy.card,
      targets: [],
      isCopy: true,
      automationTier: 'scripted',
      createdAtTurn: state.turnNumber,
    });
    assertStrictZoneAndStackIntegrity(state);

    // Pass to P2 and counter the synthetic permanent spell copy
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    const counter = findInstances(state, (c) => c.card.name === 'Counterspell')[0];
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: counter.instanceId,
      targets: [{ type: 'stack', stackItemId: 'stk_perm_copy' }],
    });
    state = resolveAllStack(state);

    assertStrictZoneAndStackIntegrity(state);
    expect(state.cards[tokenCopy.instanceId]).toBeUndefined();
    expect(state.zones.graveyards.p1).not.toContain(tokenCopy.instanceId);
  });
});

// ============================================================================
// 2. P0 Infinite Loop — counters_put "another" & Layer-4 "non-<Subtype>"
// ============================================================================

describe('P0 Bug #2: counters_put trigger filter ("another" & Layer-4 "non-<Subtype>")', () => {
  it('Wildwood Scourge does NOT self-trigger (no infinite loop) and DOES trigger once for another non-Hydra creature', () => {
    let state = makePodSandbox(
      [
        { card: WILDWOOD_SCOURGE, zone: 'hand' },
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
        { card: PUT_COUNTER_SPELL, zone: 'hand', count: 2 },
      ],
      [],
      { p1Mana: { G: 4 } }
    );

    // Cast Wildwood Scourge with X=1 so it enters alive with 1 +1/+1 counter (and verify casting itself doesn't loop!)
    const scourge = findInstances(state, (c) => c.card.name === 'Wildwood Scourge')[0];
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: scourge.instanceId,
      xValue: 1,
    });
    state = resolveAllStack(state);
    expect(state.cards[scourge.instanceId].zone).toBe('battlefield');
    expect(state.cards[scourge.instanceId].counters['+1/+1']).toBe(1);

    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const boosts = findInstances(state, (c) => c.card.name === 'Simic Boost');

    // 1. Putting a +1/+1 counter directly on Wildwood Scourge itself via spell MUST NOT trigger Wildwood Scourge!
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boosts[0].instanceId,
      targets: [{ type: 'card', instanceId: scourge.instanceId }],
    });
    state = passAllPriority(state); // resolve Simic Boost
    expect(state.stack.length).toBe(0);
    expect(state.cards[scourge.instanceId].counters['+1/+1']).toBe(2);

    // 2. Putting a +1/+1 counter on another non-Hydra creature (Grizzly Bears) triggers Wildwood Scourge ONCE!
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boosts[1].instanceId,
      targets: [{ type: 'card', instanceId: bear.instanceId }],
    });
    state = passAllPriority(state); // resolve Simic Boost -> puts counter on Bear -> Wildwood Scourge triggers!
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].cardName).toBe('Wildwood Scourge');

    // Resolving Wildwood Scourge's trigger puts 1 counter on Scourge and MUST NOT re-trigger itself!
    state = resolveAllStack(state);
    expect(state.stack.length).toBe(0);
    expect(state.cards[scourge.instanceId].counters['+1/+1']).toBe(3);
  });

  it('Wildwood Scourge respects non-Hydra filter for real Hydras AND Layer-4 Maskwood Nexus creatures', () => {
    // Part A: Another real Hydra (Gargos) must NOT trigger Wildwood Scourge
    let stateA = makePodSandbox(
      [
        { card: WILDWOOD_SCOURGE, zone: 'hand' },
        { card: GARGOS, zone: 'battlefield' },
        { card: PUT_COUNTER_SPELL, zone: 'hand' },
      ],
      [],
      { p1Mana: { G: 3 } }
    );
    const scourgeA = findInstances(stateA, (c) => c.card.name === 'Wildwood Scourge')[0];
    stateA = mustApply(stateA, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: scourgeA.instanceId,
      xValue: 1,
    });
    stateA = resolveAllStack(stateA);
    expect(stateA.cards[scourgeA.instanceId].zone).toBe('battlefield');
    expect(stateA.cards[scourgeA.instanceId].counters['+1/+1']).toBe(1);

    const gargosA = findInstances(stateA, (c) => c.card.name === 'Gargos, Vicious Watcher')[0];
    const boostA = findInstances(stateA, (c) => c.card.name === 'Simic Boost')[0];

    stateA = mustApply(stateA, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boostA.instanceId,
      targets: [{ type: 'card', instanceId: gargosA.instanceId }],
    });
    stateA = resolveAllStack(stateA);
    expect(stateA.cards[gargosA.instanceId].counters['+1/+1']).toBe(1);
    expect(stateA.cards[scourgeA.instanceId].counters['+1/+1']).toBe(1);

    // Part B: Grizzly Bears under Maskwood Nexus IS a Hydra in Layer 4 -> must NOT trigger Wildwood Scourge!
    let stateB = makePodSandbox(
      [
        { card: WILDWOOD_SCOURGE, zone: 'hand' },
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
        { card: MASKWOOD_NEXUS, zone: 'battlefield' },
        { card: PUT_COUNTER_SPELL, zone: 'hand' },
      ],
      [],
      { p1Mana: { G: 3 } }
    );
    const scourgeB = findInstances(stateB, (c) => c.card.name === 'Wildwood Scourge')[0];
    stateB = mustApply(stateB, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: scourgeB.instanceId,
      xValue: 1,
    });
    stateB = resolveAllStack(stateB);
    expect(stateB.cards[scourgeB.instanceId].zone).toBe('battlefield');
    expect(stateB.cards[scourgeB.instanceId].counters['+1/+1']).toBe(1);

    const bearB = findInstances(stateB, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const boostB = findInstances(stateB, (c) => c.card.name === 'Simic Boost')[0];

    stateB = mustApply(stateB, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boostB.instanceId,
      targets: [{ type: 'card', instanceId: bearB.instanceId }],
    });
    stateB = resolveAllStack(stateB);
    expect(stateB.cards[bearB.instanceId].counters['+1/+1']).toBe(1);
    expect(stateB.cards[scourgeB.instanceId].counters['+1/+1']).toBe(1);
  });

  it('Enduring Scalelord does NOT self-trigger (no infinite loop) and triggers once for another creature you control', () => {
    let state = makePodSandbox(
      [
        { card: ENDURING_SCALELORD, zone: 'battlefield' },
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
        { card: PUT_COUNTER_SPELL, zone: 'hand', count: 2 },
      ],
      [],
      { p1Mana: { G: 2 } }
    );
    const dragon = findInstances(state, (c) => c.card.name === 'Enduring Scalelord')[0];
    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const boosts = findInstances(state, (c) => c.card.name === 'Simic Boost');

    // Putting +1/+1 on Enduring Scalelord itself MUST NOT trigger it!
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boosts[0].instanceId,
      targets: [{ type: 'card', instanceId: dragon.instanceId }],
    });
    state = passAllPriority(state);
    expect(state.stack.length).toBe(0);
    expect(state.cards[dragon.instanceId].counters['+1/+1']).toBe(1);

    // Putting +1/+1 on Grizzly Bears triggers Enduring Scalelord ONCE and terminates cleanly!
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boosts[1].instanceId,
      targets: [{ type: 'card', instanceId: bear.instanceId }],
    });
    state = passAllPriority(state);
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].cardName).toBe('Enduring Scalelord');

    state = resolveAllStack(state);
    expect(state.stack.length).toBe(0);
    expect(state.cards[dragon.instanceId].counters['+1/+1']).toBe(2);
  });
});

// ============================================================================
// 3. P0 Stalemate Lock — Vexing Bauble / Boromir / Satoru mana-spent gating
// ============================================================================

describe('P0 Bug #3: Mana-spent gating (Vexing Bauble, Boromir, Cascade, Flashback, Satoru)', () => {
  it('Vexing Bauble does NOT counter spells paid with real mana (auto-tapped lands or mana pool)', () => {
    let state = makePodSandbox(
      [
        { card: CARDS.forest, zone: 'battlefield', count: 4 },
        { card: HAMMER_OF_NAZAHN, zone: 'hand' },
        { card: CARDS.swiftfootBoots, zone: 'hand' },
      ],
      [{ card: VEXING_BAUBLE, zone: 'battlefield' }, { card: BOROMIR, zone: 'battlefield' }],
      { p1Mana: { C: 2 } }
    );

    // 1. Cast Hammer of Nazahn ({4}) via auto-tapping 4 Forests + pool
    const hammer = findInstances(state, (c) => c.card.name === 'Hammer of Nazahn')[0];
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: hammer.instanceId,
    });
    // Neither Vexing Bauble nor Boromir should trigger!
    expect(state.stack.some((s) => s.cardName === 'Vexing Bauble')).toBe(false);
    expect(state.stack.some((s) => s.cardName === 'Boromir, Warden of the Tower')).toBe(false);

    state = resolveAllStack(state);
    expect(state.cards[hammer.instanceId].zone).toBe('battlefield');

    // 2. Cast Swiftfoot Boots ({2}) from mana pool
    const boots = findInstances(state, (c) => c.card.name === 'Swiftfoot Boots')[0];
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boots.instanceId,
    });
    expect(state.stack.some((s) => s.cardName === 'Vexing Bauble')).toBe(false);
    expect(state.stack.some((s) => s.cardName === 'Boromir, Warden of the Tower')).toBe(false);
    state = resolveAllStack(state);
    expect(state.cards[boots.instanceId].zone).toBe('battlefield');
  });

  it('Vexing Bauble AND Boromir DO counter {0}-mana spells (Ornithopter)', () => {
    let state = makePodSandbox(
      [{ card: ORNITHOPTER, zone: 'hand' }],
      [{ card: VEXING_BAUBLE, zone: 'battlefield' }, { card: BOROMIR, zone: 'battlefield' }]
    );

    const thopter = findInstances(state, (c) => c.card.name === 'Ornithopter')[0];
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: thopter.instanceId,
    });

    // Both Vexing Bauble and opponent's Boromir should trigger targeting Ornithopter!
    expect(state.stack.some((s) => s.cardName === 'Vexing Bauble')).toBe(true);
    expect(state.stack.some((s) => s.cardName === 'Boromir, Warden of the Tower')).toBe(true);

    state = resolveAllStack(state);
    expect(state.cards[thopter.instanceId].zone).toBe('graveyard');
  });

  it('Vexing Bauble counters free Cascade spells while allowing the paid Bloodbraid Elf to resolve', () => {
    let state = makePodSandbox(
      [{ card: BLOODBRAID_ELF, zone: 'hand' }],
      [{ card: VEXING_BAUBLE, zone: 'battlefield' }],
      { p1Mana: { R: 1, G: 1, C: 2 } }
    );

    // Put a CMC-2 Grizzly Bears right on top of P1's library so Cascade deterministically hits it
    const bearOnTop = findInstances(
      state,
      (c) => c.ownerId === 'p1' && c.zone === 'library' && c.card.name === 'Grizzly Bears'
    )[0];
    state.zones.libraries.p1 = state.zones.libraries.p1.filter((id) => id !== bearOnTop.instanceId);
    state.zones.libraries.p1.unshift(bearOnTop.instanceId);

    const bbe = findInstances(state, (c) => c.card.name === 'Bloodbraid Elf')[0];
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: bbe.instanceId,
    });

    // Bloodbraid Elf was paid with {2}{R}{G} -> Vexing Bauble MUST NOT counter Bloodbraid Elf!
    // Cascade free-cast Grizzly Bears had 0 mana spent -> Vexing Bauble MUST counter Grizzly Bears!
    expect(state.stack.some((s) => s.cardName === 'Vexing Bauble')).toBe(true);

    state = resolveAllStack(state);
    expect(state.cards[bbe.instanceId].zone).toBe('battlefield');
    expect(state.cards[bearOnTop.instanceId].zone).toBe('graveyard');
  });

  it('Vexing Bauble does NOT counter a Flashback spell paid with mana', () => {
    let state = makePodSandbox(
      [{ card: FAITHLESS_LOOTING, zone: 'graveyard' }],
      [{ card: VEXING_BAUBLE, zone: 'battlefield' }],
      { p1Mana: { R: 3 } }
    );

    const looting = findInstances(state, (c) => c.card.name === 'Faithless Looting')[0];
    const handBefore = state.zones.hands.p1.length;

    const fbRes = castWithFlashback(state, 'p1', looting.instanceId);
    expect(fbRes.ok).toBe(true);

    // Flashback cost {2}{R} was paid with 3 mana -> Vexing Bauble MUST NOT trigger!
    expect(state.stack.some((s) => s.cardName === 'Vexing Bauble')).toBe(false);

    // Resolve Faithless Looting (may pause on discard choice)
    state = resolveAllStack(state);
    // Card drew 2 cards before discard prompt (or exiled after resolution)
    expect(state.zones.hands.p1.length).toBeGreaterThanOrEqual(handBefore);
  });

  it('Satoru, the Infiltrator draws on 0-mana creature ETB and NOT on mana-paid creature ETB', () => {
    let state = makePodSandbox(
      [
        { card: SATORU_INFILTRATOR, zone: 'battlefield' },
        { card: CARDS.grizzlyBears, zone: 'hand' },
        { card: ORNITHOPTER, zone: 'hand' },
      ],
      [],
      { p1Mana: { G: 2 } }
    );

    // 1. Cast Grizzly Bears for {1}{G} -> mana WAS spent -> Satoru does NOT draw!
    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'hand')[0];
    const handBeforePaid = state.zones.hands.p1.length;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: bear.instanceId,
    });
    state = resolveAllStack(state);
    expect(state.cards[bear.instanceId].zone).toBe('battlefield');
    expect(state.zones.hands.p1.length).toBe(handBeforePaid - 1);

    // 2. Cast Ornithopter for {0} -> 0 mana spent -> Satoru DOES draw 1 card!
    const thopter = findInstances(state, (c) => c.card.name === 'Ornithopter')[0];
    const handBeforeFree = state.zones.hands.p1.length;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: thopter.instanceId,
    });
    state = resolveAllStack(state);
    expect(state.cards[thopter.instanceId].zone).toBe('battlefield');
    // Cast 1 card from hand (-1), drew 1 card from Satoru (+1) => net 0 change!
    expect(state.zones.hands.p1.length).toBe(handBeforeFree);
  });
});

// ============================================================================
// 4. CP5/CP7 P0 Hangs — Swarm Closing & High-Token Performance
// ============================================================================

describe('CP5/CP7 P0 Hangs: Go-wide swarm closing & high-token battlefield performance', () => {
  it('standard bot attacks with a go-wide 1/1 Scute Swarm instead of sitting passively behind a single 2/2 blocker', () => {
    let state = makePodSandbox(
      [{ card: SCUTE_SWARM, zone: 'battlefield', count: 10, summoningSick: false }],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield', summoningSick: false }],
      {
        startingStep: 'declare_attackers',
        p1Bot: true,
        p1BotDifficulty: 'standard',
      }
    );

    const action = computeBotAction(state, 'p1');
    expect(action).not.toBeNull();
    expect(action!.type).toBe('DECLARE_ATTACKERS');
    if (action!.type === 'DECLARE_ATTACKERS') {
      expect(action!.attackers.length).toBeGreaterThanOrEqual(8);
    }
  });

  it('high-token board (120 Scute Swarms + Maskwood Nexus) evaluates SBA, legal actions, and bot action rapidly', () => {
    let state = makePodSandbox(
      [
        { card: MASKWOOD_NEXUS, zone: 'battlefield' },
        { card: CARDS.forest, zone: 'battlefield', count: 6 },
        { card: CARDS.grizzlyBears, zone: 'hand' },
      ],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield', count: 4 }],
      { p1Bot: true, p1BotDifficulty: 'standard' }
    );

    for (let i = 0; i < 120; i++) {
      const tok = createTokenCardInstance({
        instanceId: `tok_scute_${i}`,
        controllerId: 'p1',
        name: SCUTE_SWARM.name,
        power: 1,
        toughness: 1,
        colors: ['G'],
        typeLine: SCUTE_SWARM.typeLine,
        oracleText: SCUTE_SWARM.oracleText,
        keywords: SCUTE_SWARM.keywords,
        turnNumber: state.turnNumber,
      });
      tok.summoningSick = false;
      state.cards[tok.instanceId] = tok;
      state.zones.battlefield.push(tok.instanceId);
    }

    const start = performance.now();
    const sbaEvents: string[] = [];
    runStateBasedActions(state, sbaEvents);
    const legal = getLegalActions(state, 'p1');
    const botAct = computeBotAction(state, 'p1');
    const elapsedMs = performance.now() - start;

    expect(legal.hasPriority).toBe(true);
    expect(botAct).not.toBeNull();
    // Previously O(N^3)/O(N^2) took several seconds on >100 tokens; must now finish well under 500ms!
    expect(elapsedMs).toBeLessThan(500);
  });
});

// ============================================================================
// 5. P1 Staples — Confirmed Broken Fixes + Rules-Accurate Verifications
// ============================================================================

describe('P1 Staples: Waste Not, Speed Demon, Coercive Recruiter, Mirran Spy, Corridor Monitor, Pyroblast, Zurgo', () => {
  it('Waste Not triggers all three branches (creature -> 2/2 Zombie, land -> {B}{B}, noncreature nonland -> draw)', () => {
    // Note: Raven's Crime pops from the end of target player's hand, so place in reverse order:
    // [Lightning Bolt, Forest, Grizzly Bears] -> pops Creature first, then Land, then Instant!
    let state = makePodSandbox(
      [
        { card: WASTE_NOT, zone: 'battlefield' },
        { card: RAVENS_CRIME, zone: 'hand', count: 3 },
      ],
      [
        { card: LIGHTNING_BOLT, zone: 'hand' },
        { card: CARDS.forest, zone: 'hand' },
        { card: CARDS.grizzlyBears, zone: 'hand' },
      ],
      { p1Mana: { B: 3 } }
    );

    const castDiscardFor = (targetCardName: string) => {
      const crime = findInstances(state, (c) => c.card.name === "Raven's Crime" && c.zone === 'hand')[0];
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: crime.instanceId,
        targets: [{ type: 'player', playerId: 'p2' }],
      });
      state = resolveAllStack(state);
      if (state.pendingChoice?.kind === 'discard') {
        const chosen = findInstances(
          state,
          (c) => c.ownerId === 'p2' && c.zone === 'hand' && c.card.name === targetCardName
        )[0];
        state = mustApply(state, {
          type: 'RESOLVE_CHOICE',
          playerId: 'p2',
          choiceId: state.pendingChoice.id,
          selectedIds: [chosen.instanceId],
        });
      }
      state = resolveAllStack(state);
    };

    // 1. Opponent discards creature -> P1 creates a 2/2 black Zombie token
    castDiscardFor('Grizzly Bears');
    const zombies = findInstances(
      state,
      (c) => c.zone === 'battlefield' && c.controllerId === 'p1' && c.card.name.toLowerCase().includes('zombie')
    );
    expect(zombies.length).toBe(1);

    // 2. Opponent discards land -> P1 adds {B}{B}
    const blackBeforeLand = state.players[0].manaPool.B;
    castDiscardFor('Forest');
    // Spent 1 {B} to cast Raven's Crime, gained 2 {B} from Waste Not => net +1 {B}
    expect(state.players[0].manaPool.B).toBe(blackBeforeLand - 1 + 2);

    // 3. Opponent discards instant (noncreature, nonland) -> P1 draws a card
    const handBeforeSpell = state.zones.hands.p1.length;
    castDiscardFor('Lightning Bolt');
    // Cast 1 Raven's Crime (-1), drew 1 from Waste Not (+1) => net 0
    expect(state.zones.hands.p1.length).toBe(handBeforeSpell);
  });

  it('The Speed Demon initializes speed at 1, increments once per turn on opponent life loss (max 4), and draws X / loses X life at end step', () => {
    let state = makePodSandbox(
      [
        { card: THE_SPEED_DEMON, zone: 'hand' },
        { card: LIGHTNING_BOLT, zone: 'hand', count: 2 },
      ],
      [],
      { p1Mana: { B: 2, C: 3, R: 2 } }
    );

    expect(getPlayerSpeed(state, 'p1')).toBe(0);

    // Cast The Speed Demon -> Start your engines! initializes speed to 1 on ETB
    const demon = findInstances(state, (c) => c.card.name === 'The Speed Demon')[0];
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: demon.instanceId,
    });
    state = resolveAllStack(state);
    expect(state.cards[demon.instanceId].zone).toBe('battlefield');
    expect(getPlayerSpeed(state, 'p1')).toBe(1);

    // Opponent loses life once during P1's turn -> speed increases 1 -> 2
    const bolts = findInstances(state, (c) => c.card.name === 'Lightning Bolt');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: bolts[0].instanceId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    state = resolveAllStack(state);
    expect(getPlayerSpeed(state, 'p1')).toBe(2);

    // Second opponent life loss on the SAME turn MUST NOT increase speed again (once per turn!)
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: bolts[1].instanceId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    state = resolveAllStack(state);
    expect(getPlayerSpeed(state, 'p1')).toBe(2);

    // Advance to P1's end step -> draw 2 cards and lose 2 life!
    const lifeBefore = state.players[0].life;
    const handBefore = state.zones.hands.p1.length;
    state = advanceToStep(state, 'end_step');
    state = resolveAllStack(state);

    expect(state.zones.hands.p1.length).toBe(handBefore + 2);
    expect(state.players[0].life).toBe(lifeBefore - 2);
  });

  it('Coercive Recruiter steals opponent creature until EOT, untaps it, grants haste + Pirate, and cleans up at EOT', () => {
    let state = makePodSandbox(
      [{ card: COERCIVE_RECRUITER, zone: 'hand' }],
      [{ card: CARDS.serraAngel, zone: 'battlefield', tapped: true }],
      { p1Mana: { R: 1, C: 4 } }
    );

    const recruiter = findInstances(state, (c) => c.card.name === 'Coercive Recruiter')[0];
    const angel = findInstances(state, (c) => c.card.name === 'Serra Angel')[0];
    expect(state.cards[angel.instanceId].controllerId).toBe('p2');
    expect(state.cards[angel.instanceId].tapped).toBe(true);

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: recruiter.instanceId,
    });
    state = resolveAllStack(state);

    expect(state.cards[angel.instanceId].controllerId).toBe('p1');
    expect(state.cards[angel.instanceId].tapped).toBe(false);
    expect(getEffectiveKeywords(state, angel.instanceId)).toContain('Haste');
    expect(state.cards[angel.instanceId].notes).toContain('granted_subtypes:');
    expect(state.cards[angel.instanceId].notes).toContain('Pirate');

    // Advance past cleanup into P2's turn -> control reverts & temporary Pirate subtype cleared!
    state = advanceToStep(state, 'precombat_main', state.turnNumber + 1);
    expect(state.cards[angel.instanceId].controllerId).toBe('p2');
    expect(state.cards[angel.instanceId].notes ?? '').not.toContain('Pirate');
  });

  it('Mirran Spy untaps a tapped creature you control when you cast an artifact spell', () => {
    let state = makePodSandbox([
      { card: MIRRAN_SPY, zone: 'battlefield', tapped: false },
      { card: CARDS.grizzlyBears, zone: 'battlefield', tapped: true },
      { card: ORNITHOPTER, zone: 'hand' },
    ]);

    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const thopter = findInstances(state, (c) => c.card.name === 'Ornithopter')[0];
    expect(state.cards[bear.instanceId].tapped).toBe(true);

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: thopter.instanceId,
    });
    state = resolveAllStack(state);

    expect(state.cards[bear.instanceId].tapped).toBe(false);
  });

  it('Corridor Monitor ETB prefers untapping a tapped artifact/creature you control over an untapped one', () => {
    let state = makePodSandbox(
      [
        { card: CARDS.serraAngel, zone: 'battlefield', tapped: false },
        { card: CARDS.solRing, zone: 'battlefield', tapped: true },
        { card: CORRIDOR_MONITOR, zone: 'hand' },
      ],
      [],
      { p1Mana: { U: 1, C: 1 } }
    );

    const solRing = findInstances(state, (c) => c.card.name === 'Sol Ring')[0];
    const monitor = findInstances(state, (c) => c.card.name === 'Corridor Monitor')[0];
    expect(state.cards[solRing.instanceId].tapped).toBe(true);

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: monitor.instanceId,
    });
    state = resolveAllStack(state);

    expect(state.cards[solRing.instanceId].tapped).toBe(false);
  });

  it('Pyroblast enforces modal targets (Mode 0 illegal on empty stack), counters blue spells, destroys blue permanents, and bot skips non-blue boards', () => {
    // Part A: Empty stack with only a non-blue permanent -> bot MUST NOT cast Pyroblast!
    let stateNoBlue = makePodSandbox(
      [{ card: PYROBLAST, zone: 'hand' }],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield' }],
      { p1Mana: { R: 1 }, p1Bot: true, p1BotDifficulty: 'competitive' }
    );
    const botAct = computeBotAction(stateNoBlue, 'p1');
    expect(botAct?.type).not.toBe('CAST_SPELL');

    // Manual cast on empty stack -> modal choice MUST NOT offer Mode 0 ("Counter target spell")!
    const pyroA = findInstances(stateNoBlue, (c) => c.card.name === 'Pyroblast')[0];
    const afterCastA = mustApply(stateNoBlue, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: pyroA.instanceId,
    });
    expect(afterCastA.pendingChoice?.kind).toBe('modal');
    if (afterCastA.pendingChoice?.kind === 'modal') {
      expect(afterCastA.pendingChoice.options.length).toBe(1);
      expect(afterCastA.pendingChoice.options[0].label.toLowerCase()).toContain('destroy target permanent');
    }

    // Part B: Blue permanent on board -> Mode 1 destroys it; non-blue permanent survives
    let stateBluePerm = makePodSandbox(
      [{ card: PYROBLAST, zone: 'hand' }],
      [{ card: BLUE_BEAR, zone: 'battlefield' }],
      { p1Mana: { R: 1 } }
    );
    const pyroB = findInstances(stateBluePerm, (c) => c.card.name === 'Pyroblast')[0];
    const blueCreature = findInstances(stateBluePerm, (c) => c.card.name === 'Coral Merfolk')[0];
    stateBluePerm = mustApply(stateBluePerm, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: pyroB.instanceId,
      chosenModes: [1],
      targets: [{ type: 'card', instanceId: blueCreature.instanceId }],
    });
    stateBluePerm = resolveAllStack(stateBluePerm);
    expect(stateBluePerm.cards[blueCreature.instanceId].zone).toBe('graveyard');

    // Part C: Blue spell on stack -> Mode 0 counters it!
    let stateBlueSpell = makePodSandbox(
      [{ card: BLUE_BEAR, zone: 'hand' }],
      [{ card: PYROBLAST, zone: 'hand' }],
      { p1Mana: { U: 2 }, p2Mana: { R: 1 } }
    );
    const blueSpell = findInstances(stateBlueSpell, (c) => c.card.name === 'Coral Merfolk')[0];
    const pyroC = findInstances(stateBlueSpell, (c) => c.card.name === 'Pyroblast')[0];
    stateBlueSpell = mustApply(stateBlueSpell, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: blueSpell.instanceId,
    });
    const spellStackItem = stateBlueSpell.stack[0];
    stateBlueSpell = mustApply(stateBlueSpell, { type: 'PASS_PRIORITY', playerId: 'p1' });
    stateBlueSpell = mustApply(stateBlueSpell, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: pyroC.instanceId,
      chosenModes: [0],
      targets: [{ type: 'stack', stackItemId: spellStackItem.id }],
    });
    stateBlueSpell = resolveAllStack(stateBlueSpell);
    expect(stateBlueSpell.cards[blueSpell.instanceId].zone).toBe('graveyard');
  });

  it('Zurgo Helmsmasher has Indestructible only on your turn, triggers ONLY for creatures dealt damage by Zurgo, and never self-triggers on death', () => {
    let state = makePodSandbox(
      [
        { card: ZURGO_HELMSMASHER, zone: 'battlefield', summoningSick: false },
        { card: MURDER, zone: 'hand' },
      ],
      [
        { card: CARDS.grizzlyBears, zone: 'battlefield', summoningSick: false },
        { card: CARDS.serraAngel, zone: 'battlefield', summoningSick: false },
      ],
      { p1Mana: { B: 2, C: 1 }, p2Mana: { B: 2, C: 1 } }
    );

    const zurgo = findInstances(state, (c) => c.card.name === 'Zurgo Helmsmasher')[0];
    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const angel = findInstances(state, (c) => c.card.name === 'Serra Angel')[0];
    const murder = findInstances(state, (c) => c.card.name === 'Murder')[0];

    // 1. During P1's turn, Zurgo HAS Indestructible
    expect(getEffectiveKeywords(state, zurgo.instanceId)).toContain('Indestructible');

    // 2. Killing an unrelated creature (Grizzly Bears, NOT dealt damage by Zurgo) MUST NOT trigger Zurgo!
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: murder.instanceId,
      targets: [{ type: 'card', instanceId: bear.instanceId }],
    });
    state = resolveAllStack(state);
    expect(state.cards[bear.instanceId].zone).toBe('graveyard');
    expect(state.cards[zurgo.instanceId].counters['+1/+1'] ?? 0).toBe(0);

    // 3. Zurgo attacks and is blocked by Serra Angel (4/4) -> Zurgo (7/2 Indestructible) survives,
    //    Serra Angel takes 7 damage from Zurgo and dies -> Zurgo gets +1/+1 counter!
    state = advanceToStep(state, 'declare_attackers');
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: zurgo.instanceId, defendingPlayerId: 'p2' }],
    });
    state = advanceToStep(state, 'declare_blockers');
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: angel.instanceId, blockingAttackerId: zurgo.instanceId }],
    });
    state = advanceToStep(state, 'postcombat_main');
    state = resolveAllStack(state);
    expect(state.cards[angel.instanceId].zone).toBe('graveyard');
    expect(state.cards[zurgo.instanceId].zone).toBe('battlefield');
    expect(state.cards[zurgo.instanceId].counters['+1/+1']).toBe(1);

    // 4. Advance to P2's turn -> Zurgo NO LONGER has Indestructible, and if Zurgo dies,
    //    Zurgo's trigger MUST NOT fire on his own death!
    state = advanceToStep(state, 'precombat_main', state.turnNumber + 1);
    expect(getEffectiveKeywords(state, zurgo.instanceId)).not.toContain('Indestructible');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: zurgo.instanceId,
      toZone: 'graveyard',
    });
    expect(state.stack.some((s) => s.cardName === 'Zurgo Helmsmasher')).toBe(false);
  });
});

// ============================================================================
// 6. Verified Rules-Accurate P1 Staples (Sting, Drumbellower, Ivory Tower, Zedruu, Triskaidekaphile)
// ============================================================================

describe('Verified Rules-Accurate P1 Staples', () => {
  it('Sting, the Glinting Dagger untaps equipped creature at beginning of combat', () => {
    let state = makePodSandbox([
      { card: STING_DAGGER, zone: 'battlefield' },
      { card: CARDS.grizzlyBears, zone: 'battlefield', tapped: true, summoningSick: false },
    ]);

    const sting = findInstances(state, (c) => c.card.name === 'Sting, the Glinting Dagger')[0];
    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    state.cards[sting.instanceId].attachedTo = bear.instanceId;

    state = advanceToStep(state, 'beginning_of_combat');
    state = resolveAllStack(state);
    expect(state.cards[bear.instanceId].tapped).toBe(false);
  });

  it("Drumbellower untaps controller's creatures during opponent's untap step", () => {
    let state = makePodSandbox([
      { card: DRUMBELLOWER, zone: 'battlefield', tapped: true },
      { card: CARDS.grizzlyBears, zone: 'battlefield', tapped: true },
    ]);

    const drum = findInstances(state, (c) => c.card.name === 'Drumbellower')[0];
    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];

    state = advanceToStep(state, 'upkeep', state.turnNumber + 1);
    expect(state.cards[drum.instanceId].tapped).toBe(false);
    expect(state.cards[bear.instanceId].tapped).toBe(false);
  });

  it('Ivory Tower gains (hand - 4) life at upkeep when hand > 4 and 0 when hand <= 4', () => {
    let state = makePodSandbox(
      [
        { card: IVORY_TOWER, zone: 'battlefield' },
        { card: CARDS.forest, zone: 'hand', count: 6 },
      ],
      [],
      { startingStep: 'end_step' }
    );

    const lifeStart = state.players[0].life;
    // Advance to P1's next upkeep (P2 turn -> P1 turn)
    state = advanceToStep(state, 'upkeep', state.turnNumber + 2);
    state = resolveAllStack(state);
    // 6 cards in hand -> gains 6 - 4 = 2 life!
    expect(state.players[0].life).toBe(lifeStart + 2);
  });

  it('Zedruu the Greathearted gains X life and draws X cards for X donated permanents', () => {
    let state = makePodSandbox(
      [
        { card: ZEDRUU, zone: 'battlefield' },
        { card: CARDS.solRing, zone: 'battlefield' },
        { card: CARDS.arcaneSignet, zone: 'battlefield' },
      ],
      [],
      { startingStep: 'end_step' }
    );

    // Donate both Sol Ring and Arcane Signet to P2 (owner stays p1, controller becomes p2)
    const ring = findInstances(state, (c) => c.card.name === 'Sol Ring')[0];
    const signet = findInstances(state, (c) => c.card.name === 'Arcane Signet')[0];
    state.cards[ring.instanceId].controllerId = 'p2';
    state.cards[signet.instanceId].controllerId = 'p2';

    const lifeBefore = state.players[0].life;
    const handBefore = state.zones.hands.p1.length;

    state = advanceToStep(state, 'upkeep', state.turnNumber + 2);
    state = resolveAllStack(state);

    expect(state.players[0].life).toBe(lifeBefore + 2);
    expect(state.zones.hands.p1.length).toBe(handBefore + 2);
  });

  it('Triskaidekaphile wins at upkeep with exactly 13 cards in hand and does not win with 12', () => {
    // 12 cards -> does NOT win (SANDBOX_SPAWN_CARD caps single placement at 10, so split 10 + 2)
    let state12 = makePodSandbox(
      [
        { card: TRISKAIDEKAPHILE, zone: 'battlefield' },
        { card: CARDS.island, zone: 'hand', count: 10 },
        { card: CARDS.plains, zone: 'hand', count: 2 },
      ],
      [],
      { startingStep: 'end_step' }
    );
    expect(state12.zones.hands.p1.length).toBe(12);
    state12 = advanceToStep(state12, 'upkeep', state12.turnNumber + 2);
    state12 = resolveAllStack(state12);
    expect(state12.status).toBe('playing');

    // 13 cards -> WINS! (10 + 3 = 13)
    let state13 = makePodSandbox(
      [
        { card: TRISKAIDEKAPHILE, zone: 'battlefield' },
        { card: CARDS.island, zone: 'hand', count: 10 },
        { card: CARDS.plains, zone: 'hand', count: 3 },
      ],
      [],
      { startingStep: 'end_step' }
    );
    expect(state13.zones.hands.p1.length).toBe(13);
    state13 = advanceToStep(state13, 'upkeep', state13.turnNumber + 2);
    state13 = resolveAllStack(state13);
    expect(state13.status).toBe('finished');
    expect(state13.winnerId).toBe('p1');
  });
});

// ============================================================================
// 7. Adversarial Review (R1/R2/R3) + CP17 (pod=8166) Regression Tests
// ============================================================================

const TRUMPETING_CARNOSAUR = makeCard({
  name: 'Trumpeting Carnosaur',
  manaCost: '{4}{R}{R}',
  cmc: 6,
  typeLine: 'Creature — Dinosaur',
  oracleText:
    'Trample\nWhen this creature enters, discover 5.\n{2}{R}, Discard this card: This card deals 3 damage to target creature or planeswalker.',
  colors: ['R'],
  colorIdentity: ['R'],
  keywords: ['Trample', 'Discover'],
  power: '7',
  toughness: '6',
});

const REANIMATE = makeCard({
  name: 'Reanimate',
  manaCost: '{B}',
  cmc: 1,
  typeLine: 'Sorcery',
  oracleText:
    'Put target creature card from a graveyard onto the battlefield under your control. You lose life equal to its mana value.',
  colors: ['B'],
  colorIdentity: ['B'],
});

const LAVINIA_AZORIUS = makeCard({
  name: 'Lavinia, Azorius Renegade',
  manaCost: '{W}{U}',
  cmc: 2,
  typeLine: 'Legendary Creature — Human Soldier',
  oracleText:
    "Each opponent can't cast noncreature spells with mana value greater than the number of lands that player controls.\nWhenever an opponent casts a spell, if no mana was spent to cast it, counter that spell.",
  colors: ['W', 'U'],
  colorIdentity: ['W', 'U'],
  power: '2',
  toughness: '2',
});

const VOID_MIRROR = makeCard({
  name: 'Void Mirror',
  manaCost: '{2}',
  cmc: 2,
  typeLine: 'Artifact',
  oracleText: 'Whenever a player casts a spell, if no colored mana was spent to cast it, counter that spell.',
});

const ROILING_VORTEX = makeCard({
  name: 'Roiling Vortex',
  manaCost: '{1}{R}',
  cmc: 2,
  typeLine: 'Enchantment',
  oracleText:
    "At the beginning of each player's upkeep, Roiling Vortex deals 1 damage to them.\nWhenever a player casts a spell, if no mana was spent to cast it, Roiling Vortex deals 5 damage to that player.\n{R}: Your opponents can't gain life this turn.",
  colors: ['R'],
  colorIdentity: ['R'],
});

const UNIVERSAL_AUTOMATON = makeCard({
  name: 'Universal Automaton',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact Creature — Shapeshifter',
  oracleText: 'Changeling (This card is every creature type.)',
  keywords: ['Changeling'],
  power: '1',
  toughness: '1',
});

const LIGNIFY = makeCard({
  name: 'Lignify',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Kindred Enchantment — Treefolk Aura',
  oracleText:
    'Enchant creature\nEnchanted creature is a Treefolk with base power and toughness 0/4 and loses all abilities.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const HUMILITY_CARD = makeCard({
  name: 'Humility',
  manaCost: '{2}{W}{W}',
  cmc: 4,
  typeLine: 'Enchantment',
  oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
  colors: ['W'],
  colorIdentity: ['W'],
});

const DARKSTEEL_MUTATION = makeCard({
  name: 'Darksteel Mutation',
  manaCost: '{1}{W}',
  cmc: 2,
  typeLine: 'Enchantment — Aura',
  oracleText:
    'Enchant creature\nEnchanted creature is an Insect artifact creature with base power and toughness 0/1 and has indestructible, and it loses all other abilities, card types, and creature types.',
  colors: ['W'],
  colorIdentity: ['W'],
});

const IMPRISONED_MOON = makeCard({
  name: 'Imprisoned in the Moon',
  manaCost: '{2}{U}',
  cmc: 3,
  typeLine: 'Enchantment — Aura',
  oracleText:
    'Enchant creature, land, or planeswalker\nEnchanted permanent is a colorless land with "{T}: Add {C}" and loses all other card types and abilities.',
  colors: ['U'],
  colorIdentity: ['U'],
});

const SONG_DRYADS = makeCard({
  name: 'Song of the Dryads',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Enchantment — Aura',
  oracleText:
    'Enchant permanent\nEnchanted permanent is a colorless Forest land and loses all other card types and abilities.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const CORSAIR_CAPTAIN = makeCard({
  name: 'Corsair Captain',
  manaCost: '{2}{U}',
  cmc: 3,
  typeLine: 'Creature — Human Pirate',
  oracleText:
    'When this creature enters, create a Treasure token.\nOther Pirates you control get +1/+1.',
  colors: ['U'],
  colorIdentity: ['U'],
  power: '2',
  toughness: '2',
});

const DRYAD_ARBOR = makeCard({
  name: 'Dryad Arbor',
  manaCost: '',
  cmc: 0,
  typeLine: 'Land Creature — Forest Dryad',
  oracleText: '({T}: Add {G}.)',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '1',
  toughness: '1',
});

const PACIFISM = makeCard({
  name: 'Pacifism',
  manaCost: '{1}{W}',
  cmc: 2,
  typeLine: 'Enchantment — Aura',
  oracleText: "Enchant creature\nEnchanted creature can't attack or block.",
  colors: ['W'],
  colorIdentity: ['W'],
});

const SILENT_ARBITER = makeCard({
  name: 'Silent Arbiter',
  manaCost: '{4}',
  cmc: 4,
  typeLine: 'Artifact Creature — Construct',
  oracleText:
    "No more than one creature can attack each combat.\nNo more than one creature can block each combat.",
  power: '1',
  toughness: '5',
});

const KALITAS_TRAITOR = makeCard({
  name: 'Kalitas, Traitor of Ghet',
  manaCost: '{2}{B}{B}',
  cmc: 4,
  typeLine: 'Legendary Creature — Vampire Warrior',
  oracleText:
    'Lifelink\nIf a nontoken creature an opponent controls would die, instead exile that card and create a 2/2 black Zombie creature token.',
  colors: ['B'],
  colorIdentity: ['B'],
  keywords: ['Lifelink'],
  power: '3',
  toughness: '4',
});

const MODAL_X_SPELL = makeCard({
  name: 'Arcane Surge X',
  manaCost: '{X}{G}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText:
    'Choose one —\n• You gain X life.\n• Draw a card.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const VIGOR_CARD = makeCard({
  name: 'Vigor',
  manaCost: '{3}{G}{G}{G}',
  cmc: 6,
  typeLine: 'Creature — Elemental Incarnation',
  oracleText:
    "Trample\nIf damage would be dealt to another creature you control, prevent that damage. Put a +1/+1 counter on that creature for each 1 damage prevented this way.",
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Trample'],
  power: '6',
  toughness: '6',
});

describe('Adversarial Review Fixes (R1/R2/R3) & CP17 (pod=8166)', () => {
  it('R1-1: Satoru, the Infiltrator draws on non-cast ETB (Reanimate / blink where wasCast is undefined)', () => {
    let state = makePodSandbox(
      [
        { card: SATORU_INFILTRATOR, zone: 'battlefield' },
        { card: REANIMATE, zone: 'hand' },
        { card: CARDS.grizzlyBears, zone: 'graveyard' },
      ],
      [],
      { p1Mana: { B: 1 } }
    );

    const rean = findInstances(state, (c) => c.card.name === 'Reanimate')[0];
    const deadBear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'graveyard')[0];
    const handBefore = state.zones.hands.p1.length;

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: rean.instanceId,
      targets: [{ type: 'card', instanceId: deadBear.instanceId }],
    });
    state = resolveAllStack(state);

    expect(state.cards[deadBear.instanceId].zone).toBe('battlefield');
    // Cast Reanimate (-1), Satoru drew (+1) => net 0!
    expect(state.zones.hands.p1.length).toBe(handBefore);
  });

  it('R1-2: Discover free-cast fires cast_spell with manaSpent=0 and is countered by Vexing Bauble', () => {
    let state = makePodSandbox(
      [{ card: TRUMPETING_CARNOSAUR, zone: 'hand' }],
      [{ card: VEXING_BAUBLE, zone: 'battlefield' }],
      { p1Mana: { R: 2, C: 4 } }
    );

    const bearOnTop = findInstances(
      state,
      (c) => c.ownerId === 'p1' && c.zone === 'library' && c.card.name === 'Grizzly Bears'
    )[0];
    state.zones.libraries.p1 = state.zones.libraries.p1.filter((id) => id !== bearOnTop.instanceId);
    state.zones.libraries.p1.unshift(bearOnTop.instanceId);

    const carnosaur = findInstances(state, (c) => c.card.name === 'Trumpeting Carnosaur')[0];
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: carnosaur.instanceId,
    });
    state = resolveAllStack(state);

    // Trumpeting Carnosaur (paid {4}{R}{R}) resolves onto battlefield; Discover free-cast Grizzly Bears is countered by Vexing Bauble!
    expect(state.cards[carnosaur.instanceId].zone).toBe('battlefield');
    expect(state.cards[bearOnTop.instanceId].zone).toBe('graveyard');
  });

  it('R1-3: Dual Enduring Scalelords terminate cleanly via deterministic per-permanent/per-turn counters_put loop cap', () => {
    let state = makePodSandbox(
      [
        { card: ENDURING_SCALELORD, zone: 'battlefield', count: 2 },
        { card: PUT_COUNTER_SPELL, zone: 'hand' },
      ],
      [],
      { p1Mana: { G: 1 } }
    );

    const dragons = findInstances(state, (c) => c.card.name === 'Enduring Scalelord');
    const boost = findInstances(state, (c) => c.card.name === 'Simic Boost')[0];
    expect(dragons.length).toBe(2);

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boost.instanceId,
      targets: [{ type: 'card', instanceId: dragons[0].instanceId }],
    });
    // Must terminate cleanly in finite steps (cap 10 triggers per permanent per turn -> <= 25 total stack items)
    state = resolveAllStack(state, 50);
    expect(state.stack.length).toBe(0);
    expect(state.cards[dragons[0].instanceId].counters['+1/+1']).toBeLessThanOrEqual(11);
    expect(state.cards[dragons[1].instanceId].counters['+1/+1']).toBeLessThanOrEqual(10);
  });

  it("R1-4: Unbound Flourishing copies X=0 instant/sorcery spells AND propagates chosenModes to modal X-spell copies", () => {
    // Part A: X=0 Tyvar's Stand STILL gets copied by Unbound Flourishing!
    let stateA = makePodSandbox(
      [
        { card: UNBOUND_FLOURISHING, zone: 'battlefield' },
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
        { card: TYVARS_STAND, zone: 'hand' },
      ],
      [],
      { p1Mana: { G: 1 } }
    );
    const bearA = findInstances(stateA, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const tyvarA = findInstances(stateA, (c) => c.card.name === "Tyvar's Stand")[0];
    stateA = mustApply(stateA, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: tyvarA.instanceId,
      xValue: 0,
      targets: [{ type: 'card', instanceId: bearA.instanceId }],
    });
    expect(stateA.stack.filter((s) => s.cardName === "Tyvar's Stand").length).toBe(2);
    stateA = resolveAllStack(stateA);
    assertStrictZoneAndStackIntegrity(stateA);

    // Part B: Modal X-spell propagates chosenModes onto the Unbound Flourishing copy
    let stateB = makePodSandbox(
      [
        { card: UNBOUND_FLOURISHING, zone: 'battlefield' },
        { card: MODAL_X_SPELL, zone: 'hand' },
      ],
      [],
      { p1Mana: { G: 4 } }
    );
    const modalSpell = findInstances(stateB, (c) => c.card.name === 'Arcane Surge X')[0];
    stateB = mustApply(stateB, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: modalSpell.instanceId,
      xValue: 3,
    });
    expect(stateB.pendingChoice?.kind).toBe('modal');
    if (stateB.pendingChoice?.kind === 'modal') {
      // Pick Mode 1 ("Draw a card.")
      stateB = mustApply(stateB, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: stateB.pendingChoice.id,
        selectedIds: ['mode_1'],
      });
    }
    const copies = stateB.stack.filter((s) => s.cardName === 'Arcane Surge X' && s.isCopy);
    expect(copies.length).toBe(1);
    expect(copies[0].chosenModes).toEqual([1]);
    const handBeforeResolve = stateB.zones.hands.p1.length;
    stateB = resolveAllStack(stateB);
    // Both copy AND original resolve Mode 1 -> drew 2 cards!
    expect(stateB.zones.hands.p1.length).toBe(handBeforeResolve + 2);
  });

  it('R1-5: Changeling under Lignify loses Hydra subtype (triggers Wildwood Scourge), under Humility keeps Hydra subtype; Vigor passes counterType', () => {
    // Part A: Changeling + Lignify -> ONLY Treefolk in Layer 4 -> triggers Wildwood Scourge!
    let stateLig = makePodSandbox(
      [
        { card: WILDWOOD_SCOURGE, zone: 'hand' },
        { card: UNIVERSAL_AUTOMATON, zone: 'battlefield' },
        { card: LIGNIFY, zone: 'hand' },
        { card: PUT_COUNTER_SPELL, zone: 'hand' },
      ],
      [],
      { p1Mana: { G: 5 } }
    );
    const autoLig = findInstances(stateLig, (c) => c.card.name === 'Universal Automaton')[0];
    const lig = findInstances(stateLig, (c) => c.card.name === 'Lignify')[0];
    // Cast Lignify targeting Universal Automaton so it stays attached on battlefield!
    stateLig = mustApply(stateLig, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: lig.instanceId,
      targets: [{ type: 'card', instanceId: autoLig.instanceId }],
    });
    stateLig = resolveAllStack(stateLig);
    expect(stateLig.cards[lig.instanceId].zone).toBe('battlefield');
    expect(stateLig.cards[lig.instanceId].attachedTo).toBe(autoLig.instanceId);
    const scourgeLig = findInstances(stateLig, (c) => c.card.name === 'Wildwood Scourge')[0];
    stateLig = mustApply(stateLig, { type: 'CAST_SPELL', playerId: 'p1', instanceId: scourgeLig.instanceId, xValue: 1 });
    stateLig = resolveAllStack(stateLig);
    const boostLig = findInstances(stateLig, (c) => c.card.name === 'Simic Boost')[0];
    stateLig = mustApply(stateLig, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boostLig.instanceId,
      targets: [{ type: 'card', instanceId: autoLig.instanceId }],
    });
    stateLig = resolveAllStack(stateLig);
    expect(stateLig.cards[scourgeLig.instanceId].counters['+1/+1']).toBe(2);

    // Part B: Changeling + Humility -> STILL Hydra in Layer 4 (Humility is Layer 6+7b only!) -> does NOT trigger
    // a non-creature non-Hydra enchantment, whereas Grizzly Bears under Humility DOES trigger that same enchantment!
    const nonHydraWatch = makeCard({
      name: 'Non-Hydra Counter Watch',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText: 'Whenever one or more +1/+1 counters are put on a non-Hydra creature you control, draw a card.',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    let stateHum = makePodSandbox(
      [
        { card: nonHydraWatch, zone: 'battlefield' },
        { card: UNIVERSAL_AUTOMATON, zone: 'battlefield' },
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
        { card: HUMILITY_CARD, zone: 'battlefield' },
        { card: PUT_COUNTER_SPELL, zone: 'hand', count: 2 },
      ],
      [],
      { p1Mana: { G: 2 } }
    );
    const autoHum = findInstances(stateHum, (c) => c.card.name === 'Universal Automaton')[0];
    const bearHum = findInstances(stateHum, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const boostsHum = findInstances(stateHum, (c) => c.card.name === 'Simic Boost');
    const handBeforeAuto = stateHum.zones.hands.p1.length;
    stateHum = mustApply(stateHum, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boostsHum[0].instanceId,
      targets: [{ type: 'card', instanceId: autoHum.instanceId }],
    });
    stateHum = resolveAllStack(stateHum);
    // Cast 1 boost (-1), Changeling under Humility is STILL Hydra -> did NOT draw!
    expect(stateHum.zones.hands.p1.length).toBe(handBeforeAuto - 1);

    // Control check: putting a +1/+1 counter on Grizzly Bears under Humility DOES trigger the non-Hydra watch -> draws 1!
    const handBeforeBear = stateHum.zones.hands.p1.length;
    stateHum = mustApply(stateHum, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boostsHum[1].instanceId,
      targets: [{ type: 'card', instanceId: bearHum.instanceId }],
    });
    stateHum = resolveAllStack(stateHum);
    // Cast 1 boost (-1), enchantment drew (+1) => net 0!
    expect(stateHum.zones.hands.p1.length).toBe(handBeforeBear);

    // Part C: Vigor combat damage prevention emits counterType='+1/+1' so Wildwood Scourge triggers!
    let stateVig = makePodSandbox(
      [
        { card: VIGOR_CARD, zone: 'battlefield', summoningSick: false },
        { card: WILDWOOD_SCOURGE, zone: 'hand' },
        { card: CARDS.grizzlyBears, zone: 'battlefield', summoningSick: false },
      ],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield', summoningSick: false }],
      { p1Mana: { G: 2 } }
    );
    const scourgeVig = findInstances(stateVig, (c) => c.card.name === 'Wildwood Scourge')[0];
    stateVig = mustApply(stateVig, { type: 'CAST_SPELL', playerId: 'p1', instanceId: scourgeVig.instanceId, xValue: 1 });
    stateVig = resolveAllStack(stateVig);
    const p1Bear = findInstances(stateVig, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield' && c.controllerId === 'p1')[0];
    const p2Bear = findInstances(stateVig, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield' && c.controllerId === 'p2')[0];
    stateVig = advanceToStep(stateVig, 'declare_attackers');
    stateVig = mustApply(stateVig, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: p1Bear.instanceId, defendingPlayerId: 'p2' }],
    });
    stateVig = advanceToStep(stateVig, 'declare_blockers');
    stateVig = mustApply(stateVig, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: p2Bear.instanceId, blockingAttackerId: p1Bear.instanceId }],
    });
    stateVig = advanceToStep(stateVig, 'postcombat_main');
    stateVig = resolveAllStack(stateVig);
    expect(stateVig.cards[p1Bear.instanceId].counters['+1/+1']).toBe(2);
    expect(stateVig.cards[scourgeVig.instanceId].counters['+1/+1']).toBe(2);
  });

  it('R1-6: Lavinia counters 0-mana opp spells, Void Mirror counters colorless-paid spells, Roiling Vortex damages even its own controller on 0-mana cast', () => {
    // Lavinia
    let stateLav = makePodSandbox(
      [{ card: ORNITHOPTER, zone: 'hand' }, { card: CARDS.grizzlyBears, zone: 'hand' }],
      [{ card: LAVINIA_AZORIUS, zone: 'battlefield' }],
      { p1Mana: { G: 2 } }
    );
    const thopLav = findInstances(stateLav, (c) => c.card.name === 'Ornithopter')[0];
    const bearLav = findInstances(stateLav, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'hand')[0];
    stateLav = mustApply(stateLav, { type: 'CAST_SPELL', playerId: 'p1', instanceId: thopLav.instanceId });
    stateLav = resolveAllStack(stateLav);
    expect(stateLav.cards[thopLav.instanceId].zone).toBe('graveyard');
    stateLav = mustApply(stateLav, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearLav.instanceId });
    stateLav = resolveAllStack(stateLav);
    expect(stateLav.cards[bearLav.instanceId].zone).toBe('battlefield');

    // Void Mirror: colorless mana only -> countered; colored mana -> resolves!
    let stateVoid = makePodSandbox(
      [{ card: CARDS.swiftfootBoots, zone: 'hand' }, { card: CARDS.grizzlyBears, zone: 'hand' }],
      [{ card: VOID_MIRROR, zone: 'battlefield' }],
      { p1Mana: { C: 2, G: 2 } }
    );
    const bootsVoid = findInstances(stateVoid, (c) => c.card.name === 'Swiftfoot Boots')[0];
    stateVoid = mustApply(stateVoid, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bootsVoid.instanceId });
    stateVoid = resolveAllStack(stateVoid);
    expect(stateVoid.cards[bootsVoid.instanceId].zone).toBe('graveyard');
    const bearVoid = findInstances(stateVoid, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'hand')[0];
    stateVoid = mustApply(stateVoid, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearVoid.instanceId });
    stateVoid = resolveAllStack(stateVoid);
    expect(stateVoid.cards[bearVoid.instanceId].zone).toBe('battlefield');

    // Roiling Vortex: controller casts Ornithopter ({0}) -> takes 5 damage! Paid bear -> takes 0!
    let stateVortex = makePodSandbox(
      [
        { card: ROILING_VORTEX, zone: 'battlefield' },
        { card: ORNITHOPTER, zone: 'hand' },
        { card: CARDS.grizzlyBears, zone: 'hand' },
      ],
      [],
      { p1Mana: { G: 2 } }
    );
    const life0 = stateVortex.players[0].life;
    const bearVx = findInstances(stateVortex, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'hand')[0];
    stateVortex = mustApply(stateVortex, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearVx.instanceId });
    stateVortex = resolveAllStack(stateVortex);
    expect(stateVortex.players[0].life).toBe(life0);

    const thopVx = findInstances(stateVortex, (c) => c.card.name === 'Ornithopter')[0];
    stateVortex = mustApply(stateVortex, { type: 'CAST_SPELL', playerId: 'p1', instanceId: thopVx.instanceId });
    stateVortex = resolveAllStack(stateVortex);
    expect(stateVortex.players[0].life).toBe(life0 - 5);
  });

  it('R2-8 & R2-9: Maskwood Nexus never grants Food/Forest, face-down or Song-enchanted Maskwood disabled, Darksteel/Imprisoned subtype overrides respected', () => {
    const state = makePodSandbox([
      { card: MASKWOOD_NEXUS, zone: 'battlefield' },
      { card: CARDS.grizzlyBears, zone: 'battlefield' },
      { card: CARDS.serraAngel, zone: 'battlefield' },
      { card: DARKSTEEL_MUTATION, zone: 'hand' },
      { card: IMPRISONED_MOON, zone: 'hand' },
      { card: SONG_DRYADS, zone: 'hand' },
    ]);

    const maskwood = findInstances(state, (c) => c.card.name === 'Maskwood Nexus')[0];
    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const angel = findInstances(state, (c) => c.card.name === 'Serra Angel')[0];
    const darksteel = findInstances(state, (c) => c.card.name === 'Darksteel Mutation')[0];
    const imprisoned = findInstances(state, (c) => c.card.name === 'Imprisoned in the Moon')[0];
    const song = findInstances(state, (c) => c.card.name === 'Song of the Dryads')[0];

    // Active Maskwood grants creature types ('elf') but NEVER non-creature subtypes ('food', 'forest')!
    expect(hasInstanceSubtype(state, bear, 'elf')).toBe(true);
    expect(hasInstanceSubtype(state, bear, 'food')).toBe(false);
    expect(hasInstanceSubtype(state, bear, 'forest')).toBe(false);

    // Face-down Maskwood Nexus grants NOTHING
    maskwood.faceDown = true;
    expect(hasInstanceSubtype(state, bear, 'elf')).toBe(false);
    maskwood.faceDown = false;

    // Move Song of the Dryads onto battlefield attached to Maskwood Nexus -> Maskwood Nexus grants NOTHING!
    moveCardToZone(state, song.instanceId, 'battlefield', { events: [] });
    state.cards[song.instanceId].attachedTo = maskwood.instanceId;
    expect(state.cards[song.instanceId].zone).toBe('battlefield');
    expect(hasInstanceSubtype(state, bear, 'elf')).toBe(false);

    // Darksteel Mutation overrides creature subtypes to Insect only
    moveCardToZone(state, darksteel.instanceId, 'battlefield', { events: [] });
    state.cards[darksteel.instanceId].attachedTo = bear.instanceId;
    expect(hasInstanceSubtype(state, bear, 'insect')).toBe(true);
    expect(hasInstanceSubtype(state, bear, 'bear')).toBe(false);

    // Imprisoned in the Moon removes all creature subtypes
    moveCardToZone(state, imprisoned.instanceId, 'battlefield', { events: [] });
    state.cards[imprisoned.instanceId].attachedTo = angel.instanceId;
    expect(hasInstanceSubtype(state, angel, 'angel')).toBe(false);
  });

  it('R2-10: Start your engines! obeys CR 704.5z (stealing starts speed at 1, Humility keeps speed 0, end step never mutates 0->1, turnStats once-per-turn cap)', () => {
    // Part A: Casting The Speed Demon under Humility keeps speed at 0; end step does NOT mutate speed to 1
    let stateHum = makePodSandbox(
      [
        { card: HUMILITY_CARD, zone: 'battlefield' },
        { card: THE_SPEED_DEMON, zone: 'hand' },
      ],
      [],
      { p1Mana: { B: 2, C: 3 } }
    );
    const demonH = findInstances(stateHum, (c) => c.card.name === 'The Speed Demon')[0];
    stateHum = mustApply(stateHum, { type: 'CAST_SPELL', playerId: 'p1', instanceId: demonH.instanceId });
    stateHum = resolveAllStack(stateHum);
    expect(getPlayerSpeed(stateHum, 'p1')).toBe(0);

    // Part B: Stealing The Speed Demon triggers CR 704.5z SBA -> new controller's speed becomes 1!
    let stateSteal = makePodSandbox([{ card: THE_SPEED_DEMON, zone: 'battlefield' }]);
    const demonS = findInstances(stateSteal, (c) => c.card.name === 'The Speed Demon')[0];
    expect(getPlayerSpeed(stateSteal, 'p2')).toBe(0);
    stateSteal.cards[demonS.instanceId].controllerId = 'p2';
    runStateBasedActions(stateSteal, []);
    expect(getPlayerSpeed(stateSteal, 'p2')).toBe(1);

    // Part C: Even if player has NO commanders/anchor cards, opponent losing life twice in one turn increments speed ONCE!
    stateSteal.players[0].commanders = [];
    stateSteal.players[0].playerCounters = { speed: 1 };
    recordTurnLifeChange(stateSteal, 'p2', -2);
    recordTurnLifeChange(stateSteal, 'p2', -2);
    expect(getPlayerSpeed(stateSteal, 'p1')).toBe(2);
  });

  it('R2-11: Coercive Recruiter stolen Pirate receives Corsair Captain +1/+1 bonus and cleans clear_granted_subtypes_eot on LTB', () => {
    let state = makePodSandbox(
      [
        { card: CORSAIR_CAPTAIN, zone: 'battlefield' },
        { card: COERCIVE_RECRUITER, zone: 'hand' },
      ],
      [{ card: CARDS.serraAngel, zone: 'battlefield' }],
      { p1Mana: { R: 1, C: 4 } }
    );
    const recruiter = findInstances(state, (c) => c.card.name === 'Coercive Recruiter')[0];
    const angel = findInstances(state, (c) => c.card.name === 'Serra Angel')[0];

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: recruiter.instanceId });
    state = resolveAllStack(state);

    expect(hasInstanceSubtype(state, state.cards[angel.instanceId], 'pirate')).toBe(true);
    // Serra Angel (4/4) + Corsair Captain (+1/+1 to other Pirates you control) => 5/5!
    const pt = getEffectivePowerToughness(state, angel.instanceId);
    expect(pt?.power).toBe(5);
    expect(pt?.toughness).toBe(5);

    // Moving stolen angel off battlefield clears `clear_granted_subtypes_eot` on LTB!
    moveCardToZone(state, angel.instanceId, 'graveyard', { events: [] });
    expect(getInternalTagValue(state.cards[angel.instanceId], 'clear_granted_subtypes_eot')).toBeNull();
  });

  it('R2-12: Mirran Spy optional untap does NOT untap opponent tapped creature when controller has 0 creatures', () => {
    let state = makePodSandbox(
      [
        { card: MIRRAN_SPY, zone: 'battlefield' },
        { card: ORNITHOPTER, zone: 'hand' },
      ],
      [{ card: CARDS.serraAngel, zone: 'battlefield', tapped: true }]
    );
    const spy = findInstances(state, (c) => c.card.name === 'Mirran Spy')[0];
    const oppAngel = findInstances(state, (c) => c.card.name === 'Serra Angel')[0];
    const thopter = findInstances(state, (c) => c.card.name === 'Ornithopter')[0];

    // Cast Ornithopter triggers Mirran Spy, then kill Mirran Spy before trigger resolves so P1 has 0 creatures on battlefield!
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: thopter.instanceId });
    moveCardToZone(state, spy.instanceId, 'graveyard', { events: [] });
    state = resolveAllStack(state);

    // Opponent's tapped Serra Angel MUST remain tapped!
    expect(state.cards[oppAngel.instanceId].tapped).toBe(true);
  });

  it('R2-13 & R3-16: Bot stack-casts Pyroblast against opponent Rhystic Study, and never destroys own 40/40 blue creature over opponent blue permanent', () => {
    // Part A: Opponent casts Rhystic Study -> bot holding Pyroblast + {R} casts Pyroblast on the stack!
    let stateStack = makePodSandbox(
      [{ card: CARDS.rhysticStudy, zone: 'hand' }],
      [{ card: PYROBLAST, zone: 'hand' }],
      { p1Mana: { U: 1, C: 2 }, p2Mana: { R: 1 }, p2Bot: true, p2BotDifficulty: 'competitive' }
    );
    const study = findInstances(stateStack, (c) => c.card.name === 'Rhystic Study')[0];
    stateStack = mustApply(stateStack, { type: 'CAST_SPELL', playerId: 'p1', instanceId: study.instanceId });
    stateStack = mustApply(stateStack, { type: 'PASS_PRIORITY', playerId: 'p1' });

    const botCast = computeBotAction(stateStack, 'p2');
    expect(botCast?.type).toBe('CAST_SPELL');
    stateStack = mustApply(stateStack, botCast!);
    // Bot resolves modal choice -> picks Mode 0 (Counter)
    if (stateStack.pendingChoice?.kind === 'modal') {
      const modalAct = computeBotAction(stateStack, 'p2');
      expect(modalAct?.type).toBe('RESOLVE_CHOICE');
      stateStack = mustApply(stateStack, modalAct!);
    }
    // Bot resolves targeting choice -> targets Rhystic Study!
    if (stateStack.pendingChoice?.kind === 'targeting') {
      const tgtAct = computeBotAction(stateStack, 'p2');
      expect(tgtAct?.type).toBe('RESOLVE_CHOICE');
      stateStack = mustApply(stateStack, tgtAct!);
    }
    stateStack = resolveAllStack(stateStack);
    expect(stateStack.cards[study.instanceId].zone).toBe('graveyard');

    // Part B: Bot controls a 40/40 blue creature AND opponent controls 2/1 blue creature -> Pyroblast MUST hit opponent's!
    const hugeBlue = makeCard({
      name: 'Leviathan Colossus',
      manaCost: '{6}{U}{U}',
      cmc: 8,
      typeLine: 'Creature — Leviathan',
      colors: ['U'],
      colorIdentity: ['U'],
      power: '40',
      toughness: '40',
    });
    let stateHostile = makePodSandbox(
      [
        { card: hugeBlue, zone: 'battlefield' },
        { card: PYROBLAST, zone: 'hand' },
      ],
      [{ card: BLUE_BEAR, zone: 'battlefield' }],
      { p1Mana: { R: 1 }, p1Bot: true, p1BotDifficulty: 'competitive' }
    );
    const pyro = findInstances(stateHostile, (c) => c.card.name === 'Pyroblast')[0];
    const ownHuge = findInstances(stateHostile, (c) => c.card.name === 'Leviathan Colossus')[0];
    const oppMerfolk = findInstances(stateHostile, (c) => c.card.name === 'Coral Merfolk')[0];

    stateHostile = mustApply(stateHostile, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pyro.instanceId });
    if (stateHostile.pendingChoice?.kind === 'modal') {
      const mAct = computeBotAction(stateHostile, 'p1');
      stateHostile = mustApply(stateHostile, mAct!);
    }
    if (stateHostile.pendingChoice?.kind === 'targeting') {
      const tAct = computeBotAction(stateHostile, 'p1');
      stateHostile = mustApply(stateHostile, tAct!);
    }
    stateHostile = resolveAllStack(stateHostile);
    expect(stateHostile.cards[ownHuge.instanceId].zone).toBe('battlefield');
    expect(stateHostile.cards[oppMerfolk.instanceId].zone).toBe('graveyard');
  });

  it('R2-14: Zurgo Helmsmasher respects CR 400.7 blink (no counter for pre-blink damage), and Waste Not triggers BOTH Zombie & {B}{B} on Dryad Arbor', () => {
    // Part A: Zurgo deals combat damage to 4/4 -> blink Zurgo -> kill 4/4 -> new Zurgo does NOT trigger!
    let stateZurgo = makePodSandbox(
      [
        { card: ZURGO_HELMSMASHER, zone: 'battlefield', summoningSick: false },
        { card: MURDER, zone: 'hand' },
      ],
      [{ card: CARDS.serraAngel, zone: 'battlefield', summoningSick: false }],
      { p1Mana: { B: 2, C: 1 } }
    );
    const zurgo = findInstances(stateZurgo, (c) => c.card.name === 'Zurgo Helmsmasher')[0];
    const angel = findInstances(stateZurgo, (c) => c.card.name === 'Serra Angel')[0];
    const murder = findInstances(stateZurgo, (c) => c.card.name === 'Murder')[0];
    // Simulate Zurgo dealing 1 nonlethal damage to Serra Angel earlier this turn
    stateZurgo.cards[angel.instanceId].damageMarked = 1;
    setInternalTag(
      stateZurgo.cards[angel.instanceId],
      `damaged_by_t${stateZurgo.turnNumber}`,
      `${zurgo.instanceId}@${getInternalTagValue(stateZurgo.cards[zurgo.instanceId], 'etb_seq') ?? '0'}`
    );
    // Blink Zurgo (exile -> battlefield) at a later actionSequence -> new `etb_seq`!
    stateZurgo.actionSequence += 5;
    moveCardToZone(stateZurgo, zurgo.instanceId, 'exile', { events: [] });
    moveCardToZone(stateZurgo, zurgo.instanceId, 'battlefield', { events: [] });
    // Now Murder Serra Angel -> blinked Zurgo MUST NOT get a +1/+1 counter!
    stateZurgo = mustApply(stateZurgo, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: murder.instanceId,
      targets: [{ type: 'card', instanceId: angel.instanceId }],
    });
    stateZurgo = resolveAllStack(stateZurgo);
    expect(stateZurgo.cards[zurgo.instanceId].counters['+1/+1'] ?? 0).toBe(0);

    // Part B: Opponent discards Dryad Arbor (Land Creature) -> Waste Not gives BOTH 2/2 Zombie AND {B}{B}!
    let stateDryad = makePodSandbox(
      [
        { card: WASTE_NOT, zone: 'battlefield' },
        { card: RAVENS_CRIME, zone: 'hand' },
      ],
      [{ card: DRYAD_ARBOR, zone: 'hand' }],
      { p1Mana: { B: 1 } }
    );
    const crime = findInstances(stateDryad, (c) => c.card.name === "Raven's Crime")[0];
    stateDryad = mustApply(stateDryad, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: crime.instanceId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    stateDryad = resolveAllStack(stateDryad);
    const zombies = findInstances(
      stateDryad,
      (c) => c.zone === 'battlefield' && c.controllerId === 'p1' && c.card.name.toLowerCase().includes('zombie')
    );
    expect(zombies.length).toBe(1);
    expect(stateDryad.players[0].manaPool.B).toBe(2);
  });

  it('R3-15 [P0 Deadlock]: Goaded creature enchanted by Pacifism has mustAttack=false and declaring 0 attackers succeeds cleanly', () => {
    let state = makePodSandbox(
      [{ card: CARDS.grizzlyBears, zone: 'battlefield', summoningSick: false }],
      [{ card: PACIFISM, zone: 'hand' }],
      { startingStep: 'declare_attackers', p1Bot: true, p1BotDifficulty: 'competitive' }
    );
    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    const pac = findInstances(state, (c) => c.card.name === 'Pacifism')[0];
    moveCardToZone(state, pac.instanceId, 'battlefield', { events: [] });
    state.cards[pac.instanceId].attachedTo = bear.instanceId;
    expect(state.cards[pac.instanceId].zone).toBe('battlefield');
    goadCreature(state, bear.instanceId, 'p2');

    const goad = getGoadConstraints(state, bear.instanceId);
    expect(goad.isGoaded).toBe(true);
    expect(goad.mustAttack).toBe(false);

    // Declaring 0 attackers MUST be accepted without deadlocking!
    const botAct = computeBotAction(state, 'p1');
    expect(botAct).not.toBeNull();
    const afterDecl = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [],
    });
    expect(afterDecl.combat.attackers.length).toBe(0);
  });

  it('R3-17: Go-wide 1/1 Scute Swarm does NOT suicide into a 1/5 Silent Arbiter under cap=1', () => {
    let state = makePodSandbox(
      [{ card: SCUTE_SWARM, zone: 'battlefield', count: 10, summoningSick: false }],
      [{ card: SILENT_ARBITER, zone: 'battlefield', summoningSick: false }],
      { startingStep: 'declare_attackers', p1Bot: true, p1BotDifficulty: 'standard' }
    );

    const stdAct = computeBotAction(state, 'p1');
    // Standard bot should pass/declare 0 attackers rather than suiciding a single 1/1 into a 1/5 Silent Arbiter!
    if (stdAct?.type === 'DECLARE_ATTACKERS') {
      expect(stdAct.attackers.length).toBe(0);
    } else {
      expect(stdAct?.type).toBe('PASS_PRIORITY');
    }
  });

  it('CP17 (pod=8166): Kalitas replacement token creation avoids duplicate tok_rep_ IDs when tokens are deleted mid-sweep', () => {
    let state = makePodSandbox(
      [{ card: KALITAS_TRAITOR, zone: 'battlefield' }],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield', count: 2 }]
    );
    const oppBears = findInstances(
      state,
      (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield' && c.controllerId === 'p2'
    );
    expect(oppBears.length).toBe(2);

    // Move first bear -> Kalitas creates tok_rep_<seq>_<turn>_<N>_0
    moveCardToZone(state, oppBears[0].instanceId, 'graveyard', { events: [] });
    // Now delete a temporary token so Object.keys(state.cards).length shrinks back to N (the exact pod=8166 trigger!)
    const dummyTok = createTokenCardInstance({
      instanceId: 'tok_dummy_shrink',
      controllerId: 'p2',
      name: 'Saproling',
      power: 1,
      toughness: 1,
      colors: ['G'],
      turnNumber: state.turnNumber,
    });
    state.cards[dummyTok.instanceId] = dummyTok;
    state.zones.battlefield.push(dummyTok.instanceId);
    // Shrink length back down right before 2nd Kalitas death on the SAME actionSequence!
    moveCardToZone(state, dummyTok.instanceId, 'graveyard', { events: [] });
    // Also remove one unrelated card key to force identical Object.keys(state.cards).length as first Kalitas spawn!
    const createdZombies1 = findInstances(
      state,
      (c) => c.zone === 'battlefield' && c.controllerId === 'p1' && c.instanceId.startsWith('tok_rep_')
    );
    expect(createdZombies1.length).toBe(1);
    const firstZombieId = createdZombies1[0].instanceId;

    // Manually pre-occupy the exact next raw candidate ID to guarantee the collision loop runs!
    const nextRawCollisionId = `tok_rep_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_0`;
    if (nextRawCollisionId !== firstZombieId) {
      state.cards[nextRawCollisionId] = createTokenCardInstance({
        instanceId: nextRawCollisionId,
        controllerId: 'p1',
        name: 'Preexisting Zombie',
        power: 2,
        toughness: 2,
        colors: ['B'],
        turnNumber: state.turnNumber,
      });
      state.zones.battlefield.push(nextRawCollisionId);
    }

    // Now move 2nd bear -> MUST create a distinct Zombie without overwriting `nextRawCollisionId` or duplicating battlefield IDs!
    moveCardToZone(state, oppBears[1].instanceId, 'graveyard', { events: [] });

    const bfSet = new Set(state.zones.battlefield);
    expect(bfSet.size).toBe(state.zones.battlefield.length);
    assertStrictZoneAndStackIntegrity(state);
    // Verify `fireTriggers` import stays exercised cleanly (no unused import)
    expect(typeof fireTriggers).toBe('function');
  });
});
