import { describe, expect, it } from 'vitest';
import {
  applyAction,
  computeDefaultDamageAssignment,
  createSandboxGame,
  getLegalActions,
  runBotLoop,
  shouldAutoPassPriority,
  validateCombatDamageAssignment,
} from '@/engine';
import type { GameState } from '@/types';
import { CARDS, makeCard, makeSimpleDeck, mustApply, passAllPriority } from './testHelpers';

const BLOOD_ARTIST = makeCard({
  name: 'Blood Artist',
  manaCost: '{1}{B}',
  cmc: 2,
  typeLine: 'Creature — Vampire',
  oracleText:
    'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.',
  colors: ['B'],
  colorIdentity: ['B'],
  power: '0',
  toughness: '1',
});

const ZULAPORT_CUTTHROAT = makeCard({
  name: 'Zulaport Cutthroat',
  manaCost: '{1}{B}',
  cmc: 2,
  typeLine: 'Creature — Human Rogue Ally',
  oracleText:
    'Whenever Zulaport Cutthroat or another creature you control dies, each opponent loses 1 life and you gain 1 life.',
  colors: ['B'],
  colorIdentity: ['B'],
  power: '1',
  toughness: '1',
});

const SKULLCLAMP = makeCard({
  name: 'Skullclamp',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact — Equipment',
  oracleText:
    'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.\nEquip {1}',
});

const WRATH_OF_GOD = makeCard({
  name: 'Wrath of God',
  manaCost: '{2}{W}{W}',
  cmc: 4,
  typeLine: 'Sorcery',
  oracleText: "Destroy all creatures. They can't be regenerated.",
  colors: ['W'],
  colorIdentity: ['W'],
});

const ASHNODS_ALTAR = makeCard({
  name: "Ashnod's Altar",
  manaCost: '{3}',
  cmc: 3,
  typeLine: 'Artifact',
  oracleText: 'Sacrifice a creature: Add {C}{C}.',
});

