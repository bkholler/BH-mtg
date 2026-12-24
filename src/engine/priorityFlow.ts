import type { GameState, Step } from '@/types';
import { isLand } from './cardUtils';
import { hasDefenderDeclaredBlockers } from './combat';
import { computeAutoTapPlan, getTotalMana } from './mana';
import { isFullManualMode } from './manualActions';
import { canActivateCycling, getGoadConstraints } from './mechanics';
import { computeEffectiveSpellCost, getLegalActions } from './reducer';

export type PhaseStopScope = 'my' | 'opp';

export type PhaseStopStep =
  | 'upkeep'
  | 'draw'
  | 'precombat_main'
  | 'beginning_of_combat'
  | 'declare_attackers'
  | 'declare_blockers'
  | 'combat_damage'
  | 'postcombat_main'
  | 'end_step';

export type PhaseStopKey = `${PhaseStopScope}:${PhaseStopStep}`;

export type YieldMode =
  | 'none'
  | 'until_phase'
  | 'until_response'
  | 'end_of_turn'
  | 'until_my_turn'
  | 'resolve_stack';

export interface PriorityFlowState {
  yieldMode: YieldMode;
  targetStep?: Step;
  targetTurnNumber?: number;
  /** For 'until_my_turn': true once we've left the turn on which yield was activated (or started on an opponent's turn). */
  leftOriginTurn?: boolean;
  /** Stack length when 'until_response' / 'until_phase' / 'resolve_stack' started so any new spell/ability breaks yield. */
  stackBaselineLength?: number;
  /** Active phase stops (e.g., { 'opp:end_step': true, 'my:upkeep': true }). */
  phaseStops: Partial<Record<PhaseStopKey, boolean>>;
  /** Optional MTGO F8: auto-yield on opponents' turns when tapped out with zero legal casts/activations/floating mana. */
  autoYieldWhenTappedOut: boolean;
  /** Lowercased card names of triggered abilities the player chose "Always Yield" for this match. */
  yieldedTriggerNames: string[];
}

export interface PriorityAutoYieldResult {
  shouldPass: boolean;
  nextFlow: PriorityFlowState;
  reason?: string;
}

/** Strict CR 500 ordering of all 13 MTG turn steps. */
export const ALL_STEPS_ORDER: readonly Step[] = [
  'untap',
  'upkeep',
  'draw',
  'precombat_main',
  'beginning_of_combat',
  'declare_attackers',
  'declare_blockers',
  'first_strike_damage',
  'combat_damage',
  'end_of_combat',
  'postcombat_main',
  'end_step',
  'cleanup',
] as const;

export const PHASE_STOP_STEPS: readonly PhaseStopStep[] = [
  'upkeep',
  'draw',
  'precombat_main',
  'beginning_of_combat',
  'declare_attackers',
  'declare_blockers',
  'combat_damage',
  'postcombat_main',
  'end_step',
] as const;

const PHASE_STOP_STEP_SET: ReadonlySet<string> = new Set<string>(PHASE_STOP_STEPS);

export const VALID_PHASE_STOP_KEYS: ReadonlySet<PhaseStopKey> = new Set<PhaseStopKey>(
  (['my', 'opp'] as const).flatMap((scope) =>
    PHASE_STOP_STEPS.map((step) => `${scope}:${step}` as PhaseStopKey),
  ),
);

