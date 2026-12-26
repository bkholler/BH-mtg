import type {
  CardData,
  CardInstance,
  ColorSymbol,
  GameState,
  ManaColor,
  ManaCost,
  PendingChoice,
  PlayerState,
  StackItem,
} from '@/types';
import {
  createTokenCardInstance,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getSelectedModeClauses,
  hasActiveLayerEffects,
  hasFlash,
  hasKeyword,
  isActiveArtifact,
  isActiveCreature,
  isCreature,
  isInstant,
  isLand,
  isPlaneswalker,
  parseModalChoices,
  type ModalMode,
  type ModalSpellSpec,
} from './cardUtils';
export { getSelectedModeClauses, parseModalChoices, type ModalMode, type ModalSpellSpec };
import { compileCard } from './compiler';
import { drawCardsForPlayer, fireTriggers } from './effects';
import { evaluateContinuousEffects, type ComputedCardCharacteristics } from './layers';
import {
  addPlayerRestrictedMana,
  computeAutoTapPlan,
  createEmptyManaPool,
  parseManaCost,
  payManaFromPoolForContext,
  type ManaAbilitySpendContext,
} from './mana';
import { initPlaneswalkerCounters, LOYALTY_ACTIVATED_TURN_KEY } from './planeswalkers';
import {
  applyCounterReplacements,
  applyLifeChangeReplacements,
  applyPlayerCounterReplacements,
  applyTokenReplacements,
  evaluateEnteredTapped,
} from './replacements';
import { shuffleArray } from './rng';
import {
  appendLog,
  getInternalTagValue,
  hasInternalTag,
  moveCardToZone,
  recordCreatureDamagedBySource,
  recordTokensCreatedThisTurn,
  recordTurnLifeChange,
  recordTurnSpellCast,
  removeInternalTag,
  removePermanentFromCombat,
  runStateBasedActions,
  setInternalTag,
  shufflePlayerLibrary,
} from './sba';

// ============================================================================
// Internal Metadata Keys & Shared Helpers (stored via sba.ts tags in `card.notes`,
// NEVER polluting `card.counters`!)
// ============================================================================

const PHASED_OUT_TAG = 'phased_out';
const PHASED_OUT_DIRECT = 'direct';
const PHASED_OUT_INDIRECT = 'indirect';
const GOAD_TAG = 'goaded_by';
const FLASHBACK_CAST_TAG = 'flashback_cast';
const DEATHTOUCH_DAMAGED_TAG = 'deathtouch_damaged';
const EVOKE_PENDING_TAG = 'evoke_pending';
const PLAYER_EXPERIENCE_TAG = 'player_experience';

interface GameStateWithMonarch extends GameState {
  monarchPlayerId?: string | null;
}

const WORD_TO_NUM: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function parseWordOrInt(raw: string): number {
  const lower = raw.trim().toLowerCase();
  if (WORD_TO_NUM[lower] !== undefined) return WORD_TO_NUM[lower];
  const parsed = parseInt(lower, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function stripReminderText(text: string): string {
  return text.replace(/\([^)]*\)/g, '').trim();
}

/**
 * Returns true if a key in `CardInstance.counters` is internal engine metadata rather than
 * a real MTG counter (must never be proliferated!).
 */
export function isInternalCounterKey(key: string): boolean {
  return key.startsWith('__') || key === LOYALTY_ACTIVATED_TURN_KEY;
}

function nextMechanicTokenId(state: GameState, prefix: string): string {
  let seq = Object.keys(state.cards).length + 1;
  let candidate = `${prefix}_${state.actionSequence}_${state.turnNumber}_${seq}`;
  while (state.cards[candidate]) {
    seq += 1;
    candidate = `${prefix}_${state.actionSequence}_${state.turnNumber}_${seq}`;
  }
  return candidate;
}

/**
 * Compute an auto-tap plan while temporarily excluding phased-out permanents and any
 * permanent being tapped/sacrificed as part of its own activation cost.
 */
function computeAutoTapPlanSafe(
  state: GameState,
  playerId: string,
  cost: ManaCost,
  excludeInstanceIds: string[] = [],
  forSpellCard?: CardData | null,
  forSpellZone?: string | null,
  forAbilityContext?: ManaAbilitySpendContext | null
): ReturnType<typeof computeAutoTapPlan> {
  const excluded = new Set(excludeInstanceIds);
  const saved: Array<{ inst: CardInstance; prevTapped: boolean }> = [];

  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst) continue;
    if (!inst.tapped && (isPhasedOut(inst) || excluded.has(id))) {
      saved.push({ inst, prevTapped: false });
      inst.tapped = true;
    }
  }

  try {
    return computeAutoTapPlan(
      state,
      playerId,
      cost,
      0,
      0,
      undefined,
      undefined,
      undefined,
      forSpellCard,
      forSpellZone,
      forAbilityContext
    );
  } finally {
    for (const entry of saved) {
      entry.inst.tapped = entry.prevTapped;
    }
  }
}

function executeTapPlan(
  state: GameState,
  player: PlayerState,
  taps: NonNullable<ReturnType<typeof computeAutoTapPlan>>['taps'],
  events: string[]
): void {
  for (const tap of taps) {
    const src = state.cards[tap.instanceId];
    if (!src || src.zone !== 'battlefield') continue;
    src.tapped = true;
    if (tap.consumedColors && tap.consumedColors.length > 0) {
      for (const c of tap.consumedColors) {
        if (player.manaPool[c] > 0) {
          player.manaPool[c] -= 1;
        }
      }
    }
    if (tap.bundle) {
      const restrictedDelta: Partial<Record<ManaColor, number>> = {};
      for (const c of tap.bundle) {
        player.manaPool[c] += 1;
        restrictedDelta[c] = (restrictedDelta[c] ?? 0) + 1;
      }
      if (tap.spendRestriction) {
        addPlayerRestrictedMana(state, player.id, tap.spendRestriction, restrictedDelta);
      }
    } else {
      player.manaPool[tap.color] += tap.amount;
      if (tap.spendRestriction) {
        addPlayerRestrictedMana(state, player.id, tap.spendRestriction, { [tap.color]: tap.amount });
      }
    }
    if (tap.bonusBlue && tap.bonusBlue > 0) {
      player.manaPool.U += tap.bonusBlue;
    }
    if (tap.bonusMana && tap.bonusMana.length > 0) {
      for (const bc of tap.bonusMana) {
        player.manaPool[bc] += 1;
      }
    }
    if (tap.painDamage && tap.painDamage > 0) {
      player.life -= tap.painDamage;
      recordTurnLifeChange(state, player.id, -tap.painDamage);
      events.push(`${src.card.name} deals ${tap.painDamage} damage to ${player.name}.`);
    }
  }
  if (taps.length > 0) {
    events.push(`${player.name} taps ${taps.length} mana source(s).`);
  }
}

// ============================================================================
// 1. Modal Spells (CR 700.2 — pure parsers shared via cardUtils.ts)
// ============================================================================

/**
 * Construct a clean `PendingChoice` (`kind: 'modal'`) for a modal spell or ability.
 * When `allowedModeIndices` is supplied, ONLY modes that currently have legal targets are exposed!
 */
export function buildModalPendingChoice(params: {
  state: GameState;
  playerId: string;
  cardName: string;
  oracleText: string;
  cardTypeLine?: string;
  allowedModeIndices?: number[];
  sourceInstanceId?: string;
  stackItemId?: string;
  allowEntwine?: boolean;
}): PendingChoice | null {
  const spec = parseModalChoices(params.oracleText, params.cardTypeLine);
  if (!spec) return null;

  const allowedSet =
    params.allowedModeIndices !== undefined ? new Set(params.allowedModeIndices) : null;
  const exposedModes = allowedSet
    ? spec.modes.filter((m) => allowedSet.has(m.index))
    : spec.modes;

  const minRequiredUnique = spec.allowDuplicates
    ? spec.minSelections > 0
      ? 1
      : 0
    : spec.minSelections;
  if (exposedModes.length < minRequiredUnique) {
    return null;
  }

  const canEntwineAll = Boolean(params.allowEntwine && exposedModes.length === spec.modes.length);
  const maxSelections = canEntwineAll
    ? spec.modes.length
    : spec.allowDuplicates
      ? spec.maxSelections
      : Math.min(spec.maxSelections, exposedModes.length);

  // When `allowDuplicates` is true (e.g. Mystic Confluence / Fiery Confluence), expand each legal mode into
  // `maxSelections` distinct selectable IDs (`mode_2`, `mode_2_rep2`, `mode_2_rep3`) so both human checkbox UIs
  // and AI bots can legally pick the same mode multiple times even when only 1 mode has legal targets!
  const options = spec.allowDuplicates
    ? exposedModes.flatMap((m) =>
        Array.from({ length: maxSelections }, (_, slot) => ({
          id: slot === 0 ? `mode_${m.index}` : `mode_${m.index}_rep${slot + 1}`,
          label:
            slot === 0
              ? `Mode ${m.index + 1}: ${m.text}`
              : `Mode ${m.index + 1} (${slot + 1}x): ${m.text}`,
          description: m.text,
        }))
      )
    : exposedModes.map((m) => ({
        id: `mode_${m.index}`,
        label: `Mode ${m.index + 1}: ${m.text}`,
        description: m.text,
      }));

  return {
    id: `choice_modal_${params.state.actionSequence}_${params.state.stack.length}`,
    kind: 'modal',
    playerId: params.playerId,
    prompt: `Choose modes for ${params.cardName} (${spec.header})`,
    sourceInstanceId: params.sourceInstanceId,
    stackItemId: params.stackItemId,
    cardName: params.cardName,
    minSelections: spec.minSelections,
    maxSelections,
    options,
    oracleText: params.oracleText,
  };
}

// ============================================================================
// 2. Storm (CR 702.40)
// ============================================================================

export function hasStorm(card: CardData): boolean {
  if (hasKeyword(card.keywords, 'storm')) return true;
  const cleaned = stripReminderText(card.oracleText ?? '');
  return /(?:^|\n)\s*storm\b/i.test(cleaned);
}

/**
 * Count the total number of spells cast by ALL players this turn (CR 702.40a).
 * Includes spells cast by opponents and even players who later left the game.
 */
export function countSpellsCastThisTurn(state: GameState): number {
  let total = 0;
  for (const player of state.players) {
    total += Math.max(0, player.cardsCastThisTurn ?? 0);
  }
  return total;
}

/**
 * Create `max(0, totalSpellsCastThisTurn - 1)` Storm copies of `originalStackItem`
 * and push them onto `state.stack` ABOVE the original spell (LIFO — copies resolve first).
 *
 * Per CR 707.10, Storm copies are NOT cast: they do NOT increment `cardsCastThisTurn`
 * and do NOT trigger Storm again. Each copy uses a synthetic `sourceInstanceId` so
 * resolving a copy never moves the physical original card to the graveyard prematurely.
 */
export function createStormCopies(
  state: GameState,
  originalStackItem: StackItem,
  events?: string[]
): StackItem[] {
  if (originalStackItem.kind !== 'spell') return [];

  const totalCast = countSpellsCastThisTurn(state);
  const copyCount = Math.max(0, totalCast - 1);
  if (copyCount === 0) return [];

  const sourceEffects =
    originalStackItem.compiledEffects ??
    (originalStackItem.card ? compileCard(originalStackItem.card).effects : []);
  const resolutionEffects = sourceEffects.filter((e) => e.timing === 'spell_resolution');

  const copies: StackItem[] = [];
  for (let i = 0; i < copyCount; i++) {
    const copyNum = i + 1;
    const copy: StackItem = {
      id: `${originalStackItem.id}_storm_${copyNum}`,
      kind: 'spell',
      sourceInstanceId: `${originalStackItem.id}_storm_copy_${copyNum}`,
      isCopy: true,
      controllerId: originalStackItem.controllerId,
      cardName: originalStackItem.cardName,
      card: originalStackItem.card,
      abilityText: `Storm copy #${copyNum} of ${originalStackItem.cardName}`,
      targets: originalStackItem.targets.map((t) => ({ ...t })),
      chosenModes: originalStackItem.chosenModes ? [...originalStackItem.chosenModes] : undefined,
      xValue: originalStackItem.xValue,
      automationTier: originalStackItem.automationTier,
      compiledEffects: resolutionEffects.length > 0 ? resolutionEffects : undefined,
      requiresManualResolution: originalStackItem.requiresManualResolution,
      createdAtTurn: state.turnNumber,
    };
    state.stack.push(copy);
    copies.push(copy);
  }

  state.passedPriorityPlayerIds = [];

  const msg = `Storm triggers for ${originalStackItem.cardName}: ${copyCount} cop${copyCount === 1 ? 'y' : 'ies'} put on the stack (storm count: ${totalCast}).`;
  events?.push(msg);
  appendLog(state, 'ability', msg, {
    actorPlayerId: originalStackItem.controllerId,
    cardName: originalStackItem.cardName,
    instanceId: originalStackItem.sourceInstanceId,
  });

  return copies;
}

// ============================================================================
// 3. Cascade (CR 702.85)
// ============================================================================

export interface CascadeResult {
  hitInstanceId: string | null;
  castStackItem: StackItem | null;
  exiledInstanceIds: string[];
  bottomedInstanceIds: string[];
  events: string[];
}

/**
 * Count the exact number of Cascade instances printed on `card` (CR 702.85b: multiple instances
 * such as Maelstrom Wanderer's "Cascade, cascade" or Apex Devastator's 4x Cascade each trigger separately!).
 */
export function countCascadeInstances(card: CardData): number {
  const cleaned = stripReminderText(card.oracleText ?? '');
  let oracleCount = 0;
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Only count standalone keyword lists (e.g. "Cascade", "Cascade, cascade", "Haste, cascade, cascade"),
    // NOT prose granting cascade to other spells (e.g. Zhulodok / Imoti / Abaddon).
    if (/\bhave\b|\bgains?\b|\bspells\b/i.test(line)) continue;
    const tokens = line.split(/[,;]/).map((t) => t.trim().toLowerCase());
    for (const tok of tokens) {
      if (tok === 'cascade') oracleCount += 1;
    }
  }
  let kwCount = 0;
  for (const kw of card.keywords ?? []) {
    if (kw.trim().toLowerCase() === 'cascade') kwCount += 1;
  }
  return Math.max(oracleCount, kwCount);
}

export function hasCascade(card: CardData): boolean {
  return countCascadeInstances(card) > 0;
}

/**
 * Resolve Cascade (CR 702.85a) for `casterId` from a spell of mana value `sourceManaValue`:
 * 1. Exile cards from the top of `casterId`'s library (index 0) until hitting a NONLAND card
 *    whose mana value (`card.cmc`) is STRICTLY LESS than `sourceManaValue`.
 * 2. If found and `acceptCast !== false`, cast it without paying its mana cost onto `state.stack`
 *    (with X = 0 per CR 107.3b, incrementing `cardsCastThisTurn` & `cardsCastThisGame`).
 * 3. Put all other exiled cards (or all exiled cards if declined / none found) on the bottom
 *    of `casterId`'s library in a deterministic random order via `shuffleArray`.
 */