const ELVISH_VISIONARY = makeCard({
  name: 'Elvish Visionary',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Creature — Elf Shaman',
  oracleText: 'When Elvish Visionary enters the battlefield, draw a card.',
  colors: ['G'],
  colorIdentity: ['G'],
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

const OPT = makeCard({
  name: 'Opt',
  manaCost: '{U}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText: 'Scry 1.\nDraw a card.',
  colors: ['U'],
  colorIdentity: ['U'],
});

const BIG_BEAST = makeCard({
  name: 'Scaled Wurm',
  manaCost: '{4}{G}',
  cmc: 5,
  typeLine: 'Creature — Wurm',
  oracleText: '',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '5',
  toughness: '5',
});

const DEATHTOUCH_TRAMPLER = makeCard({
  name: 'Venomous Behemoth',
  manaCost: '{3}{B}{G}',
  cmc: 5,
  typeLine: 'Creature — Beast',
  oracleText: 'Deathtouch, trample',
  colors: ['B', 'G'],
  colorIdentity: ['B', 'G'],
  keywords: ['Deathtouch', 'Trample'],
  power: '5',
  toughness: '5',
});

const DOUBLE_STRIKER = makeCard({
  name: 'Twinblade Paladin',
  manaCost: '{3}{W}',
  cmc: 4,
  typeLine: 'Creature — Human Knight',
  oracleText: 'Double strike',
  colors: ['W'],
  colorIdentity: ['W'],
  keywords: ['Double Strike'],
  power: '4',
  toughness: '4',
});

const FIRST_STRIKER = makeCard({
  name: 'Swift Lancer',
  manaCost: '{2}{W}',
  cmc: 3,
  typeLine: 'Creature — Human Knight',
  oracleText: 'First strike',
  colors: ['W'],
  colorIdentity: ['W'],
  keywords: ['First Strike'],
  power: '2',
  toughness: '2',
});

const HILL_GIANT_3_3 = makeCard({
  name: 'Centaur Courser',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Creature — Centaur Warrior',
  oracleText: '',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '3',
  toughness: '3',
});

const RHINO_4_4 = makeCard({
  name: 'Rumbling Baloth',
  manaCost: '{2}{G}{G}',
  cmc: 4,
  typeLine: 'Creature — Beast',
  oracleText: '',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '4',
  toughness: '4',
});

const WALL_5_5 = makeCard({
  name: 'Armored Golem',
  manaCost: '{5}',
  cmc: 5,
  typeLine: 'Artifact Creature — Golem',
  oracleText: '',
  power: '5',
  toughness: '5',
});

const LIFELINKER = makeCard({
  name: 'Vampire Nighthawk',
  manaCost: '{1}{B}{B}',
  cmc: 3,
  typeLine: 'Creature — Vampire Shaman',
  oracleText: 'Flying, deathtouch, lifelink',
  colors: ['B'],
  colorIdentity: ['B'],
  keywords: ['Flying', 'Deathtouch', 'Lifelink'],
  power: '2',
  toughness: '3',
});

function makeEmptyDeck(name: string) {
  const cmd = makeCard({
    name: `${name} Commander`,
    manaCost: '{3}',
    cmc: 3,
    typeLine: 'Legendary Creature — Human',
    power: '3',
    toughness: '3',
    canBeCommander: true,
  });
  return makeSimpleDeck(name, cmd, [
    { card: CARDS.plains, quantity: 10 },
    { card: CARDS.swamp, quantity: 10 },
    { card: CARDS.forest, quantity: 10 },
    { card: CARDS.mountain, quantity: 10 },
    { card: CARDS.island, quantity: 10 },
  ]);
}

function findCardIdByName(
  state: GameState,
  name: string,
  controllerId?: string,
  zone?: GameState['cards'][string]['zone']
): string {
  const match = Object.values(state.cards).find(
    (c) =>
      c.card.name === name &&
      (!controllerId || c.controllerId === controllerId) &&
      (!zone || c.zone === zone),
  );
  if (!match) {
    throw new Error(`Card "${name}" not found (controller: ${controllerId ?? 'any'}, zone: ${zone ?? 'any'})`);
  }
  return match.instanceId;
}

function findCardIdsByName(state: GameState, name: string, controllerId?: string): string[] {
  return Object.values(state.cards)
    .filter((c) => c.card.name === name && (!controllerId || c.controllerId === controllerId))
    .map((c) => c.instanceId);
}

describe('Pack B — Feature 1: Simultaneous Trigger Ordering (MTG Arena APNAP)', () => {
  it('keeps default auto-ordering 100% unchanged when manualTriggerOrdering is false', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { W: 4, B: 4, C: 4 },
          clearOpeningHand: true,
          placements: [
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
            { card: CARDS.grizzlyBears, zone: 'battlefield' },
            { card: WRATH_OF_GOD, zone: 'hand' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
        },
      ],
    });

    const wrathId = findCardIdByName(state, 'Wrath of God', 'p1');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = passAllPriority(state); // Wrath resolves -> 3 creatures die simultaneously

    expect(state.pendingTriggerOrder).toBeUndefined();
    expect(state.stack.length).toBeGreaterThanOrEqual(4);
  });

  it('pauses with pendingTriggerOrder for 2+ simultaneous triggers, validates exact permutations, and resolves in chosen LIFO order', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { W: 4, B: 4, C: 4 },
          clearOpeningHand: true,
          placements: [
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
            { card: SKULLCLAMP, zone: 'battlefield' },
            { card: CARDS.grizzlyBears, zone: 'battlefield' },
            { card: ASHNODS_ALTAR, zone: 'battlefield' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
        },
      ],
    });

    // Opt into manual trigger ordering via SET_PLAYER_PREFERENCES
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: true,
    });
    expect(state.players[0].manualTriggerOrdering).toBe(true);

    // Attach Skullclamp to Grizzly Bears (making it 3/1)
    const clampId = findCardIdByName(state, 'Skullclamp', 'p1');
    const bearId = findCardIdByName(state, 'Grizzly Bears', 'p1');
    state = mustApply(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: clampId,
      targetId: bearId,
    });

    // Sacrifice the Bear via Bolt (killing Bear while Blood Artist, Zulaport, and Skullclamp all watch!)
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: LIGHTNING_BOLT,
      zone: 'hand',
    });
    state = mustApply(state, {
      type: 'SANDBOX_ADD_MANA',
      playerId: 'p1',
      targetPlayerId: 'p1',
      mana: { R: 2 },
    });
    const boltId = findCardIdByName(state, 'Lightning Bolt', 'p1');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    state = passAllPriority(state); // Bolt kills Grizzly Bears -> Blood Artist + Zulaport + Skullclamp trigger!

    expect(state.pendingTriggerOrder).toBeDefined();
    expect(state.pendingTriggerOrder!.controllerId).toBe('p1');
    const items = state.pendingTriggerOrder!.items;
    expect(items.length).toBe(3);
    const names = items.map((i) => i.cardName);
    expect(names).toContain('Blood Artist');
    expect(names).toContain('Zulaport Cutthroat');
    expect(names).toContain('Skullclamp');

    // Legal actions and auto-pass are paused while trigger ordering is pending
    expect(getLegalActions(state, 'p1').canPassPriority).toBe(false);
    expect(shouldAutoPassPriority(state, 'p1')).toBe(false);
    const blockedPass = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(blockedPass.ok).toBe(false);

    // Reject invalid permutations: duplicate IDs, missing IDs, unknown IDs, wrong player
    const dupRes = applyAction(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: [items[0].id, items[0].id, items[1].id],
    });
    expect(dupRes.ok).toBe(false);

    const shortRes = applyAction(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: [items[0].id, items[1].id],
    });
    expect(shortRes.ok).toBe(false);

    const unknownRes = applyAction(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: [items[0].id, items[1].id, 'not-a-real-trigger'],
    });
    expect(unknownRes.ok).toBe(false);

    const wrongPlayerRes = applyAction(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p2',
      orderedItemIds: items.map((i) => i.id),
    });
    expect(wrongPlayerRes.ok).toBe(false);

    // Choose exact order: Blood Artist (Bottom / Last), Zulaport (Middle), Skullclamp (Top / First)!
    const baItem = items.find((i) => i.cardName === 'Blood Artist')!;
    const zcItem = items.find((i) => i.cardName === 'Zulaport Cutthroat')!;
    const scItem = items.find((i) => i.cardName === 'Skullclamp')!;

    state = mustApply(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: [baItem.id, zcItem.id, scItem.id],
    });

    expect(state.pendingTriggerOrder).toBeUndefined();
    expect(state.stack.map((s) => s.id)).toEqual([baItem.id, zcItem.id, scItem.id]);

    // First stack resolution MUST be Skullclamp (draws 2 cards before life drains!)
    const handBefore = state.zones.hands['p1'].length;
    const p2LifeBefore = state.players[1].life;
    state = passAllPriority(state);
    expect(state.zones.hands['p1'].length).toBe(handBefore + 2);
    expect(state.players[1].life).toBe(p2LifeBefore);

    // Next resolution is Zulaport Cutthroat (-1 life to p2, +1 to p1)
    state = passAllPriority(state);
    expect(state.players[1].life).toBe(p2LifeBefore - 1);
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].id).toBe(baItem.id);

    // Final resolution is Blood Artist (-1 life to p2, +1 to p1)
    state = passAllPriority(state);
    expect(state.players[1].life).toBe(p2LifeBefore - 2);
    expect(state.stack.length).toBe(0);
  });

  it('orders multi-player simultaneous triggers strictly in APNAP order (Active Player first -> bottom, Non-Active Player second -> top)', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { W: 4 },
          clearOpeningHand: true,
          placements: [
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
            { card: WRATH_OF_GOD, zone: 'hand' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
          ],
        },
      ],
    });

    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: true,
    });
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p2',
      manualTriggerOrdering: true,
    });

    const wrathId = findCardIdByName(state, 'Wrath of God', 'p1');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = passAllPriority(state);

    // Active player (p1) MUST be prompted first!
    expect(state.pendingTriggerOrder?.controllerId).toBe('p1');
    const p1Ids = state.pendingTriggerOrder!.items.map((i) => i.id);
    expect(p1Ids.length).toBeGreaterThanOrEqual(2);

    // P1 submits reversed order -> now P2 (non-active player) is prompted next!
    const p1Chosen = [...p1Ids].reverse();
    state = mustApply(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: p1Chosen,
    });

    expect(state.pendingTriggerOrder?.controllerId).toBe('p2');
    const p2Ids = state.pendingTriggerOrder!.items.map((i) => i.id);
    expect(p2Ids.length).toBeGreaterThanOrEqual(2);

    // P2 uses autoOrder -> P2's triggers sit ABOVE P1's triggers on the LIFO stack (resolve FIRST!)
    state = mustApply(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p2',
      orderedItemIds: p2Ids,
      autoOrder: true,
    });

    expect(state.pendingTriggerOrder).toBeUndefined();
    expect(state.stack.slice(0, p1Chosen.length).map((s) => s.id)).toEqual(p1Chosen);
    expect(state.stack.slice(p1Chosen.length).map((s) => s.id)).toEqual(p2Ids);
    expect(state.stack[state.stack.length - 1].controllerId).toBe('p2');
  });

  it('never soft-locks AI bots even if manualTriggerOrdering or a bot pendingTriggerOrder is encountered', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Bot Alice',
          isBot: true,
          deck: makeEmptyDeck('P1'),
          startingMana: { W: 4 },
          clearOpeningHand: true,
          placements: [
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
            { card: WRATH_OF_GOD, zone: 'hand' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
        },
      ],
    });

    // Even if manually flipped ON for a bot seat, bots auto-order immediately
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: true,
    });
    const wrathId = findCardIdByName(state, 'Wrath of God', 'p1');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = passAllPriority(state);
    expect(state.pendingTriggerOrder).toBeUndefined();

    // Even if a bot-owned pendingTriggerOrder were artificially injected, runBotLoop auto-flushes cleanly!
    const injected: GameState = {
      ...state,
      pendingTriggerOrder: {
        id: 'bot-injected',
        controllerId: 'p1',
        items: state.stack.slice(0, 2),
      },
      stack: state.stack.slice(2),
    };
    const botRes = runBotLoop(injected, 5);
    expect(botRes.state.pendingTriggerOrder).toBeUndefined();
    expect(botRes.actionsExecuted).toBeGreaterThan(0);
  });
});

