import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getLegalActions,
} from '../index';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

function buildBasicDeck(name: string) {
  return makeSimpleDeck(name, CARDS.aurelia, [
    { card: CARDS.plains, quantity: 30 },
    { card: CARDS.mountain, quantity: 20 },
    { card: CARDS.grizzlyBears, quantity: 20 },
    { card: CARDS.swordsToPlowshares, quantity: 10 },
    { card: CARDS.reliquaryTower, quantity: 5 },
  ]);
}

describe('Turn Structure, Phases, Steps, Priority & Determinism', () => {
  it('produces identical shuffles and opening hands for identical rngSeed and never mutates input state', () => {
    const deck = buildBasicDeck('DetDeck');
    const g1 = createGame({
      gameId: 'g-det',
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 123456789,
    });
    const g2 = createGame({
      gameId: 'g-det',
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 123456789,
    });

    expect(g1.zones.hands.p1).toEqual(g2.zones.hands.p1);
    expect(g1.zones.libraries.p1).toEqual(g2.zones.libraries.p1);
    expect(g1.rngSeed).toBe(g2.rngSeed);

    // Immutability check
    const beforeSnapshot = JSON.stringify(g1);
    const res = applyAction(g1, { type: 'KEEP_HAND', playerId: 'p1' });
    expect(res.ok).toBe(true);
    expect(JSON.stringify(g1)).toBe(beforeSnapshot);
    expect(g1.players[0].hasKeptHand).toBe(false);
    expect(res.state.players[0].hasKeptHand).toBe(true);
  });

  it('skips Turn 1 draw in 1v1 (2 players) but draws on Turn 1 in 4-player Commander pods and Solo Goldfish', () => {
    const deck = buildBasicDeck('DrawRule');

    // 1v1 (2 players): starting player skips Turn 1 draw
    let g2p = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 42,
    });
    g2p = keepAllHands(g2p);
    expect(g2p.step).toBe('upkeep');
    expect(g2p.zones.hands.p1.length).toBe(7);
    g2p = advanceToStep(g2p, 'precombat_main', 1);
    expect(g2p.zones.hands.p1.length).toBe(7);

    // Turn 2 player 2 DOES draw
    g2p = advanceToStep(g2p, 'precombat_main', 2);
    expect(g2p.zones.hands.p2.length).toBe(8);

    // 4-player Commander pod: starting player DOES draw on Turn 1
    let g4p = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
        { id: 'p3', uid: 'u3', name: 'Carol', deck },
        { id: 'p4', uid: 'u4', name: 'Dave', deck },
      ],
      rngSeed: 42,
    });
    g4p = keepAllHands(g4p);
    g4p = advanceToStep(g4p, 'precombat_main', 1);
    expect(g4p.zones.hands.p1.length).toBe(8);

    // Solo Goldfish: starting player draws on Turn 1
    let solo = createGame({
      players: [{ id: 'p1', uid: 'u1', name: 'Solo', deck }],
      rngSeed: 42,
    });
    solo = keepAllHands(solo);
    solo = advanceToStep(solo, 'precombat_main', 1);
    expect(solo.zones.hands.p1.length).toBe(8);
  });

  it('rotates priority strictly in APNAP order across a 4-player pod and rejects out-of-turn priority passes', () => {
    const deck = buildBasicDeck('APNAP');
    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
        { id: 'p3', uid: 'u3', name: 'Carol', deck },
        { id: 'p4', uid: 'u4', name: 'Dave', deck },
      ],
      rngSeed: 7,
    });
    state = keepAllHands(state);

    expect(state.step).toBe('upkeep');
    expect(state.players[state.priorityPlayerIndex].id).toBe('p1');

    // Out-of-order pass rejected
    const bad = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(bad.ok).toBe(false);

    // APNAP: p1 -> p2 -> p3 -> p4 -> advances to draw
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p2');
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p3');
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p3' });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p4');
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p4' });
    expect(state.step).toBe('draw');
    expect(state.players[state.priorityPlayerIndex].id).toBe('p1');
  });

  it('skips players with autoPass enabled (unless holdFullControl is enabled)', () => {
    const deck = buildBasicDeck('AutoPass');
    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
        { id: 'p3', uid: 'u3', name: 'Carol', deck },
      ],
      rngSeed: 9,
    });
    state = keepAllHands(state);

    // Enable autoPass on p2 & p3; enable holdFullControl on p3
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p2', enabled: true });
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p3', enabled: true });
    state = mustApply(state, { type: 'TOGGLE_FULL_CONTROL', playerId: 'p3', enabled: true });

    // p1 passes -> p2 auto-skipped -> p3 stops because of holdFullControl
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p3');
    expect(state.step).toBe('upkeep');

    // p3 passes -> advances to draw!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p3' });
    expect(state.step).toBe('draw');
  });

  it('empties mana pools between steps, untaps permanents, clears summoning sickness, and resets land plays on new turn', () => {
    const deck = makeSimpleDeck('StepReset', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 30 },
      { card: CARDS.grizzlyBears, quantity: 20 },
    ]);
    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 101,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // Play a Plains and tap it for {W}
    const landId = getLegalActions(state, 'p1').playableLandIds[0];
    expect(landId).toBeDefined();
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: landId });
    expect(state.players[0].landPlaysRemaining).toBe(0);

    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: landId });
    expect(state.players[0].manaPool.W).toBe(1);
    expect(state.cards[landId].tapped).toBe(true);

    // Put a summoning-sick creature on p1's battlefield
    const bearId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Grizzly Bears')!;
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bearId,
      toZone: 'battlefield',
    });
    expect(state.cards[bearId].summoningSick).toBe(true);

    // Advancing from precombat_main -> beginning_of_combat empties mana pool!
    state = passAllPriority(state);
    expect(state.step).toBe('beginning_of_combat');
    expect(state.players[0].manaPool.W).toBe(0);

    // Advance all the way to Turn 3 (p1's next turn)
    state = advanceToStep(state, 'precombat_main', 3);
    expect(state.players[state.activePlayerIndex].id).toBe('p1');
    expect(state.cards[landId].tapped).toBe(false);
    expect(state.cards[bearId].summoningSick).toBe(false);
    expect(state.players[0].landPlaysRemaining).toBe(1);
  });

  it('clears damageMarked, temporary P/T mods, and temporary keywords during cleanup, and enforces max hand size 7', () => {
    const deck = makeSimpleDeck('Cleanup', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 30 },
      { card: CARDS.grizzlyBears, quantity: 20 },
    ]);
    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 55,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // Place bear on battlefield with damageMarked=1, temp +3/+3, temp keyword Trample
    const bearId = state.zones.libraries.p1.find((id) => state.cards[id].card.name === 'Grizzly Bears')!;
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bearId,
      toZone: 'battlefield',
    });
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_PT',
      playerId: 'p1',
      instanceId: bearId,
      powerDelta: 3,
      toughnessDelta: 3,
      untilEndOfTurn: true,
    });
    state.cards[bearId].damageMarked = 1;
    state.cards[bearId].tempGrantedKeywords = ['Trample'];

    expect(getEffectivePowerToughness(state, bearId)?.power).toBe(5);
    expect(getEffectiveKeywords(state, bearId)).toContain('Trample');

    // Draw 2 extra cards so p1 has 9 cards (>7) going into cleanup
    state = mustApply(state, { type: 'MANUAL_DRAW', playerId: 'p1', count: 2 });
    expect(state.zones.hands.p1.length).toBe(9);

    // Pass to end_step and then into cleanup -> triggers discard pendingChoice for 2 cards!
    state = advanceToStep(state, 'end_step', 1);
    state = passAllPriority(state);
    expect(state.step).toBe('cleanup');
    expect(state.pendingChoice?.kind).toBe('discard');
    expect(state.pendingChoice?.minSelections).toBe(2);

    const toDiscard = state.zones.hands.p1.slice(0, 2);
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: toDiscard,
    });

    // Now on Turn 2, p1 has 7 cards, and bear's damage + temp mods + temp keywords are cleared!
    expect(state.turnNumber).toBe(2);
    expect(state.zones.hands.p1.length).toBe(7);
    expect(state.cards[bearId].damageMarked).toBe(0);
    expect(state.cards[bearId].tempPowerMod).toBe(0);
    expect(state.cards[bearId].tempToughnessMod).toBe(0);
    expect(getEffectivePowerToughness(state, bearId)?.power).toBe(2);
    expect(getEffectiveKeywords(state, bearId)).not.toContain('Trample');
  });

  it('respects Reliquary Tower unlimited hand size during cleanup and eliminates player on deck-out draw', () => {
    const deck = makeSimpleDeck('DeckOut', CARDS.aurelia, [
      { card: CARDS.reliquaryTower, quantity: 3 },
      { card: CARDS.plains, quantity: 7 },
    ]);
    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 12,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // Put Reliquary Tower onto battlefield & draw remaining 3 library cards (hand = 9 or 10)
    const towerId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Reliquary Tower'
    )!;
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: towerId,
      toZone: 'battlefield',
    });
    state = mustApply(state, {
      type: 'MANUAL_DRAW',
      playerId: 'p1',
      count: state.zones.libraries.p1.length,
    });
    expect(state.zones.libraries.p1.length).toBe(0);
    expect(state.zones.hands.p1.length).toBeGreaterThan(7);

    // Passing end_step skips discard because of Reliquary Tower!
    state = advanceToStep(state, 'end_step', 1);
    state = passAllPriority(state);
    expect(state.turnNumber).toBe(2);
    expect(state.pendingChoice).toBeNull();

    // Advance to Turn 3 (p1's draw step with 0 cards in library -> deck_out elimination -> p2 wins!)
    state = advanceToStep(state, 'upkeep', 3);
    state = passAllPriority(state);
    expect(state.players[0].eliminated).toBe(true);
    expect(state.players[0].eliminatedReason).toBe('deck_out');
    expect(state.status).toBe('finished');
    expect(state.winnerId).toBe('p2');
  });
});