export function resolveCascade(
  state: GameState,
  casterId: string,
  sourceManaValue: number,
  options?: { acceptCast?: boolean; events?: string[] }
): CascadeResult {
  const events: string[] = options?.events ?? [];
  const acceptCast = options?.acceptCast ?? true;
  const player = state.players.find((p) => p.id === casterId);
  if (!player || player.eliminated) {
    return {
      hitInstanceId: null,
      castStackItem: null,
      exiledInstanceIds: [],
      bottomedInstanceIds: [],
      events,
    };
  }

  const exiledInstanceIds: string[] = [];
  let hitInstanceId: string | null = null;
  const library = state.zones.libraries[casterId] ?? [];

  while (library.length > 0) {
    const topId = library[0];
    const cardInst = state.cards[topId];
    if (!cardInst) {
      library.shift();
      continue;
    }

    // Move top card of library to exile (skip commander replacement while Cascade resolves)
    moveCardToZone(state, topId, 'exile', {
      skipCommanderReplacement: true,
      events,
    });
    exiledInstanceIds.push(topId);

    // CR 702.85a: Must be NONLAND and strictly LESS than sourceManaValue
    if (!isLand(cardInst.card) && cardInst.card.cmc < sourceManaValue) {
      hitInstanceId = topId;
      break;
    }
  }

  let castStackItem: StackItem | null = null;
  if (hitInstanceId && acceptCast) {
    const hitCard = state.cards[hitInstanceId];
    if (hitCard) {
      moveCardToZone(state, hitInstanceId, 'stack', { events });
      hitCard.controllerId = casterId;
      setInternalTag(hitCard, 'cast_mana_spent', '0');
      setInternalTag(hitCard, 'cast_colors_spent', '0');
      const compiled = compileCard(hitCard.card);
      castStackItem = {
        id: `stk_${state.actionSequence}_${state.stack.length + 1}_${hitCard.instanceId}_cascade`,
        kind: 'spell',
        sourceInstanceId: hitCard.instanceId,
        controllerId: casterId,
        cardName: hitCard.card.name,
        card: hitCard.card,
        targets: [],
        xValue: 0,
        manaPaid: createEmptyManaPool(),
        automationTier: compiled.tier,
        compiledEffects: compiled.effects,
        requiresManualResolution: compiled.tier === 'manual',
        createdAtTurn: state.turnNumber,
      };
      state.stack.push(castStackItem);
      state.passedPriorityPlayerIds = [];

      // Casting via Cascade counts as casting a spell (e.g. for Storm and cast triggers).
      recordTurnSpellCast(state, player.id);
      player.castSpellIdsThisTurn = [...(player.castSpellIdsThisTurn ?? []), hitCard.instanceId];
      player.cardsCastThisGame[hitCard.card.name] =
        (player.cardsCastThisGame[hitCard.card.name] ?? 0) + 1;

      const msg = `${player.name} cascades into ${hitCard.card.name} (MV ${hitCard.card.cmc} < ${sourceManaValue}) and casts it without paying its mana cost.`;
      events.push(msg);
      appendLog(state, 'cast', msg, {
        actorPlayerId: casterId,
        cardName: hitCard.card.name,
        instanceId: hitCard.instanceId,
      });
    }
  }

  // Put all uncast exiled cards on the bottom of library in deterministic random order
  const uncastIds =
    hitInstanceId && castStackItem
      ? exiledInstanceIds.filter((id) => id !== hitInstanceId)
      : [...exiledInstanceIds];

  let bottomedInstanceIds: string[] = [];
  if (uncastIds.length > 0) {
    const shuffled = shuffleArray(uncastIds, state.rngSeed);
    state.rngSeed = shuffled.nextSeed;
    bottomedInstanceIds = shuffled.value;

    for (const id of bottomedInstanceIds) {
      const ownerId = state.cards[id]?.ownerId ?? casterId;
      moveCardToZone(state, id, 'library', {
        toOwnerId: ownerId,
        position: 'bottom',
        events,
      });
    }
  }

  // CR 702.85a / 603.3: Fire cast_spell triggers (e.g. Rhystic Study, Niv-Mizzet, Vexing Bauble) onto stack above cascaded spell
  if (hitInstanceId && castStackItem && state.cards[hitInstanceId]) {
    fireTriggers(
      state,
      'cast_spell',
      {
        actorPlayerId: casterId,
        spellCard: state.cards[hitInstanceId],
        spellStackItemId: castStackItem.id,
        castFromZone: 'exile',
        manaSpent: 0,
      },
      events
    );
  }

  if (!castStackItem) {
    const msg =
      hitInstanceId && !acceptCast
        ? `${player.name} declined to cast cascaded card; ${bottomedInstanceIds.length} exiled card(s) put on bottom of library in random order.`
        : `${player.name}'s Cascade found no nonland card with MV < ${sourceManaValue}; ${bottomedInstanceIds.length} card(s) put on bottom of library in random order.`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: casterId });
  }

  return {
    hitInstanceId,
    castStackItem,
    exiledInstanceIds,
    bottomedInstanceIds,
    events,
  };
}

// ============================================================================
// 4. Cycling (CR 702.29)
// ============================================================================

export interface CyclingActivationResult {
  ok: boolean;
  error?: string;
  costPaid?: string;
  stackItem?: StackItem;
  events: string[];
}

/**
 * Parse a standard Cycling mana cost from Oracle text (e.g. "Cycling {2}" -> "{2}").
 * Ignores typecycling ("Plainscycling {2}", "Basic landcycling {1}{G}") and reminder text.
 */
export function parseCyclingCost(oracleText: string): string | null {
  if (!oracleText) return null;
  const cleaned = stripReminderText(oracleText);
  const lines = cleaned.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Match standalone keyword "Cycling {cost}" (at start of line or after comma/semicolon),
    // NOT "Plainscycling", "Landcycling", "Wizardcycling", etc.
    const match = line.match(/(?:^|[,;]\s*)cycling\s+((?:\{[^}\s]+\})+)/i);
    if (match) {
      return match[1].trim();
    }
  }
  return null;
}

export function validateCyclingActivation(
  state: GameState,
  playerId: string,
  instanceId: string
): { ok: boolean; error?: string; cost?: string; parsedCost?: ManaCost } {
  if (state.status !== 'playing') {
    return { ok: false, error: 'Cycling can only be activated during active gameplay.' };
  }

  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) {
    return { ok: false, error: 'Player is not active in the game.' };
  }

  if (state.pendingChoice !== null) {
    return { ok: false, error: 'Cannot cycle a card while a pending choice is open.' };
  }

  const priorityPlayer = state.players[state.priorityPlayerIndex];
  if (!priorityPlayer || priorityPlayer.id !== playerId) {
    return { ok: false, error: 'You do not have priority to cycle a card.' };
  }

  const hand = state.zones.hands[playerId] ?? [];
  const card = state.cards[instanceId];
  if (!card || card.zone !== 'hand' || !hand.includes(instanceId)) {
    return { ok: false, error: 'You can only cycle a card from your hand.' };
  }

  const cost = parseCyclingCost(card.card.oracleText);
  if (!cost) {
    return { ok: false, error: `${card.card.name} does not have a mana Cycling ability.` };
  }

  const parsedCost = parseManaCost(cost);
  const cyclingCtx: ManaAbilitySpendContext = { sourceCard: card.card, isEquip: false, isArtifactSource: false };
  const plan = computeAutoTapPlanSafe(state, playerId, parsedCost, [], null, null, cyclingCtx);
  if (!plan) {
    return { ok: false, error: `Not enough mana to pay Cycling ${cost} for ${card.card.name}.` };
  }

  return { ok: true, cost, parsedCost };
}

/**
 * Boolean legality check for activating Cycling (CR 702.29a — instant speed from hand).
 */
export function canActivateCycling(
  state: GameState,
  playerId: string,
  instanceId: string
): boolean {
  return validateCyclingActivation(state, playerId, instanceId).ok;
}

/**
 * Activate Cycling on `instanceId` from `playerId`'s hand:
 * pays the cycling mana cost (auto-tapping sources if needed), discards the card to
 * its owner's graveyard as a cost, and draws 1 card.
 */
export function activateCycling(
  state: GameState,
  playerId: string,
  instanceId: string,
  options?: { useStack?: boolean; events?: string[] }
): CyclingActivationResult {
  const events: string[] = options?.events ?? [];
  const check = validateCyclingActivation(state, playerId, instanceId);
  if (!check.ok || !check.cost || !check.parsedCost) {
    return { ok: false, error: check.error, events };
  }

  const player = state.players.find((p) => p.id === playerId)!;
  const card = state.cards[instanceId]!;

  // Pay cycling mana cost
  const cyclingCtx: ManaAbilitySpendContext = { sourceCard: card.card, isEquip: false, isArtifactSource: false };
  const plan = computeAutoTapPlanSafe(state, playerId, check.parsedCost, [], null, null, cyclingCtx);
  if (!plan) {
    return { ok: false, error: `Not enough mana to pay Cycling ${check.cost}.`, events };
  }
  executeTapPlan(state, player, plan.taps, events);
  const remainingPool = payManaFromPoolForContext(state, player, check.parsedCost, 0, 0, null, null, cyclingCtx);
  if (!remainingPool) {
    return { ok: false, error: 'Failed to deduct cycling mana cost.', events };
  }
  player.manaPool = remainingPool;

  // Discard card from hand to owner's graveyard as a cost BEFORE drawing
  moveCardToZone(state, instanceId, 'graveyard', { events });

  const msg = `${player.name} cycles ${card.card.name} (${check.cost}).`;
  events.push(msg);
  appendLog(state, 'ability', msg, {
    actorPlayerId: playerId,
    cardName: card.card.name,
    instanceId,
  });

  if (options?.useStack) {
    const stackItem: StackItem = {
      id: `stk_${state.actionSequence}_${state.stack.length + 1}_${instanceId}_cycle`,
      kind: 'activated_ability',
      sourceInstanceId: instanceId,
      controllerId: playerId,
      cardName: card.card.name,
      card: card.card,
      abilityText: `Cycling (${check.cost}): Draw a card.`,
      targets: [],
      automationTier: 'compiled',
      compiledEffects: [
        {
          id: `cycle_draw_${instanceId}`,
          timing: 'activated',
          actions: [{ type: 'draw', amount: 1, target: 'self' }],
          description: 'Draw a card.',
          tier: 'compiled',
        },
      ],
      createdAtTurn: state.turnNumber,
    };
    state.stack.push(stackItem);
    state.passedPriorityPlayerIds = [];
    return { ok: true, costPaid: check.cost, stackItem, events };
  }

  // Draw 1 card immediately (default) and run SBAs (in case of deck-out)
  drawCardsForPlayer(state, playerId, 1, events);
  runStateBasedActions(state, events);

  return { ok: true, costPaid: check.cost, events };
}

// ============================================================================
// 5. Alternate & Additional Costs (Kicker, Overload, Evoke, Flashback, Escape)
// ============================================================================

export interface ParsedAlternateCosts {
  kicker?: {
    cost: string;
    raw: string;
    isMultikicker: boolean;
  };
  overload?: {
    cost: string;
    raw: string;
  };
  evoke?: {
    cost: string;
    raw: string;
  };
  flashback?: {
    cost: string;
    raw: string;
    lifeCost?: number;
    isNonManaCost?: boolean;
  };
  escape?: {
    cost: string;
    exileCount: number;
    raw: string;
  };
  entwine?: {
    cost: string;
    raw: string;
  };
  dash?: {
    cost: string;
    raw: string;
  };
  blitz?: {
    cost: string;
    lifeCost?: number;
    raw: string;
  };
  offspring?: {
    cost: string;
    raw: string;
  };
  squad?: {
    cost: string;
    raw: string;
  };
  miracle?: {
    cost: string;
    raw: string;
  };
  transmute?: {
    cost: string;
    raw: string;
  };
  madness?: {
    cost: string;
    lifeCost?: number;
    raw: string;
  };
  gift?: {
    kind: string;
    raw: string;
  };
  vanishing?: number;
  cumulativeUpkeep?: {
    cost: string;
    raw: string;
  };
}

/**
 * Parse Kicker/Multikicker (CR 702.33), Overload (CR 702.96), Evoke (CR 702.74),
 * Flashback (CR 702.34), and Escape (CR 702.138) costs from Oracle text.
 * Strips parenthetical reminder text first to prevent false positives.
 */
