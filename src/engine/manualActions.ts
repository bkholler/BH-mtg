import type {
  CardData,
  CardInstance,
  CombatAttacker,
  CombatBlocker,
  GameAction,
  GameState,
  ManaColor,
  PeekSession,
  Phase,
  StackItem,
  Step,
} from '@/types';
import {
  createTokenCardInstance,
  getEffectiveColors,
  getEffectiveKeywords,
  hasKeyword,
  isActiveCreature,
  isCreature,
  isLand,
  isPermanentCard,
  isPlaneswalker,
} from './cardUtils';
import { drawCardsForPlayer, resolveTopOfStack } from './effects';
import { createEmptyManaPool, getManaSourceInfo } from './mana';
import { phaseOutPermanent, phaseOutPlayerBoard } from './mechanics';
import { getStartingLoyalty } from './planeswalkers';
import { isPhasedOut } from './replacements';
import { nextInt } from './rng';
import {
  appendLog,
  getInternalTagValue,
  hasInternalTag,
  moveCardToZone,
  recordTurnLandPlayed,
  recordTurnLifeChange,
  recordTurnSpellCast,
  removeInternalTag,
  removeInternalTagsByPrefix,
  removePermanentFromCombat,
  resetTurnStats,
  setInternalTag,
  shufflePlayerLibrary,
} from './sba';

/**
 * Pure TypeScript Full-Manual Tabletop Rules Engine & Manual Tabletop Primitives.
 *
 * Strict AGENTS.md boundary:
 * - ZERO React, JSX, DOM, CSS, IndexedDB, fetch, Firebase, or Math.random!
 * - All randomness (dice, coins, random hand selection) uses deterministic Mulberry32 `nextInt`.
 */

export const MANUAL_STEP_TO_PHASE: Record<Step, Phase> = {
  untap: 'beginning',
  upkeep: 'beginning',
  draw: 'beginning',
  precombat_main: 'precombat_main',
  beginning_of_combat: 'combat',
  declare_attackers: 'combat',
  declare_blockers: 'combat',
  first_strike_damage: 'combat',
  combat_damage: 'combat',
  end_of_combat: 'combat',
  postcombat_main: 'postcombat_main',
  end_step: 'ending',
  cleanup: 'ending',
};

const ALL_MANA_COLORS: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];

const PLANAR_DIE_FACES = ['Planeswalk', 'Chaos', 'Blank', 'Blank', 'Blank', 'Blank'] as const;

export interface ManualActionResult {
  ok: boolean;
  error?: string;
}

/** Truncate a numeric input safely to a finite integer, returning `fallback` for NaN/Infinity/undefined. */
function safeInt(value: number | undefined, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.trunc(value);
}

/** Return true when this match is running in Full-Manual Tabletop mode (`rulesMode === 'full_manual'`). */
export function isFullManualMode(state: GameState): boolean {
  return state.settings.rulesMode === 'full_manual';
}

/** Return true if a card has ANY land face (supports MDFCs like Bala Ged Recovery // Bala Ged Sanctuary). */
export function hasLandFace(card: CardData): boolean {
  if (isLand(card)) return true;
  if (card.cardFaces && card.cardFaces.length > 0) {
    return card.cardFaces.some((f) => f.typeLine.toLowerCase().includes('land'));
  }
  return false;
}

/** Return true if a card is exclusively a land on all faces (not a spell/land MDFC). */
export function isPureLandCard(card: CardData): boolean {
  if (card.cardFaces && card.cardFaces.length > 0) {
    return card.cardFaces.every((f) => f.typeLine.toLowerCase().includes('land'));
  }
  const halves = card.typeLine.split(/\s*\/\/\s*/).filter(Boolean);
  if (halves.length > 1) {
    return halves.every((h) => h.toLowerCase().includes('land'));
  }
  return isLand(card);
}

/** Check whether a card's specified face (defaulting to front face 0, supporting Adventures & MDFCs) is a permanent. */
export function isCardPermanentFace(card: CardData, activeFaceIndex?: number): boolean {
  const faceIdx = activeFaceIndex ?? 0;
  if (card.cardFaces && card.cardFaces.length > 0) {
    const face = card.cardFaces[faceIdx] ?? card.cardFaces[0];
    if (face?.typeLine) {
      const tl = face.typeLine.toLowerCase();
      return !tl.includes('instant') && !tl.includes('sorcery');
    }
  }
  const halves = card.typeLine.split(/\s*\/\/\s*/).filter(Boolean);
  if (halves.length > 1) {
    const half = (halves[faceIdx] ?? halves[0]).toLowerCase();
    return !half.includes('instant') && !half.includes('sorcery');
  }
  return isPermanentCard(card);
}

/** Check whether the active face of `cardInst` is a permanent (not an Instant or Sorcery). */
function isActiveFacePermanent(cardInst: CardInstance): boolean {
  return isCardPermanentFace(cardInst.card, cardInst.activeFaceIndex);
}

/** Get the user-friendly display name for a card's currently active face. */
function getActiveFaceName(cardInst: CardInstance): string {
  if (cardInst.activeFaceIndex !== undefined && cardInst.card.cardFaces?.[cardInst.activeFaceIndex]) {
    return cardInst.card.cardFaces[cardInst.activeFaceIndex].name;
  }
  if (cardInst.activeFaceIndex !== undefined && cardInst.card.name.includes('//')) {
    const parts = cardInst.card.name.split(/\s*\/\/\s*/);
    if (parts[cardInst.activeFaceIndex]) return parts[cardInst.activeFaceIndex];
  }
  return cardInst.card.name;
}

/** True when a card's identity must stay masked in public game logs (face-down OR unrevealed hand/library). */
function isCardIdentityHiddenPublicly(card: CardInstance): boolean {
  if (card.faceDown) return true;
  if (
    (card.zone === 'hand' || card.zone === 'library') &&
    !card.revealedToAll &&
    !card.revealedTo?.includes('all')
  ) {
    return true;
  }
  return false;
}

/** Privacy-safe display label for public log/event messages (masks face-down AND unrevealed hand/library cards!). */
function getPublicCardLabel(card: CardInstance): string {
  if (card.faceDown) {
    return card.zone === 'battlefield' ? 'Face-down permanent' : 'Face-down card';
  }
  if (isCardIdentityHiddenPublicly(card)) {
    return card.zone === 'hand' ? 'a card in hand' : 'a card in library';
  }
  return getActiveFaceName(card);
}

/** Privacy-safe `cardName` metadata for public GameLogEntry (undefined when face-down or unrevealed hidden zone). */
function getPublicLogCardName(card: CardInstance): string | undefined {
  return isCardIdentityHiddenPublicly(card) ? undefined : getActiveFaceName(card);
}

/** Remove `instanceId` from any open `activePeeks` once the card leaves that peeked zone (privacy safeguard). */
export function pruneActivePeeksForCard(state: GameState, instanceId: string): void {
  if (!state.activePeeks || state.activePeeks.length === 0) return;
  const card = state.cards[instanceId];
  const updated: PeekSession[] = [];
  for (const pk of state.activePeeks) {
    if (!pk.cardInstanceIds.includes(instanceId)) {
      updated.push(pk);
      continue;
    }
    // Keep only if card still resides in the peeked zone (and owned by target if library/hand)
    const stillInZone =
      card &&
      card.zone === pk.zone &&
      (pk.zone === 'exile' || card.ownerId === pk.targetPlayerId);
    if (stillInZone) {
      updated.push(pk);
    } else {
      const remaining = pk.cardInstanceIds.filter((id) => id !== instanceId);
      if (remaining.length > 0) {
        updated.push({ ...pk, cardInstanceIds: remaining, count: remaining.length });
      }
    }
  }
  state.activePeeks = updated.length > 0 ? updated : undefined;
}

/** Close all open peek sessions targeting `targetPlayerId`'s `zone` (e.g. after shuffling a library). */
export function closePeeksForZone(
  state: GameState,
  targetPlayerId: string,
  zone: 'library' | 'hand' | 'exile'
): void {
  if (!state.activePeeks || state.activePeeks.length === 0) return;
  const kept = state.activePeeks.filter(
    (pk) => !(pk.targetPlayerId === targetPlayerId && pk.zone === zone)
  );
  state.activePeeks = kept.length > 0 ? kept : undefined;
}

/** Generate a deterministic unique instance ID from `state` (zero module-level counters!). */
function nextManualInstanceId(state: GameState, prefix: string, salt = 0): string {
  let n = salt;
  let candidate = `${prefix}_${state.actionSequence}_${Object.keys(state.cards).length}_${n}`;
  while (state.cards[candidate]) {
    n += 1;
    candidate = `${prefix}_${state.actionSequence}_${Object.keys(state.cards).length}_${n}`;
  }
  return candidate;
}

/** Strip "Legendary " supertype from a type line (for Helm of the Host / Spark Double / Sakashima clones). */
function stripLegendaryFromTypeLine(typeLine: string): string {
  return typeLine.replace(/\bLegendary\s+/gi, '').replace(/\s{2,}/g, ' ').trim();
}

/** Clone a CardData object cleanly (preserving cardFaces, colors, keywords, imageUris). */
function cloneCardData(
  source: CardData,
  newId: string,
  options?: {
    makeNonLegendary?: boolean;
    basePowerOverride?: number;
    baseToughnessOverride?: number;
  }
): CardData {
  const typeLine = options?.makeNonLegendary
    ? stripLegendaryFromTypeLine(source.typeLine)
    : source.typeLine;

  const cardFaces = source.cardFaces
    ? source.cardFaces.map((f) => ({
        ...f,
        typeLine: options?.makeNonLegendary ? stripLegendaryFromTypeLine(f.typeLine) : f.typeLine,
        colors: f.colors ? [...f.colors] : undefined,
        imageUris: f.imageUris ? { ...f.imageUris } : undefined,
      }))
    : undefined;

  return {
    ...source,
    id: newId,
    typeLine,
    colors: [...source.colors],
    colorIdentity: [...source.colorIdentity],
    keywords: [...source.keywords],
    legalities: { ...source.legalities },
    producedMana: source.producedMana ? [...source.producedMana] : undefined,
    imageUris: source.imageUris ? { ...source.imageUris } : undefined,
    cardFaces,
    power:
      options?.basePowerOverride !== undefined
        ? String(options.basePowerOverride)
        : source.power,
    toughness:
      options?.baseToughnessOverride !== undefined
        ? String(options.baseToughnessOverride)
        : source.toughness,
    layout: cardFaces && cardFaces.length > 0 ? source.layout : 'token',
  };
}

/** Create a Token copy of a CardData (used both by `MANUAL_CLONE_PERMANENT` and resolving permanent spell copies). */
function spawnTokenCopyFromCardData(
  state: GameState,
  sourceCard: CardData,
  controllerId: string,
  options?: {
    prefix?: string;
    salt?: number;
    tapped?: boolean;
    activeFaceIndex?: number;
    basePowerOverride?: number;
    baseToughnessOverride?: number;
    makeNonLegendary?: boolean;
  }
): CardInstance {
  const id = nextManualInstanceId(state, options?.prefix ?? 'tok_clone', options?.salt ?? 0);
  const clonedData = cloneCardData(sourceCard, `clone-${id}`, {
    makeNonLegendary: options?.makeNonLegendary,
    basePowerOverride: options?.basePowerOverride,
    baseToughnessOverride: options?.baseToughnessOverride,
  });

  const counters: Record<string, number> = {};
  const activeFace =
    options?.activeFaceIndex !== undefined
      ? clonedData.cardFaces?.[options.activeFaceIndex]
      : undefined;
  const activeType = activeFace?.typeLine ?? clonedData.typeLine;
  if (activeType.toLowerCase().includes('planeswalker')) {
    const rawLoy = activeFace?.loyalty ?? clonedData.loyalty;
    const loy = rawLoy ? parseInt(rawLoy, 10) : getStartingLoyalty(clonedData);
    if (!Number.isNaN(loy) && loy > 0) {
      counters['loyalty'] = loy;
    }
  }

  const isCrea =
    activeType.toLowerCase().includes('creature') ||
    (options?.basePowerOverride !== undefined && options?.baseToughnessOverride !== undefined);

  const inst: CardInstance = {
    instanceId: id,
    card: clonedData,
    ownerId: controllerId,
    controllerId,
    zone: 'battlefield',
    tapped: Boolean(options?.tapped),
    summoningSick: isCrea,
    damageMarked: 0,
    counters,
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    isCommander: false,
    isToken: true,
    automationTier: isFullManualMode(state) ? 'manual' : 'compiled',
    grantedKeywords: [],
    tempGrantedKeywords: [],
    activeFaceIndex: options?.activeFaceIndex,
    basePowerOverride: options?.basePowerOverride,
    baseToughnessOverride: options?.baseToughnessOverride,
    enteredBattlefieldTurn: state.turnNumber,
  };

  state.cards[id] = inst;
  state.zones.battlefield.push(id);
  return inst;
}

/**
 * Compute unrestricted legal actions for `playerId` when `state.settings.rulesMode === 'full_manual'`.
 */