function normalizeTriggerNames(names: readonly string[] | undefined): string[] {
  if (!names || names.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function sanitizePhaseStops(
  stops: Partial<Record<PhaseStopKey, boolean>> | undefined,
): Partial<Record<PhaseStopKey, boolean>> {
  const clean: Partial<Record<PhaseStopKey, boolean>> = {};
  if (!stops) return clean;
  for (const [key, value] of Object.entries(stops)) {
    if (value === true && VALID_PHASE_STOP_KEYS.has(key as PhaseStopKey)) {
      clean[key as PhaseStopKey] = true;
    }
  }
  return clean;
}

export function createDefaultPriorityFlowState(
  overrides?: Partial<PriorityFlowState>,
): PriorityFlowState {
  return {
    yieldMode: overrides?.yieldMode ?? 'none',
    ...(overrides?.targetStep !== undefined ? { targetStep: overrides.targetStep } : {}),
    ...(overrides?.targetTurnNumber !== undefined
      ? { targetTurnNumber: overrides.targetTurnNumber }
      : {}),
    ...(overrides?.leftOriginTurn !== undefined
      ? { leftOriginTurn: overrides.leftOriginTurn }
      : {}),
    ...(overrides?.stackBaselineLength !== undefined
      ? { stackBaselineLength: overrides.stackBaselineLength }
      : {}),
    phaseStops: sanitizePhaseStops(overrides?.phaseStops),
    autoYieldWhenTappedOut: overrides?.autoYieldWhenTappedOut ?? false,
    yieldedTriggerNames: normalizeTriggerNames(overrides?.yieldedTriggerNames),
  };
}

/** Return a clean copy of `flow` with any active yield mode canceled back to `'none'`. */
export function cancelYieldMode(flow: PriorityFlowState): PriorityFlowState {
  if (
    flow.yieldMode === 'none' &&
    flow.targetStep === undefined &&
    flow.targetTurnNumber === undefined &&
    flow.leftOriginTurn === undefined &&
    flow.stackBaselineLength === undefined
  ) {
    return flow;
  }
  return {
    yieldMode: 'none',
    phaseStops: { ...flow.phaseStops },
    autoYieldWhenTappedOut: flow.autoYieldWhenTappedOut,
    yieldedTriggerNames: [...flow.yieldedTriggerNames],
  };
}

/** Purely construct the updated `PriorityFlowState` when starting a yield mode from the current game state. */
export function startYieldMode(
  state: GameState,
  playerId: string,
  flow: PriorityFlowState,
  mode: YieldMode,
  targetStep?: Step,
): PriorityFlowState {
  const base: PriorityFlowState = {
    yieldMode: 'none',
    phaseStops: { ...flow.phaseStops },
    autoYieldWhenTappedOut: flow.autoYieldWhenTappedOut,
    yieldedTriggerNames: [...flow.yieldedTriggerNames],
  };

  if (mode === 'none' || state.status !== 'playing' || isFullManualMode(state)) {
    return base;
  }

  switch (mode) {
    case 'until_phase': {
      if (!targetStep || !isFutureStepInCurrentTurn(state.step, targetStep)) {
        return base;
      }
      return {
        ...base,
        yieldMode: 'until_phase',
        targetStep,
        targetTurnNumber: state.turnNumber,
        stackBaselineLength: state.stack.length,
      };
    }
    case 'until_response':
      return {
        ...base,
        yieldMode: 'until_response',
        targetTurnNumber: state.turnNumber,
        stackBaselineLength: state.stack.length,
      };
    case 'end_of_turn':
      return {
        ...base,
        yieldMode: 'end_of_turn',
        targetTurnNumber: state.turnNumber,
      };
    case 'until_my_turn': {
      const activePlayer = state.players[state.activePlayerIndex];
      const leftOriginTurn = activePlayer ? activePlayer.id !== playerId : false;
      return {
        ...base,
        yieldMode: 'until_my_turn',
        targetTurnNumber: state.turnNumber,
        leftOriginTurn,
      };
    }
    case 'resolve_stack': {
      if (state.stack.length === 0) {
        return base;
      }
      return {
        ...base,
        yieldMode: 'resolve_stack',
        stackBaselineLength: state.stack.length,
      };
    }
  }
}

/** Purely toggle a Phase Stop key on/off inside a phase-stops map. */
export function togglePhaseStop(
  phaseStops: Partial<Record<PhaseStopKey, boolean>>,
  key: PhaseStopKey,
): Partial<Record<PhaseStopKey, boolean>> {
  const next = sanitizePhaseStops(phaseStops);
  if (!VALID_PHASE_STOP_KEYS.has(key)) return next;
  if (next[key]) {
    delete next[key];
  } else {
    next[key] = true;
  }
  return next;
}

/** Purely add a card name (normalized lowercase) to `yieldedTriggerNames`. */
export function addYieldedTriggerName(
  flow: PriorityFlowState,
  cardName: string,
): PriorityFlowState {
  const normalized = cardName.trim().toLowerCase();
  if (!normalized || flow.yieldedTriggerNames.includes(normalized)) {
    return flow;
  }
  return {
    ...flow,
    phaseStops: { ...flow.phaseStops },
    yieldedTriggerNames: [...flow.yieldedTriggerNames, normalized],
  };
}

/** Purely remove a card name (normalized lowercase) from `yieldedTriggerNames`. */
export function removeYieldedTriggerName(
  flow: PriorityFlowState,
  cardName: string,
): PriorityFlowState {
  const normalized = cardName.trim().toLowerCase();
  if (!normalized || !flow.yieldedTriggerNames.includes(normalized)) {
    return flow;
  }
  return {
    ...flow,
    phaseStops: { ...flow.phaseStops },
    yieldedTriggerNames: flow.yieldedTriggerNames.filter((n) => n !== normalized),
  };
}

/** Structural equality helper so UI effects only call setState when `nextFlow` actually changed. */
export function arePriorityFlowStatesEqual(
  a: PriorityFlowState,
  b: PriorityFlowState,
): boolean {
  if (
    a.yieldMode !== b.yieldMode ||
    a.targetStep !== b.targetStep ||
    a.targetTurnNumber !== b.targetTurnNumber ||
    a.leftOriginTurn !== b.leftOriginTurn ||
    a.stackBaselineLength !== b.stackBaselineLength ||
    a.autoYieldWhenTappedOut !== b.autoYieldWhenTappedOut ||
    a.yieldedTriggerNames.length !== b.yieldedTriggerNames.length
  ) {
    return false;
  }
  for (let i = 0; i < a.yieldedTriggerNames.length; i++) {
    if (a.yieldedTriggerNames[i] !== b.yieldedTriggerNames[i]) return false;
  }
  const aKeys = Object.keys(a.phaseStops).filter((k) => a.phaseStops[k as PhaseStopKey]);
  const bKeys = Object.keys(b.phaseStops).filter((k) => b.phaseStops[k as PhaseStopKey]);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!b.phaseStops[k as PhaseStopKey]) return false;
  }
  return true;
}