export function parseAlternateCosts(oracleText: string): ParsedAlternateCosts {
  const result: ParsedAlternateCosts = {};
  if (!oracleText) return result;

  const cleaned = stripReminderText(oracleText);
  const lines = cleaned.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Kicker / Multikicker
    const kickerMatch = line.match(
      /^(multi)?kicker(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+|.+?)\.?$/i
    );
    if (kickerMatch && !result.kicker) {
      const costStr = kickerMatch[2].trim();
      const manaOnly = costStr.match(/^((?:\{[^}\s]+\})+)/);
      result.kicker = {
        cost: manaOnly ? manaOnly[1] : costStr,
        raw: line,
        isMultikicker: Boolean(kickerMatch[1]),
      };
      continue;
    }

    // Overload
    const overloadMatch = line.match(/^overload\s+((?:\{[^}\s]+\})+)/i);
    if (overloadMatch && !result.overload) {
      result.overload = {
        cost: overloadMatch[1].trim(),
        raw: line,
      };
      continue;
    }

    // Evoke
    const evokeMatch = line.match(
      /^evoke(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+|.+?)\.?$/i
    );
    if (evokeMatch && !result.evoke) {
      const costStr = evokeMatch[1].trim();
      const manaOnly = costStr.match(/^((?:\{[^}\s]+\})+)/);
      result.evoke = {
        cost: manaOnly ? manaOnly[1] : costStr,
        raw: line,
      };
      continue;
    }

    // Flashback (supports "Flashback {2}{R}", "Flashback—{1}{U}, Pay 3 life.", and non-mana/multi-part costs like Conflagrate & Dread Return)
    const flashbackManaMatch = line.match(
      /^flashback(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+)(?:,\s*pay\s+(\d+)\s+life)?\.?$/i
    );
    if (flashbackManaMatch && !result.flashback) {
      const lifeCost = flashbackManaMatch[2] ? parseInt(flashbackManaMatch[2], 10) : undefined;
      result.flashback = {
        cost: flashbackManaMatch[1].trim(),
        raw: line,
        ...(lifeCost !== undefined ? { lifeCost } : {}),
      };
      continue;
    }
    const flashbackOtherMatch = line.match(/^flashback\s*(?:—|\u2014|-)\s*(.+?)\.?$/i);
    if (flashbackOtherMatch && !result.flashback) {
      result.flashback = {
        cost: flashbackOtherMatch[1].trim(),
        raw: line,
        isNonManaCost: true,
      };
      continue;
    }

    // Escape (e.g. "Escape—{G}{G}{U}{U}, Exile five other cards from your graveyard.")
    const escapeMatch = line.match(
      /^escape(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+),\s*exile\s+(\w+|\d+)\s+other\s+cards?\s+from\s+your\s+graveyard/i
    );
    if (escapeMatch && !result.escape) {
      result.escape = {
        cost: escapeMatch[1].trim(),
        exileCount: Math.max(1, parseWordOrInt(escapeMatch[2])),
        raw: line,
      };
      continue;
    }

    // Entwine (CR 702.42)
    const entwineMatch = line.match(/^entwine(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+)\.?$/i);
    if (entwineMatch && !result.entwine) {
      result.entwine = { cost: entwineMatch[1].trim(), raw: line };
      continue;
    }

    // Dash (CR 702.109)
    const dashMatch = line.match(/^dash(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+)\.?$/i);
    if (dashMatch && !result.dash) {
      result.dash = { cost: dashMatch[1].trim(), raw: line };
      continue;
    }

    // Blitz (CR 702.152 — supports "Blitz {2}{R}" and "Blitz—{2}{B}{B}, Pay 2 life.")
    const blitzMatch = line.match(
      /^blitz(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+)(?:,\s*pay\s+(\d+)\s+life)?\.?$/i
    );
    if (blitzMatch && !result.blitz) {
      const lifeCost = blitzMatch[2] ? parseInt(blitzMatch[2], 10) : undefined;
      result.blitz = {
        cost: blitzMatch[1].trim(),
        raw: line,
        ...(lifeCost !== undefined ? { lifeCost } : {}),
      };
      continue;
    }

    // Offspring (CR 702.175)
    const offspringMatch = line.match(/^offspring(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+)\.?$/i);
    if (offspringMatch && !result.offspring) {
      result.offspring = { cost: offspringMatch[1].trim(), raw: line };
      continue;
    }

    // Squad (CR 702.157)
    const squadMatch = line.match(/^squad(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+)\.?$/i);
    if (squadMatch && !result.squad) {
      result.squad = { cost: squadMatch[1].trim(), raw: line };
      continue;
    }

    // Miracle (CR 702.94)
    const miracleMatch = line.match(/^miracle(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+)\.?$/i);
    if (miracleMatch && !result.miracle) {
      result.miracle = { cost: miracleMatch[1].trim(), raw: line };
      continue;
    }

    // Transmute (CR 702.53)
    const transmuteMatch = line.match(/^transmute(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+)\.?$/i);
    if (transmuteMatch && !result.transmute) {
      result.transmute = { cost: transmuteMatch[1].trim(), raw: line };
      continue;
    }

    // Madness (CR 702.35 — supports "Madness {1}{R}", "Madness {0}", "Madness—{2}{B}, Pay 8 life.")
    const madnessMatch = line.match(
      /^madness(?:\s*(?:—|\u2014|-)\s*|\s+)((?:\{[^}\s]+\})+)(?:,\s*pay\s+(\d+)\s+life)?\.?$/i
    );
    if (madnessMatch && !result.madness) {
      const lifeCost = madnessMatch[2] ? parseInt(madnessMatch[2], 10) : undefined;
      result.madness = {
        cost: madnessMatch[1].trim(),
        raw: line,
        ...(lifeCost !== undefined ? { lifeCost } : {}),
      };
      continue;
    }

    // Gift (CR 702.174 — "Gift a card", "Gift a Treasure", "Gift a Food", "Gift a tapped Fish", "Gift an Octopus", "Gift an extra turn")
    const giftMatch = line.match(/^gift\s+(?:a|an)\s+([^.\n(]+?)\.?$/i);
    if (giftMatch && !result.gift) {
      result.gift = { kind: giftMatch[1].trim().toLowerCase(), raw: line };
      continue;
    }

    // Vanishing N (CR 702.63)
    const vanishingMatch = line.match(/^vanishing\s+(\d+)\.?$/i);
    if (vanishingMatch && result.vanishing === undefined) {
      result.vanishing = parseInt(vanishingMatch[1], 10);
      continue;
    }

    // Cumulative upkeep (CR 702.24)
    const cumUpkeepMatch = line.match(/^cumulative\s+upkeep(?:\s*(?:—|\u2014|-)\s*|\s+)(.+?)\.?$/i);
    if (cumUpkeepMatch && !result.cumulativeUpkeep) {
      result.cumulativeUpkeep = { cost: cumUpkeepMatch[1].trim(), raw: line };
      continue;
    }
  }

  return result;
}

/**
 * Combine a spell's base mana cost with any additional mana cost (Entwine, Offspring, Squad × N).
 */
export function computeAdditionalManaCost(
  baseManaCost: string,
  additionalCost: string,
  times = 1
): ManaCost {
  return computeKickedManaCost(baseManaCost, additionalCost, times);
}

export interface TransmuteActivationResult {
  ok: boolean;
  error?: string;
  costPaid?: string;
  tutoredInstanceId?: string;
  events: string[];
}

/**
 * Validate Transmute activation (CR 702.53a — sorcery speed from hand, pays mana cost).
 */
export function validateTransmuteActivation(
  state: GameState,
  playerId: string,
  instanceId: string
): { ok: boolean; error?: string; cost?: string; parsedCost?: ManaCost } {
  if (state.status !== 'playing') {
    return { ok: false, error: 'Transmute can only be activated during active gameplay.' };
  }
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) {
    return { ok: false, error: 'Player is not active in the game.' };
  }
  if (state.pendingChoice !== null) {
    return { ok: false, error: 'Cannot activate Transmute while a pending choice is open.' };
  }
  const priorityPlayer = state.players[state.priorityPlayerIndex];
  const activePlayer = state.players[state.activePlayerIndex];
  if (!priorityPlayer || priorityPlayer.id !== playerId) {
    return { ok: false, error: 'You do not have priority to activate Transmute.' };
  }
  const isMainPhase = state.phase === 'precombat_main' || state.phase === 'postcombat_main';
  if (!activePlayer || activePlayer.id !== playerId || !isMainPhase || state.stack.length > 0) {
    return { ok: false, error: 'Transmute can only be activated as a sorcery.' };
  }
  const hand = state.zones.hands[playerId] ?? [];
  const card = state.cards[instanceId];
  if (!card || card.zone !== 'hand' || !hand.includes(instanceId)) {
    return { ok: false, error: 'You can only transmute a card from your hand.' };
  }
  const alt = parseAlternateCosts(card.card.oracleText ?? '');
  if (!alt.transmute) {
    return { ok: false, error: `${card.card.name} does not have Transmute.` };
  }
  const parsedCost = parseManaCost(alt.transmute.cost);
  const transmuteCtx: ManaAbilitySpendContext = { sourceCard: card.card, isEquip: false, isArtifactSource: false };
  const plan = computeAutoTapPlanSafe(state, playerId, parsedCost, [], null, null, transmuteCtx);
  if (!plan) {
    return { ok: false, error: `Not enough mana to pay Transmute ${alt.transmute.cost} for ${card.card.name}.` };
  }
  return { ok: true, cost: alt.transmute.cost, parsedCost };
}

export function canActivateTransmute(
  state: GameState,
  playerId: string,
  instanceId: string
): boolean {
  return validateTransmuteActivation(state, playerId, instanceId).ok;
}

/**
 * Activate Transmute on `instanceId` from `playerId`'s hand (CR 702.53a):
 * sorcery-only, pays transmute cost, discards the card, searches library for a card with
 * the exact same mana value, reveals and puts it into hand, and shuffles.
 */
export function activateTransmute(
  state: GameState,
  playerId: string,
  instanceId: string,
  options?: { events?: string[] }
): TransmuteActivationResult {
  const events: string[] = options?.events ?? [];
  const check = validateTransmuteActivation(state, playerId, instanceId);
  if (!check.ok || !check.cost || !check.parsedCost) {
    return { ok: false, error: check.error, events };
  }
  const player = state.players.find((p) => p.id === playerId)!;
  const card = state.cards[instanceId]!;
  const targetMv = card.card.cmc ?? 0;

  const transmuteCtx: ManaAbilitySpendContext = { sourceCard: card.card, isEquip: false, isArtifactSource: false };
  const plan = computeAutoTapPlanSafe(state, playerId, check.parsedCost, [], null, null, transmuteCtx);
  if (!plan) {
    return { ok: false, error: `Not enough mana to pay Transmute ${check.cost}.`, events };
  }
  executeTapPlan(state, player, plan.taps, events);
  const remainingPool = payManaFromPoolForContext(state, player, check.parsedCost, 0, 0, null, null, transmuteCtx);
  if (!remainingPool) {
    return { ok: false, error: 'Failed to deduct Transmute mana cost.', events };
  }
  player.manaPool = remainingPool;

  // Discard card from hand as a cost
  moveCardToZone(state, instanceId, 'graveyard', { events });
  fireTriggers(state, 'discard', { actorPlayerId: playerId, sourceInstanceId: instanceId }, events);

  // Search library for a card with the exact same mana value
  const lib = state.zones.libraries[playerId] ?? [];
  const foundId = lib.find((id) => {
    const c = state.cards[id];
    return Boolean(c && (c.card.cmc ?? 0) === targetMv);
  });
  let tutoredInstanceId: string | undefined;
  if (foundId && state.cards[foundId]) {
    moveCardToZone(state, foundId, 'hand', { revealTo: ['all'], events });
    tutoredInstanceId = foundId;
    const foundName = state.cards[foundId].card.name;
    const msg = `${player.name} transmutes ${card.card.name} (${check.cost}) to find ${foundName} (MV ${targetMv}).`;
    events.push(msg);
    appendLog(state, 'ability', msg, {
      actorPlayerId: playerId,
      cardName: card.card.name,
      instanceId,
    });
  } else {
    const msg = `${player.name} transmutes ${card.card.name} (${check.cost}) — no card with MV ${targetMv} found.`;
    events.push(msg);
    appendLog(state, 'ability', msg, {
      actorPlayerId: playerId,
      cardName: card.card.name,
      instanceId,
    });
  }
  shufflePlayerLibrary(state, playerId);
  runStateBasedActions(state, events);
  return { ok: true, costPaid: check.cost, tutoredInstanceId, events };
}

/**
 * Execute a promised Gift (CR 702.174a) for an opponent when a Gift spell is cast/resolved,
 * stamping `gift_promised = '1'` on `cardInst` so bonus effects unlock cleanly.
 */
export function resolveGiftPromise(
  state: GameState,
  controllerId: string,
  cardInst: CardInstance,
  giftKind: string,
  events: string[],
  preferredOpponentId?: string
): boolean {
  const opp =
    (preferredOpponentId
      ? state.players.find((p) => p.id === preferredOpponentId && p.id !== controllerId && !p.eliminated)
      : undefined) ?? state.players.find((p) => p.id !== controllerId && !p.eliminated);
  if (!opp) return false;

  setInternalTag(cardInst, 'gift_promised', '1');
  const kindLow = giftKind.trim().toLowerCase();

  const spawnGiftToken = (spec: {
    name: string;
    power: number;
    toughness: number;
    colors: ManaColor[];
    typeLine: string;
    tapped?: boolean;
    oracleText?: string;
  }): void => {
    const isCreaTok = spec.typeLine.toLowerCase().includes('creature');
    const tokRep = applyTokenReplacements(state, opp.id, 1, {
      isCreatureToken: isCreaTok,
      tokenName: spec.name,
    });
    const createdIds: Array<{ id: string; ctrlId: string }> = [];
    let salt = 0;
    const allocId = (): string => {
      let tid = `tok_gift_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${salt}`;
      while (state.cards[tid]) {
        salt += 1;
        tid = `tok_gift_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${salt}`;
      }
      salt += 1;
      return tid;
    };
    for (let i = 0; i < tokRep.finalCount; i++) {
      const tokId = allocId();
      const tokInst = createTokenCardInstance({
        instanceId: tokId,
        controllerId: opp.id,
        name: spec.name,
        power: spec.power,
        toughness: spec.toughness,
        colors: spec.colors,
        typeLine: spec.typeLine,
        tapped: spec.tapped,
        oracleText: spec.oracleText,
        turnNumber: state.turnNumber,
      });
      state.cards[tokId] = tokInst;
      state.zones.battlefield.push(tokId);
      createdIds.push({ id: tokId, ctrlId: opp.id });
    }
    if (tokRep.finalCount > 0) {
      recordTokensCreatedThisTurn(state, opp.id, tokRep.finalCount);
    }
    for (const extra of tokRep.extraTokens ?? []) {
      for (let j = 0; j < extra.count; j++) {
        const extraId = allocId();
        state.cards[extraId] = createTokenCardInstance({
          instanceId: extraId,
          controllerId: extra.controllerId,
          name: extra.name,
          power: extra.power,
          toughness: extra.toughness,
          colors: extra.colors,
          typeLine: extra.typeLine,
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(extraId);
        createdIds.push({ id: extraId, ctrlId: extra.controllerId });
      }
      if (extra.count > 0) {
        recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
      }
    }
    for (const entry of createdIds) {
      fireTriggers(state, 'etb', { sourceInstanceId: entry.id, actorPlayerId: entry.ctrlId }, events);
    }
  };

  if (kindLow.includes('card')) {
    drawCardsForPlayer(state, opp.id, 1, events);
    events.push(`${cardInst.card.name} gifts a card to ${opp.name}.`);
  } else if (kindLow.includes('treasure')) {
    spawnGiftToken({
      name: 'Treasure',
      power: 0,
      toughness: 0,
      colors: [],
      typeLine: 'Token Artifact — Treasure',
      oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.',
    });
    events.push(`${cardInst.card.name} gifts a Treasure token to ${opp.name}.`);
  } else if (kindLow.includes('food')) {
    spawnGiftToken({
      name: 'Food',
      power: 0,
      toughness: 0,
      colors: [],
      typeLine: 'Token Artifact — Food',
      oracleText: '{2}, {T}, Sacrifice this artifact: You gain 3 life.',
    });
    events.push(`${cardInst.card.name} gifts a Food token to ${opp.name}.`);
  } else if (kindLow.includes('fish')) {
    spawnGiftToken({
      name: 'Fish',
      power: 1,
      toughness: 1,
      colors: ['U'],
      typeLine: 'Token Creature — Fish',
      tapped: kindLow.includes('tapped'),
    });
    events.push(`${cardInst.card.name} gifts a tapped 1/1 Fish token to ${opp.name}.`);
  } else if (kindLow.includes('octopus')) {
    spawnGiftToken({
      name: 'Octopus',
      power: 8,
      toughness: 8,
      colors: ['U'],
      typeLine: 'Token Creature — Octopus',
    });
    events.push(`${cardInst.card.name} gifts an 8/8 Octopus token to ${opp.name}.`);
  } else if (kindLow.includes('extra turn')) {
    state.extraTurnQueue = state.extraTurnQueue ?? [];
    state.extraTurnQueue.push(opp.id);
    events.push(`${cardInst.card.name} gifts an extra turn to ${opp.name}.`);
  } else {
    drawCardsForPlayer(state, opp.id, 1, events);
    events.push(`${cardInst.card.name} promises a gift (${giftKind}) to ${opp.name}.`);
  }
  return true;
}

/**
 * Combine a spell's base mana cost with its Kicker (or Multikicker × count) additional cost (CR 702.33).
 */
export function computeKickedManaCost(
  baseManaCost: string,
  kickerCost: string,
  kickCount = 1
): ManaCost {
  const count = Math.max(0, Math.floor(kickCount));
  let combinedRaw = baseManaCost.trim();
  for (let i = 0; i < count; i++) {
    combinedRaw += kickerCost.trim();
  }
  return parseManaCost(combinedRaw);
}

/**
 * Transform a spell's Oracle text when cast for its Overload cost (CR 702.96a):
 * removes the Overload ability line and replaces every instance of "target" with "each"
 * (preserving capitalization). Overloaded spells have NO targets (bypassing Hexproof/Shroud).
 */
export function applyOverloadText(oracleText: string): string {
  const cleaned = stripReminderText(oracleText);
  const keptLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^overload\b/i.test(l));

  return keptLines
    .join('\n')
    .replace(/\bTarget\b/g, 'Each')
    .replace(/\btarget\b/g, 'each');
}

/**
 * Push the Evoke ETB sacrifice trigger onto `state.stack` (CR 702.74a).
 * Tags the permanent with `evoke_pending` so that if it is blinked or leaves the battlefield
 * before the trigger resolves (CR 400.7), the new game object is NOT sacrificed.
 */
export function createEvokeSacrificeTrigger(
  state: GameState,
  instanceId: string,
  controllerId: string,
  events?: string[]
): StackItem | null {
  const inst = state.cards[instanceId];
  if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) return null;

  setInternalTag(inst, EVOKE_PENDING_TAG, '1');

  const stackItem: StackItem = {
    id: `stk_${state.actionSequence}_${state.stack.length + 1}_${instanceId}_evoke_sac`,
    kind: 'triggered_ability',
    sourceInstanceId: instanceId,
    controllerId,
    cardName: inst.card.name,
    card: inst.card,
    abilityText: `When ${inst.card.name} enters the battlefield, if its evoke cost was paid, its controller sacrifices it.`,
    targets: [],
    automationTier: 'scripted',
    compiledEffects: [
      {
        id: `evoke_sac_${instanceId}`,
        timing: 'triggered',
        trigger: 'etb',
        actions: [{ type: 'scripted_handler', scriptId: 'evoke_sacrifice' }],
        description: `Sacrifice ${inst.card.name} (Evoke).`,
        tier: 'scripted',
      },
    ],
    createdAtTurn: state.turnNumber,
  };

  state.stack.push(stackItem);
  state.passedPriorityPlayerIds = [];

  const msg = `Evoke trigger for ${inst.card.name} goes on the stack (sacrifice on resolution).`;
  events?.push(msg);
  appendLog(state, 'ability', msg, {
    actorPlayerId: controllerId,
    cardName: inst.card.name,
    instanceId,
  });

  return stackItem;
}

