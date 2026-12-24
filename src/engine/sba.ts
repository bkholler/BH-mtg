import type {
  CardInstance,
  CardLastKnownInfo,
  GameLogCategory,
  GameState,
  ManaColor,
  PlayerState,
  StackItem,
  TurnStats,
  ZoneType,
} from '@/types';
import {
  createTokenCardInstance,
  getActiveFaceLoyalty,
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasActiveSbaRelevantLayerEffects,
  hasKeyword,
  isActiveCreature,
  isActiveLand,
  isActiveLegendary,
  isActivePlaneswalker,
  isArtifact,
  isAura,
  isCreature,
  isEnchantment,
  isLand,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  parseStatNumber,
} from './cardUtils';
import { evaluateContinuousEffects, type ComputedCardCharacteristics } from './layers';
import {
  applyCounterReplacements,
  applyTokenReplacements,
  applyZoneChangeReplacements,
  isPhasedOut,
} from './replacements';
import { shuffleArray } from './rng';

export interface MoveCardOptions {
  toOwnerId?: string;
  position?: 'top' | 'bottom' | number;
  tapped?: boolean;
  faceDown?: boolean;
  skipCommanderReplacement?: boolean;
  /** True only for explicit Tabletop Assist overrides (allows overriding owner-zone rules if requested). */
  isManualOverride?: boolean;
  /** Preserve counters across zone changes (e.g. Skullbriar, manual override). */
  keepCounters?: boolean;
  /** Set explicit DFC/MDFC active face index during move (e.g. playing MDFC back face). */
  activeFaceIndex?: number;
  /** Explicit private viewer list when entering a zone face-down. */
  visibleToPlayerIds?: string[];
  /** Explicit known-card viewers when entering `hand` or `library` (e.g. `['all']` on revealed tutors). */
  revealTo?: string[];
  /** Optional pre-captured CR 608.2h LKI snapshot (used for simultaneous SBA deaths so anthems/lords still apply). */
  precomputedLki?: CardLastKnownInfo;
  /** Optional precomputed battlefield layer map to avoid O(N^2) re-evaluation during mass moves/elimination. */
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null;
  /** Skip CR 608.2h LKI capture when leaving battlefield (e.g. CR 800.4a player elimination cleanup). */
  skipLki?: boolean;
  events?: string[];
  onDied?: (instanceId: string, controllerId: string, previousActiveFaceIndex?: number) => void;
  onEnteredBattlefield?: (instanceId: string) => void;
}

/** Hooks registered by `effects.ts` to avoid ESM cycle between `sba.ts` <-> `effects.ts`. */
export interface ZoneTriggerHooks {
  onTokenCreated?: (
    state: GameState,
    tokenInstanceId: string,
    controllerId: string,
    events: string[]
  ) => void;
  onLeftBattlefield?: (
    state: GameState,
    instanceId: string,
    previousControllerId: string,
    events: string[],
    previousActiveFaceIndex?: number
  ) => void;
  onSimultaneousBatchDied?: (
    state: GameState,
    diedBatch: Array<{
      instanceId: string;
      controllerId: string;
      abilitiesRemoved?: boolean;
      previousActiveFaceIndex?: number;
    }>,
    preDeathObservers: Array<{ instanceId: string; controllerId: string; activeFaceIndex?: number }>,
    events: string[]
  ) => void;
  /** Fallback dies hook fired when a permanent moves battlefield -> graveyard without an explicit `options.onDied`. */
  onDiedDefault?: (
    state: GameState,
    instanceId: string,
    previousControllerId: string,
    events: string[],
    previousActiveFaceIndex?: number
  ) => void;
}

let zoneTriggerHooks: ZoneTriggerHooks | null = null;

export function registerZoneTriggerHooks(hooks: ZoneTriggerHooks): void {
  zoneTriggerHooks = hooks;
}

/**
 * Pure tag helpers stored inside `card.notes` so internal engine flags NEVER pollute `card.counters`
 * (preventing Proliferate / Doubling Season corruption!).
 */
const TAG_SEP = ' | ';

export function getInternalTagValue(card: CardInstance, key: string): string | null {
  const notes = card.notes;
  if (!notes || notes.indexOf(key) === -1) return null;
  const prefix = `__${key}:`;
  let searchFrom = 0;
  while (searchFrom < notes.length) {
    const idx = notes.indexOf(prefix, searchFrom);
    if (idx === -1) return null;
    // Ensure match begins at start of string or right after separator/whitespace
    const atBoundary =
      idx === 0 ||
      notes.slice(Math.max(0, idx - TAG_SEP.length), idx) === TAG_SEP ||
      notes.charCodeAt(idx - 1) === 32 ||
      notes.charCodeAt(idx - 1) === 124;
    if (atBoundary) {
      const start = idx + prefix.length;
      const end = notes.indexOf(TAG_SEP, start);
      return (end === -1 ? notes.slice(start) : notes.slice(start, end)).trim();
    }
    searchFrom = idx + 1;
  }
  return null;
}

export function hasInternalTag(card: CardInstance, key: string): boolean {
  return getInternalTagValue(card, key) !== null;
}

export function setInternalTag(card: CardInstance, key: string, value: string): void {
  removeInternalTag(card, key);
  const tag = `__${key}:${value}`;
  card.notes = card.notes ? `${card.notes}${TAG_SEP}${tag}` : tag;
}

export function removeInternalTag(card: CardInstance, key: string): void {
  if (!card.notes) return;
  const prefix = `__${key}:`;
  const kept = card.notes
    .split(TAG_SEP)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !p.startsWith(prefix));
  card.notes = kept.length > 0 ? kept.join(TAG_SEP) : undefined;
}

/** Create a fresh zeroed `TurnStats` snapshot. */
export function createEmptyTurnStats(): TurnStats {
  return {
    spellsCastThisTurn: 0,
    creaturesDiedThisTurn: 0,
    creaturesDiedByPlayer: {},
    lifeGainedByPlayer: {},
    lifeLostByPlayer: {},
    landsPlayedByPlayer: {},
  };
}

/** Lazily initialize `state.turnStats` on states created without it (backwards-compatible with saved snapshots). */
export function ensureTurnStats(state: GameState): TurnStats {
  if (!state.turnStats) {
    state.turnStats = {
      spellsCastThisTurn: state.players.reduce((sum, p) => sum + Math.max(0, p.cardsCastThisTurn ?? 0), 0),
      creaturesDiedThisTurn: 0,
      creaturesDiedByPlayer: {},
      lifeGainedByPlayer: {},
      lifeLostByPlayer: {},
      landsPlayedByPlayer: {},
    };
  }
  return state.turnStats;
}

/** Reset all per-turn counters cleanly at the start of every turn. */
export function resetTurnStats(state: GameState): void {
  state.turnStats = createEmptyTurnStats();
  for (const p of state.players) {
    p.cardsCastThisTurn = 0;
    p.spellsCastThisTurn = 0;
    p.creaturesDiedThisTurn = 0;
    p.lifeGainedThisTurn = 0;
    p.lifeLostThisTurn = 0;
    p.landsPlayedThisTurn = 0;
  }
}

/** Increment Storm count (total spells cast this turn across all players) and per-player spell counters cleanly. */
export function recordTurnSpellCast(state: GameState, playerId: string): void {
  // Always ensure turnStats BEFORE mutating `cardsCastThisTurn` so legacy snapshots never double-count!
  const stats = ensureTurnStats(state);
  stats.spellsCastThisTurn += 1;
  const player = state.players.find((p) => p.id === playerId);
  if (player) {
    player.cardsCastThisTurn = (player.cardsCastThisTurn ?? 0) + 1;
    player.spellsCastThisTurn = player.cardsCastThisTurn;
  }
}

/**
 * Flush a queue of simultaneous triggered abilities onto `state.stack` in APNAP order.
 * Pauses with `state.pendingTriggerOrder` whenever a living, non-bot player who opted into
 * `manualTriggerOrdering === true` controls 2+ consecutive triggers in the queue.
 */
export function flushTriggerQueueAPNAP(
  state: GameState,
  queue: StackItem[],
  events: string[]
): void {
  if (queue.length === 0) return;

  let cursor = 0;
  while (cursor < queue.length) {
    const controllerId = queue[cursor].controllerId;
    let end = cursor + 1;
    while (end < queue.length && queue[end].controllerId === controllerId) {
      end += 1;
    }

    const batch = queue.slice(cursor, end);
    const remaining = queue.slice(end);
    const ctrl = state.players.find((p) => p.id === controllerId);

    if (!ctrl || ctrl.eliminated) {
      cursor = end;
      continue;
    }

    if (batch.length >= 2 && ctrl.manualTriggerOrdering && !ctrl.isBot) {
      state.pendingTriggerOrder = {
        id: `trig_order_${state.actionSequence}_${state.stack.length}_${controllerId}`,
        controllerId: ctrl.id,
        items: batch,
        remainingQueue: remaining.length > 0 ? remaining : undefined,
      };
      const msg = `${ctrl.name} has ${batch.length} simultaneous triggers to order on the stack.`;
      events.push(msg);
      return;
    }

    for (const item of batch) {
      state.stack.push(item);
    }
    cursor = end;
  }
}

/** Increment per-turn creatures-died counters (total + controller breakdown) per CR 700.4. */
export function recordTurnCreatureDied(state: GameState, controllerId: string): void {
  const stats = ensureTurnStats(state);
  stats.creaturesDiedThisTurn += 1;
  stats.creaturesDiedByPlayer[controllerId] = (stats.creaturesDiedByPlayer[controllerId] ?? 0) + 1;
  const player = state.players.find((p) => p.id === controllerId);
  if (player) {
    player.creaturesDiedThisTurn = (player.creaturesDiedThisTurn ?? 0) + 1;
  }
}