/** Map the current game turn owner + step to its corresponding `PhaseStopKey`, or `null` if non-stoppable. */
export function getPhaseStopKeyForState(
  state: GameState,
  playerId: string,
): PhaseStopKey | null {
  const activePlayer = state.players[state.activePlayerIndex];
  if (!activePlayer) return null;
  if (!PHASE_STOP_STEP_SET.has(state.step)) return null;
  const scope: PhaseStopScope = activePlayer.id === playerId ? 'my' : 'opp';
  return `${scope}:${state.step as PhaseStopStep}`;
}

/** Return true if the player has an active Phase Stop set for the current turn owner and step. */
export function hasActivePhaseStop(
  state: GameState,
  playerId: string,
  phaseStops: Partial<Record<PhaseStopKey, boolean>>,
): boolean {
  const key = getPhaseStopKeyForState(state, playerId);
  return key !== null && Boolean(phaseStops[key]);
}

/** Strict step ordering along the 13 MTG turn steps: true iff `targetStep` occurs strictly after `currentStep`. */
export function isFutureStepInCurrentTurn(currentStep: Step, targetStep: Step): boolean {
  const currentIdx = ALL_STEPS_ORDER.indexOf(currentStep);
  const targetIdx = ALL_STEPS_ORDER.indexOf(targetStep);
  return currentIdx !== -1 && targetIdx !== -1 && targetIdx > currentIdx;
}

function hasRedactedOwnHand(state: GameState, playerId: string): boolean {
  const handIds = state.zones.hands[playerId] ?? [];
  const prefix = `hidden_hand_${playerId}_`;
  for (const id of handIds) {
    if (id.startsWith(prefix)) return true;
    const inst = state.cards[id];
    if (inst && inst.card.name === 'Hidden Card') return true;
  }
  return false;
}

function hasPlayableCyclingInHand(state: GameState, playerId: string): boolean {
  const handIds = state.zones.hands[playerId] ?? [];
  for (const id of handIds) {
    if (canActivateCycling(state, playerId, id)) {
      return true;
    }
  }
  return false;
}

function hasGoadedCreatureMustAttack(state: GameState, playerId: string): boolean {
  const activePlayer = state.players[state.activePlayerIndex];
  if (
    activePlayer?.id !== playerId ||
    state.step !== 'declare_attackers' ||
    state.combat.attackers.length > 0
  ) {
    return false;
  }
  return state.zones.battlefield.some((id) => {
    const card = state.cards[id];
    return Boolean(card && card.controllerId === playerId && getGoadConstraints(state, id).mustAttack);
  });
}