describe('Pack B — Feature 2: Multi-Blocker Combat Damage Assignment Stepper (MTG Arena)', () => {
  it('keeps default auto-assignment unchanged when manualCombatDamageAssignment is false', () => {
    let state = createSandboxGame({
      startingStep: 'declare_attackers',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          clearOpeningHand: true,
          placements: [{ card: BIG_BEAST, zone: 'battlefield' }],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [{ card: HILL_GIANT_3_3, zone: 'battlefield', count: 2 }],
        },
      ],
    });

    const atkId = findCardIdByName(state, 'Scaled Wurm', 'p1');
    const [blk1, blk2] = findCardIdsByName(state, 'Centaur Courser', 'p2');

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: atkId, defendingPlayerId: 'p2' }],
    });
    state = passAllPriority(state); // -> declare_blockers
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: blk1, blockingAttackerId: atkId },
        { blockerId: blk2, blockingAttackerId: atkId },
      ],
    });
    state = passAllPriority(state); // -> combat_damage (auto-resolved immediately!)

    expect(state.step).toBe('combat_damage');
    expect(state.pendingDamageAssignment).toBeUndefined();
    // Auto-assign killed blk1 (3 dmg) and marked 2 dmg on blk2; attacker died to 6 total blocker power
    expect(state.cards[blk1].zone).toBe('graveyard');
    expect(state.cards[blk2].zone).toBe('battlefield');
    expect(state.cards[blk2].damageMarked).toBe(2);
  });

  it('pauses for manual 2-blocker split, rejects illegal under-lethal & non-trample overflow, and applies custom blocker order', () => {
    let state = createSandboxGame({
      startingStep: 'declare_attackers',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          clearOpeningHand: true,
          placements: [{ card: BIG_BEAST, zone: 'battlefield' }],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [{ card: HILL_GIANT_3_3, zone: 'battlefield', count: 2 }],
        },
      ],
    });

    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualCombatDamageAssignment: true,
    });

    const atkId = findCardIdByName(state, 'Scaled Wurm', 'p1');
    const [blk1, blk2] = findCardIdsByName(state, 'Centaur Courser', 'p2');

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: atkId, defendingPlayerId: 'p2' }],
    });
    state = passAllPriority(state); // -> declare_blockers
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: blk1, blockingAttackerId: atkId },
        { blockerId: blk2, blockingAttackerId: atkId },
      ],
    });
    state = passAllPriority(state); // -> combat_damage -> pauses for ASSIGN_COMBAT_DAMAGE!

    expect(state.step).toBe('combat_damage');
    expect(state.pendingDamageAssignment).toBeDefined();
    const pending = state.pendingDamageAssignment!;
    expect(pending.playerId).toBe('p1');
    expect(pending.isFirstStrikeStep).toBe(false);
    expect(pending.attackers).toHaveLength(1);
    expect(pending.attackers[0].blockers.map((b) => b.lethalNeeded)).toEqual([3, 3]);

    // computeDefaultDamageAssignment returns a valid default
    const defAsgn = computeDefaultDamageAssignment(state, atkId);
    expect(defAsgn).toEqual({
      attackerId: atkId,
      blockerOrder: [blk1, blk2],
      blockerDamage: { [blk1]: 3, [blk2]: 2 },
    });
    expect(validateCombatDamageAssignment(state, pending, [defAsgn!]).ok).toBe(true);

    // Reject under-lethal on first blocker when second blocker gets damage (2 + 3 on 3/3s -> illegal!)
    const underLethal = applyAction(state, {
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: 'p1',
      assignments: [
        {
          attackerId: atkId,
          blockerOrder: [blk1, blk2],
          blockerDamage: { [blk1]: 2, [blk2]: 3 },
        },
      ],
    });
    expect(underLethal.ok).toBe(false);

    // Reject trample overflow when attacker does NOT have Trample
    const illegalTrample = applyAction(state, {
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: 'p1',
      assignments: [
        {
          attackerId: atkId,
          blockerOrder: [blk1, blk2],
          blockerDamage: { [blk1]: 3, [blk2]: 1 },
          trampleOverflow: 1,
        },
      ],
    });
    expect(illegalTrample.ok).toBe(false);

    // Reject wrong total power
    const wrongTotal = applyAction(state, {
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: 'p1',
      assignments: [
        {
          attackerId: atkId,
          blockerOrder: [blk1, blk2],
          blockerDamage: { [blk1]: 3, [blk2]: 1 },
        },
      ],
    });
    expect(wrongTotal.ok).toBe(false);

    // Legal custom order: put blk2 FIRST and dump all 5 damage onto blk2 (0 to blk1)!
    state = mustApply(state, {
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: 'p1',
      assignments: [
        {
          attackerId: atkId,
          blockerOrder: [blk2, blk1],
          blockerDamage: { [blk2]: 5, [blk1]: 0 },
        },
      ],
    });

    expect(state.pendingDamageAssignment).toBeUndefined();
    expect(state.cards[blk2].zone).toBe('graveyard');
    expect(state.cards[blk1].zone).toBe('battlefield');
    expect(state.cards[blk1].damageMarked).toBe(0);
  });

  it('enforces Deathtouch 1-lethal split + Trample overflow validation accurately', () => {
    let state = createSandboxGame({
      startingStep: 'declare_attackers',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          clearOpeningHand: true,
          placements: [{ card: DEATHTOUCH_TRAMPLER, zone: 'battlefield' }],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [{ card: RHINO_4_4, zone: 'battlefield', count: 2 }],
        },
      ],
    });

    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualCombatDamageAssignment: true,
    });

    const atkId = findCardIdByName(state, 'Venomous Behemoth', 'p1');
    const [r1, r2] = findCardIdsByName(state, 'Rumbling Baloth', 'p2');

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: atkId, defendingPlayerId: 'p2' }],
    });
    state = passAllPriority(state);
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: r1, blockingAttackerId: atkId },
        { blockerId: r2, blockingAttackerId: atkId },
      ],
    });
    state = passAllPriority(state);

    expect(state.pendingDamageAssignment).toBeDefined();
    const atkInfo = state.pendingDamageAssignment!.attackers[0];
    expect(atkInfo.hasDeathtouch).toBe(true);
    expect(atkInfo.hasTrample).toBe(true);
    expect(atkInfo.blockers.map((b) => b.lethalNeeded)).toEqual([1, 1]);
    expect(atkInfo.defaultAssignment).toEqual({
      attackerId: atkId,
      blockerOrder: [r1, r2],
      blockerDamage: { [r1]: 1, [r2]: 1 },
      trampleOverflow: 3,
    });

    // Reject trying to trample 4 over while giving 0 to r2
    const badTrample = applyAction(state, {
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: 'p1',
      assignments: [
        {
          attackerId: atkId,
          blockerOrder: [r1, r2],
          blockerDamage: { [r1]: 1, [r2]: 0 },
          trampleOverflow: 4,
        },
      ],
    });
    expect(badTrample.ok).toBe(false);

    // Legal Deathtouch + Trample assignment: 1 to r1, 1 to r2, 3 trample overflow to Bob!
    const bobLifeBefore = state.players[1].life;
    state = mustApply(state, {
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: 'p1',
      assignments: [
        {
          attackerId: atkId,
          blockerOrder: [r1, r2],
          blockerDamage: { [r1]: 1, [r2]: 1 },
          trampleOverflow: 3,
        },
      ],
    });

    expect(state.cards[r1].zone).toBe('graveyard');
    expect(state.cards[r2].zone).toBe('graveyard');
    expect(state.players[1].life).toBe(bobLifeBefore - 3);
    expect(state.players[1].lifeLostThisTurn).toBe(3);
  });

  it('handles First Strike step vs Regular combat damage step cleanly for Double Strike & mixed attackers', () => {
    let state = createSandboxGame({
      startingStep: 'declare_attackers',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          clearOpeningHand: true,
          placements: [
            { card: DOUBLE_STRIKER, zone: 'battlefield' },
            { card: BIG_BEAST, zone: 'battlefield' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [
            { card: WALL_5_5, zone: 'battlefield', count: 2 },
            { card: HILL_GIANT_3_3, zone: 'battlefield', count: 2 },
          ],
        },
      ],
    });

    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualCombatDamageAssignment: true,
    });

    const dsId = findCardIdByName(state, 'Twinblade Paladin', 'p1');
    const regId = findCardIdByName(state, 'Scaled Wurm', 'p1');
    const [golem1, golem2] = findCardIdsByName(state, 'Armored Golem', 'p2');
    const [cent1, cent2] = findCardIdsByName(state, 'Centaur Courser', 'p2');

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: dsId, defendingPlayerId: 'p2' },
        { attackerId: regId, defendingPlayerId: 'p2' },
      ],
    });
    state = passAllPriority(state); // -> declare_blockers
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: golem1, blockingAttackerId: dsId },
        { blockerId: golem2, blockingAttackerId: dsId },
        { blockerId: cent1, blockingAttackerId: regId },
        { blockerId: cent2, blockingAttackerId: regId },
      ],
    });
    state = passAllPriority(state); // -> first_strike_damage!

    // ONLY Double Strike attacker deals damage in First Strike step (NOT Scaled Wurm!)
    expect(state.step).toBe('first_strike_damage');
    expect(state.pendingDamageAssignment).toBeDefined();
    expect(state.pendingDamageAssignment!.isFirstStrikeStep).toBe(true);
    expect(state.pendingDamageAssignment!.attackers.map((a) => a.attackerId)).toEqual([dsId]);

    // Assign all 4 First Strike damage to golem1 (leaving it at 4 marked damage, 1 remaining toughness!)
    state = mustApply(state, {
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: 'p1',
      assignments: [
        {
          attackerId: dsId,
          blockerOrder: [golem1, golem2],
          blockerDamage: { [golem1]: 4, [golem2]: 0 },
        },
      ],
    });
    expect(state.cards[golem1].damageMarked).toBe(4);
    expect(state.cards[golem1].zone).toBe('battlefield');

    // Advance from first_strike_damage -> combat_damage: BOTH Double Striker AND Scaled Wurm prompt!
    state = passAllPriority(state);
    expect(state.step).toBe('combat_damage');
    expect(state.pendingDamageAssignment).toBeDefined();
    expect(state.pendingDamageAssignment!.isFirstStrikeStep).toBe(false);
    expect(state.pendingDamageAssignment!.attackers.map((a) => a.attackerId)).toEqual([dsId, regId]);

    // Verify golem1's lethalNeeded accounts for its 4 pre-existing First Strike damage -> only 1 needed!
    const dsPending = state.pendingDamageAssignment!.attackers.find((a) => a.attackerId === dsId)!;
    const golem1Meta = dsPending.blockers.find((b) => b.blockerId === golem1)!;
    expect(golem1Meta.damageMarked).toBe(4);
    expect(golem1Meta.lethalNeeded).toBe(1);

    // Assign 1 to golem1 (kills it!) + 3 to golem2, and 3 to cent2 + 2 to cent1
    state = mustApply(state, {
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: 'p1',
      assignments: [
        {
          attackerId: dsId,
          blockerOrder: [golem1, golem2],
          blockerDamage: { [golem1]: 1, [golem2]: 3 },
        },
        {
          attackerId: regId,
          blockerOrder: [cent2, cent1],
          blockerDamage: { [cent2]: 3, [cent1]: 2 },
        },
      ],
    });

    expect(state.pendingDamageAssignment).toBeUndefined();
    expect(state.cards[golem1].zone).toBe('graveyard');
    expect(state.cards[golem2].damageMarked).toBe(3);
    expect(state.cards[cent2].zone).toBe('graveyard');
    expect(state.cards[cent1].damageMarked).toBe(2);
  });

  it('does not prompt in first_strike_damage when only a single-blocked First Striker deals FS damage and a multi-blocked regular attacker waits for combat_damage', () => {
    let state = createSandboxGame({
      startingStep: 'declare_attackers',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          clearOpeningHand: true,
          placements: [
            { card: FIRST_STRIKER, zone: 'battlefield' },
            { card: BIG_BEAST, zone: 'battlefield' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [{ card: HILL_GIANT_3_3, zone: 'battlefield', count: 2 }],
        },
      ],
    });
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualCombatDamageAssignment: true,
    });

    const fsId = findCardIdByName(state, 'Swift Lancer', 'p1');
    const regId = findCardIdByName(state, 'Scaled Wurm', 'p1');
    const [c1, c2] = findCardIdsByName(state, 'Centaur Courser', 'p2');

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: fsId, defendingPlayerId: 'p2' },
        { attackerId: regId, defendingPlayerId: 'p2' },
      ],
    });
    state = passAllPriority(state);
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: c1, blockingAttackerId: regId },
        { blockerId: c2, blockingAttackerId: regId },
      ],
    });
    state = passAllPriority(state); // -> first_strike_damage (auto-resolves Swift Lancer!)

    expect(state.step).toBe('first_strike_damage');
    expect(state.pendingDamageAssignment).toBeUndefined();
    expect(state.players[1].life).toBe(38);

    state = passAllPriority(state); // -> combat_damage (NOW prompts for Scaled Wurm!)
    expect(state.step).toBe('combat_damage');
    expect(state.pendingDamageAssignment?.attackers.map((a) => a.attackerId)).toEqual([regId]);
  });
});

