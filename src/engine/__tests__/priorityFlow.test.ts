import { describe, expect, it } from 'vitest';
import type { StackItem, Step } from '@/types';
import {
  ALL_STEPS_ORDER,
  addYieldedTriggerName,
  applyAction,
  cancelYieldMode,
  createDefaultPriorityFlowState,
  createGame,
  evaluatePriorityAutoYield,
  getAutoTapPreviewForCard,
  getPhaseStopKeyForState,
  goadCreature,
  hasActivePhaseStop,
  isFutureStepInCurrentTurn,
  redactGameStateForPublic,
  removeYieldedTriggerName,
  startYieldMode,
  togglePhaseStop,
  type PriorityFlowState,
} from '../index';
import { computeAutoTapPlan } from '../mana';
import { computeEffectiveSpellCost } from '../reducer';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
} from './testHelpers';

function buildTestDeck(name: string) {
  return makeSimpleDeck(name, CARDS.aurelia, [
    { card: CARDS.plains, quantity: 20 },
    { card: CARDS.island, quantity: 10 },
    { card: CARDS.forest, quantity: 10 },
    { card: CARDS.grizzlyBears, quantity: 12 },
    { card: CARDS.swordsToPlowshares, quantity: 8 },
  ]);
}

function makePlaying2P(seed = 101) {
  const deck = buildTestDeck('PrioFlow2P');
  let state = createGame({
    gameId: 'g-prio-2p',
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck },
    ],
    rngSeed: seed,
  });
  state = keepAllHands(state);
  return state;
}

function makePlaying4P(seed = 202) {
  const deck = buildTestDeck('PrioFlow4P');
  let state = createGame({
    gameId: 'g-prio-4p',
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck },
      { id: 'p3', uid: 'u3', name: 'Carol', deck },
      { id: 'p4', uid: 'u4', name: 'Dave', deck },
    ],
    rngSeed: seed,
  });
  state = keepAllHands(state);
  return state;
}

function makeTriggerStackItem(
  id: string,
  controllerId: string,
  cardName: string,
  overrides?: Partial<StackItem>,
): StackItem {
  return {
    id,
    kind: 'triggered_ability',
    sourceInstanceId: `src-${id}`,
    controllerId,
    cardName,
    abilityText: `Whenever a creature enters, ${cardName} triggers.`,
    targets: [],
    automationTier: 'compiled',
    createdAtTurn: 1,
    ...overrides,
  };
}