function isUndeclaredDefenderWithAttackers(state: GameState, playerId: string): boolean {
  return (
    state.step === 'declare_blockers' &&
    state.combat.attackers.some((a) => a.defendingPlayerId === playerId) &&
    !hasDefenderDeclaredBlockers(state, playerId)
  );
}

/**
 * Advance passive lifecycle transitions (e.g. noticing we left our origin turn on `until_my_turn`,
 * or canceling expired turn/stack yields) without ever triggering a pass.
 */
function reconcilePassiveFlowLifecycle(
  state: GameState,
  playerId: string,
  flow: PriorityFlowState,
): { nextFlow: PriorityFlowState; canceledReason?: string } {
  const activePlayer = state.players[state.activePlayerIndex];

  if (flow.yieldMode === 'until_phase') {
    if (
      !flow.targetStep ||
      (flow.targetTurnNumber !== undefined && state.turnNumber !== flow.targetTurnNumber) ||
      state.step === flow.targetStep ||
      !isFutureStepInCurrentTurn(state.step, flow.targetStep) ||
      state.stack.length > (flow.stackBaselineLength ?? 0) ||
      state.stack.some((s) => s.controllerId !== playerId)
    ) {
      return { nextFlow: cancelYieldMode(flow), canceledReason: 'until_phase_ended' };
    }
    return { nextFlow: flow };
  }

  if (flow.yieldMode === 'until_response') {
    const baseline = flow.stackBaselineLength ?? 0;
    const isNewOwnMain1 =
      activePlayer?.id === playerId &&
      state.step === 'precombat_main' &&
      (flow.targetTurnNumber === undefined || state.turnNumber !== flow.targetTurnNumber);
    const attackedOnDeclareAttackers =
      state.step === 'declare_attackers' &&
      state.combat.attackers.some((a) => a.defendingPlayerId === playerId);

    if (
      state.stack.length > baseline ||
      state.stack.some((s) => s.controllerId !== playerId) ||
      attackedOnDeclareAttackers ||
      isNewOwnMain1 ||
      hasActivePhaseStop(state, playerId, flow.phaseStops)
    ) {
      return { nextFlow: cancelYieldMode(flow), canceledReason: 'until_response_broken' };
    }
    return { nextFlow: flow };
  }

  if (flow.yieldMode === 'end_of_turn') {
    if (flow.targetTurnNumber !== undefined && state.turnNumber !== flow.targetTurnNumber) {
      return { nextFlow: cancelYieldMode(flow), canceledReason: 'turn_ended' };
    }
    return { nextFlow: flow };
  }

  if (flow.yieldMode === 'until_my_turn') {
    const isOwnTurn = activePlayer?.id === playerId;
    const leftByOpponentTurn = Boolean(flow.leftOriginTurn) || !isOwnTurn;
    const leftByNewOwnTurn =
      isOwnTurn &&
      flow.targetTurnNumber !== undefined &&
      state.turnNumber !== flow.targetTurnNumber;

    if (isOwnTurn && (Boolean(flow.leftOriginTurn) || leftByNewOwnTurn)) {
      return { nextFlow: cancelYieldMode(flow), canceledReason: 'my_turn_arrived' };
    }
    if (!flow.leftOriginTurn && leftByOpponentTurn) {
      return {
        nextFlow: {
          ...flow,
          phaseStops: { ...flow.phaseStops },
          yieldedTriggerNames: [...flow.yieldedTriggerNames],
          leftOriginTurn: true,
        },
      };
    }
    return { nextFlow: flow };
  }

  if (flow.yieldMode === 'resolve_stack') {
    if (state.stack.length === 0) {
      return { nextFlow: cancelYieldMode(flow), canceledReason: 'stack_empty' };
    }
    const baseline = flow.stackBaselineLength ?? state.stack.length;
    const top = state.stack[state.stack.length - 1];
    if (state.stack.length > baseline && top && top.controllerId !== playerId) {
      return { nextFlow: cancelYieldMode(flow), canceledReason: 'opponent_responded' };
    }
    return { nextFlow: flow };
  }

  return { nextFlow: flow };
}