/**
 * Resolve the Evoke ETB sacrifice trigger (CR 702.74a / 400.7):
 * Only sacrifices the permanent if the SAME game object (still carrying `evoke_pending`) is
 * on the battlefield and phased in; blinking it in response clears `evoke_pending` and keeps it alive!
 */
export function resolveEvokeSacrifice(
  state: GameState,
  instanceId: string,
  events?: string[]
): boolean {
  const outEvents = events ?? [];
  const inst = state.cards[instanceId];
  if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) return false;
  if (!hasInternalTag(inst, EVOKE_PENDING_TAG)) return false;

  removeInternalTag(inst, EVOKE_PENDING_TAG);

  moveCardToZone(state, instanceId, 'graveyard', {
    events: outEvents,
    onDied: (deadId, deadCtrl) =>
      fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, outEvents),
  });

  const msg = `${inst.card.name} is sacrificed due to Evoke.`;
  outEvents.push(msg);
  appendLog(state, 'zone', msg, {
    actorPlayerId: inst.controllerId,
    cardName: inst.card.name,
    instanceId,
  });

  runStateBasedActions(state, outEvents);
  return true;
}

/**
 * Check whether `playerId` can legally cast `instanceId` from their graveyard using Flashback (CR 702.34a).
 */
export function canCastWithFlashback(
  state: GameState,
  playerId: string,
  instanceId: string
): boolean {
  if (state.status !== 'playing') return false;
  if (state.pendingChoice !== null) return false;
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) return false;
  if (state.players[state.priorityPlayerIndex]?.id !== playerId) return false;

  const gy = state.zones.graveyards[playerId] ?? [];
  const card = state.cards[instanceId];
  if (!card || card.zone !== 'graveyard' || !gy.includes(instanceId)) return false;

  const alt = parseAlternateCosts(card.card.oracleText);
  if (!alt.flashback || alt.flashback.isNonManaCost) return false;

  // Timing check: instants & flash at instant speed; sorceries only at sorcery speed.
  const instantSpeed = isInstant(card.card) || hasFlash(card.card);
  if (!instantSpeed) {
    const isActive = state.players[state.activePlayerIndex]?.id === playerId;
    const isMainPhase = state.step === 'precombat_main' || state.step === 'postcombat_main';
    if (!isActive || !isMainPhase || state.stack.length > 0) return false;
  }

  // CR 119.4: A player can pay an exact life total down to 0, only disallowed if life < cost.
  if (alt.flashback.lifeCost && player.life < alt.flashback.lifeCost) {
    return false;
  }

  const cost = parseManaCost(alt.flashback.cost);
  return computeAutoTapPlanSafe(state, playerId, cost, [], card.card, 'graveyard') !== null;
}

/**
 * Cast `instanceId` from `playerId`'s graveyard using Flashback (CR 702.34a):
 * pays the flashback cost, puts the spell on `state.stack`, increments `cardsCastThisTurn`,
 * and marks it so that leaving the stack exiles it instead of returning it to the graveyard.
 */
export function castWithFlashback(
  state: GameState,
  playerId: string,
  instanceId: string,
  options?: { events?: string[] }
): { ok: boolean; error?: string; stackItem?: StackItem; events: string[] } {
  const events: string[] = options?.events ?? [];
  if (!canCastWithFlashback(state, playerId, instanceId)) {
    return { ok: false, error: 'Cannot cast this card with Flashback right now.', events };
  }

  const player = state.players.find((p) => p.id === playerId)!;
  const card = state.cards[instanceId]!;
  const fb = parseAlternateCosts(card.card.oracleText).flashback!;
  const cost = parseManaCost(fb.cost);

  const plan = computeAutoTapPlanSafe(state, playerId, cost, [], card.card, 'graveyard');
  if (!plan) {
    return { ok: false, error: `Not enough mana for Flashback ${fb.cost}.`, events };
  }

  executeTapPlan(state, player, plan.taps, events);
  const fbBeforeW = player.manaPool.W;
  const fbBeforeU = player.manaPool.U;
  const fbBeforeB = player.manaPool.B;
  const fbBeforeR = player.manaPool.R;
  const fbBeforeG = player.manaPool.G;
  const fbBeforeTotal = fbBeforeW + fbBeforeU + fbBeforeB + fbBeforeR + fbBeforeG + player.manaPool.C;
  const rem = payManaFromPoolForContext(state, player, cost, 0, 0, card.card, 'graveyard', null);
  if (!rem) {
    return { ok: false, error: 'Failed to pay Flashback mana cost.', events };
  }
  const fbAfterTotal = rem.W + rem.U + rem.B + rem.R + rem.G + rem.C;
  const fbManaSpent = Math.max(0, fbBeforeTotal - fbAfterTotal);
  const fbColorsSpent =
    (fbBeforeW > rem.W ? 1 : 0) +
    (fbBeforeU > rem.U ? 1 : 0) +
    (fbBeforeB > rem.B ? 1 : 0) +
    (fbBeforeR > rem.R ? 1 : 0) +
    (fbBeforeG > rem.G ? 1 : 0);
  player.manaPool = rem;

  if (fb.lifeCost) {
    player.life -= fb.lifeCost;
    recordTurnLifeChange(state, player.id, -fb.lifeCost);
  }

  moveCardToZone(state, instanceId, 'stack', { events });
  card.controllerId = playerId;
  setInternalTag(card, FLASHBACK_CAST_TAG, '1');
  setInternalTag(card, 'cast_mana_spent', String(fbManaSpent));
  setInternalTag(card, 'cast_colors_spent', String(fbColorsSpent));

  const compiled = compileCard(card.card);
  const stackItem: StackItem = {
    id: `stk_${state.actionSequence}_${state.stack.length + 1}_${instanceId}_flashback`,
    kind: 'spell',
    sourceInstanceId: instanceId,
    controllerId: playerId,
    cardName: card.card.name,
    card: card.card,
    targets: [],
    automationTier: compiled.tier,
    compiledEffects: compiled.effects,
    requiresManualResolution: compiled.tier === 'manual',
    createdAtTurn: state.turnNumber,
  };

  state.stack.push(stackItem);
  state.passedPriorityPlayerIds = [];
  recordTurnSpellCast(state, player.id);
  player.castSpellIdsThisTurn = [...(player.castSpellIdsThisTurn ?? []), instanceId];
  player.cardsCastThisGame[card.card.name] =
    (player.cardsCastThisGame[card.card.name] ?? 0) + 1;

  const msg = `${player.name} casts ${card.card.name} from the graveyard using Flashback (${fb.cost}).`;
  events.push(msg);
  appendLog(state, 'cast', msg, {
    actorPlayerId: playerId,
    cardName: card.card.name,
    instanceId,
  });

  fireTriggers(
    state,
    'cast_spell',
    {
      actorPlayerId: playerId,
      spellCard: card,
      spellStackItemId: stackItem.id,
      castFromZone: 'graveyard',
      manaSpent: fbManaSpent,
    },
    events
  );
  runStateBasedActions(state, events);

  return { ok: true, stackItem, events };
}

/**
 * CR 702.34a replacement effect: if a spell cast with Flashback leaves the stack
 * (whether it resolves OR is countered), exile it instead of putting it into the graveyard.
 */
export function exileIfFlashback(
  state: GameState,
  instanceId: string,
  events?: string[]
): boolean {
  const card = state.cards[instanceId];
  if (!card || !hasInternalTag(card, FLASHBACK_CAST_TAG)) return false;

  removeInternalTag(card, FLASHBACK_CAST_TAG);
  moveCardToZone(state, instanceId, 'exile', { events });

  const msg = `${card.card.name} is exiled instead of going to the graveyard (Flashback).`;
  events?.push(msg);
  appendLog(state, 'zone', msg, {
    actorPlayerId: card.ownerId,
    cardName: card.card.name,
    instanceId,
  });

  return true;
}

/**
 * Check whether `playerId` can legally cast `instanceId` from their graveyard using Escape (CR 702.138a):
 * must have at least `escape.exileCount` OTHER cards in their graveyard plus required mana.
 */
export function canCastWithEscape(
  state: GameState,
  playerId: string,
  instanceId: string
): boolean {
  if (state.status !== 'playing') return false;
  if (state.pendingChoice !== null) return false;
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) return false;
  if (state.players[state.priorityPlayerIndex]?.id !== playerId) return false;

  const gy = state.zones.graveyards[playerId] ?? [];
  const card = state.cards[instanceId];
  if (!card || card.zone !== 'graveyard' || !gy.includes(instanceId)) return false;

  const alt = parseAlternateCosts(card.card.oracleText);
  if (!alt.escape) return false;

  const otherCardsInGy = gy.filter((id) => id !== instanceId);
  if (otherCardsInGy.length < alt.escape.exileCount) return false;

  const instantSpeed = isInstant(card.card) || hasFlash(card.card);
  if (!instantSpeed) {
    const isActive = state.players[state.activePlayerIndex]?.id === playerId;
    const isMainPhase = state.step === 'precombat_main' || state.step === 'postcombat_main';
    if (!isActive || !isMainPhase || state.stack.length > 0) return false;
  }

  const cost = parseManaCost(alt.escape.cost);
  return computeAutoTapPlanSafe(state, playerId, cost, [], card.card, 'graveyard') !== null;
}

// ============================================================================
// 6. Proliferate (CR 701.27)
// ============================================================================

export interface ProliferateResult {
  proliferatedPermanents: Record<string, string[]>;
  proliferatedPlayers: string[];
  events: string[];
}

/**
 * Resolve Proliferate (CR 701.27a):
 * - Does NOT target (can choose permanents with Hexproof or Shroud).
 * - For each chosen phased-in permanent on the battlefield, adds +1 to EVERY existing real
 *   counter type (`count > 0` and not internal engine metadata). Permanents with no counters
 *   receive nothing.
 * - For each chosen alive player, adds +1 poison counter ONLY if they already have >= 1 poison
 *   counter (players with 0 poison receive nothing!).
 * - Deduplicates repeated IDs so each permanent/player is proliferated at most once.
 * - Runs State-Based Actions afterward (e.g. 10th poison counter eliminates player).
 */
