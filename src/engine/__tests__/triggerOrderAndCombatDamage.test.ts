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