describe('Pack B — Feature 3: Live Turn-Tracker Counters (Storm, Died, Life +/-, Lands)', () => {
  it('accurately tracks Storm across all players, creatures died, life gained/lost, and lands played, then resets cleanly on next turn', () => {
    let state = createSandboxGame({
      startingStep: 'precombat_main',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { W: 6, B: 4, R: 4, G: 4, U: 4 },
          clearOpeningHand: true,
          placements: [
            { card: CARDS.plains, zone: 'hand' },
            { card: ELVISH_VISIONARY, zone: 'hand' },
            { card: CARDS.swordsToPlowshares, zone: 'hand' },
            { card: LIGHTNING_BOLT, zone: 'hand' },
            { card: LIFELINKER, zone: 'battlefield' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          startingMana: { U: 4, R: 4 },
          clearOpeningHand: true,
          placements: [
            { card: OPT, zone: 'hand' },
            { card: CARDS.grizzlyBears, zone: 'battlefield', count: 2 },
          ],
        },
      ],
    });

    // 1. Play land -> landsPlayedThisTurn = 1
    const plainsId = findCardIdByName(state, 'Plains', 'p1', 'hand');
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: plainsId });
    expect(state.players[0].landsPlayedThisTurn).toBe(1);
    expect(state.turnStats?.landsPlayedByPlayer['p1']).toBe(1);

    // 2. P1 casts Elvish Visionary (Storm = 1)
    const visId = findCardIdByName(state, 'Elvish Visionary', 'p1');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: visId });
    expect(state.turnStats?.spellsCastThisTurn).toBe(1);
    expect(state.players[0].spellsCastThisTurn).toBe(1);

    // 3. P1 passes priority -> P2 casts Opt at instant speed (Storm = 2 across BOTH players!)
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    const optId = findCardIdByName(state, 'Opt', 'p2');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: optId });
    expect(state.turnStats?.spellsCastThisTurn).toBe(2);
    expect(state.players[0].spellsCastThisTurn).toBe(1);
    expect(state.players[1].spellsCastThisTurn).toBe(1);

    // Resolve Opt (scry choice) + Visionary + Visionary ETB
    state = passAllPriority(state);
    if (state.pendingChoice?.kind === 'scry') {
      state = mustApply(state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p2',
        choiceId: state.pendingChoice.id,
        scryTopOrderIds: state.pendingChoice.candidateInstanceIds ?? [],
        scryBottomIds: [],
      });
    }
    state = passAllPriority(state); // Visionary resolves -> ETB on stack
    state = passAllPriority(state); // Visionary ETB resolves

    // 4. Swords to Plowshares on Bob's Bear #1 -> EXILES (creaturesDied stays 0!), Bob gains 2 life!
    const [bear1, bear2] = findCardIdsByName(state, 'Grizzly Bears', 'p2');
    const stpId = findCardIdByName(state, 'Swords to Plowshares', 'p1');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: stpId,
      targets: [{ type: 'card', instanceId: bear1 }],
    });
    state = passAllPriority(state);
    expect(state.turnStats?.spellsCastThisTurn).toBe(3);
    expect(state.turnStats?.creaturesDiedThisTurn).toBe(0); // Exiled, did NOT die!
    expect(state.players[1].lifeGainedThisTurn).toBe(2);
    expect(state.turnStats?.lifeGainedByPlayer['p2']).toBe(2);

    // 5. Lightning Bolt kills Bob's Bear #2 -> creaturesDiedThisTurn = 1!
    const boltId = findCardIdByName(state, 'Lightning Bolt', 'p1');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'card', instanceId: bear2 }],
    });
    state = passAllPriority(state);
    expect(state.turnStats?.spellsCastThisTurn).toBe(4);
    expect(state.turnStats?.creaturesDiedThisTurn).toBe(1);
    expect(state.turnStats?.creaturesDiedByPlayer['p2']).toBe(1);
    expect(state.players[1].creaturesDiedThisTurn).toBe(1);

    // 6. Attack with Lifelink Vampire Nighthawk -> Alice gains 2 life AND Bob loses 2 life in same turn!
    state = passAllPriority(state); // -> beginning_of_combat
    state = passAllPriority(state); // -> declare_attackers
    const hawkId = findCardIdByName(state, 'Vampire Nighthawk', 'p1');
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: hawkId, defendingPlayerId: 'p2' }],
    });
    state = passAllPriority(state); // -> declare_blockers
    state = passAllPriority(state); // -> combat_damage (2 lifelink combat damage!)

    expect(state.players[0].lifeGainedThisTurn).toBe(2);
    expect(state.turnStats?.lifeGainedByPlayer['p1']).toBe(2);
    expect(state.players[1].lifeGainedThisTurn).toBe(2); // Still remembers Swords gain!
    expect(state.players[1].lifeLostThisTurn).toBe(2);   // Tracks loss independently!
    expect(state.turnStats?.lifeLostByPlayer['p2']).toBe(2);

    // 7. Advance to Turn 2 -> ALL per-turn counters reset cleanly to 0!
    const startTurn = state.turnNumber;
    for (let guard = 0; guard < 40 && state.turnNumber === startTurn; guard++) {
      state = passAllPriority(state);
    }
    expect(state.turnNumber).toBe(startTurn + 1);
    expect(state.turnStats?.spellsCastThisTurn).toBe(0);
    expect(state.turnStats?.creaturesDiedThisTurn).toBe(0);
    expect(state.players[0].spellsCastThisTurn).toBe(0);
    expect(state.players[0].landsPlayedThisTurn).toBe(0);
    expect(state.players[0].lifeGainedThisTurn).toBe(0);
    expect(state.players[1].creaturesDiedThisTurn).toBe(0);
    expect(state.players[1].lifeGainedThisTurn).toBe(0);
    expect(state.players[1].lifeLostThisTurn).toBe(0);
  });

  it('tracks creature deaths across combat, board wipe destruction, and Ashnods Altar sacrifice', () => {
    let state = createSandboxGame({
      startingStep: 'precombat_main',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { W: 4 },
          clearOpeningHand: true,
          placements: [
            { card: ASHNODS_ALTAR, zone: 'battlefield' },
            { card: CARDS.grizzlyBears, zone: 'battlefield', count: 2 },
            { card: WRATH_OF_GOD, zone: 'hand' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [{ card: CARDS.grizzlyBears, zone: 'battlefield' }],
        },
      ],
    });

    // Sacrifice 1 Bear to Ashnod's Altar -> creaturesDiedThisTurn = 1
    const altarId = findCardIdByName(state, "Ashnod's Altar", 'p1', 'battlefield');
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: altarId,
    });
    state = passAllPriority(state);
    expect(state.turnStats?.creaturesDiedThisTurn).toBe(1);
    expect(state.turnStats?.creaturesDiedByPlayer['p1']).toBe(1);

    // Wrath of God destroys remaining 1 P1 Bear + 1 P2 Bear -> total = 3 (P1: 2, P2: 1)
    const wrathId = findCardIdByName(state, 'Wrath of God', 'p1', 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = passAllPriority(state);
    expect(state.turnStats?.creaturesDiedThisTurn).toBe(3);
    expect(state.turnStats?.creaturesDiedByPlayer['p1']).toBe(2);
    expect(state.turnStats?.creaturesDiedByPlayer['p2']).toBe(1);
    expect(state.players[0].creaturesDiedThisTurn).toBe(2);
    expect(state.players[1].creaturesDiedThisTurn).toBe(1);
  });
});