/**
 * Pure deterministic evaluator for all Priority & Phase-Flow QoL auto-yield modes:
 * 1. `until_phase` (Skip to Phase)
 * 2. `until_response` (F4 — Pass Until Response)
 * 3. `end_of_turn` (Shift+Enter — Pass Rest of Turn)
 * 4. `until_my_turn` (F6 — Yield Until My Turn across full Commander rotation)
 * 5. `resolve_stack` (Resolve All Stack, breaking on opponent response)
 * 6. Per-card Trigger Yield (`yieldedTriggerNames`)
 * 7. Smart Auto-Yield When Tapped Out (`autoYieldWhenTappedOut` — MTGO F8)
 *
 * Enforces mandatory safety breakers (Full Manual, non-playing, no priority, pending choice,
 * Hold Full Control, undeclared defender in declare_blockers, Goad must-attack).
 */
export function evaluatePriorityAutoYield(
  state: GameState,
  playerId: string,
  flow: PriorityFlowState,
): PriorityAutoYieldResult {
  // Mandatory Safety Breaker 1: Game not playing or Full Manual mode
  if (state.status !== 'playing') {
    return { shouldPass: false, nextFlow: cancelYieldMode(flow), reason: 'not_playing' };
  }
  if (isFullManualMode(state)) {
    return { shouldPass: false, nextFlow: flow, reason: 'full_manual' };
  }

  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) {
    return { shouldPass: false, nextFlow: cancelYieldMode(flow), reason: 'player_unavailable' };
  }

  // Reconcile passive lifecycle updates (e.g. turn rolled over, stack emptied, leftOriginTurn transitioned)
  const { nextFlow: reconciledFlow, canceledReason } = reconcilePassiveFlowLifecycle(
    state,
    playerId,
    flow,
  );

  // Mandatory Safety Breaker 2: Pending choice belongs to this player
  if (state.pendingChoice && state.pendingChoice.playerId === playerId) {
    return { shouldPass: false, nextFlow: reconciledFlow, reason: 'pending_choice' };
  }

  // Mandatory Safety Breaker 3: Hold Full Control overrides all auto-yields
  if (player.holdFullControl) {
    return { shouldPass: false, nextFlow: reconciledFlow, reason: 'full_control' };
  }

  // Mandatory Safety Breaker 4: Player must currently hold priority and be legally able to pass
  const priorityPlayer = state.players[state.priorityPlayerIndex];
  const legal = getLegalActions(state, playerId);
  if (priorityPlayer?.id !== playerId || !legal.hasPriority || !legal.canPassPriority) {
    return { shouldPass: false, nextFlow: reconciledFlow, reason: 'no_priority' };
  }

  // Mandatory Safety Breaker 5: Undeclared defender in declare_blockers with incoming attackers
  if (isUndeclaredDefenderWithAttackers(state, playerId)) {
    return { shouldPass: false, nextFlow: reconciledFlow, reason: 'declare_blockers' };
  }

  // Mandatory Safety Breaker 6: Active player in declare_attackers with a Goaded creature that must attack
  if (hasGoadedCreatureMustAttack(state, playerId)) {
    return { shouldPass: false, nextFlow: reconciledFlow, reason: 'goad_must_attack' };
  }

  // If passive reconciliation canceled an active yield mode on this state, stop here cleanly
  if (canceledReason && flow.yieldMode !== 'none') {
    return { shouldPass: false, nextFlow: reconciledFlow, reason: canceledReason };
  }

  const activePlayer = state.players[state.activePlayerIndex];

  // Mode 1: until_phase (Skip to Phase)
  if (reconciledFlow.yieldMode === 'until_phase') {
    return {
      shouldPass: true,
      nextFlow: reconciledFlow,
      reason: 'until_phase',
    };
  }

  // Mode 2: until_response (F4)
  if (reconciledFlow.yieldMode === 'until_response') {
    return {
      shouldPass: true,
      nextFlow: reconciledFlow,
      reason: 'until_response',
    };
  }

  // Mode 3: end_of_turn (Shift+Enter)
  if (reconciledFlow.yieldMode === 'end_of_turn') {
    return {
      shouldPass: true,
      nextFlow: reconciledFlow,
      reason: 'end_of_turn',
    };
  }

  // Mode 4: until_my_turn (F6 — Full Commander Rotation)
  if (reconciledFlow.yieldMode === 'until_my_turn') {
    return {
      shouldPass: true,
      nextFlow: reconciledFlow,
      reason: 'until_my_turn',
    };
  }

  // Mode 5: resolve_stack (Resolve All)
  if (reconciledFlow.yieldMode === 'resolve_stack') {
    const nextBaseline = Math.min(
      reconciledFlow.stackBaselineLength ?? state.stack.length,
      state.stack.length,
    );
    const updatedFlow: PriorityFlowState =
      nextBaseline === reconciledFlow.stackBaselineLength
        ? reconciledFlow
        : {
            ...reconciledFlow,
            phaseStops: { ...reconciledFlow.phaseStops },
            yieldedTriggerNames: [...reconciledFlow.yieldedTriggerNames],
            stackBaselineLength: nextBaseline,
          };
    return {
      shouldPass: true,
      nextFlow: updatedFlow,
      reason: 'resolve_stack',
    };
  }

  // Mode 6: Per-Card Trigger Yield (yieldedTriggerNames)
  if (state.stack.length > 0 && reconciledFlow.yieldedTriggerNames.length > 0) {
    const top = state.stack[state.stack.length - 1];
    if (
      top &&
      top.kind === 'triggered_ability' &&
      reconciledFlow.yieldedTriggerNames.includes(top.cardName.trim().toLowerCase())
    ) {
      return {
        shouldPass: true,
        nextFlow: reconciledFlow,
        reason: 'yielded_trigger',
      };
    }
  }

  // Mode 7: Smart Auto-Yield When Tapped Out (MTGO F8)
  if (
    reconciledFlow.autoYieldWhenTappedOut &&
    activePlayer?.id !== playerId &&
    !hasActivePhaseStop(state, playerId, reconciledFlow.phaseStops) &&
    !hasRedactedOwnHand(state, playerId) &&
    legal.castableSpellIds.length === 0 &&
    legal.activatablePermanentIds.length === 0 &&
    getTotalMana(player.manaPool) === 0 &&
    !hasPlayableCyclingInHand(state, playerId)
  ) {
    const top = state.stack.length > 0 ? state.stack[state.stack.length - 1] : null;
    const topNeedsManualAttention = Boolean(
      top && (top.requiresManualResolution || top.automationTier === 'manual'),
    );
    if (!topNeedsManualAttention) {
      return {
        shouldPass: true,
        nextFlow: reconciledFlow,
        reason: 'auto_yield_tapped_out',
      };
    }
  }

  return { shouldPass: false, nextFlow: reconciledFlow };
}