function getStablePlayerTagAnchor(state: GameState, playerId: string): CardInstance | null {
  // Strictly zone-invariant & deterministic: O(1) lookup via player.commanders (lexicographically
  // smallest commander instanceId, identical to the full scan below without iterating 1,500+ tokens!).
  const player = state.players.find((p) => p.id === playerId);
  if (player && player.commanders.length > 0) {
    let bestCmd: CardInstance | null = null;
    let bestCmdId = '';
    for (let i = 0; i < player.commanders.length; i++) {
      const cid = player.commanders[i];
      const c = state.cards[cid];
      if (!c || c.isToken || c.ownerId !== playerId || !c.isCommander) continue;
      if (!bestCmd || cid < bestCmdId) {
        bestCmd = c;
        bestCmdId = cid;
      }
    }
    if (bestCmd) return bestCmd;
  }
  let bestCmd: CardInstance | null = null;
  let bestCmdId = '';
  let bestFallback: CardInstance | null = null;
  let bestFallbackId = '';
  for (const id in state.cards) {
    const c = state.cards[id];
    if (!c || c.isToken || c.ownerId !== playerId) continue;
    if (c.isCommander) {
      if (!bestCmd || id < bestCmdId) {
        bestCmd = c;
        bestCmdId = id;
      }
    } else if (!bestFallback || id < bestFallbackId) {
      bestFallback = c;
      bestFallbackId = id;
    }
  }
  return bestCmd ?? bestFallback;
}

/**
 * Track creatures exiled from the battlefield this turn by controller (for Vren, the Relentless, etc.).
 * Stored as a turn-scoped internal tag on the player's stable non-token anchor card (zero schema mutation).
 */
export function recordTurnCreatureExiledFromBattlefield(state: GameState, controllerId: string): void {
  if (state.status !== 'playing') return;
  const anchor = getStablePlayerTagAnchor(state, controllerId);
  if (!anchor) return;
  const raw = getInternalTagValue(anchor, 'turn_creatures_exiled');
  let count = 0;
  if (raw) {
    const sepIdx = raw.indexOf('@');
    if (sepIdx > 0) {
      const turn = parseInt(raw.slice(0, sepIdx), 10);
      const prev = parseInt(raw.slice(sepIdx + 1), 10);
      if (turn === state.turnNumber && Number.isFinite(prev) && prev > 0) {
        count = prev;
      }
    }
  }
  setInternalTag(anchor, 'turn_creatures_exiled', `${state.turnNumber}@${count + 1}`);
}

/** Return total creatures exiled from under opponents' control during the current turn. */
export function getOpponentCreaturesExiledThisTurn(state: GameState, controllerId: string): number {
  let total = 0;
  for (const p of state.players) {
    if (p.id === controllerId) continue;
    const anchor = getStablePlayerTagAnchor(state, p.id);
    if (!anchor) continue;
    const raw = getInternalTagValue(anchor, 'turn_creatures_exiled');
    if (!raw) continue;
    const sepIdx = raw.indexOf('@');
    if (sepIdx <= 0) continue;
    const turn = parseInt(raw.slice(0, sepIdx), 10);
    const cnt = parseInt(raw.slice(sepIdx + 1), 10);
    if (turn === state.turnNumber && Number.isFinite(cnt) && cnt > 0) {
      total += cnt;
    }
  }
  return total;
}

/** Return true if a token `instanceId` is still referenced as the source of a live stack item, trigger order queue, or pending choice (LKI preservation per CR 608.2h). */
function isTokenReferencedOnStackOrChoice(state: GameState, instanceId: string): boolean {
  for (let i = 0; i < state.stack.length; i++) {
    if (state.stack[i].sourceInstanceId === instanceId) return true;
  }
  if (state.pendingTriggerOrder) {
    for (const item of state.pendingTriggerOrder.items) {
      if (item.sourceInstanceId === instanceId) return true;
    }
    if (state.pendingTriggerOrder.remainingQueue) {
      for (const item of state.pendingTriggerOrder.remainingQueue) {
        if (item.sourceInstanceId === instanceId) return true;
      }
    }
  }
  if (state.pendingChoice && state.pendingChoice.sourceInstanceId === instanceId) {
    return true;
  }
  return false;
}

/** Track positive life gain and negative life loss (damage, drain, life payments) separately for the current turn. */
export function recordTurnLifeChange(state: GameState, playerId: string, delta: number): void {
  if (state.status !== 'playing' || !Number.isFinite(delta) || delta === 0) return;
  const stats = ensureTurnStats(state);
  const player = state.players.find((p) => p.id === playerId);
  if (delta > 0) {
    stats.lifeGainedByPlayer[playerId] = (stats.lifeGainedByPlayer[playerId] ?? 0) + delta;
    if (player) {
      player.lifeGainedThisTurn = (player.lifeGainedThisTurn ?? 0) + delta;
    }
    const anchor = getTurnCounterAnchor(state, playerId);
    if (anchor) {
      setInternalTag(anchor, `last_life_gained_t${state.turnNumber}`, String(delta));
    }
  } else {
    const lost = Math.abs(delta);
    stats.lifeLostByPlayer[playerId] = (stats.lifeLostByPlayer[playerId] ?? 0) + lost;
    if (player) {
      player.lifeLostThisTurn = (player.lifeLostThisTurn ?? 0) + lost;
    }
  }
}

/** Increment per-turn lands-played counter for `playerId`. */
export function recordTurnLandPlayed(state: GameState, playerId: string): void {
  const stats = ensureTurnStats(state);
  stats.landsPlayedByPlayer[playerId] = (stats.landsPlayedByPlayer[playerId] ?? 0) + 1;
  const player = state.players.find((p) => p.id === playerId);
  if (player) {
    player.landsPlayedThisTurn = (player.landsPlayedThisTurn ?? 0) + 1;
  }
}

function getTurnCounterAnchor(state: GameState, playerId: string): CardInstance | null {
  const player = state.players.find((p) => p.id === playerId);
  if (player && player.commanders.length > 0) {
    const cmd = state.cards[player.commanders[0]];
    if (cmd) return cmd;
  }
  for (const id in state.cards) {
    const inst = state.cards[id];
    if (inst && inst.ownerId === playerId && !inst.isToken) return inst;
  }
  return null;
}

function incrementAnchoredTurnMetric(
  state: GameState,
  playerId: string,
  prefix: string,
  delta: number
): void {
  if (state.status !== 'playing' || delta <= 0) return;
  const anchor = getTurnCounterAnchor(state, playerId);
  if (!anchor) return;
  const key = `${prefix}${state.turnNumber}`;
  const prev = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
  setInternalTag(anchor, key, String(prev + delta));
}

function readAnchoredTurnMetric(state: GameState, playerId: string, prefix: string): number {
  const anchor = getTurnCounterAnchor(state, playerId);
  if (!anchor) return 0;
  const key = `${prefix}${state.turnNumber}`;
  return Math.max(0, parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0);
}

/** Track number of tokens created by `playerId` during the current turn (for Thalisse, Bennie Bracks, etc.). */
export function recordTokensCreatedThisTurn(state: GameState, playerId: string, count: number): void {
  incrementAnchoredTurnMetric(state, playerId, 'tokens_created_t', count);
}

export function getTokensCreatedThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'tokens_created_t');
}

/** CR 700.11: Track each time a permanent card is put into `playerId`'s graveyard from anywhere this turn (The Mycotyrant). */
export function recordDescendedThisTurn(state: GameState, playerId: string, count = 1): void {
  incrementAnchoredTurnMetric(state, playerId, 'descended_t', count);
}

export function getDescendedThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'descended_t');
}

/** Track instant & sorcery spells cast by `playerId` this turn (for Thousand-Year Storm, Rionya, etc.). */
export function recordInstantSorceryCastThisTurn(state: GameState, playerId: string): void {
  incrementAnchoredTurnMetric(state, playerId, 'inst_sorc_cast_t', 1);
}

export function getInstantSorceriesCastThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'inst_sorc_cast_t');
}

/** Track whether `playerId` declared at least one attacker this turn (CR Raid check for Midnight Snack, etc.). */
export function recordPlayerAttackedThisTurn(state: GameState, playerId: string): void {
  incrementAnchoredTurnMetric(state, playerId, 'attacked_t', 1);
}

export function hasPlayerAttackedThisTurn(state: GameState, playerId: string): boolean {
  return readAnchoredTurnMetric(state, playerId, 'attacked_t') > 0;
}

/** Read how many cards `playerId` has drawn during the current turn (populated by `drawCardsForPlayer`). */
export function getCardsDrawnThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'draws_t');
}

/** Read the exact amount of life gained in `playerId`'s most recent life-gain event this turn (for Well of Lost Dreams). */
export function getLastLifeGained(state: GameState, playerId: string): number {
  const anchor = getTurnCounterAnchor(state, playerId);
  if (!anchor) return 0;
  return Math.max(0, parseInt(getInternalTagValue(anchor, `last_life_gained_t${state.turnNumber}`) ?? '0', 10) || 0);
}

/** Track repeated spell copies created by `playerId` this turn (deterministic loop guard for Dualcaster Mage + Twinflame / Ghostly Flicker). */
export function recordSpellCopyCreatedThisTurn(state: GameState, playerId: string, count = 1): void {
  incrementAnchoredTurnMetric(state, playerId, 'spell_copies_t', count);
}

export function getSpellCopiesCreatedThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'spell_copies_t');
}

/** Remove a permanent from active combat declarations (CR 506.4). */
export function removePermanentFromCombat(state: GameState, instanceId: string): void {
  state.combat.attackers = state.combat.attackers.filter((a) => a.attackerId !== instanceId);
  for (const atk of state.combat.attackers) {
    atk.blockerIds = atk.blockerIds.filter((b) => b !== instanceId);
  }
  state.combat.blockers = state.combat.blockers.filter(
    (b) => b.blockerId !== instanceId && b.blockingAttackerId !== instanceId
  );
}