export function resolveProliferate(
  state: GameState,
  playerId: string,
  targetInstanceIds: string[],
  targetPlayerIds: string[],
  options?: {
    events?: string[];
    applyCounterReplacement?: (
      baseAmount: number,
      card: CardInstance,
      counterType: string
    ) => number;
    applyPlayerCounterReplacement?: (
      baseAmount: number,
      targetPlayerId: string,
      counterType: string
    ) => number;
  }
): ProliferateResult {
  const events: string[] = options?.events ?? [];
  const proliferatedPermanents: Record<string, string[]> = {};
  const proliferatedPlayers: string[] = [];

  const uniqueInstances = Array.from(new Set(targetInstanceIds));
  const uniquePlayers = Array.from(new Set(targetPlayerIds));

  for (const id of uniqueInstances) {
    const inst = state.cards[id];
    if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) continue;

    const addedTypes: string[] = [];
    for (const [counterType, count] of Object.entries(inst.counters)) {
      if (isInternalCounterKey(counterType)) continue;
      if (count <= 0) continue;

      const delta = options?.applyCounterReplacement
        ? Math.max(0, Math.floor(options.applyCounterReplacement(1, inst, counterType)))
        : applyCounterReplacements(state, id, counterType, 1, 'effect', { actingPlayerId: playerId }).finalAmount;
      if (delta > 0) {
        inst.counters[counterType] = count + delta;
        addedTypes.push(counterType);
      }
    }

    if (addedTypes.length > 0) {
      proliferatedPermanents[id] = addedTypes;
    }
  }

  for (const pid of uniquePlayers) {
    const p = state.players.find((pl) => pl.id === pid);
    if (!p || p.eliminated) continue;
    // CR 701.27a: Only add a poison counter if the player ALREADY has at least 1 poison counter!
    if (p.poison > 0) {
      const poisonDelta = options?.applyPlayerCounterReplacement
        ? Math.max(0, Math.floor(options.applyPlayerCounterReplacement(1, pid, 'poison')))
        : applyPlayerCounterReplacements(state, pid, 'poison', 1, { actingPlayerId: playerId }).finalAmount;
      if (poisonDelta > 0) {
        p.poison += poisonDelta;
        proliferatedPlayers.push(pid);
      }
    }
  }

  const actor = state.players.find((p) => p.id === playerId);
  const permCount = Object.keys(proliferatedPermanents).length;
  const msg = `${actor?.name ?? playerId} proliferates (${permCount} permanent(s), ${proliferatedPlayers.length} player(s)).`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: playerId });

  runStateBasedActions(state, events, (deadId, deadCtrl) =>
    fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
  );

  return {
    proliferatedPermanents,
    proliferatedPlayers,
    events,
  };
}

// ============================================================================
// 7. Fight (CR 701.12)
// ============================================================================

export interface FightResult {
  fought: boolean;
  damageDealtByA: number;
  damageDealtByB: number;
  events: string[];
}

/**
 * Resolve Fight between two creatures (CR 701.12):
 * - If either permanent is missing, phased out, not on the battlefield, or not a creature,
 *   NEITHER deals damage (CR 701.12b).
 * - Both creatures simultaneously deal non-combat damage equal to their effective power
 *   (`getEffectivePowerToughness`) to each other (CR 701.12a, 701.12d).
 * - If a creature fights itself, it deals damage to itself equal to twice its power (CR 701.12c).
 * - Respects Deathtouch (only when damage > 0), Lifelink (only when damage > 0), and Indestructible.
 * - First Strike / Double Strike do NOT apply (fight is not combat damage).
 */
export function resolveFight(
  state: GameState,
  creatureAId: string,
  creatureBId: string,
  events?: string[]
): FightResult {
  const outEvents = events ?? [];
  const a = state.cards[creatureAId];
  const b = state.cards[creatureBId];

  if (
    !a ||
    !b ||
    a.zone !== 'battlefield' ||
    b.zone !== 'battlefield' ||
    isPhasedOut(a) ||
    isPhasedOut(b) ||
    !isCreature(a.card) ||
    !isCreature(b.card)
  ) {
    return { fought: false, damageDealtByA: 0, damageDealtByB: 0, events: outEvents };
  }

  const ptA = getEffectivePowerToughness(state, creatureAId);
  const ptB = getEffectivePowerToughness(state, creatureBId);
  if (!ptA || !ptB) {
    return { fought: false, damageDealtByA: 0, damageDealtByB: 0, events: outEvents };
  }

  const kwsA = getEffectiveKeywords(state, creatureAId);
  const kwsB = getEffectiveKeywords(state, creatureBId);

  const aDeathtouch = hasKeyword(kwsA, 'deathtouch');
  const aLifelink = hasKeyword(kwsA, 'lifelink');
  const bDeathtouch = hasKeyword(kwsB, 'deathtouch');
  const bLifelink = hasKeyword(kwsB, 'lifelink');

  const dmgA = Math.max(0, ptA.power);
  const dmgB = Math.max(0, ptB.power);

  // CR 701.12c: Self-fight deals twice its power to itself
  if (creatureAId === creatureBId) {
    const totalSelfDmg = dmgA * 2;
    if (totalSelfDmg > 0) {
      a.damageMarked += totalSelfDmg;
      recordCreatureDamagedBySource(state, a, creatureAId);
      if (aDeathtouch) {
        setInternalTag(a, DEATHTOUCH_DAMAGED_TAG, '1');
      }
      if (aLifelink) {
        const ctrl = state.players.find((p) => p.id === a.controllerId && !p.eliminated);
        if (ctrl) {
          const lifeRep = applyLifeChangeReplacements(state, ctrl.id, totalSelfDmg);
          if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
            ctrl.life += lifeRep.finalDelta;
            recordTurnLifeChange(state, ctrl.id, lifeRep.finalDelta);
            fireTriggers(state, 'gain_life', { actorPlayerId: ctrl.id, xValue: lifeRep.finalDelta }, outEvents);
          }
        }
      }
    }
    const msg = `${a.card.name} fights itself, dealing ${totalSelfDmg} damage to itself.`;
    outEvents.push(msg);
    appendLog(state, 'damage', msg, { cardName: a.card.name, instanceId: creatureAId });
  } else {
    // Apply simultaneous damage
    if (dmgA > 0) {
      b.damageMarked += dmgA;
      recordCreatureDamagedBySource(state, b, creatureAId);
      if (aDeathtouch) {
        setInternalTag(b, DEATHTOUCH_DAMAGED_TAG, '1');
      }
    }
    if (dmgB > 0) {
      a.damageMarked += dmgB;
      recordCreatureDamagedBySource(state, a, creatureBId);
      if (bDeathtouch) {
        setInternalTag(a, DEATHTOUCH_DAMAGED_TAG, '1');
      }
    }

    // Apply Lifelink simultaneously before SBAs (honoring CR 614 life-change replacements like Erebos / Sulfuric Vortex!)
    if (dmgA > 0 && aLifelink) {
      const ctrlA = state.players.find((p) => p.id === a.controllerId && !p.eliminated);
      if (ctrlA) {
        const lifeRep = applyLifeChangeReplacements(state, ctrlA.id, dmgA);
        if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
          ctrlA.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, ctrlA.id, lifeRep.finalDelta);
          const llMsg = `${ctrlA.name} gains ${lifeRep.finalDelta} life from ${a.card.name}'s Lifelink.`;
          outEvents.push(llMsg);
          appendLog(state, 'damage', llMsg, { actorPlayerId: ctrlA.id, cardName: a.card.name });
          fireTriggers(state, 'gain_life', { actorPlayerId: ctrlA.id, xValue: lifeRep.finalDelta }, outEvents);
        }
      }
    }
    if (dmgB > 0 && bLifelink) {
      const ctrlB = state.players.find((p) => p.id === b.controllerId && !p.eliminated);
      if (ctrlB) {
        const lifeRep = applyLifeChangeReplacements(state, ctrlB.id, dmgB);
        if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
          ctrlB.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, ctrlB.id, lifeRep.finalDelta);
          const llMsg = `${ctrlB.name} gains ${lifeRep.finalDelta} life from ${b.card.name}'s Lifelink.`;
          outEvents.push(llMsg);
          appendLog(state, 'damage', llMsg, { actorPlayerId: ctrlB.id, cardName: b.card.name });
          fireTriggers(state, 'gain_life', { actorPlayerId: ctrlB.id, xValue: lifeRep.finalDelta }, outEvents);
        }
      }
    }

    const msg = `${a.card.name} (${dmgA}) fights ${b.card.name} (${dmgB}).`;
    outEvents.push(msg);
    appendLog(state, 'damage', msg, { cardName: a.card.name, instanceId: creatureAId });
  }

  runStateBasedActions(state, outEvents, (deadId, deadCtrl) =>
    fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, outEvents)
  );

  // CR 704.5h: Deathtouch damage only destroys since the last SBA check; ensure tag is cleared on survivors
  // so an Indestructible creature losing Indestructible later this turn does not spontaneously die.
  if (state.cards[creatureAId]) {
    removeInternalTag(state.cards[creatureAId], DEATHTOUCH_DAMAGED_TAG);
  }
  if (state.cards[creatureBId]) {
    removeInternalTag(state.cards[creatureBId], DEATHTOUCH_DAMAGED_TAG);
  }

  return {
    fought: true,
    damageDealtByA: dmgA,
    damageDealtByB: dmgB,
    events: outEvents,
  };
}

// ============================================================================
// 8. Blink / Flicker (CR 400.7)
// ============================================================================

export interface BlinkResult {
  blinked: boolean;
  returnedToBattlefield: boolean;
  tokenCeasedToExist: boolean;
  newControllerId?: string;
  events: string[];
}

/**
 * Blink / Flicker a permanent (CR 400.7):
 * - Exiles the permanent (triggering LTB; tokens cease to exist in exile and do NOT return!).
 * - Immediately returns non-token cards to the battlefield under their **owner's** control
 *   (or `options.returnUnderControllerId` for "under your control" effects like Cloudshift).
 * - Resets ALL old-object state (counters, damage, permanent/temp P/T mods, granted keywords,
 *   goads, loyalty activation turn, face-down status) because it enters as a brand-new game object.
 * - Re-initializes starting loyalty counters if it is a Planeswalker and fires ETB / Landfall triggers.
 */
export function resolveBlink(
  state: GameState,
  instanceId: string,
  returnTapped = false,
  options?: { returnUnderControllerId?: string; events?: string[] }
): BlinkResult {
  const events: string[] = options?.events ?? [];
  const card = state.cards[instanceId];
  if (!card || card.zone !== 'battlefield' || isPhasedOut(card)) {
    return {
      blinked: false,
      returnedToBattlefield: false,
      tokenCeasedToExist: false,
      events,
    };
  }

  const prevControllerId = card.controllerId;
  const cardName = card.card.name;
  const ownerId = card.ownerId;
  const wasToken = card.isToken;

  // Fire LTB trigger before moving to exile
  fireTriggers(
    state,
    'leaves_battlefield',
    { sourceInstanceId: instanceId, actorPlayerId: prevControllerId },
    events
  );

  // Exile step (skipCommanderReplacement: true so blinking a Commander returns it to battlefield)
  moveCardToZone(state, instanceId, 'exile', {
    skipCommanderReplacement: true,
    events,
  });

  // CR 111.7 / 704.5d: Tokens cease to exist in exile and CANNOT return to the battlefield!
  if (wasToken || !state.cards[instanceId]) {
    const msg = `${cardName} (token) is exiled by blink and ceases to exist.`;
    events.push(msg);
    appendLog(state, 'zone', msg, {
      actorPlayerId: prevControllerId,
      cardName,
      instanceId,
    });
    runStateBasedActions(state, events);
    return {
      blinked: true,
      returnedToBattlefield: false,
      tokenCeasedToExist: true,
      events,
    };
  }

  // CR 400.7: Completely reset all old-object state before re-entering as a new game object,
  // while preserving player-scoped metadata such as Meren's `player_experience` tag.
  const exiledCard = state.cards[instanceId];
  const preservedPlayerExperience = getInternalTagValue(exiledCard, PLAYER_EXPERIENCE_TAG);
  exiledCard.counters = {};
  exiledCard.damageMarked = 0;
  exiledCard.powerMod = 0;
  exiledCard.toughnessMod = 0;
  exiledCard.tempPowerMod = 0;
  exiledCard.tempToughnessMod = 0;
  exiledCard.grantedKeywords = [];
  exiledCard.tempGrantedKeywords = [];
  exiledCard.cantUntapNextUntap = false;
  exiledCard.faceDown = false;
  exiledCard.attachedTo = undefined;
  exiledCard.notes = undefined;
  if (preservedPlayerExperience !== null) {
    setInternalTag(exiledCard, PLAYER_EXPERIENCE_TAG, preservedPlayerExperience);
  }

  // Default: return under OWNER'S control ("under its owner's control")
  const returnControllerId = options?.returnUnderControllerId ?? ownerId;

  moveCardToZone(state, instanceId, 'battlefield', {
    toOwnerId: returnControllerId,
    tapped: returnTapped,
    events,
    onEnteredBattlefield: (enteredId) => {
      const entered = state.cards[enteredId];
      if (entered && isPlaneswalker(entered.card)) {
        state.cards[enteredId] = initPlaneswalkerCounters(entered);
      }
      fireTriggers(state, 'etb', { sourceInstanceId: enteredId }, events);
      if (entered && isLand(entered.card)) {
        fireTriggers(state, 'landfall', { sourceInstanceId: enteredId }, events);
      }
    },
  });

  const controller = state.players.find((p) => p.id === returnControllerId);
  const msg = `${cardName} is blinked and returns to the battlefield${returnTapped ? ' tapped' : ''} under ${controller?.name ?? returnControllerId}'s control.`;
  events.push(msg);
  appendLog(state, 'zone', msg, {
    actorPlayerId: returnControllerId,
    cardName,
    instanceId,
  });

  // Clean up any Auras that were detached when this permanent left the battlefield
  runStateBasedActions(state, events, (deadId, deadCtrl) =>
    fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
  );

  return {
    blinked: true,
    returnedToBattlefield: true,
    tokenCeasedToExist: false,
    newControllerId: returnControllerId,
    events,
  };
}

// ============================================================================
// 9. Populate (CR 701.30)
// ============================================================================

export interface PopulateResult {
  populated: boolean;
  createdInstanceId?: string;
  events: string[];
}

/**
 * Resolve Populate (CR 701.30a):
 * Choose a phased-in creature token you control on the battlefield and create a token copy of it
 * (copying only copiable base values per CR 707.2 — NOT counters, damage, or temp buffs).
 */
export function resolvePopulate(
  state: GameState,
  playerId: string,
  tokenInstanceId?: string,
  events?: string[]
): PopulateResult {
  const outEvents = events ?? [];
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) {
    return { populated: false, events: outEvents };
  }

  let sourceToken: CardInstance | undefined;
  if (tokenInstanceId) {
    const candidate = state.cards[tokenInstanceId];
    if (
      candidate &&
      candidate.zone === 'battlefield' &&
      candidate.controllerId === playerId &&
      candidate.isToken &&
      isCreature(candidate.card) &&
      !isPhasedOut(candidate)
    ) {
      sourceToken = candidate;
    }
  } else {
    for (const id of state.zones.battlefield) {
      const candidate = state.cards[id];
      if (
        candidate &&
        candidate.controllerId === playerId &&
        candidate.isToken &&
        isCreature(candidate.card) &&
        !isPhasedOut(candidate)
      ) {
        sourceToken = candidate;
        break;
      }
    }
  }

  if (!sourceToken) {
    return { populated: false, events: outEvents };
  }

  const newId = nextMechanicTokenId(state, 'pop');
  const basePower = parseInt(sourceToken.card.power ?? '0', 10) || 0;
  const baseToughness = parseInt(sourceToken.card.toughness ?? '0', 10) || 0;

  const tokenCopy = createTokenCardInstance({
    instanceId: newId,
    controllerId: playerId,
    name: sourceToken.card.name,
    power: basePower,
    toughness: baseToughness,
    colors: [...sourceToken.card.colors],
    typeLine: sourceToken.card.typeLine,
    keywords: [...sourceToken.card.keywords],
    tapped: false,
    turnNumber: state.turnNumber,
  });
  tokenCopy.card = { ...tokenCopy.card, oracleText: sourceToken.card.oracleText };

  state.cards[newId] = tokenCopy;
  state.zones.battlefield.push(newId);
  recordTokensCreatedThisTurn(state, playerId, 1);

  const msg = `${player.name} populates ${sourceToken.card.name}, creating a token copy.`;
  outEvents.push(msg);
  appendLog(state, 'zone', msg, {
    actorPlayerId: playerId,
    cardName: sourceToken.card.name,
    instanceId: newId,
  });

  fireTriggers(state, 'etb', { sourceInstanceId: newId }, outEvents);
  runStateBasedActions(state, outEvents);

  return { populated: true, createdInstanceId: newId, events: outEvents };
}