/**
 * Pure deterministic auto-tap preview for hovering/selecting a spell in `hand`, `command`, `exile`, or `library`.
 * Uses the exact real `computeEffectiveSpellCost` and `computeAutoTapPlan` engine logic.
 * Returns `[]` if Full Manual mode, card missing/unowned, land card, unpayable, or already covered by floating mana.
 */
export function getAutoTapPreviewForCard(
  state: GameState,
  playerId: string,
  instanceId: string,
  xValue = 0,
): string[] {
  if (isFullManualMode(state) || state.status !== 'playing') return [];

  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) return [];

  const cardInst = state.cards[instanceId];
  if (!cardInst) return [];
  if (cardInst.faceDown && cardInst.card.name === 'Hidden Card') return [];
  if (isLand(cardInst.card)) return [];

  if (cardInst.zone === 'hand') {
    if (!(state.zones.hands[playerId] ?? []).includes(instanceId)) return [];
  } else if (cardInst.zone === 'command') {
    if (!(state.zones.command[playerId] ?? []).includes(instanceId)) return [];
  } else if (cardInst.zone === 'library') {
    if (state.zones.libraries[playerId]?.[0] !== instanceId) return [];
  } else if (cardInst.zone === 'exile') {
    if (!state.zones.exile.includes(instanceId)) return [];
  } else {
    return [];
  }

  const { cost, additionalGeneric } = computeEffectiveSpellCost(state, player, cardInst);
  const plan = computeAutoTapPlan(state, playerId, cost, additionalGeneric, Math.max(0, xValue));
  if (!plan || plan.taps.length === 0) return [];

  return Array.from(new Set(plan.taps.map((t) => t.instanceId)));
}