/** CR 702.16c: Return true if `host` has Protection from `auraCard` (blocking attachment and causing SBA 704.5m detach). */
export function hostHasProtectionFromAura(
  auraCard: CardInstance,
  host: CardInstance,
  precomputedLayerMap?: Record<
    string,
    {
      keywords?: string[];
      abilitiesRemoved?: boolean;
      colors?: ManaColor[];
    }
  > | null,
  effectiveHostKeywords?: readonly string[]
): boolean {
  const hostLayer = precomputedLayerMap?.[host.instanceId];
  const auraLayer = precomputedLayerMap?.[auraCard.instanceId];
  const auraColors: readonly ManaColor[] = (auraLayer?.colors ?? auraCard.card.colors ?? []).filter(
    (c): c is ManaColor => c !== 'C'
  );
  const removed = new Set((host.removedKeywords ?? []).map((k) => k.trim().toLowerCase()));

  const phrases: string[] = [];
  if (effectiveHostKeywords && effectiveHostKeywords.length > 0) {
    for (const kw of effectiveHostKeywords) {
      if (kw.toLowerCase().includes('protection')) phrases.push(kw.toLowerCase());
    }
  } else if (hostLayer?.keywords) {
    for (const kw of hostLayer.keywords) {
      if (kw.toLowerCase().includes('protection')) phrases.push(kw.toLowerCase());
    }
  } else {
    const rawKws = [
      ...(host.card.keywords ?? []),
      ...(host.grantedKeywords ?? []),
      ...(host.tempGrantedKeywords ?? []),
    ];
    for (const kw of rawKws) {
      const low = kw.trim().toLowerCase();
      if (low.includes('protection') && !removed.has(low)) {
        phrases.push(low);
      }
    }
  }
  if (!hostLayer?.abilitiesRemoved && !host.faceDown) {
    const oracle = (host.card.oracleText ?? '').toLowerCase();
    if (oracle.includes('protection from')) {
      const re = /\bprotection\s+from\s+([^\n.;(]+)/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(oracle)) !== null) {
        const phrase = `protection from ${m[1].trim()}`;
        if (!removed.has(phrase)) phrases.push(phrase);
      }
    }
  }

  if (phrases.length === 0) return false;

  const colorWords: Array<[string, ManaColor]> = [
    ['white', 'W'],
    ['blue', 'U'],
    ['black', 'B'],
    ['red', 'R'],
    ['green', 'G'],
  ];

  for (const p of phrases) {
    if (/\bprotection\s+from\s+everything\b/.test(p)) return true;
    if (/\bprotection\s+from\s+(?:enchantments?|auras?)\b/.test(p)) return true;
    if (/\bprotection\s+from\s+all\s+colors\b/.test(p) && auraColors.length > 0) return true;
    if (/\bprotection\s+from\s+monocolored\b/.test(p) && auraColors.length === 1) return true;
    if (/\bprotection\s+from\s+multicolored\b/.test(p) && auraColors.length >= 2) return true;
    if (/\bprotection\s+from\s+colorless\b/.test(p) && auraColors.length === 0) return true;
    for (const [word, code] of colorWords) {
      if (new RegExp(`\\b${word}\\b`).test(p) && auraColors.includes(code)) {
        return true;
      }
    }
  }
  return false;
}