export function getFullManualLegalActions(
  state: GameState,
  playerId: string
): {
  canPlayLand: boolean;
  playableLandIds: string[];
  castableSpellIds: string[];
  activatablePermanentIds: string[];
  canTapForManaIds: string[];
  canAttackIds: string[];
  canBlockIds: string[];
  canPassPriority: boolean;
  hasPriority: boolean;
} {
  const empty = {
    canPlayLand: false,
    playableLandIds: [] as string[],
    castableSpellIds: [] as string[],
    activatablePermanentIds: [] as string[],
    canTapForManaIds: [] as string[],
    canAttackIds: [] as string[],
    canBlockIds: [] as string[],
    canPassPriority: false,
    hasPriority: false,
  };

  if (state.status !== 'playing') return empty;
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) return empty;
  if (state.pendingChoice !== null) return empty;

  const handIds = state.zones.hands[playerId] ?? [];
  const cmdIds = state.zones.command[playerId] ?? [];

  const playableLandIds: string[] = [];
  for (const id of handIds) {
    const c = state.cards[id];
    if (c && hasLandFace(c.card)) {
      playableLandIds.push(id);
    }
  }

  const castableSpellIds: string[] = [];
  for (const id of [...handIds, ...cmdIds]) {
    const c = state.cards[id];
    if (c && !isPureLandCard(c.card)) {
      castableSpellIds.push(id);
    }
  }

  const canTapForManaIds: string[] = [];
  const activatablePermanentIds: string[] = [];
  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (!c || c.controllerId !== playerId || isPhasedOut(c)) continue;
    activatablePermanentIds.push(id);
    if (!c.tapped) {
      // Check mana source ignoring summoning sickness WITHOUT mutating read-only state
      const info = getManaSourceInfo(state, { ...c, summoningSick: false }, playerId);
      if (info || (c.card.producedMana && c.card.producedMana.length > 0) || isLand(c.card)) {
        canTapForManaIds.push(id);
      }
    }
  }

  const activePlayer = state.players[state.activePlayerIndex];
  const hasOpponent = state.players.some((p) => p.id !== playerId && !p.eliminated);

  const canAttackIds: string[] = [];
  if (
    state.step === 'declare_attackers' &&
    activePlayer?.id === playerId &&
    state.combat.attackers.length === 0 &&
    hasOpponent
  ) {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === playerId && isActiveCreature(c, state.turnNumber)) {
        canAttackIds.push(id);
      }
    }
  }

  const canBlockIds: string[] = [];
  if (state.step === 'declare_blockers') {
    const incoming = state.combat.attackers.filter((a) => a.defendingPlayerId === playerId);
    if (incoming.length > 0) {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === playerId && isActiveCreature(c, state.turnNumber)) {
          canBlockIds.push(id);
        }
      }
    }
  }

  return {
    canPlayLand: playableLandIds.length > 0,
    playableLandIds,
    castableSpellIds,
    activatablePermanentIds,
    canTapForManaIds,
    canAttackIds,
    canBlockIds,
    canPassPriority: true,
    hasPriority: true,
  };
}

// ============================================================================
// Full-Manual Core Gameplay Handlers (invoked by reducer.ts when rulesMode === 'full_manual')
// ============================================================================

export function handleFullManualPlayLand(
  next: GameState,
  action: Extract<GameAction, { type: 'PLAY_LAND' }>,
  events: string[]
): ManualActionResult {
  const player = next.players.find((p) => p.id === action.playerId);
  if (!player || player.eliminated) return { ok: false, error: 'Active player not found or eliminated.' };

  const land = next.cards[action.instanceId];
  if (!land) return { ok: false, error: 'Card not found.' };
  if (land.zone === 'battlefield') return { ok: false, error: `${land.card.name} is already on the battlefield.` };

  // Remove from stack if it happened to be there
  next.stack = next.stack.filter((s) => s.sourceInstanceId !== land.instanceId);
  next.passedPriorityPlayerIds = [];

  land.controllerId = player.id;
  moveCardToZone(next, land.instanceId, 'battlefield', {
    toOwnerId: player.id,
    tapped: false,
    skipCommanderReplacement: true,
    isManualOverride: true,
    events,
  });
  pruneActivePeeksForCard(next, land.instanceId);
  recordTurnLandPlayed(next, player.id);

  const msg = `${player.name} plays ${land.card.name}.`;
  events.push(msg);
  appendLog(next, 'zone', msg, {
    actorPlayerId: player.id,
    cardName: land.card.name,
    instanceId: land.instanceId,
  });
  return { ok: true };
}

export function handleFullManualCastSpell(
  next: GameState,
  action: Extract<GameAction, { type: 'CAST_SPELL' }>,
  events: string[]
): ManualActionResult {
  const player = next.players.find((p) => p.id === action.playerId);
  if (!player || player.eliminated) return { ok: false, error: 'Active player not found or eliminated.' };

  const cardInst = next.cards[action.instanceId];
  if (!cardInst) return { ok: false, error: 'Card not found.' };
  if (cardInst.zone === 'stack') return { ok: false, error: `${cardInst.card.name} is already on the stack.` };

  const fromZone = cardInst.zone;
  const fromCommand = fromZone === 'command';

  // Increment commander tax (+2 generic per Command Zone cast)
  if (fromCommand && cardInst.isCommander) {
    player.commanderTax[cardInst.instanceId] = (player.commanderTax[cardInst.instanceId] ?? 0) + 2;
  }

  moveCardToZone(next, cardInst.instanceId, 'stack', {
    skipCommanderReplacement: true,
    isManualOverride: true,
    events,
  });
  cardInst.controllerId = player.id;
  pruneActivePeeksForCard(next, cardInst.instanceId);

  const stackItem: StackItem = {
    id: `stk_${next.actionSequence}_${cardInst.instanceId}`,
    kind: 'spell',
    sourceInstanceId: cardInst.instanceId,
    controllerId: player.id,
    cardName: cardInst.card.name,
    card: cardInst.card,
    targets: action.targets ? action.targets.map((t) => ({ ...t })) : [],
    chosenModes: action.chosenModes ? [...action.chosenModes] : undefined,
    xValue: action.xValue,
    automationTier: 'manual',
    compiledEffects: [],
    requiresManualResolution: true,
    createdAtTurn: next.turnNumber,
  };
  next.stack.push(stackItem);

  // Track casts for pod stats & storm count
  player.cardsCastThisGame[cardInst.card.name] =
    (player.cardsCastThisGame[cardInst.card.name] ?? 0) + 1;
  recordTurnSpellCast(next, player.id);
  next.passedPriorityPlayerIds = [];

  const zoneSuffix =
    fromZone !== 'hand' ? ` from ${fromZone === 'command' ? 'the Command Zone' : fromZone}` : '';
  const msg = `${player.name} casts ${cardInst.card.name}${zoneSuffix}.`;
  events.push(msg);
  appendLog(next, 'cast', msg, {
    actorPlayerId: player.id,
    cardName: cardInst.card.name,
    instanceId: cardInst.instanceId,
  });
  return { ok: true };
}

export function handleFullManualActivateAbility(
  next: GameState,
  action: Extract<GameAction, { type: 'ACTIVATE_ABILITY' }>,
  events: string[]
): ManualActionResult {
  const player = next.players.find((p) => p.id === action.playerId);
  if (!player || player.eliminated) return { ok: false, error: 'Active player not found or eliminated.' };

  const perm = next.cards[action.instanceId];
  if (!perm) return { ok: false, error: 'Card not found.' };

  const permLabel = getPublicCardLabel(perm);
  const stackItem: StackItem = {
    id: `stk_${next.actionSequence}_${perm.instanceId}_${next.stack.length + 1}`,
    kind: 'activated_ability',
    sourceInstanceId: perm.instanceId,
    controllerId: player.id,
    cardName: permLabel,
    card: perm.faceDown ? undefined : perm.card,
    abilityText: `Activated ability of ${permLabel}`,
    targets: action.targets ? action.targets.map((t) => ({ ...t })) : [],
    automationTier: 'manual',
    compiledEffects: [],
    requiresManualResolution: true,
    createdAtTurn: next.turnNumber,
  };
  next.stack.push(stackItem);
  next.passedPriorityPlayerIds = [];

  const msg = `${player.name} activates an ability of ${permLabel}.`;
  events.push(msg);
  appendLog(next, 'ability', msg, {
    actorPlayerId: player.id,
    cardName: getPublicLogCardName(perm),
    instanceId: perm.instanceId,
  });
  return { ok: true };
}

export function handleFullManualTapForMana(
  next: GameState,
  action: Extract<GameAction, { type: 'TAP_FOR_MANA' }>,
  events: string[]
): ManualActionResult {
  const player = next.players.find((p) => p.id === action.playerId);
  if (!player || player.eliminated) return { ok: false, error: 'Active player not found or eliminated.' };

  const perm = next.cards[action.instanceId];
  if (!perm || perm.zone !== 'battlefield') return { ok: false, error: 'Permanent not found on battlefield.' };
  const permLabel = getPublicCardLabel(perm);
  if (perm.tapped) return { ok: false, error: `${permLabel} is already tapped.` };

  // Inspect mana output while bypassing summoning sickness (do not leak printed abilities of face-down permanents)
  const info = perm.faceDown
    ? null
    : getManaSourceInfo(next, { ...perm, summoningSick: false }, perm.controllerId);

  perm.tapped = true;

  if (info && info.producesMultiBundle && !action.color) {
    for (const c of info.producesMultiBundle) {
      player.manaPool[c] += 1;
    }
    const msg = `${player.name} taps ${permLabel} for ${info.producesMultiBundle.map((c) => `{${c}}`).join('')}.`;
    events.push(msg);
    appendLog(next, 'ability', msg, {
      actorPlayerId: player.id,
      cardName: getPublicLogCardName(perm),
      instanceId: perm.instanceId,
    });
    return { ok: true };
  }

  const chosenColor: ManaColor =
    action.color ?? info?.colors[0] ?? (perm.faceDown ? 'C' : perm.card.producedMana?.[0]) ?? 'C';
  const amount = info?.amount ?? 1;
  player.manaPool[chosenColor] += amount;

  const msg = `${player.name} taps ${permLabel} for ${amount} {${chosenColor}}.`;
  events.push(msg);
  appendLog(next, 'ability', msg, {
    actorPlayerId: player.id,
    cardName: getPublicLogCardName(perm),
    instanceId: perm.instanceId,
  });
  return { ok: true };
}

export function handleFullManualDeclareAttackers(
  next: GameState,
  action: Extract<GameAction, { type: 'DECLARE_ATTACKERS' }>,
  events: string[]
): ManualActionResult {
  const player = next.players.find((p) => p.id === action.playerId);
  if (!player || player.eliminated) return { ok: false, error: 'Player not found or eliminated.' };

  if (next.step === 'beginning_of_combat') {
    next.step = 'declare_attackers';
    next.phase = 'combat';
  }
  if (next.step !== 'declare_attackers') {
    return { ok: false, error: 'Attackers can only be declared during the Declare Attackers step.' };
  }

  const seenAttackers = new Set<string>();
  const combatAttackers: CombatAttacker[] = [];

  for (const decl of action.attackers) {
    if (seenAttackers.has(decl.attackerId)) {
      return { ok: false, error: `Duplicate attacker declaration: ${decl.attackerId}.` };
    }
    const inst = next.cards[decl.attackerId];
    if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) {
      return { ok: false, error: 'Attacker must be a phased-in permanent on the battlefield.' };
    }
    const defender = next.players.find(
      (p) => p.id === decl.defendingPlayerId && p.id !== player.id && !p.eliminated
    );
    if (!defender) {
      return { ok: false, error: 'Invalid defending player.' };
    }
    if (decl.defendingPlaneswalkerId) {
      const pw = next.cards[decl.defendingPlaneswalkerId];
      if (!pw || pw.zone !== 'battlefield' || isPhasedOut(pw)) {
        return { ok: false, error: 'Target defending planeswalker is not on the battlefield.' };
      }
    }

    seenAttackers.add(decl.attackerId);
    combatAttackers.push({
      attackerId: decl.attackerId,
      defendingPlayerId: decl.defendingPlayerId,
      defendingPlaneswalkerId: decl.defendingPlaneswalkerId,
      blockerIds: [],
      blocked: false,
    });
  }

  // Tap attackers without Vigilance; zero auto-triggers!
  for (const atk of combatAttackers) {
    const inst = next.cards[atk.attackerId];
    if (!inst) continue;
    const kws = getEffectiveKeywords(next, atk.attackerId);
    if (!hasKeyword(kws, 'vigilance')) {
      inst.tapped = true;
    }
  }

  next.combat = {
    active: combatAttackers.length > 0,
    attackers: combatAttackers,
    blockers: [],
    damageAssigned: false,
  };
  next.passedPriorityPlayerIds = [];

  if (combatAttackers.length > 0) {
    const summary = combatAttackers
      .map((a) => {
        const atkInst = next.cards[a.attackerId];
        const name = atkInst ? getPublicCardLabel(atkInst) : a.attackerId;
        const pwInst = a.defendingPlaneswalkerId ? next.cards[a.defendingPlaneswalkerId] : undefined;
        const defName = a.defendingPlaneswalkerId
          ? pwInst
            ? getPublicCardLabel(pwInst)
            : a.defendingPlaneswalkerId
          : next.players.find((p) => p.id === a.defendingPlayerId)?.name ?? a.defendingPlayerId;
        return `${name} -> ${defName}`;
      })
      .join(', ');
    const msg = `${player.name} declares attackers: ${summary}.`;
    events.push(msg);
    appendLog(next, 'combat', msg, { actorPlayerId: player.id });
  } else {
    const msg = `${player.name} declares no attackers.`;
    events.push(msg);
    appendLog(next, 'combat', msg, { actorPlayerId: player.id });
  }

  return { ok: true };
}

export function handleFullManualDeclareBlockers(
  next: GameState,
  action: Extract<GameAction, { type: 'DECLARE_BLOCKERS' }>,
  events: string[]
): ManualActionResult {
  const player = next.players.find((p) => p.id === action.playerId);
  if (!player || player.eliminated) return { ok: false, error: 'Player not found or eliminated.' };

  if (next.step === 'declare_attackers' && next.combat.attackers.length > 0) {
    next.step = 'declare_blockers';
    next.phase = 'combat';
  }
  if (next.step !== 'declare_blockers') {
    return { ok: false, error: 'Blockers can only be declared during the Declare Blockers step.' };
  }

  const blockersPerAttacker = new Map<string, string[]>();

  for (const decl of action.blockers) {
    const blocker = next.cards[decl.blockerId];
    if (!blocker || blocker.zone !== 'battlefield' || isPhasedOut(blocker)) {
      return { ok: false, error: 'Blocker must be a phased-in permanent on the battlefield.' };
    }
    const attackerEntry = next.combat.attackers.find((a) => a.attackerId === decl.blockingAttackerId);
    if (!attackerEntry) {
      return { ok: false, error: 'Target attacker is not currently attacking.' };
    }
    const arr = blockersPerAttacker.get(decl.blockingAttackerId) ?? [];
    if (!arr.includes(decl.blockerId)) {
      arr.push(decl.blockerId);
    }
    blockersPerAttacker.set(decl.blockingAttackerId, arr);
  }

  // Update attackers aimed at `player.id` (or any attacker referenced in manual declarations)
  const touchedAttackers = new Set<string>([
    ...next.combat.attackers.filter((a) => a.defendingPlayerId === player.id).map((a) => a.attackerId),
    ...blockersPerAttacker.keys(),
  ]);
  for (const atk of next.combat.attackers) {
    if (!touchedAttackers.has(atk.attackerId)) continue;
    const newBlockers = blockersPerAttacker.get(atk.attackerId) ?? [];
    atk.blockerIds = newBlockers;
    atk.blocked = newBlockers.length > 0;
  }

  const allBlockers: CombatBlocker[] = [];
  for (const atk of next.combat.attackers) {
    for (const blkId of atk.blockerIds) {
      allBlockers.push({ blockerId: blkId, blockingAttackerId: atk.attackerId });
    }
  }
  next.combat.blockers = allBlockers;
  next.passedPriorityPlayerIds = [];

  if (action.blockers.length > 0) {
    const summary = action.blockers
      .map((d) => {
        const bInst = next.cards[d.blockerId];
        const aInst = next.cards[d.blockingAttackerId];
        const bName = bInst ? getPublicCardLabel(bInst) : d.blockerId;
        const aName = aInst ? getPublicCardLabel(aInst) : d.blockingAttackerId;
        return `${bName} blocks ${aName}`;
      })
      .join(', ');
    const msg = `${player.name} declares blockers: ${summary}.`;
    events.push(msg);
    appendLog(next, 'combat', msg, { actorPlayerId: player.id });
  } else {
    const msg = `${player.name} declares no blockers.`;
    events.push(msg);
    appendLog(next, 'combat', msg, { actorPlayerId: player.id });
  }

  return { ok: true };
}