describe('Priority & Phase-Flow Pure Engine (priorityFlow.ts)', () => {
  it('enforces strict step ordering across all 13 MTG steps via isFutureStepInCurrentTurn', () => {
    expect(ALL_STEPS_ORDER).toHaveLength(13);
    for (let i = 0; i < ALL_STEPS_ORDER.length; i++) {
      for (let j = 0; j < ALL_STEPS_ORDER.length; j++) {
        expect(isFutureStepInCurrentTurn(ALL_STEPS_ORDER[i], ALL_STEPS_ORDER[j])).toBe(j > i);
      }
    }
    expect(isFutureStepInCurrentTurn('precombat_main', 'beginning_of_combat')).toBe(true);
    expect(isFutureStepInCurrentTurn('precombat_main', 'postcombat_main')).toBe(true);
    expect(isFutureStepInCurrentTurn('precombat_main', 'precombat_main')).toBe(false);
    expect(isFutureStepInCurrentTurn('postcombat_main', 'precombat_main')).toBe(false);
  });

  it('maps turn owner and step to exact PhaseStopKey and checks hasActivePhaseStop', () => {
    let state = makePlaying2P(11);
    state = advanceToStep(state, 'precombat_main', 1);

    expect(getPhaseStopKeyForState(state, 'p1')).toBe('my:precombat_main');
    expect(getPhaseStopKeyForState(state, 'p2')).toBe('opp:precombat_main');

    const stops = togglePhaseStop({}, 'opp:end_step');
    expect(hasActivePhaseStop(state, 'p2', stops)).toBe(false);

    state = advanceToStep(state, 'end_step', 1);
    expect(getPhaseStopKeyForState(state, 'p2')).toBe('opp:end_step');
    expect(hasActivePhaseStop(state, 'p2', stops)).toBe(true);
    expect(hasActivePhaseStop(state, 'p1', stops)).toBe(false);

    // Non-stoppable steps return null
    const cleanupState = { ...state, step: 'cleanup' as Step };
    expect(getPhaseStopKeyForState(cleanupState, 'p1')).toBeNull();
    expect(hasActivePhaseStop(cleanupState, 'p1', stops)).toBe(false);
  });

  it('until_phase: skips forward to target step, cancels on arrival, turn change, or opponent/new stack item', () => {
    let state = makePlaying2P(12);
    state = advanceToStep(state, 'precombat_main', 1);

    let flow = startYieldMode(state, 'p1', createDefaultPriorityFlowState(), 'until_phase', 'postcombat_main');
    expect(flow.yieldMode).toBe('until_phase');
    expect(flow.targetStep).toBe('postcombat_main');
    expect(flow.targetTurnNumber).toBe(1);

    // In Main 1 -> should pass
    let evalRes = evaluatePriorityAutoYield(state, 'p1', flow);
    expect(evalRes.shouldPass).toBe(true);

    // Opponent puts a spell on the stack -> cancels immediately!
    const withOppStack = {
      ...state,
      stack: [
        {
          id: 'stk-opp',
          kind: 'spell' as const,
          sourceInstanceId: 'src-opp',
          controllerId: 'p2',
          cardName: 'Counterspell',
          targets: [],
          automationTier: 'scripted' as const,
          createdAtTurn: 1,
        },
      ],
    };
    const oppRes = evaluatePriorityAutoYield(withOppStack, 'p1', flow);
    expect(oppRes.shouldPass).toBe(false);
    expect(oppRes.nextFlow.yieldMode).toBe('none');

    // Without interruption, advance to postcombat_main -> cancels cleanly upon arrival
    const main2 = advanceToStep(state, 'postcombat_main', 1);
    evalRes = evaluatePriorityAutoYield(main2, 'p1', flow);
    expect(evalRes.shouldPass).toBe(false);
    expect(evalRes.nextFlow.yieldMode).toBe('none');

    // Past target step (end_step) or next turn -> cancels cleanly
    const endStep = advanceToStep(main2, 'end_step', 1);
    expect(evaluatePriorityAutoYield(endStep, 'p1', flow).shouldPass).toBe(false);
    expect(evaluatePriorityAutoYield(endStep, 'p1', flow).nextFlow.yieldMode).toBe('none');

    const turn2 = advanceToStep(endStep, 'precombat_main', 2);
    const turn2P1 = { ...turn2, priorityPlayerIndex: 0 };
    expect(evaluatePriorityAutoYield(turn2P1, 'p1', flow).shouldPass).toBe(false);
    expect(evaluatePriorityAutoYield(turn2P1, 'p1', flow).nextFlow.yieldMode).toBe('none');
  });

  it('until_response (F4): yields until stack grows, opponent acts, incoming attack, Phase Stop, or next own Main 1', () => {
    let state = makePlaying2P(13);
    state = advanceToStep(state, 'precombat_main', 1);

    const flow = startYieldMode(
      state,
      'p1',
      createDefaultPriorityFlowState({ phaseStops: { 'opp:end_step': true } }),
      'until_response',
    );
    expect(flow.yieldMode).toBe('until_response');

    // Turn 1 Main 1 (origin turn) -> yields cleanly
    expect(evaluatePriorityAutoYield(state, 'p1', flow).shouldPass).toBe(true);

    // 1. Stack grows above baseline -> cancels
    const stackGrew = {
      ...state,
      stack: [makeTriggerStackItem('t1', 'p1', 'Soul Warden')],
    };
    const resStack = evaluatePriorityAutoYield(stackGrew, 'p1', flow);
    expect(resStack.shouldPass).toBe(false);
    expect(resStack.nextFlow.yieldMode).toBe('none');

    // 2. Opponent attacks p1 in declare_attackers -> cancels
    const attackedState = {
      ...state,
      activePlayerIndex: 1,
      priorityPlayerIndex: 0,
      step: 'declare_attackers' as Step,
      phase: 'combat' as const,
      combat: {
        active: true,
        attackers: [{ attackerId: 'atk-1', defendingPlayerId: 'p1', blockerIds: [], blocked: false }],
        blockers: [],
        damageAssigned: false,
      },
    };
    const resAtk = evaluatePriorityAutoYield(attackedState, 'p1', flow);
    expect(resAtk.shouldPass).toBe(false);
    expect(resAtk.nextFlow.yieldMode).toBe('none');

    // 3. Active Phase Stop (opp:end_step) -> cancels
    const oppEndStep = {
      ...state,
      turnNumber: 2,
      activePlayerIndex: 1,
      priorityPlayerIndex: 0,
      phase: 'ending' as const,
      step: 'end_step' as Step,
    };
    const resStop = evaluatePriorityAutoYield(oppEndStep, 'p1', flow);
    expect(resStop.shouldPass).toBe(false);
    expect(resStop.nextFlow.yieldMode).toBe('none');

    // 4. New turn reaches p1's Main 1 -> cancels
    const nextOwnMain1 = {
      ...state,
      turnNumber: 3,
      activePlayerIndex: 0,
      priorityPlayerIndex: 0,
      phase: 'precombat_main' as const,
      step: 'precombat_main' as Step,
    };
    const resNewTurn = evaluatePriorityAutoYield(nextOwnMain1, 'p1', flow);
    expect(resNewTurn.shouldPass).toBe(false);
    expect(resNewTurn.nextFlow.yieldMode).toBe('none');
  });

  it('end_of_turn (Shift+Enter): passes rest of current turn and cancels cleanly on next turn', () => {
    let state = makePlaying2P(14);
    state = advanceToStep(state, 'precombat_main', 1);

    const flow = startYieldMode(state, 'p1', createDefaultPriorityFlowState(), 'end_of_turn');
    expect(flow.targetTurnNumber).toBe(1);

    // Passes on Turn 1 Main 1 and End Step
    expect(evaluatePriorityAutoYield(state, 'p1', flow).shouldPass).toBe(true);
    const t1End = advanceToStep(state, 'end_step', 1);
    expect(evaluatePriorityAutoYield(t1End, 'p1', flow).shouldPass).toBe(true);

    // Turn 2 arrives -> cancels cleanly
    const t2 = {
      ...advanceToStep(t1End, 'upkeep', 2),
      priorityPlayerIndex: 0,
    };
    const t2Res = evaluatePriorityAutoYield(t2, 'p1', flow);
    expect(t2Res.shouldPass).toBe(false);
    expect(t2Res.nextFlow.yieldMode).toBe('none');
  });

  it('until_my_turn (F6): yields across a full 4-player Commander rotation, breaks on incoming attackers in declare_blockers, and stops when your next turn arrives', () => {
    let state = makePlaying4P(15);
    state = advanceToStep(state, 'precombat_main', 1);

    // Give p2 a creature (non-summoning-sick) ready to attack p1 on Turn 2
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p2',
      targetPlayerId: 'p2',
      card: CARDS.grizzlyBears,
      zone: 'battlefield',
    });
    const p2BearId = state.zones.battlefield.find(
      (id) => state.cards[id].controllerId === 'p2' && state.cards[id].card.name === 'Grizzly Bears',
    )!;
    state.cards[p2BearId].summoningSick = false;

    // p1 activates F6 (until_my_turn) on Turn 1 Main 1
    let flow: PriorityFlowState = startYieldMode(
      state,
      'p1',
      createDefaultPriorityFlowState(),
      'until_my_turn',
    );
    expect(flow.yieldMode).toBe('until_my_turn');
    expect(flow.leftOriginTurn).toBe(false);

    let brokeForBlockers = false;
    let p2Attacked = false;
    let sawOpponentsTurns = new Set<string>();

    for (let guard = 0; guard < 350; guard++) {
      const active = state.players[state.activePlayerIndex];
      if (active.id !== 'p1') {
        sawOpponentsTurns.add(active.id);
      }

      // Check p1's auto-yield evaluation whenever state updates
      const evalRes = evaluatePriorityAutoYield(state, 'p1', flow);
      flow = evalRes.nextFlow;

      // Stop once we've cycled all 3 opponents and arrived back on p1's Turn 5!
      if (state.turnNumber === 5 && active.id === 'p1') {
        expect(evalRes.shouldPass).toBe(false);
        expect(flow.yieldMode).toBe('none');
        break;
      }

      // Handle cleanup discard if any player has >7 cards
      if (state.pendingChoice && state.pendingChoice.kind === 'discard') {
        const pid = state.pendingChoice.playerId;
        const toDiscard = (state.zones.hands[pid] ?? []).slice(0, state.pendingChoice.minSelections);
        state = mustApply(state, {
          type: 'RESOLVE_CHOICE',
          playerId: pid,
          choiceId: state.pendingChoice.id,
          selectedIds: toDiscard,
        });
        continue;
      }

      const prio = state.players[state.priorityPlayerIndex];

      // On Turn 2 declare_attackers, have p2 attack p1!
      if (
        !p2Attacked &&
        state.turnNumber === 2 &&
        active.id === 'p2' &&
        prio.id === 'p2' &&
        state.step === 'declare_attackers' &&
        state.combat.attackers.length === 0
      ) {
        p2Attacked = true;
        state = mustApply(state, {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p2',
          attackers: [{ attackerId: p2BearId, defendingPlayerId: 'p1' }],
        });
        continue;
      }

      if (prio.id === 'p1') {
        if (!brokeForBlockers && state.step === 'declare_blockers' && state.turnNumber === 2) {
          // Mandatory safety breaker MUST pause F6 here so p1 can declare blockers!
          expect(evalRes.shouldPass).toBe(false);
          expect(evalRes.reason).toBe('declare_blockers');
          brokeForBlockers = true;
          state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p1', blockers: [] });
          continue;
        }
        expect(evalRes.shouldPass).toBe(true);
        state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
      } else {
        state = mustApply(state, { type: 'PASS_PRIORITY', playerId: prio.id });
      }
    }

    expect(p2Attacked).toBe(true);
    expect(brokeForBlockers).toBe(true);
    expect(Array.from(sawOpponentsTurns).sort()).toEqual(['p2', 'p3', 'p4']);
    expect(state.turnNumber).toBe(5);
    expect(state.players[state.activePlayerIndex].id).toBe('p1');
    expect(flow.yieldMode).toBe('none');
  });

  it('until_my_turn: starts with leftOriginTurn=true on opponent turn and never infinite-loops in 1-player Solo Goldfish', () => {
    const deck = buildTestDeck('SoloDeck');
    let solo = keepAllHands(
      createGame({
        gameId: 'g-solo',
        players: [{ id: 'p1', uid: 'u1', name: 'Solo', deck }],
        rngSeed: 16,
      }),
    );
    solo = advanceToStep(solo, 'precombat_main', 1);
    const soloFlow = startYieldMode(solo, 'p1', createDefaultPriorityFlowState(), 'until_my_turn');
    expect(evaluatePriorityAutoYield(solo, 'p1', soloFlow).shouldPass).toBe(true);

    const soloTurn2 = advanceToStep(solo, 'upkeep', 2);
    const soloT2Res = evaluatePriorityAutoYield(soloTurn2, 'p1', soloFlow);
    expect(soloT2Res.shouldPass).toBe(false);
    expect(soloT2Res.nextFlow.yieldMode).toBe('none');

    // Started on opponent's turn -> leftOriginTurn is immediately true
    const twoP = advanceToStep(makePlaying2P(17), 'precombat_main', 2);
    const oppTurnFlow = startYieldMode(twoP, 'p1', createDefaultPriorityFlowState(), 'until_my_turn');
    expect(oppTurnFlow.leftOriginTurn).toBe(true);
  });

  it('resolve_stack (Resolve All): drains stack down to empty, updates stackBaselineLength, and breaks if opponent responds', () => {
    let state = makePlaying2P(18);
    state = advanceToStep(state, 'precombat_main', 1);

    const item1 = makeTriggerStackItem('s1', 'p1', 'Soul Warden');
    const item2 = makeTriggerStackItem('s2', 'p1', 'Ajani Pridemate');
    const item3 = makeTriggerStackItem('s3', 'p2', 'Rhystic Study');

    const s3 = { ...state, stack: [item1, item2, item3] };
    let flow = startYieldMode(s3, 'p1', createDefaultPriorityFlowState(), 'resolve_stack');
    expect(flow.yieldMode).toBe('resolve_stack');
    expect(flow.stackBaselineLength).toBe(3);

    // Passes even though top item was already p2's when Resolve All started
    let res = evaluatePriorityAutoYield(s3, 'p1', flow);
    expect(res.shouldPass).toBe(true);
    flow = res.nextFlow;

    // Top item resolves -> stack drops to 2 -> stackBaselineLength shrinks to 2
    const s2 = { ...state, stack: [item1, item2] };
    res = evaluatePriorityAutoYield(s2, 'p1', flow);
    expect(res.shouldPass).toBe(true);
    expect(res.nextFlow.stackBaselineLength).toBe(2);
    flow = res.nextFlow;

    // Opponent responds with Counterspell (stack length 3 > baseline 2, controller p2) -> BREAKS!
    const oppResponded = {
      ...state,
      stack: [
        item1,
        item2,
        {
          id: 's4',
          kind: 'spell' as const,
          sourceInstanceId: 'src-cs',
          controllerId: 'p2',
          cardName: 'Counterspell',
          targets: [],
          automationTier: 'scripted' as const,
          createdAtTurn: 1,
        },
      ],
    };
    const respRes = evaluatePriorityAutoYield(oppResponded, 'p1', flow);
    expect(respRes.shouldPass).toBe(false);
    expect(respRes.nextFlow.yieldMode).toBe('none');

    // Empty stack -> cancels cleanly
    const s0 = { ...state, stack: [] };
    const emptyRes = evaluatePriorityAutoYield(s0, 'p1', flow);
    expect(emptyRes.shouldPass).toBe(false);
    expect(emptyRes.nextFlow.yieldMode).toBe('none');
  });

  it('yieldedTriggerNames: auto-passes matching triggered abilities (case-insensitive) without passing non-matching triggers or spells', () => {
    let state = makePlaying2P(19);
    state = advanceToStep(state, 'precombat_main', 1);

    let flow = addYieldedTriggerName(createDefaultPriorityFlowState(), 'Soul Warden');
    expect(flow.yieldedTriggerNames).toEqual(['soul warden']);

    const withMatchingTrigger = {
      ...state,
      stack: [makeTriggerStackItem('sw-1', 'p2', 'Soul Warden')],
    };
    expect(evaluatePriorityAutoYield(withMatchingTrigger, 'p1', flow).shouldPass).toBe(true);

    // Different trigger -> does NOT pass
    const withOtherTrigger = {
      ...state,
      stack: [makeTriggerStackItem('rs-1', 'p2', 'Rhystic Study')],
    };
    expect(evaluatePriorityAutoYield(withOtherTrigger, 'p1', flow).shouldPass).toBe(false);

    // Spell named Soul Warden (not triggered_ability) -> does NOT pass
    const withSpell = {
      ...state,
      stack: [
        {
          ...makeTriggerStackItem('sw-spell', 'p2', 'Soul Warden'),
          kind: 'spell' as const,
        },
      ],
    };
    expect(evaluatePriorityAutoYield(withSpell, 'p1', flow).shouldPass).toBe(false);

    // Removing the trigger name stops auto-yielding
    flow = removeYieldedTriggerName(flow, 'SOUL WARDEN');
    expect(flow.yieldedTriggerNames).toEqual([]);
    expect(evaluatePriorityAutoYield(withMatchingTrigger, 'p1', flow).shouldPass).toBe(false);
  });

  it('autoYieldWhenTappedOut (MTGO F8): yields on opponent turns only when tapped out with zero plays, floating mana, stops, or redacted hand', () => {
    let state = makePlaying2P(20);
    state = advanceToStep(state, 'precombat_main', 2); // p2's turn
    // Give priority to p1 on p2's turn
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p1');

    const f8Flow = createDefaultPriorityFlowState({ autoYieldWhenTappedOut: true });

    // Tapped out (no lands on board, no mana in pool) -> F8 passes!
    expect(evaluatePriorityAutoYield(state, 'p1', f8Flow).shouldPass).toBe(true);

    // Active Phase Stop on opp:precombat_main -> F8 STOPS!
    const withStop = createDefaultPriorityFlowState({
      autoYieldWhenTappedOut: true,
      phaseStops: { 'opp:precombat_main': true },
    });
    expect(evaluatePriorityAutoYield(state, 'p1', withStop).shouldPass).toBe(false);

    // Floating mana -> F8 STOPS!
    const withFloating = mustApply(state, {
      type: 'SANDBOX_ADD_MANA',
      playerId: 'p1',
      targetPlayerId: 'p1',
      mana: { W: 1 },
    });
    expect(evaluatePriorityAutoYield(withFloating, 'p1', f8Flow).shouldPass).toBe(false);

    // Castable instant (untapped Plains + Swords to Plowshares + creature on board) -> F8 STOPS!
    let withInstant = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.plains,
      zone: 'battlefield',
    });
    withInstant = mustApply(withInstant, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p2',
      targetPlayerId: 'p2',
      card: CARDS.grizzlyBears,
      zone: 'battlefield',
    });
    withInstant = mustApply(withInstant, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.swordsToPlowshares,
      zone: 'hand',
    });
    expect(evaluatePriorityAutoYield(withInstant, 'p1', f8Flow).shouldPass).toBe(false);

    // Manual-resolution stack item on top -> F8 STOPS!
    const withManualStack = {
      ...state,
      stack: [
        {
          id: 'stk-manual',
          kind: 'spell' as const,
          sourceInstanceId: 'src-m',
          controllerId: 'p2',
          cardName: 'Warp World',
          targets: [],
          automationTier: 'manual' as const,
          requiresManualResolution: true,
          createdAtTurn: 2,
        },
      ],
    };
    expect(evaluatePriorityAutoYield(withManualStack, 'p1', f8Flow).shouldPass).toBe(false);

    // Redacted own hand (unmerged non-host publicState) -> F8 STOPS!
    const { publicState } = redactGameStateForPublic(state);
    expect(evaluatePriorityAutoYield(publicState, 'p1', f8Flow).shouldPass).toBe(false);

    // On p1's OWN turn -> F8 NEVER auto-yields!
    const ownTurn = advanceToStep(makePlaying2P(21), 'precombat_main', 1);
    expect(evaluatePriorityAutoYield(ownTurn, 'p1', f8Flow).shouldPass).toBe(false);
  });

  it('enforces all mandatory safety breakers (holdFullControl, pendingChoice, Goad mustAttack, full_manual, non-playing, no priority)', () => {
    let state = makePlaying2P(22);
    state = advanceToStep(state, 'precombat_main', 1);

    const eotFlow = startYieldMode(state, 'p1', createDefaultPriorityFlowState(), 'end_of_turn');

    // 1. holdFullControl overrides even active end_of_turn yield
    const fullControl = mustApply(state, { type: 'TOGGLE_FULL_CONTROL', playerId: 'p1', enabled: true });
    expect(evaluatePriorityAutoYield(fullControl, 'p1', eotFlow).shouldPass).toBe(false);
    expect(evaluatePriorityAutoYield(fullControl, 'p1', eotFlow).reason).toBe('full_control');

    // 2. pendingChoice belonging to player overrides active yield
    const withChoice = {
      ...state,
      pendingChoice: {
        id: 'choice-1',
        kind: 'scry' as const,
        playerId: 'p1',
        prompt: 'Scry 1',
        minSelections: 0,
        maxSelections: 1,
        options: [],
      },
    };
    expect(evaluatePriorityAutoYield(withChoice, 'p1', eotFlow).shouldPass).toBe(false);
    expect(evaluatePriorityAutoYield(withChoice, 'p1', eotFlow).reason).toBe('pending_choice');

    // 3. Goaded creature that mustAttack in declare_attackers overrides active yield
    let goadState = advanceToStep(state, 'declare_attackers', 1);
    goadState = mustApply(goadState, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.grizzlyBears,
      zone: 'battlefield',
    });
    const bearId = goadState.zones.battlefield.find(
      (id) => goadState.cards[id].controllerId === 'p1' && goadState.cards[id].card.name === 'Grizzly Bears',
    )!;
    goadState.cards[bearId].summoningSick = false;
    goadCreature(goadState, bearId, 'p2');
    const goadRes = evaluatePriorityAutoYield(goadState, 'p1', eotFlow);
    expect(goadRes.shouldPass).toBe(false);
    expect(goadRes.reason).toBe('goad_must_attack');

    // 4. Full Manual mode always blocks auto-yield
    const manualState = {
      ...state,
      settings: { ...state.settings, rulesMode: 'full_manual' as const },
    };
    expect(evaluatePriorityAutoYield(manualState, 'p1', eotFlow).shouldPass).toBe(false);
    expect(evaluatePriorityAutoYield(manualState, 'p1', eotFlow).reason).toBe('full_manual');

    // 5. No priority -> returns shouldPass: false
    const p2Prio = { ...state, priorityPlayerIndex: 1 };
    expect(evaluatePriorityAutoYield(p2Prio, 'p1', eotFlow).shouldPass).toBe(false);

    // 6. Non-playing status (mulligan / finished) -> returns shouldPass: false & cancels yield
    const finished = { ...state, status: 'finished' as const };
    const finRes = evaluatePriorityAutoYield(finished, 'p1', eotFlow);
    expect(finRes.shouldPass).toBe(false);
    expect(finRes.nextFlow.yieldMode).toBe('none');

    expect(cancelYieldMode(eotFlow).yieldMode).toBe('none');
  });

  it('getAutoTapPreviewForCard matches real computeAutoTapPlan exactly (hand, command zone + tax, floating mana, unpayable, lands, full manual)', () => {
    let state = makePlaying2P(23);
    state = advanceToStep(state, 'precombat_main', 1);

    // Put 2 Forests, 1 Plains, 1 Sol Ring on p1's battlefield
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.forest,
      zone: 'battlefield',
      count: 2,
    });
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.plains,
      zone: 'battlefield',
    });
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.solRing,
      zone: 'battlefield',
    });

    // Spawn Grizzly Bears ({1}{G}) and Serra Angel ({3}{W}{W}) into p1's hand
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.grizzlyBears,
      zone: 'hand',
    });
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.serraAngel,
      zone: 'hand',
    });
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.forest,
      zone: 'hand',
    });

    const bearsId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Grizzly Bears')!;
    const angelId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Serra Angel')!;
    const handForestId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Forest')!;

    // 1. Matches computeAutoTapPlan exactly for Grizzly Bears
    const p1 = state.players[0];
    const { cost, additionalGeneric } = computeEffectiveSpellCost(state, p1, state.cards[bearsId]);
    const expectedPlan = computeAutoTapPlan(state, 'p1', cost, additionalGeneric, 0)!;
    expect(expectedPlan).not.toBeNull();
    expect(getAutoTapPreviewForCard(state, 'p1', bearsId)).toEqual(
      Array.from(new Set(expectedPlan.taps.map((t) => t.instanceId))),
    );
    expect(getAutoTapPreviewForCard(state, 'p1', bearsId)).toHaveLength(2);

    // 2. Unpayable spell (Serra Angel requires {W}{W}, only 1 Plains) -> []
    expect(getAutoTapPreviewForCard(state, 'p1', angelId)).toEqual([]);

    // 3. Land card in hand -> []
    expect(getAutoTapPreviewForCard(state, 'p1', handForestId)).toEqual([]);

    // 4. Floating mana already pays cost -> []
    const withFloating = mustApply(state, {
      type: 'SANDBOX_ADD_MANA',
      playerId: 'p1',
      targetPlayerId: 'p1',
      mana: { G: 2 },
    });
    expect(getAutoTapPreviewForCard(withFloating, 'p1', bearsId)).toEqual([]);

    // 5. Command zone commander with +2 commander tax respects effective cost!
    const cmdId = state.zones.command.p1[0];
    const extraLands = mustApply(
      mustApply(state, {
        type: 'SANDBOX_SPAWN_CARD',
        playerId: 'p1',
        targetPlayerId: 'p1',
        card: CARDS.mountain,
        zone: 'battlefield',
        count: 2,
      }),
      {
        type: 'SANDBOX_SPAWN_CARD',
        playerId: 'p1',
        targetPlayerId: 'p1',
        card: CARDS.plains,
        zone: 'battlefield',
        count: 2,
      },
    );
    const taxedState = structuredClone(extraLands);
    taxedState.players[0].commanderTax[cmdId] = 2;
    const cmdCost = computeEffectiveSpellCost(taxedState, taxedState.players[0], taxedState.cards[cmdId]);
    const cmdPlan = computeAutoTapPlan(taxedState, 'p1', cmdCost.cost, cmdCost.additionalGeneric, 0);
    expect(cmdPlan).not.toBeNull();
    expect(getAutoTapPreviewForCard(taxedState, 'p1', cmdId)).toEqual(
      Array.from(new Set(cmdPlan!.taps.map((t) => t.instanceId))),
    );

    // 6. Full Manual mode -> always []
    const manual = { ...state, settings: { ...state.settings, rulesMode: 'full_manual' as const } };
    expect(getAutoTapPreviewForCard(manual, 'p1', bearsId)).toEqual([]);

    // 7. Missing card or opponent's card -> []
    expect(getAutoTapPreviewForCard(state, 'p1', 'nonexistent')).toEqual([]);
    const oppHandCard = state.zones.hands.p2[0];
    if (oppHandCard) {
      expect(getAutoTapPreviewForCard(state, 'p1', oppHandCard)).toEqual([]);
    }
  });
});