// ============================================================================
// 10. Phasing (CR 702.26)
// ============================================================================

export interface PhaseResult {
  phasedOutIds: string[];
  indirectlyPhasedOutIds: string[];
  events: string[];
}

export interface PhaseInResult {
  phasedInIds: string[];
  phasedOutKeywordIds: string[];
  events: string[];
}

/** Returns true if `card` is currently phased out (either directly or indirectly). */
export function isPhasedOut(card: CardInstance): boolean {
  return hasInternalTag(card, PHASED_OUT_TAG);
}

/** Returns true if `card` phased out indirectly by being attached to another phasing permanent. */
export function isIndirectlyPhasedOut(card: CardInstance): boolean {
  return getInternalTagValue(card, PHASED_OUT_TAG) === PHASED_OUT_INDIRECT;
}

function removeFromCombat(state: GameState, instanceId: string): void {
  // CR 509.1h / 510.1c: sba.ts removePermanentFromCombat removes `instanceId` from attackers/blockers
  // while intentionally preserving `atk.blocked = true` when a blocker phases out!
  removePermanentFromCombat(state, instanceId);
  if (state.combat.attackers.length === 0) {
    state.combat.active = false;
  }
}

/**
 * Phase out a single permanent (CR 702.26b, 702.26d, 702.26f):
 * - Does NOT change zones (stays on battlefield, NEVER triggers LTB/ETB).
 * - Preserves ALL counters, tokens, tapped state, damage, and attachments.
 * - Any Auras/Equipment attached to it phase out INDIRECTLY at the same time (CR 702.26f).
 * - Removes the permanent from combat if it was attacking or blocking (CR 506.4).
 */
export function phaseOutPermanent(
  state: GameState,
  instanceId: string,
  options?: { events?: string[] }
): PhaseResult {
  const events: string[] = options?.events ?? [];
  const card = state.cards[instanceId];
  if (!card || card.zone !== 'battlefield' || isPhasedOut(card)) {
    return { phasedOutIds: [], indirectlyPhasedOutIds: [], events };
  }

  setInternalTag(card, PHASED_OUT_TAG, PHASED_OUT_DIRECT);
  card.phasedOut = true;
  removeFromCombat(state, instanceId);

  const phasedOutIds = [instanceId];
  const indirectlyPhasedOutIds: string[] = [];

  // CR 702.26f: Attached Auras, Equipment, and Fortifications phase out indirectly with host (transitively).
  const phasedSet = new Set<string>([instanceId]);
  let foundNew = true;
  while (foundNew) {
    foundNew = false;
    for (const bfId of state.zones.battlefield) {
      const other = state.cards[bfId];
      if (!other || phasedSet.has(bfId) || isPhasedOut(other)) continue;
      if (other.attachedTo && phasedSet.has(other.attachedTo)) {
        setInternalTag(other, PHASED_OUT_TAG, PHASED_OUT_INDIRECT);
        other.phasedOut = true;
        phasedSet.add(bfId);
        indirectlyPhasedOutIds.push(bfId);
        foundNew = true;
      }
    }
  }

  const publicLabel = card.faceDown ? 'Face-down permanent' : card.card.name;
  const msg = `${publicLabel} phases out${indirectlyPhasedOutIds.length > 0 ? ` (with ${indirectlyPhasedOutIds.length} attached permanent(s))` : ''}.`;
  events.push(msg);
  appendLog(state, 'ability', msg, {
    actorPlayerId: card.controllerId,
    cardName: card.faceDown ? undefined : card.card.name,
    instanceId,
  });

  return { phasedOutIds, indirectlyPhasedOutIds, events };
}

/**
 * Phase out ALL phased-in permanents controlled by `playerId` (e.g. Teferi's Protection).
 * Opponent-controlled Auras/Equipment attached to those permanents phase out indirectly.
 * Tokens survive, counters and attachments are preserved, and ZERO LTB/ETB triggers fire!
 */
export function phaseOutPlayerBoard(
  state: GameState,
  playerId: string,
  events?: string[]
): PhaseResult {
  const outEvents = events ?? [];
  const phasedOutIds: string[] = [];
  const indirectlyPhasedOutIds: string[] = [];

  // Snapshot all phased-in permanents currently controlled by playerId first
  const targets: string[] = [];
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (inst && inst.controllerId === playerId && !isPhasedOut(inst)) {
      targets.push(id);
    }
  }

  // Mark all controlled permanents directly phased out first so controlled attachments
  // on controlled hosts are marked DIRECT rather than INDIRECT (CR 702.26f).
  for (const id of targets) {
    const inst = state.cards[id];
    if (!inst) continue;
    setInternalTag(inst, PHASED_OUT_TAG, PHASED_OUT_DIRECT);
    inst.phasedOut = true;
    removeFromCombat(state, id);
    phasedOutIds.push(id);
  }

  // Phase out any remaining (e.g. opponent-controlled) attachments on those permanents indirectly (transitively)
  const targetSet = new Set(targets);
  let foundIndirect = true;
  while (foundIndirect) {
    foundIndirect = false;
    for (const id of state.zones.battlefield) {
      const inst = state.cards[id];
      if (!inst || isPhasedOut(inst)) continue;
      if (inst.attachedTo && targetSet.has(inst.attachedTo)) {
        setInternalTag(inst, PHASED_OUT_TAG, PHASED_OUT_INDIRECT);
        inst.phasedOut = true;
        targetSet.add(id);
        indirectlyPhasedOutIds.push(id);
        foundIndirect = true;
      }
    }
  }

  const player = state.players.find((p) => p.id === playerId);
  const msg = `${player?.name ?? playerId}'s board phases out (${phasedOutIds.length} permanent(s)).`;
  outEvents.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: playerId });

  return { phasedOutIds, indirectlyPhasedOutIds, events: outEvents };
}

/**
 * Untap-step phasing turn-based action (CR 502.1 & CR 702.26a):
 * Simultaneously:
 * 1. All phased-in permanents with the Phasing keyword controlled by `playerId` phase OUT.
 * 2. All directly phased-out permanents controlled by `playerId` phase IN, along with any
 *    permanents that phased out indirectly while attached to them (CR 702.26g).
 * NEVER triggers ETB or LTB, NEVER gives summoning sickness, and preserves all counters/tokens!
 */
export function phaseInPlayerBoard(
  state: GameState,
  playerId: string,
  events?: string[]
): PhaseInResult {
  const outEvents = events ?? [];

  // Take snapshots BEFORE mutating so phasing-out and phasing-in happen simultaneously!
  const toPhaseOut: string[] = [];
  const toPhaseInDirect: string[] = [];

  // Lazily evaluate CR 613 battlefield layers AT MOST ONCE (prevents N full evaluations per untap step!)
  let phaseLayerMap: ReturnType<typeof evaluateContinuousEffects> | null | undefined;
  const getPhaseLayerMap = () => {
    if (phaseLayerMap === undefined) {
      phaseLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    }
    return phaseLayerMap;
  };

  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || inst.controllerId !== playerId) continue;

    if (!isPhasedOut(inst)) {
      const kws = getEffectiveKeywords(state, id, getPhaseLayerMap());
      if (hasKeyword(kws, 'phasing')) {
        toPhaseOut.push(id);
      }
    } else if (
      getInternalTagValue(inst, PHASED_OUT_TAG) === PHASED_OUT_DIRECT ||
      (inst.phasedOut === true && getInternalTagValue(inst, PHASED_OUT_TAG) !== PHASED_OUT_INDIRECT)
    ) {
      toPhaseInDirect.push(id);
    }
    // Note: INDIRECTly phased-out permanents do NOT phase in on their own!
  }

  const phasedInIds: string[] = [];
  const phasedOutKeywordIds: string[] = [];

  if (toPhaseInDirect.length > 0) {
    // Phase in directly phased-out permanents and their indirectly phased-out attachments
    const phasedInHostSet = new Set(toPhaseInDirect);
    for (const id of toPhaseInDirect) {
      const inst = state.cards[id];
      if (!inst) continue;
      removeInternalTag(inst, PHASED_OUT_TAG);
      delete inst.counters['__phased_out'];
      delete inst.counters['phased_out'];
      inst.phasedOut = undefined;
      phasedInIds.push(id);
    }

    // CR 702.26g: Indirectly phased-out attachments phase in simultaneously with their host (transitively)
    let foundAttached = true;
    while (foundAttached) {
      foundAttached = false;
      for (const id of state.zones.battlefield) {
        const inst = state.cards[id];
        if (!inst || !isIndirectlyPhasedOut(inst)) continue;
        if (inst.attachedTo && phasedInHostSet.has(inst.attachedTo)) {
          removeInternalTag(inst, PHASED_OUT_TAG);
          delete inst.counters['__phased_out'];
          delete inst.counters['phased_out'];
          inst.phasedOut = undefined;
          phasedInHostSet.add(id);
          phasedInIds.push(id);
          foundAttached = true;
        }
      }
    }
  }

  // Phase out permanents with the Phasing keyword (and their attachments indirectly)
  for (const id of toPhaseOut) {
    const res = phaseOutPermanent(state, id, { events: outEvents });
    phasedOutKeywordIds.push(...res.phasedOutIds);
  }

  if (phasedInIds.length > 0) {
    const player = state.players.find((p) => p.id === playerId);
    const msg = `${player?.name ?? playerId}'s board phases in (${phasedInIds.length} permanent(s)).`;
    outEvents.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: playerId });
  }

  return { phasedInIds, phasedOutKeywordIds, events: outEvents };
}

// ============================================================================
// 11. Standard Artifact Token Abilities (CR 111.10: Clue, Food, Blood, Treasure)
// ============================================================================

export type StandardArtifactTokenKind = 'clue' | 'food' | 'blood' | 'treasure';

export interface ActivateStandardTokenOptions {
  /** Color of mana to add when activating a Treasure token (must be W, U, B, R, or G — never C!). */
  manaColorChoice?: ManaColor;
  /** Instance ID of the card in hand to discard when activating a Blood token. */
  discardInstanceId?: string;
  events?: string[];
}

export interface ActivateStandardTokenResult {
  ok: boolean;
  error?: string;
  tokenKind?: StandardArtifactTokenKind;
  manaAdded?: ColorSymbol;
  lifeGained?: number;
  cardsDrawn?: number;
  events: string[];
}

const VALID_COLOR_SYMBOLS = new Set<string>(['W', 'U', 'B', 'R', 'G']);

/** Detect whether a CardData represents a Clue, Food, Blood, or Treasure artifact. */
export function detectStandardTokenKind(card: CardData): StandardArtifactTokenKind | null {
  const typeLower = card.typeLine.toLowerCase();
  const nameLower = card.name.trim().toLowerCase();
  const isArt = typeLower.includes('artifact');
  if (!isArt) return null;

  if (typeLower.includes('treasure') || nameLower === 'treasure') return 'treasure';
  if (typeLower.includes('clue') || nameLower === 'clue') return 'clue';
  if (typeLower.includes('food') || nameLower === 'food') return 'food';
  if (typeLower.includes('blood') || nameLower === 'blood') return 'blood';
  return null;
}

/**
 * Create a standard predefined MTG artifact token (CR 111.10: Treasure, Clue, Food, or Blood)
 * directly on the battlefield under `controllerId`'s control.
 */
export function createStandardArtifactToken(
  state: GameState,
  controllerId: string,
  kind: StandardArtifactTokenKind,
  options?: { tapped?: boolean; events?: string[] }
): CardInstance {
  const defs: Record<
    StandardArtifactTokenKind,
    { name: string; typeLine: string; oracleText: string; producedMana?: ManaColor[] }
  > = {
    treasure: {
      name: 'Treasure',
      typeLine: 'Token Artifact — Treasure',
      oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.',
      producedMana: ['W', 'U', 'B', 'R', 'G'],
    },
    clue: {
      name: 'Clue',
      typeLine: 'Token Artifact — Clue',
      oracleText: '{2}, Sacrifice this artifact: Draw a card.',
    },
    food: {
      name: 'Food',
      typeLine: 'Token Artifact — Food',
      oracleText: '{2}, {T}, Sacrifice this artifact: You gain 3 life.',
    },
    blood: {
      name: 'Blood',
      typeLine: 'Token Artifact — Blood',
      oracleText: '{1}, {T}, Discard a card, Sacrifice this artifact: Draw a card.',
    },
  };

  const def = defs[kind];
  const id = nextMechanicTokenId(state, `tok_${kind}`);
  const inst = createTokenCardInstance({
    instanceId: id,
    controllerId,
    name: def.name,
    power: 0,
    toughness: 0,
    colors: [],
    typeLine: def.typeLine,
    tapped: Boolean(options?.tapped),
    turnNumber: state.turnNumber,
  });
  inst.card = {
    ...inst.card,
    oracleText: def.oracleText,
    producedMana: def.producedMana ? [...def.producedMana] : undefined,
  };

  state.cards[id] = inst;
  state.zones.battlefield.push(id);
  recordTokensCreatedThisTurn(state, controllerId, 1);

  const player = state.players.find((p) => p.id === controllerId);
  const msg = `${player?.name ?? controllerId} creates a ${def.name} token.`;
  options?.events?.push(msg);
  appendLog(state, 'zone', msg, {
    actorPlayerId: controllerId,
    cardName: def.name,
    instanceId: id,
  });

  return inst;
}

/**
 * Activate a predefined Artifact token ability (CR 111.10):
 * - **Treasure**: `{T}, Sacrifice: Add one mana of any color` (W/U/B/R/G; mana ability).
 * - **Clue**: `{2}, Sacrifice: Draw a card` (does NOT require tapping!).
 * - **Food**: `{2}, {T}, Sacrifice: You gain 3 life` (requires tapping!).
 * - **Blood**: `{1}, {T}, Discard a card, Sacrifice: Draw a card` (requires tapping + hand card!).
 */
