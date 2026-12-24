import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  getLegalActions,
  setMonarch,
  shouldAutoPassPriority,
  shouldAutoSkipEmptyBeginningStep,
} from '../index';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
} from './testHelpers';

const CYCLING_CARD = makeCard({
  name: 'Shark Typhoon Test',
  manaCost: '{5}{U}',
  cmc: 6,
  typeLine: 'Enchantment',
  oracleText: 'Cycling {1}{U}',
  colors: ['U'],
  colorIdentity: ['U'],
});

const UPKEEP_TRIGGER_CARD = makeCard({
  name: 'Manual Upkeep Relic',
  manaCost: '{2}',
  cmc: 2,
  typeLine: 'Artifact',
  oracleText: 'At the beginning of your upkeep, look at the top card of your library.',
});

const COMBAT_TRIGGER_CARD = makeCard({
  name: 'Combat Commander',
  manaCost: '{2}{R}',
  cmc: 3,
  typeLine: 'Enchantment',
  oracleText: 'At the beginning of combat on your turn, target creature gets +1/+0 until end of turn.',
  colors: ['R'],
  colorIdentity: ['R'],
});

const END_STEP_TRIGGER_CARD = makeCard({
  name: 'End Step Shrine',
  manaCost: '{2}{W}',
  cmc: 3,
  typeLine: 'Enchantment',
  oracleText: 'At the beginning of your end step, you gain 1 life.',
  colors: ['W'],
  colorIdentity: ['W'],
});

const EACH_END_STEP_CARD = makeCard({
  name: 'Global End Step Lantern',
  manaCost: '{3}',
  cmc: 3,
  typeLine: 'Artifact',
  oracleText: 'At the beginning of each end step, scry 1.',
});

const MANUAL_SPELL = makeCard({
  name: 'Warp World',
  manaCost: '{5}{R}{R}{R}',
  cmc: 8,
  typeLine: 'Sorcery',
  oracleText: 'Each player shuffles all permanents they own into their library.',
  colors: ['R'],
  colorIdentity: ['R'],
});

function buildDeck(name: string) {
  return makeSimpleDeck(name, CARDS.aurelia, [
    { card: CARDS.plains, quantity: 25 },
    { card: CARDS.island, quantity: 15 },
    { card: CARDS.grizzlyBears, quantity: 15 },
    { card: CARDS.swordsToPlowshares, quantity: 8 },
    { card: CYCLING_CARD, quantity: 4 },
  ]);
}

function makePlaying2P(seed = 42) {
  const deck = buildDeck('PhaseFlowDeck');
  let state = createGame({
    gameId: 'g-phase-flow',
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck },
    ],
    rngSeed: seed,
  });
  state = keepAllHands(state);
  return state;
}

