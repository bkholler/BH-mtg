import type {
  CardInstance,
  GameLogCategory,
  GameState,
  PlayerState,
  StackItem,
  TurnStats,
  ZoneType,
} from '@/types';
import {
  createTokenCardInstance,
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  isActiveCreature,
  isArtifact,
  isAura,
  isCreature,
  isEnchantment,
  isLand,
  isLegendary,
  isPlaneswalker,
} from './cardUtils';
import { evaluateContinuousEffects } from './layers';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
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
  events?: string[];
  onDied?: (instanceId: string, controllerId: string) => void;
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
    events: string[]
  ) => void;
  onSimultaneousBatchDied?: (
    state: GameState,
    diedBatch: Array<{ instanceId: string; controllerId: string; abilitiesRemoved?: boolean }>,
    preDeathObservers: Array<{ instanceId: string; controllerId: string }>,
    events: string[]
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
  if (!notes) return null;
  const prefix = `__${key}:`;
  if (!notes.includes(prefix)) return null;
  for (const part of notes.split(TAG_SEP)) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length);
    }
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

/** Check whether an Aura can legally enchant `host` according to its "Enchant <type>" clause (CR 704.5m). */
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
    }
  > | null,
  state?: GameState
): boolean {
  if (host.zone !== 'battlefield') return false;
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
  const hostIsCreature = hostLayer ? hostLayer.isCreature : isCreature(host.card);
  const hostIsLand = hostLayer ? hostLayer.isLand : isLand(host.card);
  const hostIsArtifact = hostLayer ? hostLayer.isArtifact : isArtifact(host.card);
  const hostIsEnchantment = hostLayer ? hostLayer.isEnchantment : isEnchantment(host.card);
  const hostIsPlaneswalker = hostLayer ? hostLayer.isPlaneswalker : isPlaneswalker(host.card);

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

  // Modified creature check ("Enchant modified creature", e.g. Lion Umbra)
  if (/\bmodified\s+creature\b/.test(targetDesc)) {
    if (!hostIsCreature) return false;
    const hasCounter = Object.entries(host.counters).some(([k, v]) => !k.startsWith('__') && v > 0);
    const hasEquipOrOwnAura = state
      ? state.zones.battlefield.some((bid) => {
          const att = state.cards[bid];
          if (!att || isPhasedOut(att) || att.attachedTo !== host.instanceId) return false;
          const tl = att.card.typeLine.toLowerCase();
          return tl.includes('equipment') || (tl.includes('aura') && att.controllerId === host.controllerId);
        })
      : false;
    if (!hasCounter && !hasEquipOrOwnAura) return false;
  }

  // "Enchant creature with another Aura attached to it" (Daybreak Coronet)
  if (/\bwith\s+another\s+aura\s+attached\b/.test(targetDesc)) {
    if (!hostIsCreature) return false;
    const hasOtherAura = state
      ? state.zones.battlefield.some((bid) => {
          if (bid === auraCard.instanceId) return false;
          const att = state.cards[bid];
          return Boolean(
            att &&
              !isPhasedOut(att) &&
              att.attachedTo === host.instanceId &&
              att.card.typeLine.toLowerCase().includes('aura')
          );
        })
      : false;
    if (!hasOtherAura) return false;
  }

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
  // Snapshot creature status BEFORE clearing battlefield overrides / activeFaceIndex (CR 700.4)
  const wasActiveCreatureOnBf =
    fromZone === 'battlefield' &&
    !isPhasedOut(card) &&
    isActiveCreature(card, state.turnNumber);

  // CR 614.4 & 614.10a: Evaluate zone-change replacements BEFORE removing card from battlefield or
  // stripping battlefield state (so Rest in Peace exiles itself on destruction, Humility suppresses
  // Blightsteel Colossus shuffle replacement, and Kalitas sees layer-computed isCreature!).
  let replacedZone: ZoneType = toZone;
  let replacedPosition = options.position;
  let shouldShuffleOwnerLib = false;
  let kalitasVoidCounter = false;
  let gisaExilerId: string | undefined;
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
    if (zRep.gisaExilerId) {
      gisaExilerId = zRep.gisaExilerId;
    }
    zoneRepAppliedSource = zRep.appliedSource;
    pendingExtraTokens = zRep.extraTokens;
  }

  // Remove from all zone arrays so a card can NEVER appear in two zones
  removeCardFromAllZones(state, instanceId);

  // If moving off the battlefield, clear transient battlefield state and detach any equipment/auras
  // Snapshot Persist eligibility BEFORE moving off battlefield & stripping counters (CR 702.79a)
  const hadPersistEligible =
    !options.isManualOverride &&
    state.settings.rulesMode !== 'full_manual' &&
    fromZone === 'battlefield' &&
    replacedZone === 'graveyard' &&
    !card.isToken &&
    wasActiveCreatureOnBf &&
    (card.counters['-1/-1'] ?? 0) === 0 &&
    (hasKeyword(getEffectiveKeywords(state, instanceId), 'persist') ||
      hasInternalTag(card, 'persist_eot'));

  // Snapshot Munitions token (Weapons Manufacturing) LTB before moving
  const isMunitionsLeavingBf =
    !options.isManualOverride &&
    state.settings.rulesMode !== 'full_manual' &&
    fromZone === 'battlefield' &&
    replacedZone !== 'battlefield' &&
    card.card.name.trim().toLowerCase() === 'munitions';

  // Snapshot creature card leaving graveyard for Cyan, Vengeful Samurai
  const creatureLeftOwnGy =
    !options.isManualOverride &&
    state.settings.rulesMode !== 'full_manual' &&
    fromZone === 'graveyard' &&
    replacedZone !== 'graveyard' &&
    isCreature(card.card);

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
    if (options.activeFaceIndex === undefined) {
      card.activeFaceIndex = undefined;
    }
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
    removeInternalTag(card, 'nonlegendary_copy');
    removeInternalTag(card, 'clone_is_artifact');
    removeInternalTag(card, 'clone_is_illusion');
    removeInternalTag(card, 'clone_is_bird');
    const wasEnduringNoncreature = hasInternalTag(card, 'enduring_noncreature_enchantment');
    removeInternalTag(card, 'enduring_noncreature_enchantment');
    removeInternalTag(card, 'grave_betrayal_zombie');
    removeInternalTag(card, 'storm_of_souls_spirit');
    removeInternalTag(card, 'persist_eot');
    removeInternalTag(card, 'strength_of_will_turn');
    removeInternalTag(card, 'mirror_strike_turn');
    if (wasEnduringNoncreature && replacedZone === 'graveyard') {
      setInternalTag(card, 'died_as_noncreature_enchantment', String(state.actionSequence));
    } else {
      removeInternalTag(card, 'died_as_noncreature_enchantment');
    }

    // Return any cards exiled "until this permanent leaves the battlefield" (Sheltered by Ghosts, Journey to Nowhere, Angel of Sanctions, Chains of Custody)
    const exiledLinkedIds = state.zones.exile.filter((eid) => {
      const ec = state.cards[eid];
      return Boolean(ec && getInternalTagValue(ec, 'exiled_until_ltb') === instanceId);
    });
    for (const eid of exiledLinkedIds) {
      const ec = state.cards[eid];
      if (!ec) continue;
      removeInternalTag(ec, 'exiled_until_ltb');
      moveCardToZone(state, eid, 'battlefield', {
        toOwnerId: ec.ownerId,
        events: options.events,
      });
    }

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
        tokenName: spec.name,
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

  if (replacedZone === 'exile' && gisaExilerId && !card.isToken) {
    setInternalTag(card, 'exiled_by_gisa', gisaExilerId);
  }

  // CR 700.4: Track creature death (battlefield -> graveyard, including tokens & commanders before CR 903.9a replacement)
  if (state.status === 'playing' && wasActiveCreatureOnBf && replacedZone === 'graveyard') {
    recordTurnCreatureDied(state, previousControllerId);
  }

  // Weapons Manufacturing Munitions token LTB: deal 2 damage to opponent (runs BEFORE token early-return!)
  if (isMunitionsLeavingBf) {
    const opp = state.players.find((p) => p.id !== previousControllerId && !p.eliminated);
    if (opp) {
      const dmgRep = applyDamageReplacements(state, instanceId, { kind: 'player', id: opp.id }, 2, false);
      if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
        const lifeRep = applyLifeChangeReplacements(state, opp.id, -dmgRep.finalAmount);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          opp.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, opp.id, lifeRep.finalDelta);
        }
        options.events?.push(`Munitions deals ${dmgRep.finalAmount} damage to ${opp.name}.`);
      }
    }
  }

  // CR 111.7 & 603.10a: Tokens leaving battlefield briefly enter destination (firing `dies` & `leaves_battlefield`) BEFORE ceasing to exist
  if (card.isToken && replacedZone !== 'battlefield') {
    card.zone = replacedZone;
    if (fromZone === 'battlefield' && !options.isManualOverride) {
      zoneTriggerHooks?.onLeftBattlefield?.(state, instanceId, previousControllerId, options.events ?? []);
    }
    if (fromZone === 'battlefield' && replacedZone === 'graveyard' && options.onDied) {
      options.onDied(instanceId, previousControllerId);
    }
    delete state.cards[instanceId];
    return;
  }

  const diedFromBattlefield = fromZone === 'battlefield' && replacedZone === 'graveyard';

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

  // CR 400.3: A card moving to library, hand, graveyard, or command ALWAYS goes to its OWNER's zone
  // unless explicitly overridden by Tabletop Assist!
  const ownerZoneId =
    options.isManualOverride && options.toOwnerId ? options.toOwnerId : card.ownerId;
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
        // Initialize starting loyalty counters on Planeswalkers entering battlefield (CR 306.5b + CR 614 Doubling Season / Vorinclex ETB!)
        const activeFaceLoyalty =
          card.activeFaceIndex !== undefined
            ? card.card.cardFaces?.[card.activeFaceIndex]?.loyalty
            : undefined;
        const activeFaceType =
          card.activeFaceIndex !== undefined
            ? card.card.cardFaces?.[card.activeFaceIndex]?.typeLine
            : undefined;
        const isActivePw = activeFaceType
          ? activeFaceType.toLowerCase().includes('planeswalker')
          : isPlaneswalker(card.card);
        const rawLoyalty = activeFaceLoyalty ?? card.card.loyalty;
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
    zoneTriggerHooks?.onLeftBattlefield?.(state, instanceId, previousControllerId, options.events ?? []);
  }
  if (diedFromBattlefield && options.onDied) {
    options.onDied(instanceId, previousControllerId);
  }
  if (finalZone === 'battlefield' && fromZone !== 'battlefield' && options.onEnteredBattlefield) {
    options.onEnteredBattlefield(instanceId);
  }

  // Persist (CR 702.79a): Return creature to battlefield under owner's control with a -1/-1 counter
  if (hadPersistEligible && card.zone === 'graveyard') {
    moveCardToZone(state, instanceId, 'battlefield', {
      toOwnerId: card.ownerId,
      events: options.events,
    });
    if (state.cards[instanceId]?.zone === 'battlefield') {
      card.counters['-1/-1'] = (card.counters['-1/-1'] ?? 0) + 1;
      options.events?.push(`${card.card.name} returns to the battlefield via Persist with a -1/-1 counter.`);
    }
  }

  // Cyan, Vengeful Samurai: Whenever one or more creature cards leave your graveyard, put a +1/+1 counter on Cyan
  if (creatureLeftOwnGy) {
    for (const bfId of state.zones.battlefield) {
      const cyan = state.cards[bfId];
      if (
        cyan &&
        !isPhasedOut(cyan) &&
        !cyan.faceDown &&
        cyan.controllerId === card.ownerId &&
        cyan.card.name.trim().toLowerCase() === 'cyan, vengeful samurai'
      ) {
        cyan.counters['+1/+1'] = (cyan.counters['+1/+1'] ?? 0) + 1;
        options.events?.push(`Cyan, Vengeful Samurai gets a +1/+1 counter.`);
      }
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

  // CR 800.4a: Clean up battlefield permanents owned or controlled by eliminated player
  const bfSnapshot = [...state.zones.battlefield];
  for (const id of bfSnapshot) {
    const inst = state.cards[id];
    if (!inst) continue;
    if (inst.ownerId === player.id) {
      moveCardToZone(state, id, 'exile', {
        skipCommanderReplacement: false,
        events,
      });
    } else if (inst.controllerId === player.id) {
      if (hasInternalTag(inst, 'entered_under_non_owner')) {
        // Permanents that entered directly under the eliminated player's control (e.g. Reanimate) are exiled!
        moveCardToZone(state, id, 'exile', {
          skipCommanderReplacement: false,
          events,
        });
      } else {
        // Control-changing effects end -> returns to owner's control with summoning sickness & removed from combat!
        inst.controllerId = inst.ownerId;
        inst.summoningSick = isCreature(inst.card);
        removePermanentFromCombat(state, id);
      }
    }
  }

  // Never leave priority pointing at an eliminated player (CR 800.4a / 800.4j)
  if (state.players[state.priorityPlayerIndex]?.eliminated) {
    const n = state.players.length;
    for (let offset = 1; offset <= n; offset++) {
      const idx = (state.priorityPlayerIndex + offset) % n;
      if (!state.players[idx]?.eliminated) {
        state.priorityPlayerIndex = idx;
        break;
      }
    }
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
  onCreatureDied?: (instanceId: string, controllerId: string) => void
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
        sbaLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
      }
      return sbaLayerMap;
    };

    for (let i = 0; i < bfSnapshot.length; i++) {
      const id = bfSnapshot[i];
      const inst = state.cards[id];
      if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) continue;

      // CR 704.5i: Planeswalker with 0 loyalty goes to owner's graveyard (check active face so Creature//PW DFC front faces survive!)
      const isActivePw = !inst.faceDown && getActiveFaceTypeLine(inst).toLowerCase().includes('planeswalker');
      if (isActivePw && (inst.counters['loyalty'] ?? 0) <= 0) {
        sbaDyingIds.push({
          id,
          msg: `${inst.card.name} is put into its owner's graveyard (0 loyalty).`,
          cardName: inst.card.name,
          prevCtrl: inst.controllerId,
        });
        continue;
      }

      // CR 708.2 / 702.122: Check active creatures (face-down 2/2s, crewed Vehicles, active DFC creature faces)
      if (!isActiveCreature(inst, state.turnNumber)) continue;

      const layerMap = getSbaLayerMap();
      const pt = getEffectivePowerToughness(state, id, layerMap);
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
        const keywords = getEffectiveKeywords(state, id, layerMap);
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
      if (sbaDyingIds.length === 1) {
        const d = sbaDyingIds[0];
        const deadInst = state.cards[d.id];
        const deadBlocked = Boolean(deadInst?.faceDown || layerMap?.[d.id]?.abilitiesRemoved);
        events.push(d.msg);
        appendLog(state, 'zone', d.msg, { cardName: d.cardName, instanceId: d.id });
        moveCardToZone(state, d.id, 'graveyard', {
          events,
          onDied: onCreatureDied
            ? (deadId, deadCtrl) => {
                if (deadBlocked && zoneTriggerHooks?.onSimultaneousBatchDied) {
                  zoneTriggerHooks.onSimultaneousBatchDied(
                    state,
                    [{ instanceId: deadId, controllerId: deadCtrl, abilitiesRemoved: true }],
                    [],
                    events
                  );
                } else {
                  onCreatureDied(deadId, deadCtrl);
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
          .map((c) => ({ instanceId: c.instanceId, controllerId: c.controllerId }));
        const actuallyDied: Array<{ instanceId: string; controllerId: string; abilitiesRemoved?: boolean }> = [];
        for (const d of sbaDyingIds) {
          events.push(d.msg);
          appendLog(state, 'zone', d.msg, { cardName: d.cardName, instanceId: d.id });
          const dyingInst = state.cards[d.id];
          const isTok = Boolean(dyingInst?.isToken);
          const abilitiesRemoved = Boolean(dyingInst?.faceDown || layerMap?.[d.id]?.abilitiesRemoved);
          moveCardToZone(state, d.id, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) => {
              if (isTok) {
                // Tokens cease to exist right after moveCardToZone returns; fire immediately for token
                if (onCreatureDied) {
                  if (zoneTriggerHooks?.onSimultaneousBatchDied) {
                    zoneTriggerHooks.onSimultaneousBatchDied(
                      state,
                      [{ instanceId: deadId, controllerId: deadCtrl, abilitiesRemoved }],
                      preDeathObservers,
                      events
                    );
                  } else {
                    onCreatureDied(deadId, deadCtrl);
                  }
                }
              } else {
                actuallyDied.push({ instanceId: deadId, controllerId: deadCtrl, abilitiesRemoved });
              }
            },
          });
        }
        if (actuallyDied.length > 0 && onCreatureDied) {
          if (zoneTriggerHooks?.onSimultaneousBatchDied) {
            zoneTriggerHooks.onSimultaneousBatchDied(state, actuallyDied, preDeathObservers, events);
          } else {
            for (const d of actuallyDied) {
              onCreatureDied(d.instanceId, d.controllerId);
            }
          }
        }
      }
    }

    // 3. Legend rule (CR 704.5j): keep newest duplicate legendary permanent
    // Mirror Gallery ("The legend rule doesn't apply.") & Sakashima of a Thousand Faces ("...doesn't apply to permanents you control.")
    const bfForLegends = state.zones.battlefield;
    let mirrorGalleryActive = false;
    const sakashimaExemptControllers = new Set<string>();
    for (let i = 0; i < bfForLegends.length; i++) {
      const id = bfForLegends[i];
      const inst = state.cards[id];
      if (!inst || isPhasedOut(inst) || inst.faceDown) continue;
      if (sbaLayerMap?.[id]?.abilitiesRemoved) continue;
      const nLow = inst.card.name.trim().toLowerCase();
      if (nLow === 'mirror gallery') {
        mirrorGalleryActive = true;
        break;
      }
      if (nLow === 'sakashima of a thousand faces') {
        sakashimaExemptControllers.add(inst.controllerId);
      }
    }

    let legendsByControllerAndName: Map<string, string | string[]> | null = null;
    let hasDuplicateLegend = false;
    if (!mirrorGalleryActive) {
      for (let i = 0; i < bfForLegends.length; i++) {
        const id = bfForLegends[i];
        const inst = state.cards[id];
        if (!inst || isPhasedOut(inst) || !isLegendary(inst.card)) continue;
        if (sakashimaExemptControllers.has(inst.controllerId)) continue;
        if (hasInternalTag(inst, 'nonlegendary_copy')) continue;
        // Sakashima the Impostor keeps its own name ("except its name is Sakashima the Impostor"), avoiding Legend Rule collision with the copied creature!
        const isSakashimaImpostor = inst.card.name.trim().toLowerCase() === 'sakashima the impostor';
        const effectiveName = (
          isSakashimaImpostor
            ? inst.card.name
            : (getInternalTagValue(inst, 'sakashima_copy_name') ?? inst.card.name)
        ).trim().toLowerCase();
        const key = `${inst.controllerId}::${effectiveName}`;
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
        if (!host || !isLegalAuraHost(inst, host, auraLayerMap, state)) {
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
          changed = true;
        }
      } else if (inst.attachedTo) {
        const host = state.cards[inst.attachedTo];
        if (!host || host.zone !== 'battlefield' || !isActiveCreature(host, state.turnNumber)) {
          inst.attachedTo = undefined;
          changed = true;
        }
      }
    }

    // 5. CR 704.5d / CR 707.10f: Remove stray tokens outside battlefield, preserving ONLY
    //    permanent-spell copy tokens that are STILL actively referenced by a live StackItem!
    let activeStackSourceIds: Set<string> | null = null;
    for (const id in state.cards) {
      const inst = state.cards[id];
      if (!inst.isToken || inst.zone === 'battlefield') continue;
      if (inst.zone === 'stack') {
        if (!activeStackSourceIds) {
          activeStackSourceIds = new Set<string>();
          for (let si = 0; si < state.stack.length; si++) {
            const sid = state.stack[si].sourceInstanceId;
            if (sid) activeStackSourceIds.add(sid);
          }
        }
        if (activeStackSourceIds.has(id)) continue;
      }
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
  if (hasKeyword(kws, 'hexproof') && target.controllerId !== sourceControllerId) {
    // Glaring Spotlight: Creatures your opponents control with hexproof can be targeted by you as though they didn't have hexproof
    const hasGlaringSpotlight =
      isCreature(target.card) &&
      state.zones.battlefield.some((bfId) => {
        const p = state.cards[bfId];
        return Boolean(
          p &&
            !isPhasedOut(p) &&
            !p.faceDown &&
            p.controllerId === sourceControllerId &&
            !precomputedLayerMap?.[bfId]?.abilitiesRemoved &&
            p.card.name.trim().toLowerCase() === 'glaring spotlight'
        );
      });
    if (!hasGlaringSpotlight) return false;
  }
  return true;
}