export function activateStandardTokenAbility(
  state: GameState,
  playerId: string,
  instanceId: string,
  options?: ActivateStandardTokenOptions
): ActivateStandardTokenResult {
  const events: string[] = options?.events ?? [];
  if (state.status !== 'playing') {
    return { ok: false, error: 'Abilities can only be activated during active gameplay.', events };
  }

  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) {
    return { ok: false, error: 'Player is not active in the game.', events };
  }

  const inst = state.cards[instanceId];
  if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) {
    return { ok: false, error: 'Artifact is not on the battlefield.', events };
  }
  if (inst.controllerId !== playerId) {
    return { ok: false, error: `You do not control ${inst.card.name}.`, events };
  }

  let kind = detectStandardTokenKind(inst.card);
  // Ragost, Deft Gastronaut: Artifacts you control are Foods and have "{2}, {T}, Sacrifice this artifact: You gain 3 life."
  if (!kind && inst.card.typeLine.toLowerCase().includes('artifact')) {
    const hasRagost = state.zones.battlefield.some((bfId) => {
      const p = state.cards[bfId];
      return Boolean(
        p &&
          !isPhasedOut(p) &&
          !p.faceDown &&
          p.controllerId === playerId &&
          p.card.name.trim().toLowerCase() === 'ragost, deft gastronaut'
      );
    });
    if (hasRagost) kind = 'food';
  }
  if (!kind) {
    return { ok: false, error: `${inst.card.name} is not a Treasure, Clue, Food, or Blood artifact.`, events };
  }

  // Non-mana activated token abilities (Clue, Food, Blood) require priority (CR 117.1b);
  // Treasure is a mana ability (CR 605.1a).
  if (kind !== 'treasure') {
    if (state.pendingChoice !== null) {
      return { ok: false, error: 'Cannot activate ability while a pending choice is open.', events };
    }
    const priorityPlayer = state.players[state.priorityPlayerIndex];
    if (!priorityPlayer || priorityPlayer.id !== playerId) {
      return { ok: false, error: `You do not have priority to activate ${inst.card.name}.`, events };
    }
  }

  const requiresTap = kind === 'treasure' || kind === 'food' || kind === 'blood';
  if (requiresTap) {
    if (inst.tapped) {
      return { ok: false, error: `${inst.card.name} is already tapped.`, events };
    }
    if (
      isCreature(inst.card) &&
      inst.summoningSick &&
      !hasKeyword(getEffectiveKeywords(state, instanceId), 'haste')
    ) {
      return { ok: false, error: `${inst.card.name} has summoning sickness and cannot tap.`, events };
    }
  }

  const sacrificeToken = () => {
    const wasCreature = isCreature(inst.card);
    moveCardToZone(state, instanceId, 'graveyard', {
      events,
      onDied: wasCreature
        ? (deadId, deadCtrl) =>
            fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
        : undefined,
    });
  };

  // --- TREASURE: {T}, Sacrifice: Add 1 mana of any color (CR 111.10a / CR 605.1a) ---
  if (kind === 'treasure') {
    const requested = options?.manaColorChoice ?? 'G';
    if (!VALID_COLOR_SYMBOLS.has(requested)) {
      return {
        ok: false,
        error: `Treasure can only add colored mana (W, U, B, R, or G), not "${requested}".`,
        events,
      };
    }
    const chosenColor = requested as ColorSymbol;
    inst.tapped = true;
    sacrificeToken();
    player.manaPool[chosenColor] += 1;

    const msg = `${player.name} sacrifices ${inst.card.name} to add {${chosenColor}}.`;
    events.push(msg);
    appendLog(state, 'ability', msg, {
      actorPlayerId: playerId,
      cardName: inst.card.name,
      instanceId,
    });

    return { ok: true, tokenKind: 'treasure', manaAdded: chosenColor, events };
  }

  // --- CLUE: {2}, Sacrifice: Draw 1 card (CR 111.10f — NO tap required!) ---
  if (kind === 'clue') {
    const cost = parseManaCost('{2}');
    const clueCtx: ManaAbilitySpendContext = { sourceCard: inst.card, isEquip: false, isArtifactSource: isActiveArtifact(inst) };
    const plan = computeAutoTapPlanSafe(state, playerId, cost, [instanceId], null, null, clueCtx);
    if (!plan) {
      return { ok: false, error: 'Not enough mana to pay {2} for Clue.', events };
    }
    executeTapPlan(state, player, plan.taps, events);
    const rem = payManaFromPoolForContext(state, player, cost, 0, 0, null, null, clueCtx);
    if (!rem) {
      return { ok: false, error: 'Failed to pay {2} for Clue.', events };
    }
    player.manaPool = rem;
    sacrificeToken();

    const msg = `${player.name} pays {2} and sacrifices ${inst.card.name} to draw a card.`;
    events.push(msg);
    appendLog(state, 'ability', msg, {
      actorPlayerId: playerId,
      cardName: inst.card.name,
      instanceId,
    });

    drawCardsForPlayer(state, playerId, 1, events);
    runStateBasedActions(state, events);
    return { ok: true, tokenKind: 'clue', cardsDrawn: 1, events };
  }

  // --- FOOD: {2}, {T}, Sacrifice: Gain 3 life (CR 111.10b) ---
  if (kind === 'food') {
    const cost = parseManaCost('{2}');
    const foodCtx: ManaAbilitySpendContext = { sourceCard: inst.card, isEquip: false, isArtifactSource: isActiveArtifact(inst) };
    const plan = computeAutoTapPlanSafe(state, playerId, cost, [instanceId], null, null, foodCtx);
    if (!plan) {
      return { ok: false, error: 'Not enough mana to pay {2} for Food.', events };
    }
    executeTapPlan(state, player, plan.taps, events);
    const rem = payManaFromPoolForContext(state, player, cost, 0, 0, null, null, foodCtx);
    if (!rem) {
      return { ok: false, error: 'Failed to pay {2} for Food.', events };
    }
    player.manaPool = rem;
    inst.tapped = true;
    sacrificeToken();

    const lifeRep = applyLifeChangeReplacements(state, player.id, 3);
    const gained = !lifeRep.blocked && lifeRep.finalDelta > 0 ? lifeRep.finalDelta : 0;
    if (gained > 0) {
      player.life += gained;
      recordTurnLifeChange(state, player.id, gained);
    }
    const msg =
      gained > 0
        ? `${player.name} pays {2} and sacrifices ${inst.card.name} to gain ${gained} life (life: ${player.life}).`
        : `${player.name} pays {2} and sacrifices ${inst.card.name}, but life gain is prevented.`;
    events.push(msg);
    appendLog(state, 'ability', msg, {
      actorPlayerId: playerId,
      cardName: inst.card.name,
      instanceId,
    });

    if (gained > 0) {
      fireTriggers(state, 'gain_life', { actorPlayerId: playerId, xValue: gained }, events);
    }
    runStateBasedActions(state, events);
    return { ok: true, tokenKind: 'food', lifeGained: gained, events };
  }

  // --- BLOOD: {1}, {T}, Discard a card, Sacrifice: Draw 1 card (CR 111.10g) ---
  const hand = state.zones.hands[playerId] ?? [];
  if (hand.length === 0) {
    return { ok: false, error: 'Cannot activate Blood token: you have no cards in hand to discard.', events };
  }
  const discardId = options?.discardInstanceId;
  if (!discardId || !hand.includes(discardId) || state.cards[discardId]?.zone !== 'hand') {
    return { ok: false, error: 'Blood token requires discarding a valid card from your hand.', events };
  }

  const cost = parseManaCost('{1}');
  const bloodCtx: ManaAbilitySpendContext = { sourceCard: inst.card, isEquip: false, isArtifactSource: isActiveArtifact(inst) };
  const plan = computeAutoTapPlanSafe(state, playerId, cost, [instanceId], null, null, bloodCtx);
  if (!plan) {
    return { ok: false, error: 'Not enough mana to pay {1} for Blood.', events };
  }

  executeTapPlan(state, player, plan.taps, events);
  const rem = payManaFromPoolForContext(state, player, cost, 0, 0, null, null, bloodCtx);
  if (!rem) {
    return { ok: false, error: 'Failed to pay {1} for Blood.', events };
  }
  player.manaPool = rem;
  inst.tapped = true;

  const discardedName = state.cards[discardId]?.card.name ?? discardId;
  // Costs paid before draw: discard chosen card + sacrifice Blood token
  moveCardToZone(state, discardId, 'graveyard', { events });
  sacrificeToken();

  const msg = `${player.name} pays {1}, discards ${discardedName}, and sacrifices ${inst.card.name} to draw a card.`;
  events.push(msg);
  appendLog(state, 'ability', msg, {
    actorPlayerId: playerId,
    cardName: inst.card.name,
    instanceId,
  });

  drawCardsForPlayer(state, playerId, 1, events);
  runStateBasedActions(state, events);
  return { ok: true, tokenKind: 'blood', cardsDrawn: 1, events };
}

// ============================================================================
// 12. Goad (CR 701.38)
// ============================================================================

export interface GoadResult {
  goaded: boolean;
  alreadyGoadedByPlayer: boolean;
  events: string[];
}

export interface GoadConstraints {
  isGoaded: boolean;
  /** True when the creature is goaded AND legally able to attack an alive opponent. */
  mustAttack: boolean;
  /** All players currently goading this creature. */
  goadedByPlayerIds: string[];
  /** Goaders that MUST NOT be attacked because another legal opponent exists. */
  forbiddenDefendingPlayerIds: string[];
  /** Valid players this creature must attack (non-goader opponents if any exist, else all alive opponents). */
  requiredDefendingPlayerIds: string[];
  /** True when at least one non-goader alive opponent exists (CR 701.38b: must attack a player, not a planeswalker). */
  mustAttackPlayerNotPlaneswalker: boolean;
}

function getRawGoadEntries(card: CardInstance): Array<{ goaderId: string; etbTurn: number }> {
  const raw = getInternalTagValue(card, GOAD_TAG);
  if (!raw) return [];
  const currentEtbTurn = card.enteredBattlefieldTurn ?? 0;
  const entries: Array<{ goaderId: string; etbTurn: number }> = [];
  for (const token of raw.split(',')) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const atIdx = trimmed.lastIndexOf('@');
    if (atIdx !== -1) {
      const goaderId = trimmed.slice(0, atIdx);
      const etbTurn = parseInt(trimmed.slice(atIdx + 1), 10);
      if (goaderId && etbTurn === currentEtbTurn) {
        entries.push({ goaderId, etbTurn });
      }
    } else {
      entries.push({ goaderId: trimmed, etbTurn: currentEtbTurn });
    }
  }
  return entries;
}

function setRawGoadEntries(
  card: CardInstance,
  entries: Array<{ goaderId: string; etbTurn: number }>
): void {
  if (entries.length === 0) {
    removeInternalTag(card, GOAD_TAG);
  } else {
    setInternalTag(
      card,
      GOAD_TAG,
      entries.map((e) => `${e.goaderId}@${e.etbTurn}`).join(',')
    );
  }
}

/**
 * Mark `instanceId` as goaded by `goadedByPlayerId` until `goadedByPlayerId`'s next turn (CR 701.38).
 * Multiple players can goad the same creature; the same player goading it again is idempotent (CR 701.38d).
 */
export function goadCreature(
  state: GameState,
  instanceId: string,
  goadedByPlayerId: string,
  events?: string[]
): GoadResult {
  const outEvents = events ?? [];
  const card = state.cards[instanceId];
  const goader = state.players.find((p) => p.id === goadedByPlayerId);
  if (!card || card.zone !== 'battlefield' || isPhasedOut(card) || !goader) {
    return { goaded: false, alreadyGoadedByPlayer: false, events: outEvents };
  }
  const layerChars = hasActiveLayerEffects(state, instanceId)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true, includeInstanceIds: [instanceId] })[instanceId]
    : undefined;
  const isCreatureNow = layerChars ? layerChars.isCreature : isActiveCreature(card, state.turnNumber);
  if (!isCreatureNow) {
    return { goaded: false, alreadyGoadedByPlayer: false, events: outEvents };
  }

  const entries = getRawGoadEntries(card);
  const already = entries.some((e) => e.goaderId === goadedByPlayerId);
  if (!already) {
    entries.push({ goaderId: goadedByPlayerId, etbTurn: card.enteredBattlefieldTurn ?? 0 });
    setRawGoadEntries(card, entries);

    const msg = `${goader.name} goads ${card.card.name}.`;
    outEvents.push(msg);
    appendLog(state, 'ability', msg, {
      actorPlayerId: goadedByPlayerId,
      cardName: card.card.name,
      instanceId,
    });
  }

  return { goaded: true, alreadyGoadedByPlayer: already, events: outEvents };
}

/**
 * Clear goad designations created by `goaderPlayerId` when `goaderPlayerId`'s next turn begins (CR 701.38a).
 */
export function clearExpiredGoadsForPlayer(state: GameState, goaderPlayerId: string): void {
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst) continue;
    const entries = getRawGoadEntries(inst);
    const remaining = entries.filter((e) => e.goaderId !== goaderPlayerId);
    if (remaining.length !== entries.length) {
      setRawGoadEntries(inst, remaining);
    }
  }
}

/**
 * Compute live Goad combat constraints for `instanceId` under CR 701.38b–c & CR 508.1d:
 * - Must attack if able (not tapped, no Defender, not summoning sick unless Haste, not phased out).
 * - Must attack a player other than each goader if able (cannot attack a Planeswalker instead if
 *   a non-goader player is available).
 * - If ALL alive opponents have goaded it (e.g. 1v1 game), it MUST still attack an opponent
 *   (satisfying the "attacks if able" requirement).
 */