/**
 * Resolve, counter, exile, bounce, or tuck a stack item WITHOUT executing automated `compiledEffects`
 * or firing auto-triggers. Handles CR 707.10f permanent spell copies (spawning Token copies!).
 */
export function resolveFullManualStackItem(
  next: GameState,
  options: {
    stackItemId?: string;
    mode: 'resolve' | 'counter' | 'exile' | 'to_hand' | 'to_library_top' | 'to_library_bottom';
    actorPlayerId?: string;
    isManualOverride?: boolean;
  },
  events: string[]
): ManualActionResult {
  if (next.stack.length === 0) {
    return { ok: false, error: 'The stack is empty.' };
  }

  let idx = next.stack.length - 1;
  if (options.stackItemId) {
    idx = next.stack.findIndex((s) => s.id === options.stackItemId);
    if (idx === -1) {
      return { ok: false, error: 'Matching stack item was not found.' };
    }
  }

  const [item] = next.stack.splice(idx, 1);
  const prefix = options.isManualOverride ? '[Tabletop Assist] ' : '';

  if (options.mode === 'resolve') {
    if (item.kind === 'spell' && item.isCopy && item.card && isCardPermanentFace(item.card)) {
      // CR 707.10f: A copy of a permanent SPELL (never an ability!) resolves into a Token copy on the battlefield!
      const tokenCopy = spawnTokenCopyFromCardData(next, item.card, item.controllerId, {
        prefix: 'tok_spellcopy',
      });
      const msg = `${prefix}Copy of ${item.cardName} resolves as a token on the battlefield.`;
      events.push(msg);
      appendLog(next, options.isManualOverride ? 'manual' : 'zone', msg, {
        actorPlayerId: options.actorPlayerId ?? item.controllerId,
        cardName: tokenCopy.card.name,
        instanceId: tokenCopy.instanceId,
        isManualOverride: options.isManualOverride,
      });
      return { ok: true };
    }

    if (item.kind === 'spell' && !item.isCopy && next.cards[item.sourceInstanceId]) {
      const cardInst = next.cards[item.sourceInstanceId];
      if (isActiveFacePermanent(cardInst)) {
        cardInst.controllerId = item.controllerId;
        moveCardToZone(next, cardInst.instanceId, 'battlefield', {
          toOwnerId: item.controllerId,
          tapped: false,
          skipCommanderReplacement: true,
          isManualOverride: true,
          events,
        });
        const msg = `${prefix}${cardInst.card.name} resolves onto the battlefield.`;
        events.push(msg);
        appendLog(next, options.isManualOverride ? 'manual' : 'zone', msg, {
          actorPlayerId: options.actorPlayerId ?? item.controllerId,
          cardName: cardInst.card.name,
          instanceId: cardInst.instanceId,
          isManualOverride: options.isManualOverride,
        });
      } else {
        moveCardToZone(next, cardInst.instanceId, 'graveyard', {
          skipCommanderReplacement: true,
          isManualOverride: true,
          events,
        });
        const msg = `${prefix}${cardInst.card.name} resolves (put into graveyard).`;
        events.push(msg);
        appendLog(next, options.isManualOverride ? 'manual' : 'cast', msg, {
          actorPlayerId: options.actorPlayerId ?? item.controllerId,
          cardName: cardInst.card.name,
          instanceId: cardInst.instanceId,
          isManualOverride: options.isManualOverride,
        });
      }
      return { ok: true };
    }

    // Activated/triggered ability or non-permanent spell copy simply leaves the stack
    const msg = `${prefix}${item.cardName}${item.kind !== 'spell' ? "'s ability" : ' copy'} resolves.`;
    events.push(msg);
    appendLog(next, options.isManualOverride ? 'manual' : 'ability', msg, {
      actorPlayerId: options.actorPlayerId ?? item.controllerId,
      cardName: item.cardName,
      isManualOverride: options.isManualOverride,
    });
    return { ok: true };
  }

  // Non-resolve modes: counter, exile, to_hand, to_library_top, to_library_bottom
  const hasRealCard = item.kind === 'spell' && !item.isCopy && Boolean(next.cards[item.sourceInstanceId]);
  if (hasRealCard) {
    switch (options.mode) {
      case 'counter':
        moveCardToZone(next, item.sourceInstanceId, 'graveyard', {
          skipCommanderReplacement: isFullManualMode(next),
          isManualOverride: true,
          events,
        });
        break;
      case 'exile':
        moveCardToZone(next, item.sourceInstanceId, 'exile', {
          skipCommanderReplacement: isFullManualMode(next),
          isManualOverride: true,
          events,
        });
        break;
      case 'to_hand':
        moveCardToZone(next, item.sourceInstanceId, 'hand', {
          skipCommanderReplacement: true,
          isManualOverride: true,
          events,
        });
        break;
      case 'to_library_top':
        moveCardToZone(next, item.sourceInstanceId, 'library', {
          position: 'top',
          skipCommanderReplacement: true,
          isManualOverride: true,
          events,
        });
        break;
      case 'to_library_bottom':
        moveCardToZone(next, item.sourceInstanceId, 'library', {
          position: 'bottom',
          skipCommanderReplacement: true,
          isManualOverride: true,
          events,
        });
        break;
    }
  } else if (item.kind === 'spell' && item.isCopy && next.cards[item.sourceInstanceId]?.isToken) {
    delete next.cards[item.sourceInstanceId];
  }

  const modeVerb: Record<Exclude<typeof options.mode, 'resolve'>, string> = {
    counter: 'Countered',
    exile: 'Exiled',
    to_hand: 'Returned to hand:',
    to_library_top: 'Put on top of library:',
    to_library_bottom: 'Put on bottom of library:',
  };
  const msg = `${prefix}${modeVerb[options.mode]} ${item.cardName} from the stack.`;
  events.push(msg);
  appendLog(next, 'manual', msg, {
    actorPlayerId: options.actorPlayerId ?? item.controllerId,
    cardName: item.cardName,
    isManualOverride: true,
  });
  return { ok: true };
}

/**
 * Physically clear any until-end-of-turn manual characteristic overrides whose expiry turn
 * is `<= cutoffTurn` (called during `MANUAL_PASS_TURN`, `completeCleanupAndStartNextTurn`,
 * and pre-write sanitization inside `MANUAL_MODIFY_CHARACTERISTICS`).
 */
export function expireManualCharacteristicOverridesForTurn(
  inst: CardInstance,
  cutoffTurn: number,
): void {
  if (!inst.notes) return;
  const colorExp = Number.parseInt(getInternalTagValue(inst, 'manual_colors_exp') ?? '', 10);
  if (Number.isFinite(colorExp) && colorExp <= cutoffTurn) {
    removeInternalTag(inst, 'manual_colors_eot');
    removeInternalTag(inst, 'manual_colors_exp');
  }
  const typeLineExp = Number.parseInt(getInternalTagValue(inst, 'manual_typeline_exp') ?? '', 10);
  if (Number.isFinite(typeLineExp) && typeLineExp <= cutoffTurn) {
    removeInternalTag(inst, 'manual_typeline_eot');
    removeInternalTag(inst, 'manual_typeline_exp');
  }
  const typeEotExp = Number.parseInt(getInternalTagValue(inst, 'manual_type_eot_exp') ?? '', 10);
  if (Number.isFinite(typeEotExp) && typeEotExp <= cutoffTurn) {
    removeInternalTag(inst, 'manual_add_types_eot');
    removeInternalTag(inst, 'manual_rem_types_eot');
    removeInternalTag(inst, 'manual_type_eot_exp');
  }
  const abExp = Number.parseInt(getInternalTagValue(inst, 'manual_no_abilities_exp') ?? '', 10);
  if (Number.isFinite(abExp) && abExp <= cutoffTurn) {
    removeInternalTag(inst, 'manual_no_abilities_eot');
    removeInternalTag(inst, 'manual_no_abilities_exp');
  }
  const basePtExp = Number.parseInt(getInternalTagValue(inst, 'manual_base_pt_exp') ?? '', 10);
  if (Number.isFinite(basePtExp) && basePtExp <= cutoffTurn) {
    inst.basePowerOverride = undefined;
    inst.baseToughnessOverride = undefined;
    removeInternalTag(inst, 'manual_base_pt_exp');
  }
}

// ============================================================================
// Complete Suite of MANUAL_* & UNTAP_ALL Tabletop Action Handlers
// ============================================================================