describe('Auto Mode Phase Flow & Smart Stopping Rules', () => {
  it('never auto-passes active player on Main 1 or Main 2 even with autoPass enabled and zero legal plays', () => {
    let state = makePlaying2P(11);
    state = advanceToStep(state, 'precombat_main', 1);
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p1', enabled: true });

    // Even if p1 has no lands/spells left in hand, Auto MUST stop on Main 1
    state.zones.hands.p1 = [];
    expect(shouldAutoPassPriority(state, 'p1')).toBe(false);
    expect(shouldAutoSkipEmptyBeginningStep(state, 'p1')).toBe(false);

    // Advance to Main 2 -> Auto MUST ALSO stop on Main 2
    state = advanceToStep(state, 'postcombat_main', 1);
    expect(state.step).toBe('postcombat_main');
    expect(shouldAutoPassPriority(state, 'p1')).toBe(false);
    expect(shouldAutoSkipEmptyBeginningStep(state, 'p1')).toBe(false);
  });

  it('stops on Combat (Declare Attackers) when active player controls creatures or has instants, and skips only when board and responses are completely empty', () => {
    let state = makePlaying2P(22);
    state = advanceToStep(state, 'declare_attackers', 1);
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p1', enabled: true });

    // Empty battlefield + no instants -> Auto may skip empty declare_attackers
    expect(shouldAutoPassPriority(state, 'p1')).toBe(true);

    // Put a creature under p1's control (even summoning sick!) -> Auto MUST STOP on declare_attackers
    const bearId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Grizzly Bears'
    )!;
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bearId,
      toZone: 'battlefield',
    });
    expect(shouldAutoPassPriority(state, 'p1')).toBe(false);

    // Remove p1's creature, give opponent a creature and p1 an untapped Plains + Swords in hand -> Auto MUST STOP because of playable instant
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bearId,
      toZone: 'graveyard',
    });
    const oppBearId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Grizzly Bears'
    )!;
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: oppBearId,
      toZone: 'battlefield',
    });
    const plainsId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Plains'
    )!;
    const swordsId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Swords to Plowshares'
    )!;
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: plainsId,
      toZone: 'battlefield',
    });
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: swordsId,
      toZone: 'hand',
    });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(swordsId);
    expect(shouldAutoPassPriority(state, 'p1')).toBe(false);
  });

  it('stops on Beginning of Combat when active player controls a beginning-of-combat trigger', () => {
    let state = makePlaying2P(33);
    state = advanceToStep(state, 'beginning_of_combat', 1);
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p1', enabled: true });

    // Empty board -> advances smoothly into declare_attackers
    expect(shouldAutoPassPriority(state, 'p1')).toBe(true);

    // Spawn a beginning-of-combat trigger permanent -> MUST STOP!
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: COMBAT_TRIGGER_CARD,
      zone: 'battlefield',
    });
    expect(shouldAutoPassPriority(state, 'p1')).toBe(false);
  });

  it('stops on End Step when active player has playable instants, cycling, floating mana, Monarch, or end-step triggers', () => {
    let state = makePlaying2P(44);
    state = advanceToStep(state, 'end_step', 1);
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p1', enabled: true });

    // Completely empty End Step -> Auto can end turn cleanly
    expect(shouldAutoPassPriority(state, 'p1')).toBe(true);

    // 1. Floating mana in pool -> MUST STOP
    const withMana = mustApply(state, {
      type: 'SANDBOX_ADD_MANA',
      playerId: 'p1',
      targetPlayerId: 'p1',
      mana: { U: 1 },
    });
    expect(shouldAutoPassPriority(withMana, 'p1')).toBe(false);

    // 2. Cyclable card in hand with mana available -> MUST STOP
    let withCycling = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.island,
      zone: 'battlefield',
      count: 2,
    });
    withCycling = mustApply(withCycling, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CYCLING_CARD,
      zone: 'hand',
    });
    expect(shouldAutoPassPriority(withCycling, 'p1')).toBe(false);

    // 3. End-step trigger permanent on board -> MUST STOP
    const withEndTrigger = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: END_STEP_TRIGGER_CARD,
      zone: 'battlefield',
    });
    expect(shouldAutoPassPriority(withEndTrigger, 'p1')).toBe(false);

    // 4. Monarch on active player -> MUST STOP
    const withMonarch = structuredClone(state);
    setMonarch(withMonarch, 'p1');
    expect(shouldAutoPassPriority(withMonarch, 'p1')).toBe(false);
  });

  it('respects skipEmptyUpkeepDraw=false and never skips Upkeep/Draw when triggers, stack, floating mana, or Full Control are active', () => {
    let state = makePlaying2P(55);
    expect(state.step).toBe('upkeep');

    // Empty upkeep with default settings -> eligible for empty beginning-step skip
    expect(shouldAutoSkipEmptyBeginningStep(state, 'p1')).toBe(true);

    // With autoPass ON and skipEmptyUpkeepDraw=false -> MUST STOP on upkeep
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p1', enabled: true });
    expect(shouldAutoPassPriority(state, 'p1', { skipEmptyUpkeepDraw: false })).toBe(false);
    expect(shouldAutoPassPriority(state, 'p1', { skipEmptyUpkeepDraw: true })).toBe(true);

    // Full Control ON -> NEVER auto-skip
    const fullCtrl = mustApply(state, { type: 'TOGGLE_FULL_CONTROL', playerId: 'p1', enabled: true });
    expect(shouldAutoSkipEmptyBeginningStep(fullCtrl, 'p1')).toBe(false);
    expect(shouldAutoPassPriority(fullCtrl, 'p1')).toBe(false);

    // Upkeep trigger permanent on battlefield -> NEVER auto-skip
    const withUpkeepTrig = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: UPKEEP_TRIGGER_CARD,
      zone: 'battlefield',
    });
    expect(shouldAutoSkipEmptyBeginningStep(withUpkeepTrig, 'p1')).toBe(false);
    expect(shouldAutoPassPriority(withUpkeepTrig, 'p1')).toBe(false);

    // Floating mana -> NEVER auto-skip
    const withMana = mustApply(state, {
      type: 'SANDBOX_ADD_MANA',
      playerId: 'p1',
      targetPlayerId: 'p1',
      mana: { W: 1 },
    });
    expect(shouldAutoSkipEmptyBeginningStep(withMana, 'p1')).toBe(false);

    // Face-down permanent (CR 708.2a: no abilities) with underlying upkeep trigger -> does NOT block auto-skip
    const withFaceDown = structuredClone(withUpkeepTrig);
    const trigId = withFaceDown.zones.battlefield.find(
      (id) => withFaceDown.cards[id].card.name === UPKEEP_TRIGGER_CARD.name
    )!;
    withFaceDown.cards[trigId].faceDown = true;
    expect(shouldAutoSkipEmptyBeginningStep(withFaceDown, 'p1')).toBe(true);
    expect(shouldAutoPassPriority(withFaceDown, 'p1')).toBe(true);
  });

  it('stops non-active player with autoPass for manual stack items, each-end-step triggers, and blocking windows', () => {
    let state = makePlaying2P(66);
    state = advanceToStep(state, 'end_step', 1);
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p2', enabled: true });

    // Give p2 a global "At the beginning of each end step" artifact -> p1 passes, p2 MUST STOP!
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p2',
      card: EACH_END_STEP_CARD,
      zone: 'battlefield',
    });
    const afterP1Pass = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(afterP1Pass.step).toBe('end_step');
    expect(afterP1Pass.players[afterP1Pass.priorityPlayerIndex].id).toBe('p2');

    // Manual stack item -> non-active player with autoPass MUST STOP so table sees manual assist item
    let mainState = makePlaying2P(67);
    mainState = advanceToStep(mainState, 'precombat_main', 1);
    mainState = mustApply(mainState, { type: 'TOGGLE_AUTO_PASS', playerId: 'p2', enabled: true });
    mainState = mustApply(mainState, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: MANUAL_SPELL,
      zone: 'hand',
    });
    mainState = mustApply(mainState, {
      type: 'SANDBOX_ADD_MANA',
      playerId: 'p1',
      targetPlayerId: 'p1',
      mana: { R: 8 },
    });
    const warpId = mainState.zones.hands.p1.find(
      (id) => mainState.cards[id].card.name === 'Warp World'
    )!;
    mainState = mustApply(mainState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: warpId });
    mainState = mustApply(mainState, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(mainState.stack.length).toBe(1);
    expect(mainState.players[mainState.priorityPlayerIndex].id).toBe('p2');
  });

  it('never lets processPassPriority auto-skip active player on Main 1 after an opponent passes', () => {
    let state = makePlaying2P(77);
    state = advanceToStep(state, 'precombat_main', 1);
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p1', enabled: true });

    // Suppose p2 holds priority in p1's precombat_main and passes back toward p1
    state = mustApply(state, {
      type: 'SANDBOX_SET_PHASE',
      playerId: 'p1',
      step: 'precombat_main',
      activePlayerId: 'p1',
      priorityPlayerId: 'p2',
    });
    const next = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(next.step).toBe('precombat_main');
    expect(next.players[next.priorityPlayerIndex].id).toBe('p1');
  });

  it('SYSTEM_PLAYER_PRESENCE logs left/rejoined system entries purely without mutating input state or polluting undo snapshots', () => {
    const state = makePlaying2P(88);
    const beforeJson = JSON.stringify(state);
    const beforeUndoLen = state.undoHistory?.length ?? 0;

    const leftRes = applyAction(state, {
      type: 'SYSTEM_PLAYER_PRESENCE',
      playerId: 'p1',
      targetPlayerId: 'p2',
      playerName: 'Bob',
      status: 'left',
    });
    expect(leftRes.ok).toBe(true);
    expect(JSON.stringify(state)).toBe(beforeJson);
    expect(leftRes.state.undoHistory?.length ?? 0).toBe(beforeUndoLen);
    expect(leftRes.state.log[leftRes.state.log.length - 1]).toMatchObject({
      category: 'system',
      actorPlayerId: 'p2',
      message: 'Bob left the game.',
    });

    const rejoinRes = applyAction(leftRes.state, {
      type: 'SYSTEM_PLAYER_PRESENCE',
      playerId: 'p1',
      targetPlayerId: 'p2',
      playerName: 'Bob',
      status: 'rejoined',
    });
    expect(rejoinRes.ok).toBe(true);
    expect(rejoinRes.state.log[rejoinRes.state.log.length - 1]).toMatchObject({
      category: 'system',
      actorPlayerId: 'p2',
      message: 'Bob rejoined the game.',
    });
  });

  it('never auto-passes or auto-skips empty steps in full_manual rulesMode while still allowing SYSTEM_PLAYER_PRESENCE', () => {
    const deck = buildDeck('ManualFlowDeck');
    const manualGame = keepAllHands(
      createGame({
        gameId: 'g-manual-flow',
        roomId: 'room-manual-flow',
        rngSeed: 99,
        settings: { rulesMode: 'full_manual' },
        players: [
          { id: 'p1', uid: 'u1', name: 'Alice', isBot: false, deck },
          { id: 'p2', uid: 'u2', name: 'Bob', isBot: false, deck },
        ],
      })
    );
    const withAuto = mustApply(manualGame, { type: 'TOGGLE_AUTO_PASS', playerId: 'p1', enabled: true });
    expect(withAuto.step).toBe('upkeep');
    expect(shouldAutoSkipEmptyBeginningStep(withAuto, 'p1')).toBe(false);
    expect(shouldAutoPassPriority(withAuto, 'p1', { skipEmptyUpkeepDraw: true })).toBe(false);

    const presence = applyAction(withAuto, {
      type: 'SYSTEM_PLAYER_PRESENCE',
      playerId: 'p1',
      targetPlayerId: 'p2',
      playerName: 'Bob',
      status: 'left',
    });
    expect(presence.ok).toBe(true);
    expect(presence.state.log[presence.state.log.length - 1]?.message).toBe('Bob left the game.');
  });
});