export function getGoadConstraints(
  state: GameState,
  instanceId: string,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): GoadConstraints {
  const empty: GoadConstraints = {
    isGoaded: false,
    mustAttack: false,
    goadedByPlayerIds: [],
    forbiddenDefendingPlayerIds: [],
    requiredDefendingPlayerIds: [],
    mustAttackPlayerNotPlaneswalker: false,
  };

  const inst = state.cards[instanceId];
  if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) {
    return empty;
  }

  const goadedByPlayerIds = getRawGoadEntries(inst).map((e) => e.goaderId);

  if (goadedByPlayerIds.length === 0) {
    return empty;
  }

  // CR 701.38b / 508.1d: A goaded permanent that transformed/flipped into a non-creature
  // (e.g. Rune-Tail, Kitsune Ascendant -> Rune-Tail's Essence) or lost Creature type in Layer 4
  // (e.g. Song of the Dryads / Imprisoned in the Moon) is NOT a creature and cannot be forced to attack.
  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state, instanceId)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const layerChar = layerMap?.[instanceId];
  const isCurrentlyCreature = layerChar
    ? layerChar.isCreature && isActiveCreature(inst, state.turnNumber)
    : isActiveCreature(inst, state.turnNumber);
  if (!isCurrentlyCreature) {
    return empty;
  }

  const aliveOpponents = state.players
    .filter((p) => p.id !== inst.controllerId && !p.eliminated)
    .map((p) => p.id);

  const kws = getEffectiveKeywords(state, instanceId, layerMap);
  // CR 508.1c / 508.1d: A creature prevented from attacking (Pacifism, Arrest, "~ can't attack") cannot satisfy Goad's
  // "attacks each combat if able" requirement — never force an illegal attack or deadlock the combat step!
  let preventedFromAttacking = false;
  if (!inst.faceDown && !layerChar?.abilitiesRemoved) {
    const face =
      inst.card.cardFaces && inst.card.cardFaces.length > 0
        ? inst.card.cardFaces[inst.activeFaceIndex ?? 0] ?? inst.card.cardFaces[0]
        : null;
    const activeOracle = (face?.oracleText ?? inst.card.oracleText ?? '').replace(/\([^)]*\)/g, '');
    const activeName = (face?.name ?? inst.card.name).trim();
    const shortName = activeName.includes(',') ? activeName.split(',')[0].trim() : '';
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const subjParts = [esc(activeName), 'this\\s+creature', 'this\\s+permanent', 'it', '~'];
    if (shortName.length >= 3 && shortName !== activeName) subjParts.push(esc(shortName));
    const selfCantAtkRe = new RegExp(`^(?:${subjParts.join('|')})\\s+can't\\s+attack(?:\\s+or\\s+block)?\\.?$`, 'i');
    for (const rawLine of activeOracle.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /\bunless\b|\balone\b|\bif\b|\bas\s+long\s+as\b/i.test(line)) continue;
      if (selfCantAtkRe.test(line)) {
        preventedFromAttacking = true;
        break;
      }
    }
  }
  if (!preventedFromAttacking) {
    for (const bfId of state.zones.battlefield) {
      const att = state.cards[bfId];
      if (!att || att.faceDown || isPhasedOut(att) || att.attachedTo !== inst.instanceId) continue;
      if (layerMap?.[bfId]?.abilitiesRemoved) continue;
      const attFace =
        att.card.cardFaces && att.card.cardFaces.length > 0
          ? att.card.cardFaces[att.activeFaceIndex ?? 0] ?? att.card.cardFaces[0]
          : null;
      const attOracle = (attFace?.oracleText ?? att.card.oracleText ?? '').replace(/\([^)]*\)/g, '');
      for (const rawLine of attOracle.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || /\bunless\b|\balone\b|\bif\b|\bas\s+long\s+as\b/i.test(line)) continue;
        if (/(?:enchanted|equipped)\s+creature\s+can't\s+attack\b/i.test(line)) {
          preventedFromAttacking = true;
          break;
        }
      }
      if (preventedFromAttacking) break;
    }
  }

  if (!preventedFromAttacking) {
    // Magus of the Moat: "Creatures without flying can't attack."
    const hasMagusOfTheMoat = state.zones.battlefield.some((bfId) => {
      const p = state.cards[bfId];
      return Boolean(
        p &&
          !p.faceDown &&
          !isPhasedOut(p) &&
          !layerMap?.[bfId]?.abilitiesRemoved &&
          (layerMap?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase() === 'magus of the moat'
      );
    });
    if (hasMagusOfTheMoat && !hasKeyword(kws, 'flying')) {
      preventedFromAttacking = true;
    }
  }
  if (!preventedFromAttacking && !inst.faceDown && !layerChar?.abilitiesRemoved) {
    // Lovestruck Beast: "This creature can't attack unless you control a 1/1 creature."
    const nLow = (layerChar?.activeName ?? inst.card.name).trim().toLowerCase();
    if (nLow === 'lovestruck beast' || nLow === "lovestruck beast // heart's desire") {
      const hasOneOne = state.zones.battlefield.some((bfId) => {
        const p = state.cards[bfId];
        if (!p || isPhasedOut(p) || p.controllerId !== inst.controllerId) return false;
        const isCrea = layerMap?.[bfId] ? layerMap[bfId].isCreature : isActiveCreature(p, state.turnNumber);
        if (!isCrea) return false;
        const pt = getEffectivePowerToughness(state, bfId, layerMap);
        return Boolean(pt && pt.power === 1 && pt.toughness === 1);
      });
      if (!hasOneOne) preventedFromAttacking = true;
    }
  }

  const ableToAttack =
    aliveOpponents.length > 0 &&
    !inst.tapped &&
    !hasKeyword(kws, 'defender') &&
    (!inst.summoningSick || hasKeyword(kws, 'haste')) &&
    !preventedFromAttacking;

  const goaderSet = new Set(goadedByPlayerIds);
  const nonGoaderOpponents = aliveOpponents.filter((pid) => !goaderSet.has(pid));

  const requiredDefendingPlayerIds =
    nonGoaderOpponents.length > 0 ? nonGoaderOpponents : aliveOpponents;
  const forbiddenDefendingPlayerIds =
    nonGoaderOpponents.length > 0
      ? aliveOpponents.filter((pid) => goaderSet.has(pid))
      : [];

  return {
    isGoaded: true,
    mustAttack: ableToAttack,
    goadedByPlayerIds,
    forbiddenDefendingPlayerIds,
    requiredDefendingPlayerIds,
    mustAttackPlayerNotPlaneswalker: ableToAttack && nonGoaderOpponents.length > 0,
  };
}

/**
 * Validate a player's attack declaration against all Goad requirements on creatures they control.
 */
export function validateGoadAttackDeclarations(
  state: GameState,
  attackingPlayerId: string,
  declarations: Array<{
    attackerId: string;
    defendingPlayerId: string;
    defendingPlaneswalkerId?: string;
  }>
): { ok: boolean; error?: string } {
  const declByAttacker = new Map(declarations.map((d) => [d.attackerId, d]));
  let layerMap: Record<string, ComputedCardCharacteristics> | null | undefined;

  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || inst.controllerId !== attackingPlayerId) continue;
    if (!inst.notes || !inst.notes.includes('__goaded_by:')) continue;

    if (layerMap === undefined) {
      layerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    }

    const goad = getGoadConstraints(state, id, layerMap);
    if (!goad.mustAttack) continue;

    const decl = declByAttacker.get(id);
    if (!decl) {
      // CR 508.1d: Never require attacking if all legal targets impose an attack tax (Ghostly Prison / Propaganda / Windborn Muse / Sphere of Safety)
      // or an attacker limit (Silent Arbiter / Crawlspace / tapped Mirri) is already satisfied!
      const hasSilentArbiter = state.zones.battlefield.some((bfId) => {
        const p = state.cards[bfId];
        if (!p || isPhasedOut(p) || p.faceDown) return false;
        if (layerMap?.[bfId]?.abilitiesRemoved) return false;
        return (layerMap?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase() === 'silent arbiter';
      });
      if (hasSilentArbiter && declarations.length >= 1) continue;
      const atkHasCounter = Object.entries(inst.counters).some(([k, v]) => !k.startsWith('__') && v > 0);
      const anyFreeTarget = goad.requiredDefendingPlayerIds.some((defId) => {
        const hasTaxOrCap = state.zones.battlefield.some((bfId) => {
          const p = state.cards[bfId];
          if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== defId) return false;
          if (layerMap?.[bfId]?.abilitiesRemoved) return false;
          const n = (layerMap?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase();
          return (
            n === 'ghostly prison' ||
            n === 'propaganda' ||
            n === 'windborn muse' ||
            n === 'sphere of safety' ||
            (n === 'nils, discipline enforcer' && atkHasCounter) ||
            (n === 'crawlspace' && declarations.filter((d) => d.defendingPlayerId === defId).length >= 2) ||
            (n === 'mirri, weatherlight duelist' && p.tapped && declarations.filter((d) => d.defendingPlayerId === defId).length >= 1)
          );
        });
        return !hasTaxOrCap;
      });
      if (!anyFreeTarget) continue;
      return {
        ok: false,
        error: `${inst.card.name} is goaded and must attack this combat if able.`,
      };
    }

    if (!goad.requiredDefendingPlayerIds.includes(decl.defendingPlayerId)) {
      return {
        ok: false,
        error: `${inst.card.name} is goaded and must attack a player other than the player(s) who goaded it.`,
      };
    }

    if (goad.mustAttackPlayerNotPlaneswalker && decl.defendingPlaneswalkerId) {
      return {
        ok: false,
        error: `${inst.card.name} is goaded and must attack a player other than the goader (not a Planeswalker) if able.`,
      };
    }
  }

  return { ok: true };
}

// ============================================================================
// 13. The Monarch (CR 722)
// ============================================================================

export interface MonarchResult {
  changed: boolean;
  previousMonarchId: string | null;
  monarchId: string | null;
  events: string[];
}

/** Return the playerId who is currently the Monarch, or `null` if no player is the Monarch (CR 722.1). */
export function getMonarch(state: GameState): string | null {
  const id =
    state.markers?.monarchPlayerId ?? (state as GameStateWithMonarch).monarchPlayerId ?? null;
  if (!id) return null;
  const player = state.players.find((p) => p.id === id);
  if (!player || player.eliminated) return null;
  return id;
}

/**
 * Designate `playerId` as the Monarch (CR 722.3: only one player can be the Monarch at a time;
 * the previous Monarch automatically ceases to be the Monarch).
 */
export function setMonarch(
  state: GameState,
  playerId: string,
  events?: string[]
): MonarchResult {
  const outEvents = events ?? [];
  const player = state.players.find((p) => p.id === playerId);
  const previousMonarchId = getMonarch(state);

  if (!player || player.eliminated) {
    return {
      changed: false,
      previousMonarchId,
      monarchId: previousMonarchId,
      events: outEvents,
    };
  }

  const changed = previousMonarchId !== playerId;
  (state as GameStateWithMonarch).monarchPlayerId = playerId;
  state.markers = { ...(state.markers ?? {}), monarchPlayerId: playerId };

  if (changed) {
    const msg = `${player.name} becomes the Monarch.`;
    outEvents.push(msg);
    appendLog(state, 'system', msg, { actorPlayerId: playerId });

    // Palace Jailer: "exile target creature an opponent controls until an opponent becomes the monarch."
    for (const exId of [...state.zones.exile]) {
      const exCard = state.cards[exId];
      if (!exCard || exCard.zone !== 'exile') continue;
      const jailerCtrlId = getInternalTagValue(exCard, 'palace_jailer_owner_ctrl');
      if (!jailerCtrlId || jailerCtrlId === playerId) continue;
      removeInternalTag(exCard, 'palace_jailer_owner_ctrl');
      exCard.controllerId = exCard.ownerId;
      const enterTapped = evaluateEnteredTapped(state, exCard.instanceId).entersTapped;
      moveCardToZone(state, exCard.instanceId, 'battlefield', {
        toOwnerId: exCard.ownerId,
        tapped: enterTapped,
        events: outEvents,
        onEnteredBattlefield: (enteredId) => {
          fireTriggers(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: exCard.ownerId }, outEvents);
        },
      });
      const retMsg = `Palace Jailer's exile ends (${player.name} became the Monarch): ${exCard.card.name} returns to the battlefield.`;
      outEvents.push(retMsg);
      appendLog(state, 'zone', retMsg, {
        actorPlayerId: exCard.ownerId,
        cardName: exCard.card.name,
        instanceId: exCard.instanceId,
      });
    }
  }

  return {
    changed,
    previousMonarchId,
    monarchId: playerId,
    events: outEvents,
  };
}

/**
 * Inherent Monarch end-step trigger (CR 722.2):
 * "At the beginning of the monarch's end step, that player draws a card."
 */
export function handleMonarchEndStepDraw(
  state: GameState,
  activePlayerId: string,
  events?: string[]
): { drew: boolean; monarchId: string | null; events: string[] } {
  const outEvents = events ?? [];
  const monarchId = getMonarch(state);

  if (!monarchId || monarchId !== activePlayerId) {
    return { drew: false, monarchId, events: outEvents };
  }

  const monarch = state.players.find((p) => p.id === monarchId);
  if (!monarch || monarch.eliminated) {
    return { drew: false, monarchId: null, events: outEvents };
  }

  const msg = `${monarch.name} draws a card (The Monarch).`;
  outEvents.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: monarchId });

  drawCardsForPlayer(state, monarchId, 1, outEvents);
  runStateBasedActions(state, outEvents);

  return { drew: true, monarchId, events: outEvents };
}

/**
 * Inherent Monarch combat-damage trigger (CR 722.2):
 * "Whenever a creature deals combat damage to the monarch, its controller becomes the monarch."
 */
export function handleMonarchCombatTransfer(
  state: GameState,
  attackerControllerId: string,
  damagedPlayerId: string,
  events?: string[]
): { transferred: boolean; newMonarchId: string | null; events: string[] } {
  const outEvents = events ?? [];
  const currentMonarch = getMonarch(state);

  if (!currentMonarch || damagedPlayerId !== currentMonarch) {
    return { transferred: false, newMonarchId: currentMonarch, events: outEvents };
  }

  if (attackerControllerId === currentMonarch) {
    return { transferred: false, newMonarchId: currentMonarch, events: outEvents };
  }

  const attackerCtrl = state.players.find((p) => p.id === attackerControllerId);
  if (!attackerCtrl || attackerCtrl.eliminated) {
    return { transferred: false, newMonarchId: currentMonarch, events: outEvents };
  }

  const res = setMonarch(state, attackerControllerId, outEvents);
  return {
    transferred: res.changed,
    newMonarchId: res.monarchId,
    events: outEvents,
  };
}

/**
 * CR 722.4: If the monarch leaves the game, the active player becomes the monarch.
 * If the active player is the one leaving (or is eliminated), the next alive player
 * in turn order becomes the monarch. If no alive player remains, there is no monarch.
 */
export function handleMonarchPlayerLeftGame(
  state: GameState,
  eliminatedPlayerId: string,
  events?: string[]
): string | null {
  const outEvents = events ?? [];
  const rawMonarch = (state as GameStateWithMonarch).monarchPlayerId ?? null;
  if (rawMonarch !== eliminatedPlayerId) {
    return getMonarch(state);
  }

  const active = state.players[state.activePlayerIndex];
  if (active && active.id !== eliminatedPlayerId && !active.eliminated) {
    setMonarch(state, active.id, outEvents);
    return active.id;
  }

  const n = state.players.length;
  for (let offset = 1; offset <= n; offset++) {
    const idx = (state.activePlayerIndex + offset) % n;
    const candidate = state.players[idx];
    if (candidate && candidate.id !== eliminatedPlayerId && !candidate.eliminated) {
      setMonarch(state, candidate.id, outEvents);
      return candidate.id;
    }
  }

  (state as GameStateWithMonarch).monarchPlayerId = null;
  if (state.markers) {
    state.markers.monarchPlayerId = null;
  }
  return null;
}