/** Check whether an Aura can legally enchant `host` according to its "Enchant <type>" clause & CR 702.16c Protection (CR 704.5m). */
export function isLegalAuraHost(
  auraCard: CardInstance,
  host: CardInstance,
  precomputedLayerMap?: Record<
    string,
    {
      typeLine: string;
      subtypes: string[];
      isCreature: boolean;
      isLand: boolean;
      isArtifact: boolean;
      isEnchantment: boolean;
      isPlaneswalker: boolean;
      keywords?: string[];
      abilitiesRemoved?: boolean;
      colors?: ManaColor[];
    }
  > | null,
  turnNumber?: number,
  effectiveHostKeywords?: readonly string[]
): boolean {
  if (host.zone !== 'battlefield') return false;
  if (hostHasProtectionFromAura(auraCard, host, precomputedLayerMap, effectiveHostKeywords)) {
    return false;
  }
  const oracle = auraCard.card.oracleText ?? '';
  const match = oracle.match(/^Enchant\s+([^\n.(]+)/im);
  if (!match) {
    return true;
  }
  const targetDesc = match[1].trim().toLowerCase();

  // Controller restrictions ("Enchant creature you control", "Enchant creature an opponent controls")
  if (/\byou\s+control\b/.test(targetDesc) && host.controllerId !== auraCard.controllerId) {
    return false;
  }
  if (
    (/\ban\s+opponent\s+controls\b/.test(targetDesc) || /\byou\s+don't\s+control\b/.test(targetDesc)) &&
    host.controllerId === auraCard.controllerId
  ) {
    return false;
  }

  const hostLayer = precomputedLayerMap?.[host.instanceId];
  const hostIsCreature = hostLayer
    ? hostLayer.isCreature
    : turnNumber !== undefined
      ? isActiveCreature(host, turnNumber)
      : getActiveFaceTypeLine(host).toLowerCase().includes('creature') ||
        Boolean(host.faceDown) ||
        (host.basePowerOverride !== undefined && host.baseToughnessOverride !== undefined);
  const hostIsLand = hostLayer ? hostLayer.isLand : isActiveLand(host);
  const hostIsArtifact = hostLayer ? hostLayer.isArtifact : isArtifact(host.card);
  const hostIsEnchantment = hostLayer ? hostLayer.isEnchantment : isEnchantment(host.card);
  const hostIsPlaneswalker = hostLayer ? hostLayer.isPlaneswalker : isActivePlaneswalker(host);

  // Handle "nonland permanent" before generic land/permanent checks!
  if (/\bnonland\s+permanent\b/.test(targetDesc)) {
    return !hostIsLand;
  }
  if (/^permanent\b/.test(targetDesc) && !/\b(?:creature|land|artifact|enchantment|planeswalker)\b/.test(targetDesc)) {
    return true;
  }

  // Basic land subtype Auras (e.g. Utopia Sprawl -> "Enchant Forest", Chained to the Rocks -> "Enchant Mountain you control")
  // Honor CR 613 Layer 4 subtypes when available (e.g. Yavimaya, Cradle of Growth / Blood Moon)!
  const hostTypeLower = (hostLayer?.typeLine ?? host.card.typeLine).toLowerCase();
  const hostSubtypesLower = hostLayer ? hostLayer.subtypes.map((s) => s.toLowerCase()) : null;
  const hasLandSubtype = (sub: string) =>
    hostSubtypesLower ? hostSubtypesLower.includes(sub) : hostTypeLower.includes(sub);

  const landSubtypeChecks: boolean[] = [];
  if (/\bforest\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('forest'));
  if (/\bisland\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('island'));
  if (/\bplains\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('plains'));
  if (/\bswamp\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('swamp'));
  if (/\bmountain\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('mountain'));

  // Collect ALL type predicates for multi-type Auras (e.g. "Enchant creature, land, or planeswalker")
  const checks: boolean[] = [...landSubtypeChecks];
  if (/\bcreature\b/.test(targetDesc)) checks.push(hostIsCreature);
  if (/\bland\b/.test(targetDesc)) checks.push(hostIsLand);
  if (/\bartifact\b/.test(targetDesc)) checks.push(hostIsArtifact);
  if (/\benchantment\b/.test(targetDesc)) checks.push(hostIsEnchantment);
  if (/\bplaneswalker\b/.test(targetDesc)) checks.push(hostIsPlaneswalker);

  return checks.length > 0 ? checks.some(Boolean) : true;
}

/** Append a structured log entry onto mutable draft `state`. */
export function appendLog(
  state: GameState,
  category: GameLogCategory,
  message: string,
  extra?: {
    actorPlayerId?: string;
    cardName?: string;
    instanceId?: string;
    isManualOverride?: boolean;
  }
): void {
  const id = `log_${state.actionSequence}_${state.log.length + 1}`;
  state.log.push({
    id,
    turn: state.turnNumber,
    phase: state.phase,
    step: state.step,
    timestamp: new Date().toISOString(),
    category,
    message,
    ...extra,
  });
  if (state.log.length > 500) {
    state.log.splice(0, state.log.length - 500);
  }
}

/** Remove `instanceId` from whichever zone array(s) currently reference it. */
export function removeCardFromAllZones(state: GameState, instanceId: string): void {
  for (const pid of Object.keys(state.zones.libraries)) {
    const arr = state.zones.libraries[pid];
    const idx = arr.indexOf(instanceId);
    if (idx !== -1) arr.splice(idx, 1);
  }
  for (const pid of Object.keys(state.zones.hands)) {
    const arr = state.zones.hands[pid];
    const idx = arr.indexOf(instanceId);
    if (idx !== -1) arr.splice(idx, 1);
  }
  for (const pid of Object.keys(state.zones.graveyards)) {
    const arr = state.zones.graveyards[pid];
    const idx = arr.indexOf(instanceId);
    if (idx !== -1) arr.splice(idx, 1);
  }
  for (const pid of Object.keys(state.zones.command)) {
    const arr = state.zones.command[pid];
    const idx = arr.indexOf(instanceId);
    if (idx !== -1) arr.splice(idx, 1);
  }
  const bfIdx = state.zones.battlefield.indexOf(instanceId);
  if (bfIdx !== -1) state.zones.battlefield.splice(bfIdx, 1);

  const exIdx = state.zones.exile.indexOf(instanceId);
  if (exIdx !== -1) state.zones.exile.splice(exIdx, 1);
}

/**
 * Move a card cleanly between zones while enforcing MTG Comprehensive Rules zone invariants:
 * - CR 400.3: Cards moving to library/hand/graveyard/command ALWAYS move to their owner's zone
 * - CR 111.7 & 603.10a: Tokens trigger `dies` BEFORE ceasing to exist in non-battlefield zones
 * - CR 302.6 & 506.4: Control changes set summoning sickness and remove creatures from combat
 * - CR 903.9a/b: Commander moving to graveyard, exile, or library returns to owner's Command Zone
 */
export function moveCardToZone(
  state: GameState,
  instanceId: string,
  toZone: ZoneType,
  options: MoveCardOptions = {}
): void {
  const card = state.cards[instanceId];
  if (!card) return;

  const fromZone = card.zone;
  const previousControllerId = card.controllerId;
  const previousActiveFaceIndex = card.activeFaceIndex;
  // Snapshot Layer-4-aware creature status BEFORE clearing battlefield overrides / activeFaceIndex (CR 700.4)
  let bfLayerMap: Record<string, ComputedCardCharacteristics> | null | undefined = options.precomputedLayerMap;
  let wasActiveCreatureOnBf = false;
  if (fromZone === 'battlefield' && !isPhasedOut(card)) {
    if (bfLayerMap === undefined && state.settings.rulesMode !== 'full_manual' && hasActiveLayerEffects(state, instanceId)) {
      bfLayerMap = evaluateContinuousEffects(state, {
        battlefieldOnly: true,
        includeInstanceIds: [instanceId],
      });
    }
    wasActiveCreatureOnBf = bfLayerMap?.[instanceId]
      ? bfLayerMap[instanceId].isCreature
      : isActiveCreature(card, state.turnNumber);
  }

  // CR 614.4 & 614.10a: Evaluate zone-change replacements BEFORE removing card from battlefield or
  // stripping battlefield state (so Rest in Peace exiles itself on destruction, Humility suppresses
  // Blightsteel Colossus shuffle replacement, and Kalitas sees layer-computed isCreature!).
  let replacedZone: ZoneType = toZone;
  let replacedPosition = options.position;
  let shouldShuffleOwnerLib = false;
  let kalitasVoidCounter = false;
  let pendingExtraTokens:
    | ReturnType<typeof applyZoneChangeReplacements>['extraTokens']
    | undefined;
  let zoneRepAppliedSource: string | undefined;

  if (!options.isManualOverride && state.settings.rulesMode !== 'full_manual' && fromZone !== toZone) {
    const zRep = applyZoneChangeReplacements(state, instanceId, fromZone, toZone);
    replacedZone = zRep.finalZone;
    if (zRep.libraryPosition === 'bottom') {
      replacedPosition = 'bottom';
    } else if (zRep.libraryPosition === 'shuffle') {
      replacedPosition = 'top';
      shouldShuffleOwnerLib = true;
    }
    if (zRep.voidCounter) {
      kalitasVoidCounter = true;
    }
    zoneRepAppliedSource = zRep.appliedSource;
    pendingExtraTokens = zRep.extraTokens;
  }

  // CR 608.2h: Capture Last Known Information (LKI) BEFORE removing from battlefield so static anthems,
  // lords, and continuous Layer 4/7 effects on the battlefield STILL apply to the departing permanent!
  let lkiSnapshot: CardLastKnownInfo | null = null;
  if (fromZone === 'battlefield' && replacedZone !== 'battlefield' && !options.skipLki) {
    if (options.precomputedLki) {
      lkiSnapshot = options.precomputedLki;
    } else {
      const activeCrea = isActiveCreature(card, state.turnNumber);
      const activeLand = isActiveLand(card);
      const activeLeg = isActiveLegendary(card);
      const lkiPt = activeCrea ? getEffectivePowerToughness(state, instanceId, bfLayerMap) : null;
      const countersCopy: Record<string, number> = {};
      for (const [ck, cv] of Object.entries(card.counters)) {
        if (!ck.startsWith('__') && cv > 0) countersCopy[ck] = cv;
      }
      lkiSnapshot = {
        power: lkiPt ? Math.max(0, lkiPt.power) : Math.max(0, parseStatNumber(card.card.power)),
        toughness: lkiPt ? Math.max(0, lkiPt.toughness) : Math.max(0, parseStatNumber(card.card.toughness)),
        manaValue: Math.max(0, card.card.cmc ?? 0),
        isCreature: activeCrea,
        isLand: activeLand,
        isLegendary: activeLeg,
        activeFaceIndex: card.activeFaceIndex ?? 0,
        controllerId: previousControllerId,
        counters: Object.keys(countersCopy).length > 0 ? countersCopy : undefined,
      };
    }
  }

  // Remove from all zone arrays so a card can NEVER appear in two zones
  removeCardFromAllZones(state, instanceId);

  if (fromZone === 'battlefield' && replacedZone !== 'battlefield') {
    // If this was a control-changing Aura leaving the battlefield, return host control to owner (CR 302.6 / 506.4)
    if (
      card.attachedTo &&
      (card.card.name.toLowerCase() === 'control magic' ||
        /you control enchanted (?:creature|permanent)/i.test(card.card.oracleText ?? ''))
    ) {
      const host = state.cards[card.attachedTo];
      if (host && host.zone === 'battlefield') {
        const hostPrevCtrl = host.controllerId;
        host.controllerId = host.ownerId;
        if (host.controllerId !== hostPrevCtrl) {
          host.summoningSick = isCreature(host.card);
          removePermanentFromCombat(state, host.instanceId);
        }
      }
    }

    card.tapped = false;
    card.damageMarked = 0;
    card.powerMod = 0;
    card.toughnessMod = 0;
    card.tempPowerMod = 0;
    card.tempToughnessMod = 0;
    card.grantedKeywords = [];
    card.tempGrantedKeywords = [];
    card.removedKeywords = undefined;
    card.basePowerOverride = undefined;
    card.baseToughnessOverride = undefined;
    card.phasedOut = undefined;
    card.cantUntapNextUntap = undefined;
    // Defer clearing `card.activeFaceIndex = undefined` until AFTER `onLeftBattlefield` / `onDied` hooks complete
    // so every death/LTB path sees the departing DFC face cleanly even if a caller omits `previousActiveFaceIndex`!
    if (!options.keepCounters) {
      card.counters = {};
    }
    card.summoningSick = false;
    card.attachedTo = undefined;
    // Clear CR 400.7 object-local tags when leaving battlefield (preserving player_experience!)
    removeInternalTag(card, 'return_control_eot');
    removeInternalTag(card, 'deathtouch_damaged');
    removeInternalTag(card, 'entered_under_non_owner');
    removeInternalTag(card, 'loyalty_activated_turn');
    removeInternalTag(card, 'goaded_by');
    removeInternalTag(card, 'phased_out');
    removeInternalTag(card, 'evoke_pending');
    removeInternalTag(card, 'flashback_cast');
    removeInternalTag(card, 'unblockable_eot');
    removeInternalTag(card, 'dealt_first_strike_damage');
    removeInternalTag(card, 'just_detached_from');
    removeInternalTag(card, 'switch_pt');
    removeInternalTag(card, 'sakashima_copy_pow');
    removeInternalTag(card, 'sakashima_copy_tgh');
    removeInternalTag(card, 'sakashima_copy_kws');
    removeInternalTag(card, 'sakashima_copy_name');
    removeInternalTag(card, 'granted_subtypes');
    removeInternalTag(card, 'cant_block');

    // Store pre-departure LKI snapshot on dedicated internal `card.lastKnownInfo` (NEVER polluting user-visible `card.notes`!)
    card.lastKnownInfo = lkiSnapshot ?? undefined;

    // Detach any attachments pointing to this permanent (preserve LKI tag for "equipped/enchanted creature dies" triggers!)
    for (const bfId of state.zones.battlefield) {
      const other = state.cards[bfId];
      if (other && other.attachedTo === instanceId) {
        setInternalTag(other, 'just_detached_from', `${instanceId}@${state.actionSequence}`);
        other.attachedTo = undefined;
      }
    }

    removePermanentFromCombat(state, instanceId);
  }

  if (zoneRepAppliedSource) {
    const repMsg = `${zoneRepAppliedSource} replaces ${card.card.name} moving to ${toZone} -> ${replacedZone}.`;
    options.events?.push(repMsg);
    appendLog(state, 'zone', repMsg, {
      actorPlayerId: card.ownerId,
      cardName: card.card.name,
      instanceId: card.instanceId,
    });
  }

  // Spawn replacement extra tokens (e.g. Kalitas Zombies) routed through CR 614 token replacements & firing ETB triggers!
  const createdReplacementTokens: Array<{ id: string; controllerId: string }> = [];
  if (pendingExtraTokens && pendingExtraTokens.length > 0) {
    for (const spec of pendingExtraTokens) {
      const isCreatureTok = spec.typeLine.toLowerCase().includes('creature');
      const tokRep = applyTokenReplacements(state, spec.controllerId, spec.count, {
        isCreatureToken: isCreatureTok,
      });
      for (let ti = 0; ti < tokRep.finalCount; ti++) {
        const tokId = `tok_rep_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${ti}`;
        state.cards[tokId] = createTokenCardInstance({
          instanceId: tokId,
          controllerId: spec.controllerId,
          name: spec.name,
          power: spec.power,
          toughness: spec.toughness,
          colors: spec.colors,
          typeLine: spec.typeLine,
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(tokId);
        createdReplacementTokens.push({ id: tokId, controllerId: spec.controllerId });
      }
      if (tokRep.finalCount > 0) {
        recordTokensCreatedThisTurn(state, spec.controllerId, tokRep.finalCount);
      }
      if (tokRep.extraTokens && tokRep.extraTokens.length > 0) {
        for (const extra of tokRep.extraTokens) {
          for (let ei = 0; ei < extra.count; ei++) {
            const extraId = `tok_rep_ex_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${ei}`;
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
            createdReplacementTokens.push({ id: extraId, controllerId: extra.controllerId });
          }
          if (extra.count > 0) {
            recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
          }
        }
      }
    }
    if (zoneTriggerHooks?.onTokenCreated) {
      const outEvents = options.events ?? [];
      for (const tok of createdReplacementTokens) {
        zoneTriggerHooks.onTokenCreated(state, tok.id, tok.controllerId, outEvents);
      }
    }
  }

  // CR 700.4: Track creature death (battlefield -> graveyard, including tokens & commanders before CR 903.9a replacement)
  if (state.status === 'playing' && wasActiveCreatureOnBf && replacedZone === 'graveyard') {
    recordTurnCreatureDied(state, previousControllerId);
  }
  // Track creatures exiled from battlefield this turn (including replacement-exiled creatures like Vren, the Relentless)
  if (state.status === 'playing' && wasActiveCreatureOnBf && replacedZone === 'exile') {
    recordTurnCreatureExiledFromBattlefield(state, previousControllerId);
  }

  const shouldClearActiveFace =
    fromZone === 'battlefield' && replacedZone !== 'battlefield' && options.activeFaceIndex === undefined;

  try {
  // CR 111.7 & 603.10a: Tokens leaving battlefield briefly enter destination (firing `dies` & `leaves_battlefield`) BEFORE ceasing to exist.
  // Keep LKI entry in `state.cards` while still referenced by a live stack ability / pending choice (pruned cleanly by SBA step 5 once resolved).
  if (card.isToken && replacedZone !== 'battlefield') {
    card.zone = replacedZone;
    if (fromZone === 'battlefield' && !options.isManualOverride) {
      zoneTriggerHooks?.onLeftBattlefield?.(
        state,
        instanceId,
        previousControllerId,
        options.events ?? [],
        previousActiveFaceIndex
      );
    }
    if (fromZone === 'battlefield' && replacedZone === 'graveyard') {
      if (options.onDied) {
        options.onDied(instanceId, previousControllerId, previousActiveFaceIndex);
      } else if (!options.isManualOverride) {
        zoneTriggerHooks?.onDiedDefault?.(
          state,
          instanceId,
          previousControllerId,
          options.events ?? [],
          previousActiveFaceIndex
        );
      }
    }
    if (!isTokenReferencedOnStackOrChoice(state, instanceId)) {
      delete state.cards[instanceId];
    }
    return;
  }

  const diedFromBattlefield = fromZone === 'battlefield' && replacedZone === 'graveyard';

  // CR 400.3: A card moving to library, hand, graveyard, or command ALWAYS goes to its OWNER's zone
  // unless explicitly overridden by Tabletop Assist!
  const ownerZoneId =
    options.isManualOverride && options.toOwnerId ? options.toOwnerId : card.ownerId;

  // CR 700.11: Descend — whenever a permanent card (non-token) is put into your graveyard from anywhere
  // (Counted BEFORE CR 903.9a commander command-zone redirect, because a dying commander enters graveyard first!)
  if (
    state.status === 'playing' &&
    !card.isToken &&
    fromZone !== 'graveyard' &&
    replacedZone === 'graveyard' &&
    isPermanentCard(card.card)
  ) {
    recordDescendedThisTurn(state, ownerZoneId, 1);
  }

  // Commander zone replacement (CR 903.9a graveyard/exile & CR 903.9b library when not overridden)
  let finalZone = replacedZone;
  if (
    card.isCommander &&
    !options.skipCommanderReplacement &&
    state.settings.rulesMode !== 'full_manual' &&
    (replacedZone === 'graveyard' ||
      replacedZone === 'exile' ||
      (fromZone === 'battlefield' && replacedZone === 'library'))
  ) {
    finalZone = 'command';
    const owner = state.players.find((p) => p.id === card.ownerId);
    const msg = `${card.card.name} returns to ${owner?.name ?? card.ownerId}'s Command Zone.`;
    options.events?.push(msg);
    appendLog(state, 'zone', msg, {
      actorPlayerId: card.ownerId,
      cardName: card.card.name,
      instanceId: card.instanceId,
    });
  }

  card.zone = finalZone;

  if (options.activeFaceIndex !== undefined) {
    card.activeFaceIndex = options.activeFaceIndex;
  }

  // TRAP 2.2: Cleanly manage faceDown / visibility / revealedTo flags on zone transitions so a face-down card
  // leaving battlefield/exile NEVER stays stuck invisible AND stale `revealedTo` NEVER leaks across zones!
  const wasFaceDown = Boolean(card.faceDown);
  if (fromZone !== finalZone) {
    removeInternalTag(card, 'static_top_reveal');
    card.revealedTo = undefined;

    if (options.faceDown === true) {
      card.faceDown = true;
      card.revealedToAll = false;
      card.visibleToPlayerIds = options.visibleToPlayerIds
        ? Array.from(new Set(options.visibleToPlayerIds))
        : undefined;
    } else {
      card.faceDown = false;
      card.revealedToAll = false;
      card.visibleToPlayerIds = undefined;
    }

    // Known-card memory (MTG Arena):
    // 1. Explicit revealTo (e.g. tutor effects with "reveal") applies when entering hand/library.
    // 2. Any face-up card returned/bounced from a public zone (battlefield, stack, graveyard, exile, command)
    //    into a player's hand is automatically known to the entire table (`revealedTo: ['all']`).
    if (options.revealTo && options.revealTo.length > 0 && (finalZone === 'hand' || finalZone === 'library')) {
      card.revealedTo = Array.from(new Set(options.revealTo));
    } else if (
      finalZone === 'hand' &&
      !wasFaceDown &&
      options.faceDown !== true &&
      (fromZone === 'battlefield' ||
        fromZone === 'stack' ||
        fromZone === 'graveyard' ||
        fromZone === 'exile' ||
        fromZone === 'command')
    ) {
      card.revealedTo = ['all'];
    }
  } else {
    if (options.faceDown !== undefined) {
      card.faceDown = options.faceDown;
      if (!options.faceDown) {
        card.visibleToPlayerIds = undefined;
      } else if (options.visibleToPlayerIds) {
        card.visibleToPlayerIds = Array.from(new Set(options.visibleToPlayerIds));
      }
    }
    if (options.revealTo && options.revealTo.length > 0 && (finalZone === 'hand' || finalZone === 'library')) {
      card.revealedTo = Array.from(new Set(options.revealTo));
    } else if (fromZone === 'library' && finalZone === 'library') {
      card.revealedTo = undefined;
      card.revealedToAll = false;
      card.visibleToPlayerIds = undefined;
      removeInternalTag(card, 'static_top_reveal');
    }
  }

  switch (finalZone) {
    case 'library': {
      const lib = state.zones.libraries[ownerZoneId] ?? (state.zones.libraries[ownerZoneId] = []);
      if (replacedPosition === 'bottom') {
        lib.push(instanceId);
      } else if (typeof replacedPosition === 'number') {
        const clamped = Math.max(0, Math.min(lib.length, replacedPosition));
        lib.splice(clamped, 0, instanceId);
      } else {
        lib.unshift(instanceId);
      }
      card.controllerId = card.ownerId;
      if (shouldShuffleOwnerLib) {
        shufflePlayerLibrary(state, ownerZoneId);
      }
      break;
    }
    case 'hand': {
      const hand = state.zones.hands[ownerZoneId] ?? (state.zones.hands[ownerZoneId] = []);
      hand.push(instanceId);
      card.controllerId = card.ownerId;
      break;
    }
    case 'battlefield': {
      const stayingOnBattlefield = fromZone === 'battlefield';
      state.zones.battlefield.push(instanceId);
      if (options.toOwnerId) {
        card.controllerId = options.toOwnerId;
      }
      if (stayingOnBattlefield) {
        if (options.tapped !== undefined) {
          card.tapped = options.tapped;
        }
        if (card.controllerId !== previousControllerId) {
          card.summoningSick = isCreature(card.card);
          removePermanentFromCombat(state, instanceId);
        }
      } else {
        card.tapped = Boolean(options.tapped);
        card.summoningSick = isCreature(card.card);
        card.damageMarked = 0;
        card.enteredBattlefieldTurn = state.turnNumber;
        if (card.controllerId !== card.ownerId) {
          // Track direct entry under non-owner's control (e.g. reanimating opponent's creature -> CR 800.4a exile on leave)
          setInternalTag(card, 'entered_under_non_owner', '1');
        }
        // Clear any prior LKI snapshot upon re-entering battlefield (CR 400.7 new game object)
        card.lastKnownInfo = undefined;
        // Initialize starting loyalty counters on Planeswalkers entering battlefield (CR 306.5b + CR 614 Doubling Season / Vorinclex ETB!)
        const isActivePw = isActivePlaneswalker(card);
        const rawLoyalty = getActiveFaceLoyalty(card);
        if (!card.faceDown && isActivePw && rawLoyalty) {
          const parsedLoyalty = parseInt(rawLoyalty, 10);
          if (!Number.isNaN(parsedLoyalty) && parsedLoyalty > 0 && !card.counters['loyalty']) {
            if (options.isManualOverride || state.settings.rulesMode === 'full_manual') {
              card.counters['loyalty'] = parsedLoyalty;
            } else {
              const rep = applyCounterReplacements(state, instanceId, 'loyalty', parsedLoyalty, 'etb', {
                actingPlayerId: card.controllerId,
              });
              if (rep.finalAmount > 0) {
                card.counters['loyalty'] = rep.finalAmount;
              }
            }
          }
        }
      }
      break;
    }
    case 'graveyard': {
      const gy = state.zones.graveyards[ownerZoneId] ?? (state.zones.graveyards[ownerZoneId] = []);
      gy.push(instanceId);
      card.controllerId = card.ownerId;
      break;
    }
    case 'exile': {
      state.zones.exile.push(instanceId);
      card.controllerId = card.ownerId;
      if (kalitasVoidCounter) {
        card.counters['void'] = (card.counters['void'] ?? 0) + 1;
      }
      break;
    }
    case 'command': {
      const cmd = state.zones.command[ownerZoneId] ?? (state.zones.command[ownerZoneId] = []);
      cmd.push(instanceId);
      card.controllerId = card.ownerId;
      break;
    }
    case 'stack': {
      break;
    }
  }

  if (fromZone === 'battlefield' && replacedZone !== 'battlefield' && !options.isManualOverride) {
    zoneTriggerHooks?.onLeftBattlefield?.(
      state,
      instanceId,
      previousControllerId,
      options.events ?? [],
      previousActiveFaceIndex
    );
  }
  if (diedFromBattlefield) {
    if (options.onDied) {
      options.onDied(instanceId, previousControllerId, previousActiveFaceIndex);
    } else if (!options.isManualOverride) {
      zoneTriggerHooks?.onDiedDefault?.(
        state,
        instanceId,
        previousControllerId,
        options.events ?? [],
        previousActiveFaceIndex
      );
    }
  }
  // CR 400.7: Always clear `lastKnownInfo` once a card has entered `hand` or `library` (after LTB hooks read it!)
  if (finalZone === 'hand' || finalZone === 'library') {
    card.lastKnownInfo = undefined;
  }
  if (finalZone === 'battlefield' && fromZone !== 'battlefield' && options.onEnteredBattlefield) {
    options.onEnteredBattlefield(instanceId);
  }
  } finally {
    if (shouldClearActiveFace && card.zone !== 'battlefield') {
      card.activeFaceIndex = undefined;
    }
  }
}

/** Deterministically shuffle `playerId`'s library using `state.rngSeed` and clear all library known-card reveals and library peeks. */
export function shufflePlayerLibrary(state: GameState, playerId: string): void {
  // CRITICAL PRIVACY INVARIANT: Any library shuffle closes active library peeks over that player's library
  // so automated shuffles (tutors, fetchlands, mulligans) never re-expose shuffled card positions!
  if (state.activePeeks && state.activePeeks.length > 0) {
    const keptPeeks = state.activePeeks.filter(
      (pk) => !(pk.targetPlayerId === playerId && pk.zone === 'library')
    );
    state.activePeeks = keptPeeks.length > 0 ? keptPeeks : undefined;
  }

  const lib = state.zones.libraries[playerId];
  if (!lib || lib.length === 0) return;

  // CRITICAL PRIVACY INVARIANT: Shuffling a library ALWAYS clears known/revealed memory for every card in it!
  for (const cid of lib) {
    const c = state.cards[cid];
    if (!c) continue;
    c.revealedTo = undefined;
    c.revealedToAll = false;
    c.visibleToPlayerIds = undefined;
    removeInternalTag(c, 'static_top_reveal');
  }

  if (lib.length <= 1) return;
  const { value, nextSeed } = shuffleArray(lib, state.rngSeed);
  state.zones.libraries[playerId] = value;
  state.rngSeed = nextSeed;
}

/** Eliminate a player, clean up their battlefield/stack safely while preserving card conservation (CR 800.4a). */
export function eliminatePlayer(
  state: GameState,
  player: PlayerState,
  reason: NonNullable<PlayerState['eliminatedReason']>,
  events: string[]
): void {
  if (player.eliminated) return;

  const alreadyEliminated = state.players.filter((p) => p.eliminated).length;
  player.eliminated = true;
  player.eliminatedReason = reason;
  player.eliminationOrder = alreadyEliminated + 1;

  const reasonLabel: Record<typeof reason, string> = {
    life: 'reaching 0 or less life',
    commander_damage: `taking ${state.settings.commanderDamageThreshold}+ commander combat damage`,
    poison: `reaching ${state.settings.poisonThreshold}+ poison counters`,
    deck_out: 'attempting to draw from an empty library',
    concede: 'conceding',
    effect: 'a game effect',
  };

  const msg = `${player.name} has been eliminated (${reasonLabel[reason]}).`;
  events.push(msg);
  appendLog(state, 'system', msg, { actorPlayerId: player.id });

  // Clean up stack items owned/controlled by eliminated player (preserving non-token card conservation)
  const keptStack = [];
  for (const item of state.stack) {
    if (item.controllerId === player.id) {
      if (item.kind === 'spell' && state.cards[item.sourceInstanceId]) {
        moveCardToZone(state, item.sourceInstanceId, 'exile', {
          skipCommanderReplacement: false,
          events,
        });
      }
    } else {
      keptStack.push(item);
    }
  }
  state.stack = keptStack;

  // Clean up pending trigger ordering / combat damage assignment owned by the eliminated player (CR 800.4a)
  if (state.pendingTriggerOrder) {
    const filterLiving = (items: StackItem[]) =>
      items.filter((item) => {
        if (item.controllerId === player.id) return false;
        const owner = state.players.find((pl) => pl.id === item.controllerId);
        return Boolean(owner && !owner.eliminated);
      });
    if (state.pendingTriggerOrder.controllerId === player.id) {
      const rem = filterLiving(state.pendingTriggerOrder.remainingQueue ?? []);
      state.pendingTriggerOrder = undefined;
      if (rem.length > 0) {
        flushTriggerQueueAPNAP(state, rem, events);
      }
    } else if (state.pendingTriggerOrder.remainingQueue) {
      const rem = filterLiving(state.pendingTriggerOrder.remainingQueue);
      state.pendingTriggerOrder.remainingQueue = rem.length > 0 ? rem : undefined;
    }
  }
  if (state.pendingDamageAssignment && state.pendingDamageAssignment.playerId === player.id) {
    state.pendingDamageAssignment = undefined;
  }
  if (state.pendingChoice && state.pendingChoice.playerId === player.id) {
    state.pendingChoice = null;
  }
  if (state.passedPriorityPlayerIds.length > 0) {
    state.passedPriorityPlayerIds = state.passedPriorityPlayerIds.filter((id) => id !== player.id);
  }

  // Remove any active combat attackers targeting the eliminated player (CR 800.4a)
  const removedAtkIds = new Set(
    state.combat.attackers
      .filter((a) => a.defendingPlayerId === player.id)
      .map((a) => a.attackerId)
  );
  if (removedAtkIds.size > 0) {
    state.combat.attackers = state.combat.attackers.filter((a) => a.defendingPlayerId !== player.id);
    state.combat.blockers = state.combat.blockers.filter((b) => !removedAtkIds.has(b.blockingAttackerId));
    if (state.combat.attackers.length === 0) {
      state.combat.active = false;
    }
  }

  // CR 800.4a: Clean up battlefield permanents owned or controlled by eliminated player.
  // Compute continuous layers ONCE and batch-remove eliminated player's tokens in O(N) so massive
  // token boards (e.g. 1,000+ Scute Swarms) never degrade into O(N^2) layer/array sweeps!
  const elimLayerMap =
    state.settings.rulesMode !== 'full_manual' && hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;

  const removedOwnedTokenIds = new Set<string>();
  const nonTokenToExileIds: string[] = [];
  const stolenToReturnIds: string[] = [];

  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst) continue;
    if (inst.ownerId === player.id) {
      if (inst.isToken) {
        removedOwnedTokenIds.add(id);
      } else {
        nonTokenToExileIds.push(id);
      }
    } else if (inst.controllerId === player.id) {
      if (hasInternalTag(inst, 'entered_under_non_owner')) {
        nonTokenToExileIds.push(id);
      } else {
        stolenToReturnIds.push(id);
      }
    }
  }

  // Fast O(N) batch cleanup for tokens owned by the eliminated player (CR 800.4a: leave game & cease to exist)
  if (removedOwnedTokenIds.size > 0) {
    state.zones.battlefield = state.zones.battlefield.filter((id) => !removedOwnedTokenIds.has(id));
    if (state.combat.attackers.length > 0) {
      state.combat.attackers = state.combat.attackers.filter((a) => !removedOwnedTokenIds.has(a.attackerId));
    }
    if (state.combat.blockers.length > 0) {
      state.combat.blockers = state.combat.blockers.filter(
        (b) => !removedOwnedTokenIds.has(b.blockerId) && !removedOwnedTokenIds.has(b.blockingAttackerId)
      );
    }
    if (state.combat.attackers.length === 0) {
      state.combat.active = false;
    }
    for (const bfId of state.zones.battlefield) {
      const other = state.cards[bfId];
      if (other && other.attachedTo && removedOwnedTokenIds.has(other.attachedTo)) {
        other.attachedTo = undefined;
      }
    }
    // Build stack/choice referenced-id set once so token pruning stays O(1) per token
    const referencedIds = new Set<string>();
    for (const item of state.stack) {
      if (item.sourceInstanceId) referencedIds.add(item.sourceInstanceId);
    }
    if (state.pendingChoice?.sourceInstanceId) {
      referencedIds.add(state.pendingChoice.sourceInstanceId);
    }
    for (const tokId of removedOwnedTokenIds) {
      const tok = state.cards[tokId];
      if (!tok) continue;
      if (state.status === 'playing' && !isPhasedOut(tok)) {
        const wasCrea = elimLayerMap?.[tokId]
          ? elimLayerMap[tokId].isCreature
          : isActiveCreature(tok, state.turnNumber);
        if (wasCrea) {
          recordTurnCreatureExiledFromBattlefield(state, tok.controllerId);
        }
      }
      tok.zone = 'exile';
      tok.tapped = false;
      tok.attachedTo = undefined;
      if (!referencedIds.has(tokId)) {
        delete state.cards[tokId];
      }
    }
  }

  for (const id of nonTokenToExileIds) {
    if (!state.cards[id]) continue;
    moveCardToZone(state, id, 'exile', {
      skipCommanderReplacement: false,
      precomputedLayerMap: elimLayerMap,
      skipLki: true,
      events,
    });
  }

  for (const id of stolenToReturnIds) {
    const inst = state.cards[id];
    if (!inst || inst.zone !== 'battlefield') continue;
    // Control-changing effects end -> returns to owner's control with summoning sickness & removed from combat!
    inst.controllerId = inst.ownerId;
    inst.summoningSick = isCreature(inst.card);
    removePermanentFromCombat(state, id);
  }
}

/** Check and apply win condition for multiplayer (2+ players) or solo concession/elimination. */
export function checkWinCondition(state: GameState, events: string[]): boolean {
  if (state.status === 'finished') return true;

  const alive = state.players.filter((p) => !p.eliminated);

  if (state.players.length === 1) {
    if (alive.length === 0) {
      state.status = 'finished';
      state.completedAt = new Date().toISOString();
      const msg = 'Solo Goldfish session ended.';
      events.push(msg);
      appendLog(state, 'system', msg);
      return true;
    }
    return false;
  }

  if (alive.length <= 1) {
    state.status = 'finished';
    state.completedAt = new Date().toISOString();
    if (alive.length === 1) {
      state.winnerId = alive[0].id;
      state.winnerIds = [alive[0].id];
      const msg = `${alive[0].name} wins the game!`;
      events.push(msg);
      appendLog(state, 'system', msg, { actorPlayerId: alive[0].id });
    } else {
      state.winnerIds = [];
      const msg = 'The game ended in a draw!';
      events.push(msg);
      appendLog(state, 'system', msg);
    }
    return true;
  }

  return false;
}

/**
 * Run all MTG State-Based Actions in a fixed-point loop until no more SBAs apply (CR 704).
 */
export function runStateBasedActions(
  state: GameState,
  events: string[],
  onCreatureDied?: (instanceId: string, controllerId: string, previousActiveFaceIndex?: number) => void
): void {
  if (state.status === 'finished') return;

  for (let pass = 0; pass < 16; pass++) {
    let changed = false;

    // 1. Player elimination checks: life <= 0 (704.5a), deck-out (704.5b), poison >= threshold (704.5c), commander damage >= 21 (704.6c)
    for (const player of state.players) {
      if (player.eliminated) continue;

      if (player.eliminatedReason === 'deck_out') {
        eliminatePlayer(state, player, 'deck_out', events);
        changed = true;
        continue;
      }

      if (player.life <= 0) {
        eliminatePlayer(state, player, 'life', events);
        changed = true;
        continue;
      }

      if (player.poison >= state.settings.poisonThreshold) {
        eliminatePlayer(state, player, 'poison', events);
        changed = true;
        continue;
      }

      let lethalCmdDmg = false;
      const cmdDmg = player.commanderDamageTaken;
      const cmdThresh = state.settings.commanderDamageThreshold;
      for (const k in cmdDmg) {
        if (cmdDmg[k] >= cmdThresh) {
          lethalCmdDmg = true;
          break;
        }
      }
      if (lethalCmdDmg) {
        eliminatePlayer(state, player, 'commander_damage', events);
        changed = true;
        continue;
      }
    }

    // 2. Creature lethal damage, <= 0 toughness, Planeswalker 0 loyalty, counter annihilation
    // Snapshot battlefield BEFORE simultaneous SBA deaths so Blood Artist / Zulaport see all dying creatures (CR 603.10a)!
    const bfSnapshot = state.zones.battlefield.slice();
    const sbaDyingIds: Array<{ id: string; msg: string; cardName: string; prevCtrl: string }> = [];

    // 2a. CR 704.5q: +1/+1 and -1/-1 counter annihilation first so layer evaluation sees final counters once
    for (let i = 0; i < bfSnapshot.length; i++) {
      const inst = state.cards[bfSnapshot[i]];
      if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) continue;
      const plus = inst.counters['+1/+1'] ?? 0;
      const minus = inst.counters['-1/-1'] ?? 0;
      if (plus > 0 && minus > 0) {
        const cancel = Math.min(plus, minus);
        inst.counters['+1/+1'] = plus - cancel;
        inst.counters['-1/-1'] = minus - cancel;
        if (inst.counters['+1/+1'] === 0) delete inst.counters['+1/+1'];
        if (inst.counters['-1/-1'] === 0) delete inst.counters['-1/-1'];
        changed = true;
      }
    }

    // Lazily evaluate CR 613 battlefield layers AT MOST ONCE per SBA pass (prevents O(B^3) on big boards!)
    let sbaLayerMap: ReturnType<typeof evaluateContinuousEffects> | null | undefined;
    const getSbaLayerMap = () => {
      if (sbaLayerMap === undefined) {
        sbaLayerMap = hasActiveSbaRelevantLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
      }
      return sbaLayerMap;
    };

    const layerMap = bfSnapshot.length > 0 ? getSbaLayerMap() : null;
    const sbaReadBatch = {};
    for (let i = 0; i < bfSnapshot.length; i++) {
      const id = bfSnapshot[i];
      const inst = state.cards[id];
      if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) continue;

      // CR 704.5i: Planeswalker with 0 loyalty goes to owner's graveyard (respect Layer 4 type removal & active DFC face!)
      const isPwNow = layerMap?.[id] ? layerMap[id].isPlaneswalker : isActivePlaneswalker(inst);
      if (isPwNow && (inst.counters['loyalty'] ?? 0) <= 0) {
        sbaDyingIds.push({
          id,
          msg: `${inst.card.name} is put into its owner's graveyard (0 loyalty).`,
          cardName: inst.card.name,
          prevCtrl: inst.controllerId,
        });
        continue;
      }

      // CR 708.2 / 702.122: Check active creatures (respect Layer 4 type removal like Song of the Dryads / Imprisoned in the Moon)
      const isCreaNow = layerMap?.[id] ? layerMap[id].isCreature : isActiveCreature(inst, state.turnNumber);
      if (!isCreaNow) continue;

      const pt = getEffectivePowerToughness(state, id, layerMap, sbaReadBatch);
      if (!pt) continue;

      const tookDeathtouchDamage = Boolean(inst.notes && hasInternalTag(inst, 'deathtouch_damaged'));

      // CR 704.5f: 0 or less toughness ALWAYS puts creature into graveyard (ignores Indestructible!)
      if (pt.toughness <= 0) {
        sbaDyingIds.push({
          id,
          msg: `${inst.card.name} dies (0 toughness).`,
          cardName: inst.card.name,
          prevCtrl: inst.controllerId,
        });
        continue;
      }

      // CR 704.5g & 704.5h: Lethal damage or deathtouch damage since last SBA check (blocked by Indestructible)
      const hasLethalDamage =
        (inst.damageMarked > 0 && inst.damageMarked >= pt.toughness) ||
        (tookDeathtouchDamage && inst.damageMarked > 0);
      // CR 704.5h: Deathtouch lethality ONLY applies at the SBA check immediately after damage was dealt!
      if (tookDeathtouchDamage) {
        removeInternalTag(inst, 'deathtouch_damaged');
      }
      if (hasLethalDamage) {
        const keywords = getEffectiveKeywords(state, id, layerMap, sbaReadBatch);
        if (!hasKeyword(keywords, 'indestructible')) {
          sbaDyingIds.push({
            id,
            msg: `${inst.card.name} dies from lethal damage.`,
            cardName: inst.card.name,
            prevCtrl: inst.controllerId,
          });
        }
      }
    }

    if (sbaDyingIds.length > 0) {
      changed = true;
      const layerMap = getSbaLayerMap();
      // CR 608.2h / 704: Pre-snapshot LKI for ALL simultaneous dying permanents BEFORE moving any off the battlefield
      // so static anthems / tribal lords dying simultaneously still apply to every dying creature (e.g. Vampire Lord + Elenda)!
      const preDeathLkiMap = new Map<string, CardLastKnownInfo>();
      for (const d of sbaDyingIds) {
        const dyingInst = state.cards[d.id];
        if (!dyingInst || dyingInst.zone !== 'battlefield') continue;
        const layerEntry = layerMap?.[d.id];
        const activeCrea = layerEntry ? layerEntry.isCreature : isActiveCreature(dyingInst, state.turnNumber);
        const activeLand = layerEntry ? layerEntry.isLand : isActiveLand(dyingInst);
        const activeLeg = isActiveLegendary(dyingInst);
        const lkiPt = activeCrea ? getEffectivePowerToughness(state, d.id, layerMap) : null;
        const countersCopy: Record<string, number> = {};
        for (const [ck, cv] of Object.entries(dyingInst.counters)) {
          if (!ck.startsWith('__') && cv > 0) countersCopy[ck] = cv;
        }
        preDeathLkiMap.set(d.id, {
          power: lkiPt ? Math.max(0, lkiPt.power) : Math.max(0, parseStatNumber(dyingInst.card.power)),
          toughness: lkiPt ? Math.max(0, lkiPt.toughness) : Math.max(0, parseStatNumber(dyingInst.card.toughness)),
          manaValue: Math.max(0, dyingInst.card.cmc ?? 0),
          isCreature: activeCrea,
          isLand: activeLand,
          isLegendary: activeLeg,
          activeFaceIndex: dyingInst.activeFaceIndex ?? 0,
          controllerId: d.prevCtrl,
          counters: Object.keys(countersCopy).length > 0 ? countersCopy : undefined,
        });
      }

      if (sbaDyingIds.length === 1) {
        const d = sbaDyingIds[0];
        const deadInst = state.cards[d.id];
        const deadBlocked = Boolean(deadInst?.faceDown || layerMap?.[d.id]?.abilitiesRemoved);
        events.push(d.msg);
        appendLog(state, 'zone', d.msg, { cardName: d.cardName, instanceId: d.id });
        moveCardToZone(state, d.id, 'graveyard', {
          precomputedLki: preDeathLkiMap.get(d.id),
          events,
          onDied: onCreatureDied
            ? (deadId, deadCtrl, prevFace) => {
                if ((deadBlocked || prevFace !== undefined) && zoneTriggerHooks?.onSimultaneousBatchDied) {
                  zoneTriggerHooks.onSimultaneousBatchDied(
                    state,
                    [
                      {
                        instanceId: deadId,
                        controllerId: deadCtrl,
                        abilitiesRemoved: deadBlocked || undefined,
                        previousActiveFaceIndex: prevFace,
                      },
                    ],
                    [],
                    events
                  );
                } else {
                  onCreatureDied(deadId, deadCtrl, prevFace);
                }
              }
            : undefined,
        });
      } else {
        // Compute pre-death observers ONCE filtering out phased-out, face-down, and Layer 6 abilitiesRemoved permanents!
        const preDeathObservers = bfSnapshot
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  c.zone === 'battlefield' &&
                  !isPhasedOut(c) &&
                  !c.faceDown &&
                  !layerMap?.[c.instanceId]?.abilitiesRemoved
              )
          )
          .map((c) => ({
            instanceId: c.instanceId,
            controllerId: c.controllerId,
            activeFaceIndex: c.activeFaceIndex,
          }));
        const actuallyDied: Array<{
          instanceId: string;
          controllerId: string;
          abilitiesRemoved?: boolean;
          previousActiveFaceIndex?: number;
        }> = [];
        for (const d of sbaDyingIds) {
          events.push(d.msg);
          appendLog(state, 'zone', d.msg, { cardName: d.cardName, instanceId: d.id });
          const dyingInst = state.cards[d.id];
          const isTok = Boolean(dyingInst?.isToken);
          const abilitiesRemoved = Boolean(dyingInst?.faceDown || layerMap?.[d.id]?.abilitiesRemoved);
          moveCardToZone(state, d.id, 'graveyard', {
            precomputedLki: preDeathLkiMap.get(d.id),
            events,
            onDied: (deadId, deadCtrl, prevFace) => {
              if (isTok) {
                // Tokens cease to exist right after moveCardToZone returns; fire immediately for token
                if (onCreatureDied) {
                  if (zoneTriggerHooks?.onSimultaneousBatchDied) {
                    zoneTriggerHooks.onSimultaneousBatchDied(
                      state,
                      [
                        {
                          instanceId: deadId,
                          controllerId: deadCtrl,
                          abilitiesRemoved,
                          previousActiveFaceIndex: prevFace,
                        },
                      ],
                      preDeathObservers,
                      events
                    );
                  } else {
                    onCreatureDied(deadId, deadCtrl, prevFace);
                  }
                }
              } else {
                actuallyDied.push({
                  instanceId: deadId,
                  controllerId: deadCtrl,
                  abilitiesRemoved,
                  previousActiveFaceIndex: prevFace,
                });
              }
            },
          });
        }
        if (actuallyDied.length > 0 && onCreatureDied) {
          if (zoneTriggerHooks?.onSimultaneousBatchDied) {
            zoneTriggerHooks.onSimultaneousBatchDied(state, actuallyDied, preDeathObservers, events);
          } else {
            for (const d of actuallyDied) {
              onCreatureDied(d.instanceId, d.controllerId, d.previousActiveFaceIndex);
            }
          }
        }
      }
    }

    // 3. Legend rule (CR 704.5j): keep newest duplicate legendary permanent
    let legendsByControllerAndName: Map<string, string | string[]> | null = null;
    let hasDuplicateLegend = false;
    const bfForLegends = state.zones.battlefield;
    for (let i = 0; i < bfForLegends.length; i++) {
      const id = bfForLegends[i];
      const inst = state.cards[id];
      if (!inst || isPhasedOut(inst) || !isLegendary(inst.card)) continue;
      const key = `${inst.controllerId}::${inst.card.name.trim().toLowerCase()}`;
      if (!legendsByControllerAndName) {
        legendsByControllerAndName = new Map();
        legendsByControllerAndName.set(key, id);
      } else {
        const existing = legendsByControllerAndName.get(key);
        if (existing === undefined) {
          legendsByControllerAndName.set(key, id);
        } else if (typeof existing === 'string') {
          legendsByControllerAndName.set(key, [existing, id]);
          hasDuplicateLegend = true;
        } else {
          existing.push(id);
          hasDuplicateLegend = true;
        }
      }
    }

    if (hasDuplicateLegend && legendsByControllerAndName) {
      for (const [, entry] of legendsByControllerAndName) {
        if (typeof entry === 'string') continue;
        for (let r = 0; r < entry.length - 1; r++) {
          const remId = entry[r];
          const inst = state.cards[remId];
          if (!inst) continue;
          const msg = `Legend rule: ${inst.card.name} is put into its owner's graveyard.`;
          events.push(msg);
          appendLog(state, 'zone', msg, {
            actorPlayerId: inst.controllerId,
            cardName: inst.card.name,
            instanceId: remId,
          });
          moveCardToZone(state, remId, 'graveyard', { events, onDied: onCreatureDied });
          changed = true;
        }
      }
    }

    // 4. CR 704.5m / 704.5n: Unattached/illegally-attached Auras go to graveyard; Equipment detaches from non-creatures
    // Reuse `sbaLayerMap` from step 2 if nothing changed in steps 2-3!
    let auraLayerMap: ReturnType<typeof evaluateContinuousEffects> | null | undefined =
      !changed && sbaLayerMap !== undefined ? sbaLayerMap : undefined;
    const bfForAuras = changed ? state.zones.battlefield.slice() : bfSnapshot;
    for (let i = 0; i < bfForAuras.length; i++) {
      const id = bfForAuras[i];
      const inst = state.cards[id];
      if (!inst || isPhasedOut(inst)) continue;
      if (isAura(inst.card)) {
        const isAttachedToAlivePlayer = Boolean(
          inst.attachedTo &&
            state.players.some((p) => p.id === inst.attachedTo && !p.eliminated) &&
            (/enchant\s+(?:target\s+)?(?:player|opponent)/i.test(inst.card.oracleText ?? '') ||
              inst.card.typeLine.toLowerCase().includes('curse'))
        );
        if (isAttachedToAlivePlayer) {
          continue;
        }
        const host = inst.attachedTo ? state.cards[inst.attachedTo] : undefined;
        if (host && auraLayerMap === undefined) {
          auraLayerMap = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
        }
        if (
          !host ||
          !isLegalAuraHost(
            inst,
            host,
            auraLayerMap,
            state.turnNumber,
            getEffectiveKeywords(state, host.instanceId, auraLayerMap)
          )
        ) {
          const auraNameLower = inst.card.name.trim().toLowerCase();
          const isGyReanimateAura =
            auraNameLower === 'animate dead' ||
            auraNameLower === 'dance of the dead' ||
            auraNameLower === 'necromancy' ||
            /enchant\s+creature\s+card\s+in\s+a\s+graveyard/i.test(inst.card.oracleText ?? '');
          const hasPendingEtbOnStack =
            isGyReanimateAura &&
            state.stack.some(
              (si) => si.kind === 'triggered_ability' && si.sourceInstanceId === id
            );
          if (hasPendingEtbOnStack) {
            continue;
          }
          // Preserve inst.attachedTo into moveCardToZone so Control Magic returns host control,
          // and pass onDied so Auras like Rancor fire their dies trigger (CR 704.5m)!
          moveCardToZone(state, id, 'graveyard', { events, onDied: onCreatureDied });
          auraLayerMap = undefined;
          changed = true;
        }
      } else if (inst.attachedTo) {
        const host = state.cards[inst.attachedTo];
        if (host && auraLayerMap === undefined) {
          auraLayerMap = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
        }
        const hostIsCreature = host
          ? auraLayerMap?.[host.instanceId]
            ? auraLayerMap[host.instanceId].isCreature
            : isActiveCreature(host, state.turnNumber)
          : false;
        if (!host || host.zone !== 'battlefield' || !hostIsCreature) {
          inst.attachedTo = undefined;
          changed = true;
        }
      }
    }

    // 5. CR 704.5d / CR 707.10f / CR 608.2h: Remove stray tokens outside battlefield, preserving ONLY
    //    tokens still actively referenced as `sourceInstanceId` by a live StackItem, pendingTriggerOrder, or pendingChoice (LKI)!
    let activeStackSourceIds: Set<string> | null = null;
    const getActiveStackSourceIds = (): Set<string> => {
      if (!activeStackSourceIds) {
        activeStackSourceIds = new Set<string>();
        for (let si = 0; si < state.stack.length; si++) {
          const sid = state.stack[si].sourceInstanceId;
          if (sid) activeStackSourceIds.add(sid);
        }
        if (state.pendingTriggerOrder) {
          for (const item of state.pendingTriggerOrder.items) {
            if (item.sourceInstanceId) activeStackSourceIds.add(item.sourceInstanceId);
          }
          if (state.pendingTriggerOrder.remainingQueue) {
            for (const item of state.pendingTriggerOrder.remainingQueue) {
              if (item.sourceInstanceId) activeStackSourceIds.add(item.sourceInstanceId);
            }
          }
        }
        if (state.pendingChoice?.sourceInstanceId) {
          activeStackSourceIds.add(state.pendingChoice.sourceInstanceId);
        }
      }
      return activeStackSourceIds;
    };
    for (const id in state.cards) {
      const inst = state.cards[id];
      if (!inst.isToken || inst.zone === 'battlefield') continue;
      if (getActiveStackSourceIds().has(id)) continue;
      removeCardFromAllZones(state, id);
      delete state.cards[id];
      changed = true;
    }

    // 6. Check win condition
    if (checkWinCondition(state, events)) break;

    if (!changed) break;
  }
}

/** Check if a target permanent can be legally targeted by `sourceControllerId` (enforces Phasing, Shroud & Hexproof). */
export function canTargetPermanent(
  state: GameState,
  targetInstanceId: string,
  sourceControllerId: string,
  precomputedLayerMap?: Record<string, { keywords: string[]; abilitiesRemoved: boolean }> | null
): boolean {
  const target = state.cards[targetInstanceId];
  if (!target || target.zone !== 'battlefield' || isPhasedOut(target)) return false;
  const kws = getEffectiveKeywords(state, targetInstanceId, precomputedLayerMap);
  if (hasKeyword(kws, 'shroud')) return false;
  if (hasKeyword(kws, 'hexproof') && target.controllerId !== sourceControllerId) return false;
  return true;
}