export function executeManualTabletopAction(
  next: GameState,
  action: GameAction,
  events: string[]
): ManualActionResult {
  const actorName = next.players.find((p) => p.id === action.playerId)?.name ?? action.playerId;

  switch (action.type) {
    case 'MANUAL_ADJUST_LIFE': {
      const target = next.players.find((p) => p.id === action.targetPlayerId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      if (action.setLife !== undefined) {
        if (!Number.isFinite(action.setLife)) return { ok: false, error: 'Invalid life value.' };
        const prevLife = target.life;
        target.life = Math.trunc(action.setLife);
        recordTurnLifeChange(next, target.id, target.life - prevLife);
        const msg = `[Tabletop Assist] ${target.name}'s life set to ${target.life}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      } else {
        const delta = safeInt(action.delta, 0);
        target.life += delta;
        recordTurnLifeChange(next, target.id, delta);
        const msg = `[Tabletop Assist] ${target.name}'s life adjusted by ${delta >= 0 ? '+' : ''}${delta} (now ${target.life}).`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      }
      return { ok: true };
    }

    case 'MANUAL_ADJUST_POISON': {
      const target = next.players.find((p) => p.id === action.targetPlayerId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      target.poison = Math.max(0, target.poison + safeInt(action.delta, 0));
      const msg = `[Tabletop Assist] ${target.name}'s poison set to ${target.poison}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_ADJUST_COMMANDER_DAMAGE': {
      const target = next.players.find((p) => p.id === action.targetPlayerId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      const prev = target.commanderDamageTaken[action.commanderInstanceId] ?? 0;
      const updated = Math.max(0, prev + safeInt(action.delta, 0));
      target.commanderDamageTaken[action.commanderInstanceId] = updated;
      const cmdName = next.cards[action.commanderInstanceId]?.card.name ?? 'Commander';
      const msg = `[Tabletop Assist] ${target.name}'s commander damage from ${cmdName} set to ${updated}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_DRAW': {
      const targetId = action.targetPlayerId ?? action.playerId;
      const target = next.players.find((p) => p.id === targetId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      const requested = Math.max(0, safeInt(action.count, 0));
      if (isFullManualMode(next)) {
        // In Full Manual mode, never auto-flag deck_out (Lab Maniac / Thassa's Oracle / Platinum Angel)
        const lib = next.zones.libraries[targetId] ?? [];
        const actual = Math.min(requested, lib.length);
        for (let i = 0; i < actual; i++) {
          const topId = next.zones.libraries[targetId][0];
          if (!topId) break;
          moveCardToZone(next, topId, 'hand', {
            skipCommanderReplacement: true,
            isManualOverride: true,
            events,
          });
          pruneActivePeeksForCard(next, topId);
        }
        const msg = `[Tabletop Assist] ${target.name} drew ${actual} card(s).`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      } else {
        const libBefore = [...(next.zones.libraries[targetId] ?? [])];
        drawCardsForPlayer(next, targetId, requested, events, true);
        for (let i = 0; i < Math.min(requested, libBefore.length); i++) {
          pruneActivePeeksForCard(next, libBefore[i]);
        }
        const msg = `[Tabletop Assist] ${target.name} drew ${requested} card(s).`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      }
      return { ok: true };
    }

    case 'MANUAL_MILL': {
      const targetId = action.targetPlayerId ?? action.playerId;
      const target = next.players.find((p) => p.id === targetId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      const lib = next.zones.libraries[targetId] ?? [];
      const count = Math.min(Math.max(0, safeInt(action.count, 0)), lib.length);
      for (let i = 0; i < count; i++) {
        const topId = next.zones.libraries[targetId][0];
        if (topId) {
          moveCardToZone(next, topId, 'graveyard', {
            skipCommanderReplacement: isFullManualMode(next),
            isManualOverride: isFullManualMode(next),
            events,
          });
          pruneActivePeeksForCard(next, topId);
        }
      }
      const msg = `[Tabletop Assist] ${target.name} milled ${count} card(s).`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_MOVE_CARD': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      if (action.toOwnerId !== undefined && !next.players.some((p) => p.id === action.toOwnerId)) {
        return { ok: false, error: 'Target player (toOwnerId) not found.' };
      }
      const fromZone = card.zone;
      const wasOnBattlefield = fromZone === 'battlefield';
      const wasFaceDown = Boolean(card.faceDown);
      const prevControllerId = card.controllerId;
      const targetControllerId =
        action.toZone === 'battlefield' && wasOnBattlefield
          ? action.toOwnerId ?? (action.playerId !== prevControllerId ? action.playerId : prevControllerId)
          : action.toOwnerId;

      // Remove from stack if it was on the stack
      next.stack = next.stack.filter((s) => s.sourceInstanceId !== action.instanceId);

      // Default private viewer list when placing a card face-down onto battlefield or exile
      const defaultFaceDownViewers =
        action.faceDown === true && (action.toZone === 'battlefield' || action.toZone === 'exile')
          ? [targetControllerId ?? action.playerId]
          : undefined;

      moveCardToZone(next, action.instanceId, action.toZone, {
        toOwnerId: targetControllerId,
        position: action.position,
        faceDown: action.faceDown,
        tapped: action.tapped,
        activeFaceIndex: action.activeFaceIndex,
        keepCounters: action.keepCounters,
        visibleToPlayerIds: defaultFaceDownViewers,
        skipCommanderReplacement: true,
        isManualOverride: true,
        events,
      });

      // TRAP 2.1: Moving a card to 'stack' MUST push a manual StackItem onto `state.stack`!
      if (action.toZone === 'stack' && next.cards[action.instanceId]) {
        const stackCtrl = action.toOwnerId ?? action.playerId;
        card.controllerId = stackCtrl;
        next.stack.push({
          id: `stk_manual_${next.actionSequence}_${card.instanceId}`,
          kind: 'spell',
          sourceInstanceId: card.instanceId,
          controllerId: stackCtrl,
          cardName: getPublicCardLabel(card),
          card: card.faceDown ? undefined : card.card,
          targets: [],
          automationTier: 'manual',
          compiledEffects: [],
          requiresManualResolution: true,
          createdAtTurn: next.turnNumber,
        });
        next.passedPriorityPlayerIds = [];
      }

      // CR 708.5: When a face-down permanent changes controller on battlefield, clear stale old-controller viewers
      const isControllerSteal =
        wasOnBattlefield &&
        action.toZone === 'battlefield' &&
        targetControllerId !== undefined &&
        targetControllerId !== prevControllerId;
      if (isControllerSteal && card.faceDown) {
        card.visibleToPlayerIds = [card.controllerId];
        card.revealedTo = undefined;
      }

      pruneActivePeeksForCard(next, action.instanceId);

      const isHiddenToHidden =
        (fromZone === 'hand' || fromZone === 'library') &&
        (action.toZone === 'hand' || action.toZone === 'library');
      const toHiddenZone = action.toZone === 'hand' || action.toZone === 'library';
      const hideCardIdentity =
        isHiddenToHidden ||
        action.faceDown === true ||
        Boolean(card.faceDown) ||
        (wasFaceDown && toHiddenZone);
      const newControllerName =
        next.players.find((p) => p.id === targetControllerId)?.name ?? targetControllerId;
      const msg = isControllerSteal
        ? `[Tabletop Assist] ${newControllerName} gained control of ${card.faceDown ? 'a face-down permanent' : card.card.name}.`
        : action.faceDown === true
        ? `[Tabletop Assist] Moved a card face-down to ${action.toZone}.`
        : hideCardIdentity
        ? `[Tabletop Assist] Moved a hidden card to ${action.toZone}.`
        : `[Tabletop Assist] Moved ${card.card.name} to ${action.toZone}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: hideCardIdentity ? undefined : card.card.name,
        instanceId: hideCardIdentity ? undefined : card.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_TOGGLE_TAP': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      card.tapped = action.tapped !== undefined ? action.tapped : !card.tapped;
      const label = getPublicCardLabel(card);
      const hidden = isCardIdentityHiddenPublicly(card);
      const msg = `[Tabletop Assist] ${label} ${card.tapped ? 'tapped' : 'untapped'}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: getPublicLogCardName(card),
        instanceId: hidden ? undefined : card.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_ADD_COUNTER': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      const counterType = (action.counterType ?? '').trim();
      if (!counterType) return { ok: false, error: 'Counter type cannot be empty.' };
      const updated =
        action.setAmount !== undefined
          ? Math.max(0, safeInt(action.setAmount, 0))
          : (card.counters[counterType] ?? 0) + safeInt(action.delta, 0);
      if (updated <= 0) {
        delete card.counters[counterType];
      } else {
        card.counters[counterType] = updated;
      }
      const label = getPublicCardLabel(card);
      const hidden = isCardIdentityHiddenPublicly(card);
      const msg = `[Tabletop Assist] ${label} ${counterType} counters: ${Math.max(0, updated)}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: getPublicLogCardName(card),
        instanceId: hidden ? undefined : card.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_MODIFY_PT': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      const parts: string[] = [];

      if (action.reset) {
        card.powerMod = 0;
        card.toughnessMod = 0;
        card.tempPowerMod = 0;
        card.tempToughnessMod = 0;
        removeInternalTag(card, 'switch_pt');
        delete card.counters['__switch_pt'];
        parts.push('P/T modifiers reset');
      }

      if (action.switchPT) {
        if (hasInternalTag(card, 'switch_pt')) {
          removeInternalTag(card, 'switch_pt');
          parts.push('P/T unswitched');
        } else {
          setInternalTag(card, 'switch_pt', '1');
          parts.push('P/T switched');
        }
      }

      const pDelta = safeInt(action.powerDelta, 0);
      const tDelta = safeInt(action.toughnessDelta, 0);
      if (pDelta !== 0 || tDelta !== 0) {
        if (action.untilEndOfTurn) {
          card.tempPowerMod += pDelta;
          card.tempToughnessMod += tDelta;
        } else {
          card.powerMod += pDelta;
          card.toughnessMod += tDelta;
        }
        parts.push(
          `gets ${pDelta >= 0 ? '+' : ''}${pDelta}/${tDelta >= 0 ? '+' : ''}${tDelta}${
            action.untilEndOfTurn ? ' until end of turn' : ''
          }`
        );
      }

      const label = getPublicCardLabel(card);
      const hidden = isCardIdentityHiddenPublicly(card);
      const msg = `[Tabletop Assist] ${label} ${parts.join(', ') || 'P/T updated'}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: getPublicLogCardName(card),
        instanceId: hidden ? undefined : card.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_CREATE_TOKEN': {
      const ctrlId = action.controllerId ?? action.playerId;
      const ctrl = next.players.find((p) => p.id === ctrlId);
      if (!ctrl) return { ok: false, error: 'Controller player not found.' };
      const count = Math.max(1, Math.min(50, safeInt(action.count, 1)));
      for (let i = 0; i < count; i++) {
        const tokId = nextManualInstanceId(next, 'tok_manual', i);
        const inst = createTokenCardInstance({
          instanceId: tokId,
          controllerId: ctrlId,
          name: action.name,
          power: action.power,
          toughness: action.toughness,
          colors: action.colors,
          typeLine: action.typeLine ?? `Token Creature — ${action.name}`,
          keywords: action.keywords,
          tapped: action.tapped,
          turnNumber: next.turnNumber,
        });
        if (action.oracleText !== undefined) {
          inst.card = { ...inst.card, oracleText: action.oracleText };
        }
        if (action.counters) {
          for (const [k, v] of Object.entries(action.counters)) {
            if (k.trim() && Number.isFinite(v) && Math.trunc(v) > 0) {
              inst.counters[k.trim()] = Math.trunc(v);
            }
          }
        }
        next.cards[tokId] = inst;
        next.zones.battlefield.push(tokId);
      }
      const msg = `[Tabletop Assist] Created ${count} ${action.power}/${action.toughness} ${action.name} token(s) for ${ctrl.name}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_SHUFFLE_LIBRARY': {
      const targetId = action.targetPlayerId ?? action.playerId;
      const target = next.players.find((p) => p.id === targetId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      shufflePlayerLibrary(next, targetId);
      closePeeksForZone(next, targetId, 'library');
      const msg = `[Tabletop Assist] ${target.name}'s library shuffled.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_RESOLVE_TOP_STACK': {
      if (next.stack.length === 0) return { ok: false, error: 'The stack is empty.' };
      const targetIdx = action.stackItemId
        ? next.stack.findIndex((s) => s.id === action.stackItemId)
        : next.stack.length - 1;
      if (targetIdx === -1) return { ok: false, error: 'Target stack item not found.' };
      const targetItem = next.stack[targetIdx];

      const useManualResolver =
        isFullManualMode(next) ||
        action.mode !== 'resolve' ||
        Boolean(targetItem.requiresManualResolution) ||
        Boolean(
          targetItem.kind === 'spell' &&
            targetItem.isCopy &&
            targetItem.card &&
            isCardPermanentFace(targetItem.card)
        );

      if (useManualResolver) {
        return resolveFullManualStackItem(
          next,
          {
            stackItemId: targetItem.id,
            mode: action.mode,
            actorPlayerId: action.playerId,
            isManualOverride: true,
          },
          events
        );
      }

      // Auto mode 'resolve' on a specific stack item: move it to top so LIFO resolveTopOfStack executes it
      if (targetIdx !== next.stack.length - 1) {
        const [spliced] = next.stack.splice(targetIdx, 1);
        next.stack.push(spliced);
      }
      const res = resolveTopOfStack(next);
      events.push(...res.events);
      appendLog(next, 'manual', `[Tabletop Assist] Resolved ${targetItem.cardName} from the stack.`, {
        actorPlayerId: action.playerId,
        cardName: targetItem.cardName,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'UNTAP_ALL': {
      const targetId = action.targetPlayerId ?? action.playerId;
      const target = next.players.find((p) => p.id === targetId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      for (const id of next.zones.battlefield) {
        const c = next.cards[id];
        if (c && c.controllerId === targetId && !isPhasedOut(c)) {
          c.tapped = false;
          c.summoningSick = false;
        }
      }
      const msg = `[Tabletop Assist] Untapped all permanents controlled by ${target.name}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    // ========================================================================
    // 25 New Full-Manual Tabletop Primitives
    // ========================================================================

    case 'MANUAL_TOGGLE_DFC_FACE': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      const faceCount =
        card.card.cardFaces && card.card.cardFaces.length >= 2 ? card.card.cardFaces.length : 2;
      const current = card.activeFaceIndex ?? 0;
      const nextIndex =
        action.faceIndex !== undefined
          ? Math.max(0, Math.min(faceCount - 1, safeInt(action.faceIndex, 0)))
          : (current + 1) % faceCount;
      card.activeFaceIndex = nextIndex;
      const hidden = isCardIdentityHiddenPublicly(card);
      const msg = hidden
        ? `[Tabletop Assist] ${getPublicCardLabel(card)} toggled face.`
        : `[Tabletop Assist] ${card.card.name} flipped/transformed to face ${nextIndex + 1} (${getActiveFaceName(card)}).`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: getPublicLogCardName(card),
        instanceId: hidden ? undefined : card.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_TOGGLE_FACE_DOWN': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      const wasFaceDown = Boolean(card.faceDown);
      const nextFaceDown = action.faceDown !== undefined ? action.faceDown : !wasFaceDown;
      card.faceDown = nextFaceDown;

      if (nextFaceDown) {
        card.revealedToAll = false;
        card.revealedTo = undefined;
        card.visibleToPlayerIds = action.visibleToPlayerIds
          ? Array.from(new Set(action.visibleToPlayerIds))
          : [card.controllerId || action.playerId];
        const hideName = wasFaceDown || card.zone === 'hand' || card.zone === 'library';
        const msg = hideName
          ? `[Tabletop Assist] Turned a card face-down.`
          : `[Tabletop Assist] ${card.card.name} turned face-down${card.zone === 'battlefield' ? ' (2/2)' : ''}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: hideName ? undefined : card.card.name,
          instanceId: hideName ? undefined : card.instanceId,
          isManualOverride: true,
        });
      } else {
        card.visibleToPlayerIds = undefined;
        const hiddenAfter = isCardIdentityHiddenPublicly(card);
        const msg = hiddenAfter
          ? `[Tabletop Assist] Turned ${getPublicCardLabel(card)} face-up.`
          : `[Tabletop Assist] ${card.card.name} turned face-up.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: hiddenAfter ? undefined : card.card.name,
          instanceId: hiddenAfter ? undefined : card.instanceId,
          isManualOverride: true,
        });
      }
      return { ok: true };
    }

    case 'MANUAL_ATTACH_CARD': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      const cardLabel = getPublicCardLabel(card);
      const hidden = isCardIdentityHiddenPublicly(card);
      if (action.targetId === null) {
        card.attachedTo = undefined;
        removeInternalTag(card, 'attached_turn');
        removeInternalTag(card, 'attached_seq');
        const msg = `[Tabletop Assist] Detached ${cardLabel}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: getPublicLogCardName(card),
          instanceId: hidden ? undefined : card.instanceId,
          isManualOverride: true,
        });
        return { ok: true };
      }

      if (card.zone !== 'battlefield') {
        return { ok: false, error: 'Only battlefield permanents can be attached.' };
      }
      if (action.targetId === action.instanceId) {
        return { ok: false, error: 'Cannot attach a permanent to itself.' };
      }
      const targetCard = next.cards[action.targetId];
      const targetPlayer = next.players.find((p) => p.id === action.targetId);
      if (targetPlayer && targetPlayer.eliminated) {
        return { ok: false, error: 'Cannot attach to an eliminated player.' };
      }
      if ((!targetCard || targetCard.zone !== 'battlefield') && !targetPlayer) {
        return { ok: false, error: 'Attach target must be a battlefield permanent or a player.' };
      }

      card.attachedTo = action.targetId;
      setInternalTag(card, 'attached_turn', String(next.turnNumber));
      setInternalTag(card, 'attached_seq', String(next.actionSequence));
      const targetLabel = targetCard ? getPublicCardLabel(targetCard) : targetPlayer!.name;
      const msg = `[Tabletop Assist] Attached ${cardLabel} to ${targetLabel}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: getPublicLogCardName(card),
        instanceId: hidden ? undefined : card.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_TOGGLE_PHASE_OUT': {
      if (!action.instanceId && !action.targetPlayerId) {
        return { ok: false, error: 'Must specify instanceId or targetPlayerId for phasing.' };
      }

      if (!action.instanceId && action.targetPlayerId) {
        const targetPlayer = next.players.find((p) => p.id === action.targetPlayerId);
        if (!targetPlayer) return { ok: false, error: 'Target player not found.' };

        const controlledIds = next.zones.battlefield.filter(
          (id) => next.cards[id]?.controllerId === targetPlayer.id
        );
        const wantPhasedOut =
          action.phasedOut !== undefined
            ? action.phasedOut
            : controlledIds.some((id) => !isPhasedOut(next.cards[id]));

        if (wantPhasedOut) {
          const res = phaseOutPlayerBoard(next, targetPlayer.id, events);
          for (const id of [...res.phasedOutIds, ...res.indirectlyPhasedOutIds]) {
            if (next.cards[id]) next.cards[id].phasedOut = true;
          }
          const msg = `[Tabletop Assist] ${targetPlayer.name}'s battlefield phased out (${res.phasedOutIds.length} permanent(s)).`;
          events.push(msg);
          appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
        } else {
          const phasedInHosts = new Set<string>();
          for (const id of controlledIds) {
            const inst = next.cards[id];
            if (!inst || !isPhasedOut(inst)) continue;
            removeInternalTag(inst, 'phased_out');
            delete inst.counters['__phased_out'];
            delete inst.counters['phased_out'];
            inst.phasedOut = undefined;
            phasedInHosts.add(id);
          }
          // Transitively phase in indirectly phased-out attachments on those hosts
          let foundMore = true;
          while (foundMore) {
            foundMore = false;
            for (const id of next.zones.battlefield) {
              const other = next.cards[id];
              if (!other || !isPhasedOut(other)) continue;
              if (
                other.attachedTo &&
                phasedInHosts.has(other.attachedTo) &&
                getInternalTagValue(other, 'phased_out') === 'indirect'
              ) {
                removeInternalTag(other, 'phased_out');
                other.phasedOut = undefined;
                phasedInHosts.add(id);
                foundMore = true;
              }
            }
          }
          const msg = `[Tabletop Assist] ${targetPlayer.name}'s battlefield phased in (${phasedInHosts.size} permanent(s)).`;
          events.push(msg);
          appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
        }
        return { ok: true };
      }

      // Single-permanent phasing
      const card = next.cards[action.instanceId!];
      if (!card || card.zone !== 'battlefield') {
        return { ok: false, error: 'Permanent not found on battlefield.' };
      }
      const cardLabel = getPublicCardLabel(card);
      const wantPhasedOut = action.phasedOut !== undefined ? action.phasedOut : !isPhasedOut(card);
      if (wantPhasedOut) {
        if (!isPhasedOut(card)) {
          const res = phaseOutPermanent(next, card.instanceId, { events });
          for (const id of [...res.phasedOutIds, ...res.indirectlyPhasedOutIds]) {
            if (next.cards[id]) next.cards[id].phasedOut = true;
          }
        } else {
          card.phasedOut = true;
        }
        const msg = `[Tabletop Assist] ${cardLabel} phased out.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: getPublicLogCardName(card),
          instanceId: card.instanceId,
          isManualOverride: true,
        });
      } else {
        removeInternalTag(card, 'phased_out');
        delete card.counters['__phased_out'];
        delete card.counters['phased_out'];
        card.phasedOut = undefined;
        // Transitively phase in indirectly phased-out attachments
        const phasedInSet = new Set<string>([card.instanceId]);
        let foundMore = true;
        while (foundMore) {
          foundMore = false;
          for (const id of next.zones.battlefield) {
            const other = next.cards[id];
            if (!other || !isPhasedOut(other)) continue;
            if (
              other.attachedTo &&
              phasedInSet.has(other.attachedTo) &&
              getInternalTagValue(other, 'phased_out') === 'indirect'
            ) {
              removeInternalTag(other, 'phased_out');
              other.phasedOut = undefined;
              phasedInSet.add(id);
              foundMore = true;
            }
          }
        }
        const msg = `[Tabletop Assist] ${cardLabel} phased in.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: getPublicLogCardName(card),
          instanceId: card.instanceId,
          isManualOverride: true,
        });
      }
      return { ok: true };
    }

    case 'MANUAL_CLONE_PERMANENT': {
      const ctrlId = action.controllerId ?? action.playerId;
      const ctrl = next.players.find((p) => p.id === ctrlId);
      if (!ctrl) return { ok: false, error: 'Controller player not found.' };

      if (action.stackItemId) {
        const orig = next.stack.find((s) => s.id === action.stackItemId);
        if (!orig) return { ok: false, error: 'Target stack item not found.' };
        const count = Math.max(1, Math.min(25, safeInt(action.count, 1)));
        for (let i = 0; i < count; i++) {
          const copyId = `${orig.id}_copy_${next.actionSequence}_${i + 1}`;
          const clonedCard = orig.card
            ? cloneCardData(orig.card, `stackcopy-${copyId}`, {
                makeNonLegendary: action.makeNonLegendary,
                basePowerOverride: action.basePowerOverride,
                baseToughnessOverride: action.baseToughnessOverride,
              })
            : undefined;
          const copy: StackItem = {
            id: copyId,
            kind: orig.kind,
            sourceInstanceId: `${orig.id}_copy_src_${next.actionSequence}_${i + 1}`,
            controllerId: ctrlId,
            cardName: orig.cardName,
            card: clonedCard,
            abilityText: orig.abilityText ?? `Copy of ${orig.cardName}`,
            targets: orig.targets.map((t) => ({ ...t })),
            chosenModes: orig.chosenModes ? [...orig.chosenModes] : undefined,
            xValue: orig.xValue,
            automationTier: isFullManualMode(next) ? 'manual' : orig.automationTier,
            compiledEffects: isFullManualMode(next) ? [] : orig.compiledEffects,
            requiresManualResolution: isFullManualMode(next) ? true : orig.requiresManualResolution,
            isCopy: true,
            createdAtTurn: next.turnNumber,
          };
          next.stack.push(copy);
        }
        next.passedPriorityPlayerIds = [];
        const msg = `[Tabletop Assist] ${ctrl.name} copied ${orig.cardName} on the stack (${count}x).`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: orig.cardName,
          isManualOverride: true,
        });
        return { ok: true };
      }

      if (!action.instanceId) {
        return { ok: false, error: 'Must specify instanceId or stackItemId to clone/copy.' };
      }
      const orig = next.cards[action.instanceId];
      if (!orig) return { ok: false, error: 'Card to clone not found.' };
      if (orig.zone !== 'battlefield') {
        return { ok: false, error: 'Only battlefield permanents can be cloned.' };
      }
      const count = Math.max(1, Math.min(50, safeInt(action.count, 1)));

      // CR 707.2: Cloning a face-down/hidden permanent spawns a generic colorless 2/2 nameless Creature token
      // with no abilities and NEVER exposes the hidden card's identity!
      if (orig.faceDown || isCardIdentityHiddenPublicly(orig)) {
        const cloneP = action.basePowerOverride ?? 2;
        const cloneT = action.baseToughnessOverride ?? 2;
        for (let i = 0; i < count; i++) {
          const tokId = nextManualInstanceId(next, 'tok_facedown_clone', i);
          const inst = createTokenCardInstance({
            instanceId: tokId,
            controllerId: ctrlId,
            name: 'Face-down Copy',
            power: cloneP,
            toughness: cloneT,
            colors: [],
            typeLine: 'Token Creature',
            keywords: [],
            tapped: action.tapped,
            turnNumber: next.turnNumber,
          });
          inst.card = { ...inst.card, oracleText: '' };
          inst.basePowerOverride = action.basePowerOverride;
          inst.baseToughnessOverride = action.baseToughnessOverride;
          next.cards[tokId] = inst;
          next.zones.battlefield.push(tokId);
        }
        const msg = `[Tabletop Assist] Created ${count} ${cloneP}/${cloneT} copy token(s) of a face-down permanent for ${ctrl.name}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          isManualOverride: true,
        });
        return { ok: true };
      }

      for (let i = 0; i < count; i++) {
        spawnTokenCopyFromCardData(next, orig.card, ctrlId, {
          prefix: 'tok_clone',
          salt: i,
          tapped: action.tapped,
          activeFaceIndex: orig.activeFaceIndex,
          basePowerOverride: action.basePowerOverride,
          baseToughnessOverride: action.baseToughnessOverride,
          makeNonLegendary: action.makeNonLegendary,
        });
      }

      const ptTag =
        action.basePowerOverride !== undefined || action.baseToughnessOverride !== undefined
          ? ` (${action.basePowerOverride ?? '?'}/${action.baseToughnessOverride ?? '?'})`
          : '';
      const nonLegTag = action.makeNonLegendary ? ' non-legendary' : '';
      const msg = `[Tabletop Assist] Created ${count}${nonLegTag} token copy(ies) of ${orig.card.name}${ptTag} for ${ctrl.name}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: orig.card.name,
        instanceId: orig.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_MODIFY_KEYWORDS': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      const cardLabel = getPublicCardLabel(card);
      const logCardName = getPublicLogCardName(card);

      if (action.mode === 'clear_overrides') {
        card.grantedKeywords = [];
        card.tempGrantedKeywords = [];
        card.removedKeywords = undefined;
        const msg = `[Tabletop Assist] Cleared keyword overrides on ${cardLabel}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: logCardName,
          instanceId: logCardName ? card.instanceId : undefined,
          isManualOverride: true,
        });
        return { ok: true };
      }

      const kw = (action.keyword ?? '').trim();
      if (!kw) return { ok: false, error: 'Keyword cannot be empty.' };
      const kwLower = kw.toLowerCase();

      if (action.mode === 'add') {
        if (card.removedKeywords) {
          const kept = card.removedKeywords.filter((k) => k.trim().toLowerCase() !== kwLower);
          card.removedKeywords = kept.length > 0 ? kept : undefined;
        }
        const targetArr = action.untilEndOfTurn
          ? (card.tempGrantedKeywords ??= [])
          : card.grantedKeywords;
        if (!targetArr.some((k) => k.trim().toLowerCase() === kwLower)) {
          targetArr.push(kw);
        }
        const msg = `[Tabletop Assist] Granted "${kw}" to ${cardLabel}${action.untilEndOfTurn ? ' until end of turn' : ''}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: logCardName,
          instanceId: logCardName ? card.instanceId : undefined,
          isManualOverride: true,
        });
        return { ok: true };
      }

      if (action.mode === 'remove') {
        card.grantedKeywords = card.grantedKeywords.filter((k) => k.trim().toLowerCase() !== kwLower);
        if (card.tempGrantedKeywords) {
          card.tempGrantedKeywords = card.tempGrantedKeywords.filter(
            (k) => k.trim().toLowerCase() !== kwLower
          );
        }
        const removed = card.removedKeywords ?? (card.removedKeywords = []);
        if (!removed.some((k) => k.trim().toLowerCase() === kwLower)) {
          removed.push(kw);
        }
        const msg = `[Tabletop Assist] Removed "${kw}" from ${cardLabel}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: logCardName,
          instanceId: logCardName ? card.instanceId : undefined,
          isManualOverride: true,
        });
        return { ok: true };
      }

      return { ok: false, error: 'Unsupported keyword modification mode.' };
    }

    case 'MANUAL_SET_BASE_PT': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      const cardLabel = getPublicCardLabel(card);
      const logCardName = getPublicLogCardName(card);
      if (action.power === null && action.toughness === null) {
        card.basePowerOverride = undefined;
        card.baseToughnessOverride = undefined;
        removeInternalTag(card, 'manual_base_pt_exp');
        const msg = `[Tabletop Assist] Reset ${cardLabel}'s base P/T to printed values.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: logCardName,
          instanceId: logCardName ? card.instanceId : undefined,
          isManualOverride: true,
        });
        return { ok: true };
      }
      if (
        (action.power !== null && !Number.isFinite(action.power)) ||
        (action.toughness !== null && !Number.isFinite(action.toughness))
      ) {
        return { ok: false, error: 'Base power and toughness must be finite numbers or null.' };
      }
      card.basePowerOverride = action.power === null ? undefined : Math.trunc(action.power);
      card.baseToughnessOverride = action.toughness === null ? undefined : Math.trunc(action.toughness);
      removeInternalTag(card, 'manual_base_pt_exp');
      const msg = `[Tabletop Assist] Set ${cardLabel}'s base P/T to ${card.basePowerOverride ?? '?'}/${card.baseToughnessOverride ?? '?'}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: logCardName,
        instanceId: logCardName ? card.instanceId : undefined,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_MODIFY_CHARACTERISTICS': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      // Purge any stale expired EOT tags from prior turns before merging/writing new overrides
      expireManualCharacteristicOverridesForTurn(card, next.turnNumber - 1);

      const cardLabel = getPublicCardLabel(card);
      const logCardName = getPublicLogCardName(card);
      const hidden = isCardIdentityHiddenPublicly(card);
      const parts: string[] = [];
      const wubrg: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'];
      const sanitizeColors = (arr: readonly ManaColor[]): ManaColor[] =>
        wubrg.filter((c) => arr.includes(c));
      // Strict character allowlist prevents internal-tag injection (`__`, `:`, `|`, `=`, `;`, `,`)
      const sanitizeLine = (raw: string): string =>
        raw
          .replace(/[^A-Za-z0-9 '\-—–]/g, ' ')
          .replace(/__+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
      const sanitizeToken = (raw: string): string =>
        raw
          .replace(/[^A-Za-z0-9 '\-]/g, ' ')
          .replace(/__+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);
      const splitCsv = (raw: string | null): string[] =>
        raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];

      if (action.reset) {
        const presetKws = splitCsv(getInternalTagValue(card, 'manual_preset_kws')).map((k) =>
          k.toLowerCase()
        );
        if (presetKws.length > 0) {
          const kwSet = new Set(presetKws);
          card.grantedKeywords = card.grantedKeywords.filter((k) => !kwSet.has(k.trim().toLowerCase()));
          if (card.tempGrantedKeywords) {
            card.tempGrantedKeywords = card.tempGrantedKeywords.filter(
              (k) => !kwSet.has(k.trim().toLowerCase())
            );
          }
        }
        card.basePowerOverride = undefined;
        card.baseToughnessOverride = undefined;
        removeInternalTagsByPrefix(card, 'manual_');
        parts.push('characteristics reset');
      }

      if (action.colors === null) {
        removeInternalTag(card, 'manual_colors');
        removeInternalTag(card, 'manual_colors_eot');
        removeInternalTag(card, 'manual_colors_exp');
        parts.push('color override cleared');
      } else if (action.colors !== undefined) {
        const cleaned = sanitizeColors(action.colors);
        const val = cleaned.length > 0 ? cleaned.join(',') : 'NONE';
        if (action.untilEndOfTurn) {
          setInternalTag(card, 'manual_colors_eot', val);
          setInternalTag(card, 'manual_colors_exp', String(next.turnNumber));
        } else {
          setInternalTag(card, 'manual_colors', val);
          removeInternalTag(card, 'manual_colors_eot');
          removeInternalTag(card, 'manual_colors_exp');
        }
        parts.push(
          `colors set to ${cleaned.length > 0 ? cleaned.join('') : 'Colorless'}${
            action.untilEndOfTurn ? ' until EOT' : ''
          }`
        );
      } else if (action.addColors && action.addColors.length > 0) {
        const base = getEffectiveColors(card, next.turnNumber);
        const merged = sanitizeColors([...base, ...action.addColors]);
        const val = merged.length > 0 ? merged.join(',') : 'NONE';
        if (action.untilEndOfTurn) {
          setInternalTag(card, 'manual_colors_eot', val);
          setInternalTag(card, 'manual_colors_exp', String(next.turnNumber));
        } else {
          setInternalTag(card, 'manual_colors', val);
          removeInternalTag(card, 'manual_colors_eot');
          removeInternalTag(card, 'manual_colors_exp');
        }
        // Never leak printed colors of hidden hand/library cards in public logs
        parts.push(
          hidden
            ? `colors updated${action.untilEndOfTurn ? ' until EOT' : ''}`
            : `colors now ${merged.length > 0 ? merged.join('') : 'Colorless'}${
                action.untilEndOfTurn ? ' until EOT' : ''
              }`
        );
      }

      if (action.typeLineOverride === null) {
        removeInternalTag(card, 'manual_typeline');
        removeInternalTag(card, 'manual_typeline_eot');
        removeInternalTag(card, 'manual_typeline_exp');
        parts.push('type line override cleared');
      } else if (action.typeLineOverride !== undefined) {
        const cleaned = sanitizeLine(action.typeLineOverride);
        if (!cleaned) {
          if (action.untilEndOfTurn) {
            removeInternalTag(card, 'manual_typeline_eot');
            removeInternalTag(card, 'manual_typeline_exp');
          } else {
            removeInternalTag(card, 'manual_typeline');
          }
        } else if (action.untilEndOfTurn) {
          setInternalTag(card, 'manual_typeline_eot', cleaned);
          setInternalTag(card, 'manual_typeline_exp', String(next.turnNumber));
          removeInternalTag(card, 'manual_add_types_eot');
          removeInternalTag(card, 'manual_rem_types_eot');
          removeInternalTag(card, 'manual_type_eot_exp');
          parts.push(`type line set to "${cleaned}" until EOT`);
        } else {
          setInternalTag(card, 'manual_typeline', cleaned);
          removeInternalTag(card, 'manual_add_types');
          removeInternalTag(card, 'manual_rem_types');
          removeInternalTag(card, 'manual_typeline_eot');
          removeInternalTag(card, 'manual_typeline_exp');
          parts.push(`type line set to "${cleaned}"`);
        }
      }

      if (action.addTypes && action.addTypes.length > 0) {
        const addKey = action.untilEndOfTurn ? 'manual_add_types_eot' : 'manual_add_types';
        const remKey = action.untilEndOfTurn ? 'manual_rem_types_eot' : 'manual_rem_types';
        const existingAdded = splitCsv(getInternalTagValue(card, addKey));
        let existingRemoved = splitCsv(getInternalTagValue(card, remKey));
        const addedLabels: string[] = [];
        for (const raw of action.addTypes) {
          const tok = sanitizeToken(raw);
          if (!tok) continue;
          const low = tok.toLowerCase();
          existingRemoved = existingRemoved.filter((r) => r.toLowerCase() !== low);
          if (!existingAdded.some((a) => a.toLowerCase() === low)) {
            existingAdded.push(tok);
          }
          addedLabels.push(tok);
        }
        if (addedLabels.length > 0) {
          setInternalTag(card, addKey, existingAdded.join(','));
          if (existingRemoved.length > 0) {
            setInternalTag(card, remKey, existingRemoved.join(','));
          } else {
            removeInternalTag(card, remKey);
          }
          if (action.untilEndOfTurn) {
            setInternalTag(card, 'manual_type_eot_exp', String(next.turnNumber));
          }
          parts.push(`added type(s) ${addedLabels.join(', ')}${action.untilEndOfTurn ? ' until EOT' : ''}`);
        }
      }

      if (action.removeTypes && action.removeTypes.length > 0) {
        const addKey = action.untilEndOfTurn ? 'manual_add_types_eot' : 'manual_add_types';
        const remKey = action.untilEndOfTurn ? 'manual_rem_types_eot' : 'manual_rem_types';
        let existingAdded = splitCsv(getInternalTagValue(card, addKey));
        const existingRemoved = splitCsv(getInternalTagValue(card, remKey));
        const removedLabels: string[] = [];
        for (const raw of action.removeTypes) {
          const tok = sanitizeToken(raw);
          if (!tok) continue;
          const low = tok.toLowerCase();
          existingAdded = existingAdded.filter((a) => a.toLowerCase() !== low);
          if (!existingRemoved.some((r) => r.toLowerCase() === low)) {
            existingRemoved.push(tok);
          }
          removedLabels.push(tok);
        }
        if (removedLabels.length > 0) {
          if (existingAdded.length > 0) {
            setInternalTag(card, addKey, existingAdded.join(','));
          } else {
            removeInternalTag(card, addKey);
          }
          setInternalTag(card, remKey, existingRemoved.join(','));
          if (action.untilEndOfTurn) {
            setInternalTag(card, 'manual_type_eot_exp', String(next.turnNumber));
          }
          parts.push(`removed type(s) ${removedLabels.join(', ')}${action.untilEndOfTurn ? ' until EOT' : ''}`);
        }
      }

      if (action.abilitiesRemoved === true) {
        if (action.untilEndOfTurn) {
          setInternalTag(card, 'manual_no_abilities_eot', '1');
          setInternalTag(card, 'manual_no_abilities_exp', String(next.turnNumber));
        } else {
          setInternalTag(card, 'manual_no_abilities', '1');
          removeInternalTag(card, 'manual_no_abilities_eot');
          removeInternalTag(card, 'manual_no_abilities_exp');
        }
        parts.push(`loses all abilities${action.untilEndOfTurn ? ' until EOT' : ''}`);
      } else if (action.abilitiesRemoved === false || action.abilitiesRemoved === null) {
        removeInternalTag(card, 'manual_no_abilities');
        removeInternalTag(card, 'manual_no_abilities_eot');
        removeInternalTag(card, 'manual_no_abilities_exp');
        parts.push('abilities restored');
      }

      if (action.basePower !== undefined || action.baseToughness !== undefined) {
        if (action.basePower === null) {
          card.basePowerOverride = undefined;
        } else if (action.basePower !== undefined && Number.isFinite(action.basePower)) {
          card.basePowerOverride = Math.trunc(action.basePower);
        }
        if (action.baseToughness === null) {
          card.baseToughnessOverride = undefined;
        } else if (action.baseToughness !== undefined && Number.isFinite(action.baseToughness)) {
          card.baseToughnessOverride = Math.trunc(action.baseToughness);
        }
        if (card.basePowerOverride === undefined && card.baseToughnessOverride === undefined) {
          removeInternalTag(card, 'manual_base_pt_exp');
          parts.push('base P/T reset');
        } else {
          if (action.untilEndOfTurn) {
            setInternalTag(card, 'manual_base_pt_exp', String(next.turnNumber));
          } else {
            removeInternalTag(card, 'manual_base_pt_exp');
          }
          parts.push(
            `base P/T ${card.basePowerOverride ?? '?'}/${card.baseToughnessOverride ?? '?'}${
              action.untilEndOfTurn ? ' until EOT' : ''
            }`
          );
        }
      }

      if (action.grantKeywords && action.grantKeywords.length > 0) {
        const addedKws: string[] = [];
        const trackedPresetKws = splitCsv(getInternalTagValue(card, 'manual_preset_kws'));
        for (const rawKw of action.grantKeywords) {
          const kw = sanitizeToken(rawKw);
          if (!kw) continue;
          const kwLower = kw.toLowerCase();
          if (card.removedKeywords) {
            const kept = card.removedKeywords.filter((k) => k.trim().toLowerCase() !== kwLower);
            card.removedKeywords = kept.length > 0 ? kept : undefined;
          }
          const targetArr = action.untilEndOfTurn
            ? (card.tempGrantedKeywords ??= [])
            : card.grantedKeywords;
          if (!targetArr.some((k) => k.trim().toLowerCase() === kwLower)) {
            targetArr.push(kw);
          }
          if (!action.untilEndOfTurn && !trackedPresetKws.some((k) => k.toLowerCase() === kwLower)) {
            trackedPresetKws.push(kw);
          }
          addedKws.push(kw);
        }
        if (!action.untilEndOfTurn && trackedPresetKws.length > 0) {
          setInternalTag(card, 'manual_preset_kws', trackedPresetKws.join(','));
        }
        if (addedKws.length > 0) {
          parts.push(`gained ${addedKws.join(', ')}${action.untilEndOfTurn ? ' until EOT' : ''}`);
        }
      }

      const msg = `[Tabletop Assist] ${cardLabel}: ${parts.join('; ') || 'characteristics updated'}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: logCardName,
        instanceId: hidden ? undefined : card.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_SET_DAMAGE': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      if (action.amount !== undefined) {
        if (!Number.isFinite(action.amount)) return { ok: false, error: 'Invalid damage amount.' };
        card.damageMarked = Math.max(0, Math.trunc(action.amount));
      } else if (action.delta !== undefined) {
        if (!Number.isFinite(action.delta)) return { ok: false, error: 'Invalid damage delta.' };
        card.damageMarked = Math.max(0, card.damageMarked + Math.trunc(action.delta));
      } else {
        card.damageMarked = 0;
      }
      const hidden = isCardIdentityHiddenPublicly(card);
      const msg = `[Tabletop Assist] ${getPublicCardLabel(card)} marked damage set to ${card.damageMarked}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: getPublicLogCardName(card),
        instanceId: hidden ? undefined : card.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_SET_NOTE': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      // Strictly store user annotations on `card.note`, NEVER touching engine-internal `card.notes`!
      const cleaned =
        action.note === null
          ? ''
          : action.note.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
      card.note = cleaned ? cleaned : undefined;
      const cardLabel = getPublicCardLabel(card);
      const logCardName = getPublicLogCardName(card);
      const hidden = isCardIdentityHiddenPublicly(card);
      const msg = card.note
        ? hidden
          ? `[Tabletop Assist] Note updated on ${cardLabel}.`
          : `[Tabletop Assist] Note set on ${cardLabel}: "${card.note}".`
        : `[Tabletop Assist] Cleared note on ${cardLabel}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: logCardName,
        instanceId: hidden ? undefined : card.instanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_ADJUST_MANA': {
      const targetId = action.targetPlayerId ?? action.playerId;
      const target = next.players.find((p) => p.id === targetId);
      if (!target) return { ok: false, error: 'Target player not found.' };

      if (action.clear) {
        target.manaPool = createEmptyManaPool();
      }
      const parts: string[] = [];
      if (action.color && action.delta !== undefined && action.delta !== 0) {
        const d = safeInt(action.delta, 0);
        if (d !== 0) {
          target.manaPool[action.color] = Math.max(0, (target.manaPool[action.color] ?? 0) + d);
          parts.push(`${d > 0 ? '+' : ''}${d}{${action.color}}`);
        }
      }
      if (action.mana) {
        for (const c of ALL_MANA_COLORS) {
          const d = action.mana[c];
          if (d !== undefined && d !== 0) {
            const intD = safeInt(d, 0);
            if (intD !== 0) {
              target.manaPool[c] = Math.max(0, (target.manaPool[c] ?? 0) + intD);
              parts.push(`${intD > 0 ? '+' : ''}${intD}{${c}}`);
            }
          }
        }
      }
      const msg =
        action.clear && parts.length === 0
          ? `[Tabletop Assist] Cleared ${target.name}'s mana pool.`
          : `[Tabletop Assist] Adjusted ${target.name}'s mana (${parts.join(' ') || 'updated'}).`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_ADJUST_COMMANDER_TAX': {
      const target = next.players.find((p) => p.id === action.targetPlayerId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      if (!next.cards[action.commanderInstanceId]) {
        return { ok: false, error: 'Commander card not found.' };
      }
      const prev = target.commanderTax[action.commanderInstanceId] ?? 0;
      const updated =
        action.setAmount !== undefined
          ? Math.max(0, safeInt(action.setAmount, 0))
          : Math.max(0, prev + safeInt(action.delta, 0));
      target.commanderTax[action.commanderInstanceId] = updated;
      const cmdName = next.cards[action.commanderInstanceId]?.card.name ?? 'Commander';
      const msg = `[Tabletop Assist] ${target.name}'s commander tax for ${cmdName} set to +${updated}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: cmdName,
        instanceId: action.commanderInstanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_ADJUST_PLAYER_COUNTER': {
      const target = next.players.find((p) => p.id === action.targetPlayerId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      const key = (action.counterType ?? '').trim().toLowerCase();
      if (!key) return { ok: false, error: 'Player counter type cannot be empty.' };

      if (key === 'poison') {
        target.poison =
          action.setAmount !== undefined
            ? Math.max(0, safeInt(action.setAmount, 0))
            : Math.max(0, target.poison + safeInt(action.delta, 0));
        const msg = `[Tabletop Assist] ${target.name}'s poison counters set to ${target.poison}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
        return { ok: true };
      }

      const counters = target.playerCounters ?? (target.playerCounters = {});
      const prev = counters[key] ?? 0;
      const updated =
        action.setAmount !== undefined
          ? Math.max(0, safeInt(action.setAmount, 0))
          : Math.max(0, prev + safeInt(action.delta, 0));
      if (updated <= 0) {
        delete counters[key];
      } else {
        counters[key] = updated;
      }
      const msg = `[Tabletop Assist] ${target.name}'s ${key} counters set to ${Math.max(0, updated)}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_SET_GAME_MARKER': {
      const markers = next.markers ?? (next.markers = {});

      switch (action.marker) {
        case 'monarch': {
          if (!action.targetPlayerId) {
            markers.monarchPlayerId = null;
            next.monarchPlayerId = null;
            const msg = '[Tabletop Assist] Cleared The Monarch.';
            events.push(msg);
            appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          } else {
            const p = next.players.find((pl) => pl.id === action.targetPlayerId);
            if (!p) return { ok: false, error: 'Target player not found.' };
            markers.monarchPlayerId = p.id;
            next.monarchPlayerId = p.id;
            const msg = `[Tabletop Assist] ${p.name} is now The Monarch.`;
            events.push(msg);
            appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          }
          return { ok: true };
        }

        case 'initiative': {
          if (!action.targetPlayerId) {
            markers.initiativePlayerId = null;
            const msg = '[Tabletop Assist] Cleared The Initiative.';
            events.push(msg);
            appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          } else {
            const p = next.players.find((pl) => pl.id === action.targetPlayerId);
            if (!p) return { ok: false, error: 'Target player not found.' };
            markers.initiativePlayerId = p.id;
            const msg = `[Tabletop Assist] ${p.name} now has The Initiative.`;
            events.push(msg);
            appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          }
          return { ok: true };
        }

        case 'day_night': {
          markers.dayNight = action.dayNight ?? null;
          const label = markers.dayNight === 'day' ? 'Day' : markers.dayNight === 'night' ? 'Night' : 'None';
          const msg = `[Tabletop Assist] Day/Night set to ${label}.`;
          events.push(msg);
          appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          return { ok: true };
        }

        case 'ring_level': {
          const pid = action.targetPlayerId ?? action.playerId;
          const p = next.players.find((pl) => pl.id === pid);
          if (!p) return { ok: false, error: 'Target player not found.' };
          const map = markers.ringLevelByPlayer ?? (markers.ringLevelByPlayer = {});
          const level = Math.max(0, Math.min(4, safeInt(action.ringLevel, 0)));
          map[p.id] = level;
          const msg = `[Tabletop Assist] ${p.name}'s Ring Tempts level set to ${level}.`;
          events.push(msg);
          appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          return { ok: true };
        }

        case 'citys_blessing': {
          const pid = action.targetPlayerId ?? action.playerId;
          const p = next.players.find((pl) => pl.id === pid);
          if (!p) return { ok: false, error: 'Target player not found.' };
          const map = markers.citysBlessingByPlayer ?? (markers.citysBlessingByPlayer = {});
          const has = Boolean(action.citysBlessing);
          map[p.id] = has;
          const msg = `[Tabletop Assist] ${p.name} ${has ? "gained the City's Blessing" : "lost the City's Blessing"}.`;
          events.push(msg);
          appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          return { ok: true };
        }

        case 'dungeon_room': {
          const pid = action.targetPlayerId ?? action.playerId;
          const p = next.players.find((pl) => pl.id === pid);
          if (!p) return { ok: false, error: 'Target player not found.' };
          const map = markers.dungeonRoomByPlayer ?? (markers.dungeonRoomByPlayer = {});
          const room = action.dungeonRoom ? action.dungeonRoom.trim().slice(0, 60) : '';
          if (!room) {
            delete map[p.id];
            const msg = `[Tabletop Assist] Cleared ${p.name}'s dungeon room.`;
            events.push(msg);
            appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          } else {
            map[p.id] = room;
            const msg = `[Tabletop Assist] ${p.name} ventured into "${room}".`;
            events.push(msg);
            appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          }
          return { ok: true };
        }

        case 'add_emblem': {
          const pid = action.targetPlayerId ?? action.playerId;
          const p = next.players.find((pl) => pl.id === pid);
          if (!p) return { ok: false, error: 'Target player not found.' };
          const rawName = action.emblem?.name?.trim() ?? '';
          if (!rawName) return { ok: false, error: 'Emblem name is required.' };
          const emblems = p.emblems ?? (p.emblems = []);
          const id = action.emblem?.id?.trim() || `emblem_${next.actionSequence}_${emblems.length + 1}`;
          emblems.push({
            id,
            name: rawName.slice(0, 80),
            text: (action.emblem?.text ?? '').trim().slice(0, 300),
            sourceCardName: action.emblem?.sourceCardName?.trim(),
          });
          const msg = `[Tabletop Assist] ${p.name} received emblem: ${rawName}.`;
          events.push(msg);
          appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          return { ok: true };
        }

        case 'remove_emblem': {
          const pid = action.targetPlayerId ?? action.playerId;
          const p = next.players.find((pl) => pl.id === pid);
          if (!p) return { ok: false, error: 'Target player not found.' };
          if (!action.emblemId) return { ok: false, error: 'Emblem ID is required.' };
          const before = p.emblems?.length ?? 0;
          const removed = (p.emblems ?? []).find((e) => e.id === action.emblemId);
          p.emblems = (p.emblems ?? []).filter((e) => e.id !== action.emblemId);
          if (p.emblems.length === before) return { ok: false, error: 'Emblem not found.' };
          const msg = `[Tabletop Assist] Removed emblem "${removed?.name ?? action.emblemId}" from ${p.name}.`;
          events.push(msg);
          appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
          return { ok: true };
        }
      }
      return { ok: false, error: 'Unsupported game marker.' };
    }

    case 'MANUAL_REVEAL_CARDS': {
      const targetId = action.targetPlayerId ?? action.playerId;
      const collected = new Set<string>(action.instanceIds ?? []);

      if (action.revealHand) {
        for (const id of next.zones.hands[targetId] ?? []) {
          collected.add(id);
        }
      }
      if (action.revealTopLibrary && Number.isFinite(action.revealTopLibrary) && action.revealTopLibrary > 0) {
        const lib = next.zones.libraries[targetId] ?? [];
        const n = Math.min(Math.max(0, safeInt(action.revealTopLibrary, 0)), lib.length);
        for (let i = 0; i < n; i++) {
          collected.add(lib[i]);
        }
      }

      const cards = Array.from(collected)
        .map((id) => next.cards[id])
        .filter((c): c is CardInstance => Boolean(c));

      if (cards.length === 0) {
        return { ok: false, error: 'No matching cards found to reveal or hide.' };
      }

      if (action.hide) {
        for (const c of cards) {
          c.revealedToAll = false;
          c.revealedTo = undefined;
          c.visibleToPlayerIds = c.faceDown ? [c.controllerId || c.ownerId] : undefined;
        }
        const msg = `[Tabletop Assist] ${actorName} hid ${cards.length} revealed card(s).`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
        return { ok: true };
      }

      const toPlayers = action.toPlayers ?? 'all';
      if (toPlayers === 'all') {
        for (const c of cards) {
          c.revealedToAll = true;
          c.revealedTo = ['all'];
        }
        const names = cards.map((c) => c.card.name).join(', ');
        const msg = `[Tabletop Assist] ${actorName} revealed ${cards.length} card(s) to the table: ${names}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      } else {
        const validViewers = Array.from(
          new Set(toPlayers.filter((pid) => next.players.some((p) => p.id === pid)))
        );
        if (validViewers.length === 0) {
          return { ok: false, error: 'No valid viewer players specified.' };
        }
        for (const c of cards) {
          c.visibleToPlayerIds = Array.from(
            new Set([...(c.visibleToPlayerIds ?? []), ...validViewers])
          );
          c.revealedTo = Array.from(new Set([...(c.revealedTo ?? []), ...validViewers]));
        }
        const viewerNames = validViewers
          .map((pid) => next.players.find((p) => p.id === pid)?.name ?? pid)
          .join(', ');
        // Do NOT leak card names publicly when revealing privately!
        const msg = `[Tabletop Assist] ${actorName} privately revealed ${cards.length} card(s) to ${viewerNames}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      }
      return { ok: true };
    }

    case 'MANUAL_PEEK_LIBRARY': {
      const target = next.players.find((p) => p.id === action.targetPlayerId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      const zone = action.zone ?? 'library';
      const from = action.from ?? 'top';

      let sourceIds: string[];
      if (zone === 'library') {
        sourceIds = next.zones.libraries[target.id] ?? [];
      } else if (zone === 'hand') {
        sourceIds = next.zones.hands[target.id] ?? [];
      } else {
        sourceIds = next.zones.exile.filter((id) => next.cards[id]?.ownerId === target.id);
      }

      let picked: string[];
      if (action.count === 'all') {
        picked = [...sourceIds];
      } else {
        const n = Math.max(0, Math.min(sourceIds.length, safeInt(action.count, 0)));
        picked = from === 'bottom' ? sourceIds.slice(sourceIds.length - n) : sourceIds.slice(0, n);
      }

      const peek: PeekSession = {
        id: `peek_${next.actionSequence}_${action.playerId}_${target.id}_${zone}`,
        viewerPlayerId: action.playerId,
        targetPlayerId: target.id,
        zone,
        cardInstanceIds: picked,
        count: picked.length,
        from,
        revealToAll: Boolean(action.revealToAll),
        createdAtSequence: next.actionSequence,
      };

      // Replace any previous open peek by the same viewer over the same target + zone
      const existing = (next.activePeeks ?? []).filter(
        (pk) =>
          !(
            pk.viewerPlayerId === action.playerId &&
            pk.targetPlayerId === target.id &&
            pk.zone === zone
          )
      );
      next.activePeeks = [...existing, peek];

      const scopeLabel =
        action.count === 'all'
          ? `all ${picked.length} card(s) of`
          : `${from} ${picked.length} card(s) of`;
      const revealSuffix = action.revealToAll
        ? ` (revealed: ${picked.map((id) => next.cards[id]?.card.name ?? id).join(', ') || 'none'})`
        : '';
      const msg = `[Tabletop Assist] ${actorName} peeks at ${scopeLabel} ${target.name}'s ${zone}${revealSuffix}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_CLOSE_PEEK': {
      const peeks = next.activePeeks ?? [];
      const toClose = action.peekId
        ? peeks.filter((pk) => pk.id === action.peekId && pk.viewerPlayerId === action.playerId)
        : peeks.filter((pk) => pk.viewerPlayerId === action.playerId);

      const closeIds = new Set(toClose.map((pk) => pk.id));
      const remaining = peeks.filter((pk) => !closeIds.has(pk.id));
      next.activePeeks = remaining.length > 0 ? remaining : undefined;

      const shuffledTargets = new Set<string>();
      if (action.shuffleAfter) {
        for (const pk of toClose) {
          if (pk.zone === 'library' && !shuffledTargets.has(pk.targetPlayerId)) {
            shuffledTargets.add(pk.targetPlayerId);
            shufflePlayerLibrary(next, pk.targetPlayerId);
            closePeeksForZone(next, pk.targetPlayerId, 'library');
          }
        }
      }

      const shuffleSuffix = shuffledTargets.size > 0 ? ' and shuffled library' : '';
      const msg = `[Tabletop Assist] ${actorName} closed peek view${shuffleSuffix}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_ROLL_DIE': {
      const count = Math.max(1, Math.min(20, safeInt(action.count, 1)));
      const kind = action.kind ?? 'standard';
      const reasonSuffix = action.reason?.trim() ? ` — ${action.reason.trim().slice(0, 80)}` : '';

      if (kind === 'planar') {
        const faces: string[] = [];
        for (let i = 0; i < count; i++) {
          const step = nextInt(next.rngSeed, PLANAR_DIE_FACES.length);
          next.rngSeed = step.nextSeed;
          faces.push(PLANAR_DIE_FACES[step.value]);
        }
        const msg = `[Tabletop Assist] ${actorName} rolled ${count} Planar Die${count > 1 ? 's' : ''}: [${faces.join(', ')}]${reasonSuffix}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
        return { ok: true };
      }

      if (!Number.isFinite(action.sides) || action.sides < 2) {
        return { ok: false, error: 'Die must have at least 2 sides.' };
      }
      const sides = Math.max(2, Math.min(1000, safeInt(action.sides, 20)));
      const rolls: number[] = [];
      let total = 0;
      for (let i = 0; i < count; i++) {
        const step = nextInt(next.rngSeed, sides);
        next.rngSeed = step.nextSeed;
        const val = step.value + 1;
        rolls.push(val);
        total += val;
      }
      const msg =
        count === 1
          ? `[Tabletop Assist] ${actorName} rolled d${sides}: ${rolls[0]}${reasonSuffix}.`
          : `[Tabletop Assist] ${actorName} rolled ${count}d${sides}: [${rolls.join(', ')}] (total: ${total})${reasonSuffix}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_FLIP_COIN': {
      const count = Math.max(1, Math.min(20, safeInt(action.count, 1)));
      const reasonSuffix = action.reason?.trim() ? ` — ${action.reason.trim().slice(0, 80)}` : '';
      const flips: Array<'heads' | 'tails'> = [];
      for (let i = 0; i < count; i++) {
        const step = nextInt(next.rngSeed, 2);
        next.rngSeed = step.nextSeed;
        flips.push(step.value === 0 ? 'heads' : 'tails');
      }
      const headsCount = flips.filter((f) => f === 'heads').length;
      const tailsCount = flips.length - headsCount;
      const labels = flips.map((f) => (f === 'heads' ? 'Heads' : 'Tails')).join(', ');
      let callSuffix = '';
      if (action.called) {
        const won = flips.filter((f) => f === action.called).length;
        callSuffix =
          count === 1
            ? ` (called ${action.called}: ${won === 1 ? 'WON' : 'LOST'})`
            : ` (called ${action.called}: ${won}/${count} won)`;
      }
      const msg =
        count === 1
          ? `[Tabletop Assist] ${actorName} flipped a coin: ${labels}${callSuffix}${reasonSuffix}.`
          : `[Tabletop Assist] ${actorName} flipped ${count} coins: [${labels}] (${headsCount} Heads, ${tailsCount} Tails)${callSuffix}${reasonSuffix}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_SET_STEP': {
      if (!(action.step in MANUAL_STEP_TO_PHASE)) {
        return { ok: false, error: `Unknown step: ${action.step}` };
      }
      next.status = 'playing';
      for (const p of next.players) {
        p.hasKeptHand = true;
      }
      const prevActiveIdx = next.activePlayerIndex;
      if (action.activePlayerId) {
        const idx = next.players.findIndex((p) => p.id === action.activePlayerId);
        if (idx === -1) return { ok: false, error: 'Active player not found.' };
        next.activePlayerIndex = idx;
      }
      next.step = action.step;
      next.phase = MANUAL_STEP_TO_PHASE[action.step];
      next.passedPriorityPlayerIds = [];

      if (
        next.pendingDamageAssignment &&
        ((action.step !== 'first_strike_damage' && action.step !== 'combat_damage') ||
          next.activePlayerIndex !== prevActiveIdx ||
          (action.step === 'first_strike_damage') !== next.pendingDamageAssignment.isFirstStrikeStep)
      ) {
        next.pendingDamageAssignment = undefined;
      }

      if (action.priorityPlayerId) {
        const pIdx = next.players.findIndex((p) => p.id === action.priorityPlayerId);
        if (pIdx === -1) return { ok: false, error: 'Priority player not found.' };
        next.priorityPlayerIndex = pIdx;
      } else {
        next.priorityPlayerIndex = next.activePlayerIndex;
      }

      if (action.clearManaPools) {
        for (const p of next.players) {
          p.manaPool = createEmptyManaPool();
        }
      }

      if (
        action.step === 'beginning_of_combat' ||
        action.step === 'declare_attackers' ||
        action.step === 'declare_blockers'
      ) {
        next.combat.active = true;
      } else if (
        action.step !== 'first_strike_damage' &&
        action.step !== 'combat_damage' &&
        action.step !== 'end_of_combat'
      ) {
        next.combat = { active: false, attackers: [], blockers: [], damageAssigned: false };
      }

      const activeP = next.players[next.activePlayerIndex];
      const msg = `[Tabletop Assist] Step set to ${action.step.replace(/_/g, ' ')} (${activeP?.name ?? 'Active player'}'s turn).`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_PASS_TURN': {
      if (action.queueExtraTurnOnly) {
        const targetId =
          action.nextActivePlayerId ?? next.players[next.activePlayerIndex]?.id ?? action.playerId;
        const target = next.players.find((p) => p.id === targetId && !p.eliminated);
        if (!target) return { ok: false, error: 'Target player for extra turn not found or eliminated.' };
        const queue = next.extraTurnQueue ?? (next.extraTurnQueue = []);
        queue.push(target.id);
        const msg = `[Tabletop Assist] Queued an extra turn for ${target.name} (queue: ${queue.length}).`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
        return { ok: true };
      }

      next.status = 'playing';
      for (const p of next.players) {
        p.hasKeptHand = true;
      }

      // Cleanup EOT battlefield effects
      for (const id of next.zones.battlefield) {
        const inst = next.cards[id];
        if (!inst) continue;
        inst.damageMarked = 0;
        inst.tempPowerMod = 0;
        inst.tempToughnessMod = 0;
        inst.tempGrantedKeywords = [];
        expireManualCharacteristicOverridesForTurn(inst, next.turnNumber);
        removeInternalTag(inst, 'deathtouch_damaged');
        removeInternalTag(inst, 'unblockable_eot');
      }

      if (!action.keepMana) {
        for (const p of next.players) {
          p.manaPool = createEmptyManaPool();
        }
      }
      next.combat = { active: false, attackers: [], blockers: [], damageAssigned: false };
      next.pendingDamageAssignment = undefined;
      next.pendingTriggerOrder = undefined;

      let nextIdx = next.activePlayerIndex;
      if (action.extraTurn) {
        if (action.nextActivePlayerId) {
          const explicit = next.players.findIndex(
            (p) => p.id === action.nextActivePlayerId && !p.eliminated
          );
          if (explicit === -1) return { ok: false, error: 'Target player not found or eliminated.' };
          nextIdx = explicit;
        }
      } else if (action.nextActivePlayerId) {
        const explicit = next.players.findIndex(
          (p) => p.id === action.nextActivePlayerId && !p.eliminated
        );
        if (explicit === -1) return { ok: false, error: 'Next active player not found or eliminated.' };
        nextIdx = explicit;
      } else if (next.extraTurnQueue && next.extraTurnQueue.length > 0) {
        let pickedIdx = -1;
        while (next.extraTurnQueue.length > 0) {
          const queuedId = next.extraTurnQueue.shift()!;
          const idx = next.players.findIndex((p) => p.id === queuedId && !p.eliminated);
          if (idx !== -1) {
            pickedIdx = idx;
            break;
          }
        }
        if (next.extraTurnQueue.length === 0) next.extraTurnQueue = undefined;
        if (pickedIdx !== -1) {
          nextIdx = pickedIdx;
        } else {
          const n = next.players.length;
          for (let offset = 1; offset <= n; offset++) {
            const candidate = (next.activePlayerIndex + offset) % n;
            if (!next.players[candidate].eliminated) {
              nextIdx = candidate;
              break;
            }
          }
        }
      } else {
        const n = next.players.length;
        for (let offset = 1; offset <= n; offset++) {
          const candidate = (next.activePlayerIndex + offset) % n;
          if (!next.players[candidate].eliminated) {
            nextIdx = candidate;
            break;
          }
        }
      }

      next.activePlayerIndex = nextIdx;
      next.priorityPlayerIndex = nextIdx;
      next.turnNumber += 1;
      next.step = 'upkeep';
      next.phase = 'beginning';
      next.passedPriorityPlayerIds = [];

      const active = next.players[nextIdx];
      if (active) {
        if (action.untapActiveBoard !== false) {
          for (const id of next.zones.battlefield) {
            const inst = next.cards[id];
            if (!inst || inst.controllerId !== active.id || isPhasedOut(inst)) continue;
            if (inst.cantUntapNextUntap) {
              inst.cantUntapNextUntap = false;
            } else {
              inst.tapped = false;
            }
            inst.summoningSick = false;
          }
        }
        active.landPlaysRemaining = active.landPlaysPerTurn ?? 1;
      }
      resetTurnStats(next);

      const msg = `--- Turn ${next.turnNumber}: ${active?.name ?? 'Active player'}'s turn${
        action.extraTurn ? ' (Extra Turn)' : ''
      } ---`;
      events.push(msg);
      appendLog(next, 'turn', msg, {
        actorPlayerId: active?.id ?? action.playerId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_TOGGLE_CANT_UNTAP': {
      const card = next.cards[action.instanceId];
      if (!card) return { ok: false, error: 'Card not found.' };
      card.cantUntapNextUntap =
        action.cantUntap !== undefined ? action.cantUntap : !card.cantUntapNextUntap;
      const msg = `[Tabletop Assist] ${getPublicCardLabel(card)} ${
        card.cantUntapNextUntap ? "won't untap during next untap step" : 'will untap normally'
      }.`;
      events.push(msg);
      const logCardName = getPublicLogCardName(card);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName: logCardName,
        instanceId: logCardName ? card.instanceId : undefined,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_PUSH_STACK_ITEM': {
      const cardName = (action.cardName ?? '').trim().slice(0, 80);
      const abilityText = (action.abilityText ?? '').trim().slice(0, 300);
      if (!cardName || !abilityText) {
        return { ok: false, error: 'Stack item requires cardName and abilityText.' };
      }
      const srcCard = action.sourceInstanceId ? next.cards[action.sourceInstanceId]?.card : undefined;
      const item: StackItem = {
        id: `stk_manual_ab_${next.actionSequence}_${next.stack.length + 1}`,
        kind: action.kind,
        sourceInstanceId: action.sourceInstanceId ?? `manual_src_${next.actionSequence}`,
        controllerId: action.playerId,
        cardName,
        card: srcCard,
        abilityText,
        targets: action.targets ? action.targets.map((t) => ({ ...t })) : [],
        automationTier: 'manual',
        compiledEffects: [],
        requiresManualResolution: true,
        createdAtTurn: next.turnNumber,
      };
      next.stack.push(item);
      next.passedPriorityPlayerIds = [];

      const kindLabel = action.kind === 'triggered_ability' ? 'trigger' : 'ability';
      const msg = `[Tabletop Assist] ${actorName} put ${cardName} (${kindLabel}) on the stack: ${abilityText}`;
      events.push(msg);
      appendLog(next, 'manual', msg, {
        actorPlayerId: action.playerId,
        cardName,
        instanceId: action.sourceInstanceId,
        isManualOverride: true,
      });
      return { ok: true };
    }

    case 'MANUAL_EXILE_TOP': {
      const targetId = action.targetPlayerId ?? action.playerId;
      const target = next.players.find((p) => p.id === targetId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      const lib = next.zones.libraries[targetId] ?? [];
      const count = Math.min(Math.max(0, safeInt(action.count, 0)), lib.length);
      const faceDown = Boolean(action.faceDown);
      const viewers = faceDown
        ? Array.from(new Set(action.visibleToPlayerIds ?? [action.playerId]))
        : undefined;

      const exiledNames: string[] = [];
      for (let i = 0; i < count; i++) {
        const topId = next.zones.libraries[targetId][0];
        if (!topId) break;
        const c = next.cards[topId];
        if (c) exiledNames.push(c.card.name);
        moveCardToZone(next, topId, 'exile', {
          faceDown,
          visibleToPlayerIds: viewers,
          skipCommanderReplacement: true,
          isManualOverride: true,
          events,
        });
        pruneActivePeeksForCard(next, topId);
      }

      const msg = faceDown
        ? `[Tabletop Assist] ${actorName} exiled top ${count} card(s) of ${target.name}'s library face-down.`
        : `[Tabletop Assist] ${actorName} exiled top ${count} card(s) of ${target.name}'s library${
            exiledNames.length > 0 ? `: ${exiledNames.join(', ')}` : ''
          }.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_RANDOM_FROM_HAND': {
      const targetId = action.targetPlayerId ?? action.playerId;
      const target = next.players.find((p) => p.id === targetId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      const hand = next.zones.hands[targetId] ?? [];
      if (hand.length === 0) {
        return { ok: false, error: `${target.name}'s hand is empty.` };
      }

      const count = Math.min(Math.max(1, safeInt(action.count, 1)), hand.length);
      const pool = [...hand];
      const chosenIds: string[] = [];
      for (let i = 0; i < count; i++) {
        const step = nextInt(next.rngSeed, pool.length);
        next.rngSeed = step.nextSeed;
        const [pickedId] = pool.splice(step.value, 1);
        chosenIds.push(pickedId);
      }

      const chosenNames = chosenIds.map((id) => next.cards[id]?.card.name ?? id);
      for (const id of chosenIds) {
        const card = next.cards[id];
        if (!card) continue;
        if (action.mode === 'discard') {
          moveCardToZone(next, id, 'graveyard', {
            skipCommanderReplacement: isFullManualMode(next),
            isManualOverride: true,
            events,
          });
          pruneActivePeeksForCard(next, id);
        } else if (action.mode === 'exile') {
          moveCardToZone(next, id, 'exile', {
            skipCommanderReplacement: isFullManualMode(next),
            isManualOverride: true,
            events,
          });
          pruneActivePeeksForCard(next, id);
        } else if (action.mode === 'reveal') {
          card.revealedToAll = true;
          card.revealedTo = ['all'];
        }
      }

      const verb =
        action.mode === 'discard'
          ? 'discarded at random'
          : action.mode === 'exile'
          ? 'exiled at random'
          : 'revealed at random';
      const msg = `[Tabletop Assist] ${target.name} ${verb} ${chosenIds.length} card(s) from hand: ${chosenNames.join(', ')}.`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    case 'MANUAL_REORDER_LIBRARY_TOP': {
      const targetId = action.targetPlayerId ?? action.playerId;
      const target = next.players.find((p) => p.id === targetId);
      if (!target) return { ok: false, error: 'Target player not found.' };
      const lib = next.zones.libraries[targetId] ?? [];

      const topIds = action.topOrderIds ?? [];
      const bottomIds = action.bottomIds ?? [];
      const gyIds = action.graveyardIds ?? [];
      const allIds = [...topIds, ...bottomIds, ...gyIds];
      const uniqueIds = new Set(allIds);

      if (uniqueIds.size !== allIds.length) {
        return { ok: false, error: 'Duplicate card IDs provided in library reorder.' };
      }
      const libSet = new Set(lib);
      for (const id of allIds) {
        if (!libSet.has(id)) {
          return { ok: false, error: `Card ${id} is not in ${target.name}'s library.` };
        }
      }

      // Remove all referenced IDs from the library and clear stale library reveal memory
      // (`syncStaticRevealState` at end of `applyAction` still re-exposes the new index-0 card if Courser/Future Sight/Lantern is active)
      next.zones.libraries[targetId] = lib.filter((id) => !uniqueIds.has(id));
      for (const id of allIds) {
        const c = next.cards[id];
        if (c) {
          c.revealedTo = undefined;
          c.revealedToAll = false;
          c.visibleToPlayerIds = undefined;
          removeInternalTag(c, 'static_top_reveal');
        }
      }

      // Place topIds in exact order at index 0..topIds.length-1
      for (let i = topIds.length - 1; i >= 0; i--) {
        next.zones.libraries[targetId].unshift(topIds[i]);
      }

      // Append bottomIds to the bottom of the library
      for (const id of bottomIds) {
        next.zones.libraries[targetId].push(id);
      }

      // Move graveyardIds (Surveil) to owner's graveyard
      for (const id of gyIds) {
        moveCardToZone(next, id, 'graveyard', {
          skipCommanderReplacement: isFullManualMode(next),
          isManualOverride: true,
          events,
        });
        pruneActivePeeksForCard(next, id);
      }

      // Update ONLY the acting viewer's (or public) library peeks; close other players' private
      // library peeks on `targetId` so reordered unpeeked cards NEVER leak across players!
      if (next.activePeeks) {
        const updatedPeeks: PeekSession[] = [];
        for (const pk of next.activePeeks) {
          if (pk.targetPlayerId === targetId && pk.zone === 'library') {
            if (pk.viewerPlayerId === action.playerId || pk.revealToAll) {
              if (pk.from !== 'bottom') {
                const untouched = pk.cardInstanceIds.filter((id) => !uniqueIds.has(id));
                const reorderedTop = [...topIds, ...untouched];
                if (reorderedTop.length > 0) {
                  updatedPeeks.push({ ...pk, cardInstanceIds: reorderedTop, count: reorderedTop.length });
                }
              } else {
                const kept = pk.cardInstanceIds.filter((id) => !uniqueIds.has(id));
                if (kept.length > 0) {
                  updatedPeeks.push({ ...pk, cardInstanceIds: kept, count: kept.length });
                }
              }
            }
          } else {
            updatedPeeks.push(pk);
          }
        }
        next.activePeeks = updatedPeeks.length > 0 ? updatedPeeks : undefined;
      }

      // Never reveal card names kept on top/bottom of library!
      const msg = `[Tabletop Assist] ${actorName} reordered ${target.name}'s library (${topIds.length} top, ${bottomIds.length} bottom, ${gyIds.length} graveyard).`;
      events.push(msg);
      appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
      return { ok: true };
    }

    default:
      return { ok: false, error: `Unsupported manual action: ${action.type}` };
  }
}

/** Remove `instanceId` from combat (re-exported convenience helper). */
export { removePermanentFromCombat };