describe('Pack B — Round 1 Review Regressions (Findings 1–9)', () => {
  const SAKURA_TRIBE_ELDER = makeCard({
    name: 'Sakura-Tribe Elder',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Creature — Snake Shaman',
    oracleText:
      'Sacrifice Sakura-Tribe Elder: Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '1',
    toughness: '1',
  });

  const CYCLING_CARD = makeCard({
    name: 'Barren Moor',
    manaCost: '',
    cmc: 0,
    typeLine: 'Land',
    oracleText: 'Barren Moor enters the battlefield tapped.\n{T}: Add {B}.\nCycling {B}',
    colorIdentity: ['B'],
  });

  const DISCARD_WATCHER_A = makeCard({
    name: 'Bone Miser',
    manaCost: '{4}{B}',
    cmc: 5,
    typeLine: 'Creature — Zombie Wizard',
    oracleText: 'Whenever you discard a card, draw a card.',
    colors: ['B'],
    colorIdentity: ['B'],
    power: '4',
    toughness: '4',
  });

  const DISCARD_WATCHER_B = makeCard({
    name: 'Faith of the Devoted',
    manaCost: '{2}{B}',
    cmc: 3,
    typeLine: 'Enchantment',
    oracleText: 'Whenever you discard a card, each opponent loses 2 life and you gain 2 life.',
    colors: ['B'],
    colorIdentity: ['B'],
  });

  const AGENT_OF_TREACHERY = makeCard({
    name: 'Agent of Treachery',
    manaCost: '{5}{U}{U}',
    cmc: 7,
    typeLine: 'Creature — Human Rogue',
    oracleText: 'When Agent of Treachery enters the battlefield, gain control of target permanent.',
    colors: ['U'],
    colorIdentity: ['U'],
    power: '2',
    toughness: '3',
  });

  const SOUL_WARDEN = makeCard({
    name: 'Soul Warden',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Creature — Human Cleric',
    oracleText: 'Whenever another creature enters the battlefield, you gain 1 life.',
    colors: ['W'],
    colorIdentity: ['W'],
    power: '1',
    toughness: '1',
  });

  it('Finding 1: bot.ts resolves bot-owned pendingTriggerOrder & pendingDamageAssignment even when a human holds priority, and reducer chains without fall-through', () => {
    let state = createSandboxGame({
      startingStep: 'precombat_main',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Human Alice',
          isBot: false,
          deck: makeEmptyDeck('P1'),
          clearOpeningHand: true,
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bot Bob',
          isBot: true,
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
        },
      ],
    });
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: true,
    });

    // Human holds priority (priorityPlayerIndex === 0), while Bot Bob owns pendingTriggerOrder
    const injectedBotTrig: GameState = {
      ...state,
      priorityPlayerIndex: 0,
      pendingTriggerOrder: {
        id: 'bot-trig-1',
        controllerId: 'p2',
        items: [
          {
            id: 'stk_b1',
            kind: 'triggered_ability',
            sourceInstanceId: 'c_1',
            controllerId: 'p2',
            cardName: 'Blood Artist',
            abilityText: 'Drain 1.',
            targets: [],
            automationTier: 'scripted',
            createdAtTurn: 1,
          },
          {
            id: 'stk_b2',
            kind: 'triggered_ability',
            sourceInstanceId: 'c_2',
            controllerId: 'p2',
            cardName: 'Zulaport Cutthroat',
            abilityText: 'Drain 1.',
            targets: [],
            automationTier: 'scripted',
            createdAtTurn: 1,
          },
        ],
        remainingQueue: [
          {
            id: 'stk_h1',
            kind: 'triggered_ability',
            sourceInstanceId: 'c_3',
            controllerId: 'p1',
            cardName: 'Soul Warden',
            abilityText: 'Gain 1.',
            targets: [],
            automationTier: 'scripted',
            createdAtTurn: 1,
          },
          {
            id: 'stk_h2',
            kind: 'triggered_ability',
            sourceInstanceId: 'c_4',
            controllerId: 'p1',
            cardName: 'Soul Warden',
            abilityText: 'Gain 1.',
            targets: [],
            automationTier: 'scripted',
            createdAtTurn: 1,
          },
        ],
      },
    };

    // runBotLoop selects Bot Bob despite Human holding priority, flushes Bot Bob's batch, and stops cleanly on Human's batch!
    const botRun = runBotLoop(injectedBotTrig, 5);
    expect(botRun.actionsExecuted).toBe(1);
    expect(botRun.state.stack.map((s) => s.id)).toEqual(['stk_b1', 'stk_b2']);
    expect(botRun.state.pendingTriggerOrder?.controllerId).toBe('p1');
    expect(botRun.state.pendingTriggerOrder?.items.map((i) => i.id)).toEqual(['stk_h1', 'stk_h2']);

    // Also verify reducer safety fallback does NOT fall through or double-increment actionSequence when called directly!
    const seqBefore = injectedBotTrig.actionSequence;
    const directRes = applyAction(injectedBotTrig, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(directRes.ok).toBe(true);
    expect(directRes.state.actionSequence).toBe(seqBefore + 1);
    expect(directRes.state.pendingTriggerOrder?.controllerId).toBe('p1');
    expect(directRes.state.passedPriorityPlayerIds).toEqual([]); // Did NOT fall through to PASS_PRIORITY!

    // Bot-owned pendingDamageAssignment while human holds priority resolves cleanly in runBotLoop
    let dmgState = createSandboxGame({
      startingStep: 'declare_attackers',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Human Alice',
          isBot: false,
          deck: makeEmptyDeck('P1'),
          clearOpeningHand: true,
          placements: [{ card: HILL_GIANT_3_3, zone: 'battlefield', count: 2 }],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bot Bob',
          isBot: true,
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [{ card: BIG_BEAST, zone: 'battlefield' }],
        },
      ],
    });
    const atkId = findCardIdByName(dmgState, 'Scaled Wurm', 'p2', 'battlefield');
    const [b1, b2] = findCardIdsByName(dmgState, 'Centaur Courser', 'p1');
    dmgState = {
      ...dmgState,
      activePlayerIndex: 1,
      priorityPlayerIndex: 0,
      step: 'combat_damage',
      phase: 'combat',
      combat: {
        active: true,
        damageAssigned: false,
        attackers: [{ attackerId: atkId, defendingPlayerId: 'p1', blockerIds: [b1, b2], blocked: true }],
        blockers: [
          { blockerId: b1, blockingAttackerId: atkId },
          { blockerId: b2, blockingAttackerId: atkId },
        ],
      },
      pendingDamageAssignment: {
        id: 'bot-dmg-1',
        playerId: 'p2',
        isFirstStrikeStep: false,
        attackers: [
          {
            attackerId: atkId,
            cardName: 'Scaled Wurm',
            power: 5,
            toughness: 5,
            hasTrample: false,
            hasDeathtouch: false,
            hasFirstStrike: false,
            hasDoubleStrike: false,
            hasLifelink: false,
            defendingPlayerId: 'p1',
            defendingPlayerName: 'Human Alice',
            blockers: [
              { blockerId: b1, cardName: 'Centaur Courser', power: 3, toughness: 3, damageMarked: 0, remainingToughness: 3, lethalNeeded: 3, keywords: [] },
              { blockerId: b2, cardName: 'Centaur Courser', power: 3, toughness: 3, damageMarked: 0, remainingToughness: 3, lethalNeeded: 3, keywords: [] },
            ],
            defaultAssignment: { attackerId: atkId, blockerOrder: [b1, b2], blockerDamage: { [b1]: 3, [b2]: 2 } },
          },
        ],
      },
    };
    const dmgBotRun = runBotLoop(dmgState, 1);
    expect(dmgBotRun.actionsExecuted).toBe(1);
    expect(dmgBotRun.state.pendingDamageAssignment).toBeUndefined();
    expect(dmgBotRun.state.cards[b1].zone).toBe('graveyard');
  });

  it('Finding 2: blocks ORDER_TRIGGERS and ASSIGN_COMBAT_DAMAGE while undo_approval pendingChoice is active', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { W: 4 },
          clearOpeningHand: true,
          placements: [
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
            { card: WRATH_OF_GOD, zone: 'hand' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
        },
      ],
    });
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: true,
    });
    const wrathId = findCardIdByName(state, 'Wrath of God', 'p1', 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = passAllPriority(state);
    expect(state.pendingTriggerOrder).toBeDefined();

    // Request undo -> undo_approval PendingChoice opens
    state = mustApply(state, { type: 'REQUEST_UNDO', playerId: 'p2', reason: 'Oops' });
    expect(state.pendingChoice?.kind).toBe('undo_approval');

    // ORDER_TRIGGERS MUST be rejected while undo_approval is active!
    const blockedOrder = applyAction(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: state.pendingTriggerOrder!.items.map((i) => i.id),
    });
    expect(blockedOrder.ok).toBe(false);

    // Denying undo clears pendingChoice so ORDER_TRIGGERS works again!
    state = mustApply(state, {
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      approved: false,
    });
    expect(state.pendingChoice).toBeNull();
    const okOrder = applyAction(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: state.pendingTriggerOrder!.items.map((i) => i.id),
    });
    expect(okOrder.ok).toBe(true);
  });

  it('Finding 3: defers pendingTriggerOrder while pendingChoice (ETB targeting) is active so targets are NEVER dropped', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { U: 7 },
          clearOpeningHand: true,
          placements: [
            { card: SOUL_WARDEN, zone: 'battlefield' },
            { card: AGENT_OF_TREACHERY, zone: 'hand' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [{ card: CARDS.grizzlyBears, zone: 'battlefield' }],
        },
      ],
    });
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: true,
    });

    const agentId = findCardIdByName(state, 'Agent of Treachery', 'p1', 'hand');
    const bobBearId = findCardIdByName(state, 'Grizzly Bears', 'p2', 'battlefield');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: agentId });
    state = passAllPriority(state); // Agent ETB + Soul Warden ETB both fire -> Agent opens targeting PendingChoice!

    // Strict mutual exclusion: pendingChoice is active and pendingTriggerOrder is deferred!
    expect(state.pendingChoice?.kind).toBe('targeting');
    expect(state.pendingTriggerOrder).toBeUndefined();
    expect(state.stack.some((s) => s.id === state.pendingChoice!.stackItemId)).toBe(true);

    // Choose Bob's Bear as the steal target -> NOW deferred triggers open pendingTriggerOrder with target intact!
    const bearOpt = state.pendingChoice!.options.find((o) => o.instanceId === bobBearId)!;
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: [bearOpt.id],
    });

    expect(state.pendingChoice).toBeNull();
    expect(state.pendingTriggerOrder).toBeDefined();
    expect(state.pendingTriggerOrder!.items.length).toBe(2);
    const agentTrig = state.pendingTriggerOrder!.items.find((i) => i.cardName === 'Agent of Treachery')!;
    expect(agentTrig.targets).toEqual([{ type: 'card', instanceId: bobBearId }]);
  });

  it('Finding 4: CONCEDE chains remainingQueue via APNAP for living players and cleans up old-turn prompts when active player concedes', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { W: 4 },
          clearOpeningHand: true,
          placements: [
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
            { card: WRATH_OF_GOD, zone: 'hand' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
          ],
        },
        {
          id: 'p3',
          uid: 'p3',
          name: 'Carol',
          deck: makeEmptyDeck('P3'),
          clearOpeningHand: true,
          placements: [
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
          ],
        },
      ],
    });
    for (const pid of ['p1', 'p2', 'p3']) {
      state = mustApply(state, {
        type: 'SET_PLAYER_PREFERENCES',
        playerId: pid,
        manualTriggerOrdering: true,
      });
    }

    const wrathId = findCardIdByName(state, 'Wrath of God', 'p1', 'hand');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = passAllPriority(state);
    expect(state.pendingTriggerOrder?.controllerId).toBe('p1');

    // P1 finishes ordering -> now P2 (non-active) holds pendingTriggerOrder with P3 in remainingQueue!
    state = mustApply(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: state.pendingTriggerOrder!.items.map((i) => i.id),
    });
    expect(state.pendingTriggerOrder?.controllerId).toBe('p2');

    // Non-active P2 concedes -> remainingQueue MUST chain to P3's manual pendingTriggerOrder (NOT dump onto stack)!
    state = mustApply(state, { type: 'CONCEDE', playerId: 'p2' });
    expect(state.status).toBe('playing');
    expect(state.pendingTriggerOrder?.controllerId).toBe('p3');
    expect(state.pendingTriggerOrder!.items.every((i) => i.controllerId === 'p3')).toBe(true);

    // Active player P1 concedes while P3 still holds previous-turn pendingTriggerOrder -> flushes old turn & starts P3's turn cleanly!
    const state2 = mustApply(
      { ...state, players: [...state.players, { ...state.players[2], id: 'p4', uid: 'p4', name: 'Dave', seatIndex: 3 }] },
      { type: 'CONCEDE', playerId: 'p1' },
    );
    expect(state2.status).toBe('playing');
    expect(state2.players[state2.activePlayerIndex].id).toBe('p3');
    expect(state2.pendingTriggerOrder).toBeUndefined();
  });

  it('Finding 5: clears pending prompts in MANUAL_PASS_TURN, MANUAL_SET_STEP, SANDBOX_SET_PHASE, and full_manual sync', () => {
    let state = createSandboxGame({
      startingStep: 'declare_attackers',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          clearOpeningHand: true,
          placements: [{ card: BIG_BEAST, zone: 'battlefield' }],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [{ card: HILL_GIANT_3_3, zone: 'battlefield', count: 2 }],
        },
      ],
    });
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualCombatDamageAssignment: true,
    });
    const atkId = findCardIdByName(state, 'Scaled Wurm', 'p1', 'battlefield');
    const [b1, b2] = findCardIdsByName(state, 'Centaur Courser', 'p2');
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: atkId, defendingPlayerId: 'p2' }],
    });
    state = passAllPriority(state);
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: b1, blockingAttackerId: atkId },
        { blockerId: b2, blockingAttackerId: atkId },
      ],
    });
    state = passAllPriority(state);
    expect(state.pendingDamageAssignment).toBeDefined();

    // SANDBOX_SET_PHASE leaving combat_damage clears pendingDamageAssignment
    const afterSandboxStep = mustApply(state, {
      type: 'SANDBOX_SET_PHASE',
      playerId: 'p1',
      step: 'postcombat_main',
    });
    expect(afterSandboxStep.pendingDamageAssignment).toBeUndefined();

    // MANUAL_SET_STEP leaving combat_damage clears pendingDamageAssignment
    const afterManualStep = mustApply(state, {
      type: 'MANUAL_SET_STEP',
      playerId: 'p1',
      step: 'end_step',
    });
    expect(afterManualStep.pendingDamageAssignment).toBeUndefined();

    // MANUAL_PASS_TURN clears both pendingDamageAssignment and pendingTriggerOrder
    const afterManualTurn = mustApply(state, {
      type: 'MANUAL_PASS_TURN',
      playerId: 'p1',
    });
    expect(afterManualTurn.pendingDamageAssignment).toBeUndefined();
    expect(afterManualTurn.pendingTriggerOrder).toBeUndefined();

    // Switching to full_manual auto-clears lingering pendingDamageAssignment instead of deadlocking
    const fullManualState: GameState = {
      ...state,
      settings: { ...state.settings, rulesMode: 'full_manual' },
    };
    const fmRes = applyAction(fullManualState, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(fmRes.ok).toBe(true);
    expect(fmRes.state.pendingDamageAssignment).toBeUndefined();
  });

  it('Finding 6: captures simultaneous activation-cost triggers (Sakura-Tribe Elder) and Cycling discard triggers into pendingTriggerOrder', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { B: 4 },
          clearOpeningHand: true,
          placements: [
            { card: SAKURA_TRIBE_ELDER, zone: 'battlefield' },
            { card: BLOOD_ARTIST, zone: 'battlefield' },
            { card: ZULAPORT_CUTTHROAT, zone: 'battlefield' },
            { card: DISCARD_WATCHER_A, zone: 'battlefield' },
            { card: DISCARD_WATCHER_B, zone: 'battlefield' },
            { card: CYCLING_CARD, zone: 'hand' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
        },
      ],
    });
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: true,
    });

    // Activate Sakura-Tribe Elder -> activated ability pushed FIRST, Blood Artist + Zulaport dies triggers captured in pendingTriggerOrder!
    const steId = findCardIdByName(state, 'Sakura-Tribe Elder', 'p1', 'battlefield');
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: steId,
    });
    expect(state.stack.some((s) => s.kind === 'activated_ability' && s.cardName === 'Sakura-Tribe Elder')).toBe(true);
    expect(state.pendingTriggerOrder).toBeDefined();
    expect(state.pendingTriggerOrder!.items.map((i) => i.cardName)).toEqual(
      expect.arrayContaining(['Blood Artist', 'Zulaport Cutthroat']),
    );

    // Resolve trigger order and clear stack
    state = mustApply(state, {
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: state.pendingTriggerOrder!.items.map((i) => i.id),
      autoOrder: true,
    });
    while (state.stack.length > 0) {
      state = passAllPriority(state);
    }

    // Cycle Barren Moor -> Bone Miser + Faith of the Devoted discard triggers captured into pendingTriggerOrder!
    const moorId = findCardIdByName(state, 'Barren Moor', 'p1', 'hand');
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: moorId,
    });
    expect(state.pendingTriggerOrder).toBeDefined();
    expect(state.pendingTriggerOrder!.items.length).toBeGreaterThanOrEqual(2);
    expect(state.pendingTriggerOrder!.items.map((i) => i.cardName)).toEqual(
      expect.arrayContaining(['Bone Miser', 'Faith of the Devoted']),
    );
  });

  it('Finding 7 & 9: reconciles pendingDamageAssignment when defender concedes or blocker leaves, prevents phantom Lifelink, and rejects stray blockerDamage keys', () => {
    let state = createSandboxGame({
      startingStep: 'declare_attackers',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          clearOpeningHand: true,
          placements: [
            { card: BIG_BEAST, zone: 'battlefield' },
            { card: LIFELINKER, zone: 'battlefield' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
          placements: [{ card: HILL_GIANT_3_3, zone: 'battlefield', count: 2 }],
        },
        {
          id: 'p3',
          uid: 'p3',
          name: 'Carol',
          deck: makeEmptyDeck('P3'),
          clearOpeningHand: true,
        },
      ],
    });
    state = mustApply(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualCombatDamageAssignment: true,
    });

    const wurmId = findCardIdByName(state, 'Scaled Wurm', 'p1', 'battlefield');
    const hawkId = findCardIdByName(state, 'Vampire Nighthawk', 'p1', 'battlefield');
    const [b1, b2] = findCardIdsByName(state, 'Centaur Courser', 'p2');

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: wurmId, defendingPlayerId: 'p2' },
        { attackerId: hawkId, defendingPlayerId: 'p3' },
      ],
    });
    state = passAllPriority(state);
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: b1, blockingAttackerId: wurmId },
        { blockerId: b2, blockingAttackerId: wurmId },
      ],
    });
    state = passAllPriority(state);
    expect(state.pendingDamageAssignment).toBeDefined();

    // Finding 9: Reject unknown key in blockerDamage EVEN with value 0, and reject null/array blockerDamage!
    const strayZero = validateCombatDamageAssignment(state, state.pendingDamageAssignment!, [
      {
        attackerId: wurmId,
        blockerOrder: [b1, b2],
        blockerDamage: { [b1]: 3, [b2]: 2, bogus_key: 0 },
      },
    ]);
    expect(strayZero.ok).toBe(false);

    const nullDamage = validateCombatDamageAssignment(state, state.pendingDamageAssignment!, [
      {
        attackerId: wurmId,
        blockerOrder: [b1, b2],
        blockerDamage: null as unknown as Record<string, number>,
      },
    ]);
    expect(nullDamage.ok).toBe(false);

    const arrayDamage = validateCombatDamageAssignment(state, state.pendingDamageAssignment!, [
      {
        attackerId: wurmId,
        blockerOrder: [b1, b2],
        blockerDamage: [] as unknown as Record<string, number>,
      },
    ]);
    expect(arrayDamage.ok).toBe(false);

    // Finding 7a: Defending player P2 concedes during pendingDamageAssignment -> reconciles and immediately resolves Hawk damage to Carol!
    const afterConcede = mustApply(state, { type: 'CONCEDE', playerId: 'p2' });
    expect(afterConcede.pendingDamageAssignment).toBeUndefined();
    expect(afterConcede.players[2].life).toBe(38); // Carol took 2 combat damage from Vampire Nighthawk
    expect(afterConcede.players[0].life).toBe(42); // Alice gained 2 lifelink

    // Finding 7b: Removing one of the 2 blockers via MANUAL_MOVE_CARD reconciles pendingDamageAssignment & resolves combat damage!
    const afterManualExile = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: b2,
      toZone: 'exile',
    });
    expect(afterManualExile.pendingDamageAssignment).toBeUndefined();
    expect(afterManualExile.cards[b1].zone).toBe('graveyard');
    expect(afterManualExile.players[2].life).toBe(38);
  });

  it('Finding 8: avoids double-counting Storm on legacy snapshots without turnStats', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeEmptyDeck('P1'),
          startingMana: { G: 4 },
          clearOpeningHand: true,
          placements: [{ card: ELVISH_VISIONARY, zone: 'hand' }],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeEmptyDeck('P2'),
          clearOpeningHand: true,
        },
      ],
    });
    // Simulate a legacy saved snapshot with `turnStats === undefined`
    const legacyState: GameState = { ...state, turnStats: undefined };
    const visId = findCardIdByName(legacyState, 'Elvish Visionary', 'p1', 'hand');
    const next = mustApply(legacyState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: visId });

    expect(next.turnStats?.spellsCastThisTurn).toBe(1); // MUST be 1, NOT 2!
    expect(next.players[0].cardsCastThisTurn).toBe(1);
    expect(next.players[0].spellsCastThisTurn).toBe(1);
  });
});
