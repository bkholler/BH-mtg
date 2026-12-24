import type {
  CardInstance,
  CombatAttacker,
  CombatBlocker,
  CombatDamageAssignment,
  CombatDamageBlockerInfo,
  GameState,
  ManaColor,
  PendingAttackerDamageInfo,
  PendingDamageAssignment,
} from '@/types';
import {
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  isActiveCreature,
  isArtifact,
  isLand,
  isPlaneswalker,
} from './cardUtils';
import { fireTriggers } from './effects';
import { evaluateContinuousEffects } from './layers';
import {
  handleMonarchCombatTransfer,
  validateGoadAttackDeclarations,
} from './mechanics';
import { damagePlaneswalker } from './planeswalkers';
import {
  applyDamageReplacements,
  applyLifeChangeReplacements,
  isPhasedOut,
} from './replacements';
import {
  appendLog,
  hasInternalTag,
  recordTurnLifeChange,
  runStateBasedActions,
  setInternalTag,
} from './sba';

/** Check whether a battlefield permanent is currently an active Planeswalker (respecting DFC active faces). */
export function isActivePlaneswalker(inst: CardInstance): boolean {
  if (inst.zone !== 'battlefield' || inst.faceDown || isPhasedOut(inst)) return false;
  if (inst.activeFaceIndex !== undefined && inst.card.cardFaces?.[inst.activeFaceIndex]) {
    return inst.card.cardFaces[inst.activeFaceIndex].typeLine.toLowerCase().includes('planeswalker');
  }
  if (inst.card.cardFaces && inst.card.cardFaces.length > 0 && inst.card.cardFaces[0]?.typeLine) {
    return inst.card.cardFaces[0].typeLine.toLowerCase().includes('planeswalker');
  }
  return isPlaneswalker(inst.card);
}

/** Return all opposing Planeswalker instanceIds legally attackable by `playerId` right now. */
export function getAttackablePlaneswalkers(state: GameState, playerId: string): string[] {
  if (state.status !== 'playing') return [];
  const livingOppIds = new Set(
    state.players.filter((p) => p.id !== playerId && !p.eliminated).map((p) => p.id)
  );
  const out: string[] = [];
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || !livingOppIds.has(inst.controllerId)) continue;
    if (isActivePlaneswalker(inst)) {
      out.push(id);
    }
  }
  return out;
}

/**
 * Check whether `defenderId` has already submitted a `DECLARE_BLOCKERS` declaration
 * (including declaring 0 blockers) during the current combat!
 * Pure & Undo-safe: scans `state.log` back to the most recent `declares attackers` entry.
 */
export function hasDefenderDeclaredBlockers(state: GameState, defenderId: string): boolean {
  if (state.step !== 'declare_blockers') return false;
  for (let i = state.log.length - 1; i >= 0; i--) {
    const entry = state.log[i];
    if (entry.turn !== state.turnNumber) break;
    if (entry.category === 'combat' && entry.message.includes('declares attackers')) {
      break;
    }
    if (
      entry.category === 'combat' &&
      entry.step === 'declare_blockers' &&
      entry.actorPlayerId === defenderId &&
      (entry.message.includes('declares blockers') || entry.message.includes('declares no blockers'))
    ) {
      return true;
    }
  }
  return false;
}

/** Return all creature instanceIds controlled by `playerId` legally able to attack right now. */
export function getEligibleAttackers(state: GameState, playerId: string): string[] {
  if (state.status !== 'playing') return [];
  const activePlayer = state.players[state.activePlayerIndex];
  if (!activePlayer || activePlayer.id !== playerId || activePlayer.eliminated) return [];
  if (state.step !== 'declare_attackers') return [];
  if (state.combat.attackers.length > 0) return [];

  const hasOpponent = state.players.some((p) => p.id !== playerId && !p.eliminated);
  if (!hasOpponent) return [];

  const eligible: string[] = [];
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.controllerId !== playerId || !isActiveCreature(inst, state.turnNumber)) continue;
    if (inst.tapped) continue;

    const kws = getEffectiveKeywords(state, id);
    if (hasKeyword(kws, 'defender')) continue;
    if (inst.summoningSick && !hasKeyword(kws, 'haste')) continue;

    eligible.push(id);
  }
  return eligible;
}

/** Return all creature instanceIds controlled by `playerId` legally able to block an incoming attacker. */
export function getEligibleBlockers(state: GameState, playerId: string): string[] {
  if (state.status !== 'playing') return [];
  if (state.step !== 'declare_blockers') return [];
  if (hasDefenderDeclaredBlockers(state, playerId)) return [];

  const incomingAttackers = state.combat.attackers.filter(
    (a) => a.defendingPlayerId === playerId
  );
  if (incomingAttackers.length === 0) return [];

  const candidateBlockers: string[] = [];
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.controllerId !== playerId || !isActiveCreature(inst, state.turnNumber)) continue;
    if (inst.tapped) continue;
    candidateBlockers.push(id);
  }

  // Respect Menace (CR 702.110): a lone blocker cannot legally block a Menace attacker alone
  const legallyBlockableAttackers = incomingAttackers.filter((atk) => {
    const legalForAtk = candidateBlockers.filter((bid) =>
      canCreatureBlockAttacker(state, bid, atk.attackerId)
    );
    const atkKws = getEffectiveKeywords(state, atk.attackerId);
    if (hasKeyword(atkKws, 'menace')) {
      return legalForAtk.length >= 2;
    }
    return legalForAtk.length >= 1;
  });

  if (legallyBlockableAttackers.length === 0) return [];

  return candidateBlockers.filter((id) =>
    legallyBlockableAttackers.some((atk) => canCreatureBlockAttacker(state, id, atk.attackerId))
  );
}

const LANDWALK_SUBTYPES: Array<{ keyword: string; subtype: string; label: string }> = [
  { keyword: 'plainswalk', subtype: 'plains', label: 'Plainswalk' },
  { keyword: 'islandwalk', subtype: 'island', label: 'Islandwalk' },
  { keyword: 'swampwalk', subtype: 'swamp', label: 'Swampwalk' },
  { keyword: 'mountainwalk', subtype: 'mountain', label: 'Mountainwalk' },
  { keyword: 'forestwalk', subtype: 'forest', label: 'Forestwalk' },
];

const PROTECTION_COLOR_MAP: Array<{ keyword: string; color: ManaColor; label: string }> = [
  { keyword: 'protection from white', color: 'W', label: 'Protection from white' },
  { keyword: 'protection from blue', color: 'U', label: 'Protection from blue' },
  { keyword: 'protection from black', color: 'B', label: 'Protection from black' },
  { keyword: 'protection from red', color: 'R', label: 'Protection from red' },
  { keyword: 'protection from green', color: 'G', label: 'Protection from green' },
];

function getActiveOracleText(inst: CardInstance): string {
  if (inst.activeFaceIndex !== undefined && inst.card.cardFaces?.[inst.activeFaceIndex]?.oracleText) {
    return inst.card.cardFaces[inst.activeFaceIndex].oracleText ?? '';
  }
  return inst.card.oracleText ?? '';
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Pure CR blocking legality evaluator returning `null` if `blockerId` can legally block
 * `attackerId`, or a concise human-readable reason string if blocking is prohibited.
 * Enforces: Phasing, Tapped, Decayed / Can't block, Unblockable, Power-gated evasion,
 * Flying / Reach, Shadow, Horsemanship, Skulk, Fear, Intimidate, Landwalk, and Protection.
 */
export function getBlockIneligibilityReason(
  state: GameState,
  blockerId: string,
  attackerId: string
): string | null {
  const blocker = state.cards[blockerId];
  const attacker = state.cards[attackerId];
  if (!blocker || !attacker) return 'Invalid creature';
  if (blocker.zone !== 'battlefield' || attacker.zone !== 'battlefield') return 'Not on battlefield';
  if (isPhasedOut(blocker) || isPhasedOut(attacker)) return 'Phased out';
  if (!isActiveCreature(blocker, state.turnNumber) || !isActiveCreature(attacker, state.turnNumber)) {
    return 'Not a creature';
  }
  if (blocker.tapped) return 'Tapped';

  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  const atkChars = layerMap?.[attackerId] ?? null;
  const blkChars = layerMap?.[blockerId] ?? null;

  const atkKws = getEffectiveKeywords(state, attackerId, layerMap);
  const blkKws = getEffectiveKeywords(state, blockerId, layerMap);
  const atkColors: ManaColor[] = atkChars ? atkChars.colors : attacker.card.colors;
  const blkColors: ManaColor[] = blkChars ? blkChars.colors : blocker.card.colors;
  const blkIsArtifact = blkChars ? blkChars.isArtifact : isArtifact(blocker.card);

  // Blocker "can't block" rules (Decayed CR 702.147a, EOT tags, intrinsic oracle text)
  if (hasKeyword(blkKws, 'decayed')) {
    return 'Decayed (cannot block)';
  }
  if (hasInternalTag(blocker, 'cant_block_eot')) {
    return 'Cannot block this turn';
  }
  if (!blkChars?.abilitiesRemoved) {
    const blkOracle = getActiveOracleText(blocker).toLowerCase();
    const blkFullEsc = escapeRegexLiteral(blocker.card.name.toLowerCase());
    const blkShort = blocker.card.name.includes(',')
      ? blocker.card.name.split(',')[0].trim().toLowerCase()
      : '';
    const blkShortEsc = blkShort.length >= 3 ? `|${escapeRegexLiteral(blkShort)}` : '';
    if (
      new RegExp(
        `(?:^|\\n)(?:(?:${blkFullEsc}${blkShortEsc}|this creature)\\s+)?can't block(?:\\s+and\\s+can't\\s+be\\s+blocked)?\\.?$`,
        'm'
      ).test(blkOracle)
    ) {
      return 'Cannot block';
    }
  }

  // Unblockable checks: keyword (`Unblockable`), EOT tags, intrinsic oracle text, power-gated evasion, attached unblockable
  if (hasInternalTag(attacker, 'unblockable_eot') || hasKeyword(atkKws, 'unblockable')) {
    return 'Unblockable';
  }

  if (!atkChars?.abilitiesRemoved) {
    const atkOracle = getActiveOracleText(attacker).toLowerCase();
    const atkFullEsc = escapeRegexLiteral(attacker.card.name.toLowerCase());
    const atkShort = attacker.card.name.includes(',')
      ? attacker.card.name.split(',')[0].trim().toLowerCase()
      : '';
    const atkShortEsc = atkShort.length >= 3 ? `|${escapeRegexLiteral(atkShort)}` : '';
    if (
      new RegExp(
        `(?:^|\\n)(?:(?:${atkFullEsc}${atkShortEsc}|this creature)(?:\\s+can't block and)?\\s+)?can't be blocked\\.?$`,
        'm'
      ).test(atkOracle)
    ) {
      return 'Unblockable';
    }

    const powerLteMatch = atkOracle.match(/can't be blocked by creatures with power (\d+) or less/);
    if (powerLteMatch) {
      const maxPower = parseInt(powerLteMatch[1], 10);
      const blkPt = getEffectivePowerToughness(state, blockerId, layerMap);
      if (blkPt && blkPt.power <= maxPower) {
        return `Unblockable (power ≤ ${maxPower})`;
      }
    }

    const powerGteMatch = atkOracle.match(/can't be blocked by creatures with power (\d+) or greater/);
    if (powerGteMatch) {
      const minPower = parseInt(powerGteMatch[1], 10);
      const blkPt = getEffectivePowerToughness(state, blockerId, layerMap);
      if (blkPt && blkPt.power >= minPower) {
        return `Unblockable (power ≥ ${minPower})`;
      }
    }
  }

  for (const bfId of state.zones.battlefield) {
    const att = state.cards[bfId];
    if (att && !isPhasedOut(att) && att.attachedTo === attackerId) {
      if (layerMap?.[bfId]?.abilitiesRemoved) {
        continue;
      }
      const attName = att.card.name.toLowerCase();
      const attOracle = getActiveOracleText(att).toLowerCase();
      if (
        attName === 'whispersilk cloak' ||
        /(?:equipped|enchanted) creature can't be blocked\b/.test(attOracle)
      ) {
        return 'Unblockable';
      }
    }
  }

  // Flying / Reach (CR 702.9 / 702.17)
  if (hasKeyword(atkKws, 'flying')) {
    if (!hasKeyword(blkKws, 'flying') && !hasKeyword(blkKws, 'reach')) {
      return 'Flying';
    }
  }

  // Shadow (CR 702.28): creatures with shadow can only block or be blocked by creatures with shadow
  const atkHasShadow = hasKeyword(atkKws, 'shadow');
  const blkHasShadow = hasKeyword(blkKws, 'shadow');
  if (atkHasShadow && !blkHasShadow) {
    return 'Shadow';
  }
  if (!atkHasShadow && blkHasShadow) {
    return 'Shadow (blocker only blocks shadow)';
  }

  // Horsemanship (CR 702.31)
  if (hasKeyword(atkKws, 'horsemanship') && !hasKeyword(blkKws, 'horsemanship')) {
    return 'Horsemanship';
  }

  // Skulk (CR 702.118): can't be blocked by creatures with greater power
  if (hasKeyword(atkKws, 'skulk')) {
    const atkPt = getEffectivePowerToughness(state, attackerId, layerMap);
    const blkPt = getEffectivePowerToughness(state, blockerId, layerMap);
    if (atkPt && blkPt && blkPt.power > atkPt.power) {
      return 'Skulk';
    }
  }

  // Fear (CR 702.36): can't be blocked except by artifact creatures and/or black creatures
  if (hasKeyword(atkKws, 'fear') && !blkIsArtifact && !blkColors.includes('B')) {
    return 'Fear';
  }

  // Intimidate (CR 702.13): can't be blocked except by artifact creatures and/or creatures sharing a color
  if (
    hasKeyword(atkKws, 'intimidate') &&
    !blkIsArtifact &&
    !blkColors.some((c) => atkColors.includes(c))
  ) {
    return 'Intimidate';
  }

  // Landwalk (CR 702.14)
  for (const lw of LANDWALK_SUBTYPES) {
    if (!hasKeyword(atkKws, lw.keyword)) continue;
    const defenderControlsMatchingLand = state.zones.battlefield.some((bfId) => {
      const perm = state.cards[bfId];
      if (!perm || isPhasedOut(perm) || perm.controllerId !== blocker.controllerId) return false;
      if (layerMap) {
        const chars = layerMap[bfId];
        if (!chars || !chars.isLand) return false;
        return chars.subtypes.some((s) => s.toLowerCase() === lw.subtype);
      }
      return isLand(perm.card) && perm.card.typeLine.toLowerCase().includes(lw.subtype);
    });
    if (defenderControlsMatchingLand) {
      return lw.label;
    }
  }

  // Protection (CR 702.16e — DEBT: cannot be blocked by creatures matching the protected quality)
  // Note: Scryfall stores generic "Protection" in `card.keywords` while the actual quality lives in
  // oracle text (e.g. "Protection from red and from black", "Protection from everything") or on
  // attached Equipment/Auras (e.g. Sword of Feast and Famine).
  const COLOR_WORD_TO_CODE: Record<string, ManaColor> = {
    white: 'W',
    blue: 'U',
    black: 'B',
    red: 'R',
    green: 'G',
  };
  const checkProtectionText = (text: string): string | null => {
    if (/\bprotection from (?:everything|creatures)\b/.test(text)) {
      return 'Protection';
    }
    if (/\bprotection from all colors\b/.test(text) && blkColors.length > 0) {
      return 'Protection from all colors';
    }
    if (/\bprotection from multicolored\b/.test(text) && blkColors.length >= 2) {
      return 'Protection from multicolored';
    }
    if (/\bprotection from monocolored\b/.test(text) && blkColors.length === 1) {
      return 'Protection from monocolored';
    }
    if (/\bprotection from artifacts\b/.test(text) && blkIsArtifact) {
      return 'Protection from artifacts';
    }
    const colorProtRegex =
      /\bprotection from (white|blue|black|red|green)(?:\s+and\s+(?:from\s+)?(white|blue|black|red|green))?/g;
    let m: RegExpExecArray | null;
    while ((m = colorProtRegex.exec(text)) !== null) {
      const c1 = COLOR_WORD_TO_CODE[m[1]];
      if (c1 && blkColors.includes(c1)) {
        return `Protection from ${m[1]}`;
      }
      if (m[2]) {
        const c2 = COLOR_WORD_TO_CODE[m[2]];
        if (c2 && blkColors.includes(c2)) {
          return `Protection from ${m[2]}`;
        }
      }
    }
    return null;
  };

  for (const prot of PROTECTION_COLOR_MAP) {
    if (hasKeyword(atkKws, prot.keyword) && blkColors.includes(prot.color)) {
      return prot.label;
    }
  }
  if (!atkChars?.abilitiesRemoved) {
    const oracleProt = checkProtectionText(getActiveOracleText(attacker).toLowerCase());
    if (oracleProt) return oracleProt;
  }
  for (const bfId of state.zones.battlefield) {
    const att = state.cards[bfId];
    if (att && !isPhasedOut(att) && att.attachedTo === attackerId) {
      if (layerMap?.[bfId]?.abilitiesRemoved) {
        continue;
      }
      const attOracle = getActiveOracleText(att).toLowerCase();
      const grantedMatch = attOracle.match(/(?:equipped|enchanted) creature[^.\n]*\b(protection from [^.\n]+)/);
      if (grantedMatch) {
        const attProt = checkProtectionText(grantedMatch[1]);
        if (attProt) return attProt;
      }
    }
  }

  return null;
}

/** Check all evasion & blocking legality rules for a single blocker -> attacker pair. */
export function canCreatureBlockAttacker(
  state: GameState,
  blockerId: string,
  attackerId: string
): boolean {
  return getBlockIneligibilityReason(state, blockerId, attackerId) === null;
}

/** Validate and execute `DECLARE_ATTACKERS` on mutable draft `state` (CR 508.1). */
export function executeDeclareAttackers(
  state: GameState,
  playerId: string,
  declarations: Array<{
    attackerId: string;
    defendingPlayerId: string;
    defendingPlaneswalkerId?: string;
  }>,
  events: string[]
): { ok: boolean; error?: string } {
  const activePlayer = state.players[state.activePlayerIndex];
  const priorityPlayer = state.players[state.priorityPlayerIndex];
  if (!activePlayer || activePlayer.id !== playerId) {
    return { ok: false, error: 'Only the active player can declare attackers.' };
  }
  if (!priorityPlayer || priorityPlayer.id !== playerId) {
    return { ok: false, error: 'You do not have priority to declare attackers.' };
  }
  if (state.step !== 'declare_attackers') {
    return { ok: false, error: 'Attackers can only be declared during the Declare Attackers step.' };
  }
  if (state.combat.attackers.length > 0) {
    return { ok: false, error: 'Attackers have already been declared this combat.' };
  }

  const eligibleSet = new Set(getEligibleAttackers(state, playerId));
  const seenAttackers = new Set<string>();
  const combatAttackers: CombatAttacker[] = [];

  for (const decl of declarations) {
    if (seenAttackers.has(decl.attackerId)) {
      return { ok: false, error: `Duplicate attacker declaration: ${decl.attackerId}.` };
    }
    if (!eligibleSet.has(decl.attackerId)) {
      const cardName = state.cards[decl.attackerId]?.card.name ?? decl.attackerId;
      return {
        ok: false,
        error: `${cardName} cannot attack (tapped, defender, summoning sick, or not your creature).`,
      };
    }

    const defender = state.players.find(
      (p) => p.id === decl.defendingPlayerId && p.id !== playerId && !p.eliminated
    );
    if (!defender) {
      return { ok: false, error: 'Invalid defending player.' };
    }

    // Validate defendingPlaneswalkerId if provided (CR 508.1b & CR 702.26b phasing)
    if (decl.defendingPlaneswalkerId) {
      const pw = state.cards[decl.defendingPlaneswalkerId];
      if (!pw || !isActivePlaneswalker(pw) || pw.controllerId !== defender.id) {
        return {
          ok: false,
          error: 'Target defending planeswalker is invalid, phased out, or not controlled by that defending player.',
        };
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

  // Enforce CR 701.38 Goad attack constraints if any creature controlled by active player is goaded
  const goadCheck = validateGoadAttackDeclarations(state, playerId, declarations);
  if (!goadCheck.ok) {
    return { ok: false, error: goadCheck.error ?? 'Goaded creature must attack a legal opponent.' };
  }

  // Set active combat state BEFORE firing attack triggers so attack triggers (e.g. Kaalia, Exalted, own_attacking) see live attackers!
  state.combat = {
    active: combatAttackers.length > 0,
    attackers: combatAttackers,
    blockers: [],
    damageAssigned: false,
  };

  // Tap attackers (unless Vigilance) and fire attack triggers
  const attackBatchKeys = new Set<string>();
  for (const atk of combatAttackers) {
    const inst = state.cards[atk.attackerId];
    if (!inst) continue;
    const kws = getEffectiveKeywords(state, atk.attackerId);
    if (!hasKeyword(kws, 'vigilance')) {
      inst.tapped = true;
    }
    fireTriggers(
      state,
      'attacks',
      {
        sourceInstanceId: atk.attackerId,
        actorPlayerId: playerId,
        targetPlayerId: atk.defendingPlayerId,
        attackingPlaneswalker: Boolean(atk.defendingPlaneswalkerId),
        batchedTriggerKeys: attackBatchKeys,
      },
      events
    );
  }

  if (combatAttackers.length > 0) {
    const summary = combatAttackers
      .map((a) => {
        const name = state.cards[a.attackerId]?.card.name ?? a.attackerId;
        const defName = a.defendingPlaneswalkerId
          ? state.cards[a.defendingPlaneswalkerId]?.card.name ?? a.defendingPlaneswalkerId
          : state.players.find((p) => p.id === a.defendingPlayerId)?.name ?? a.defendingPlayerId;
        return `${name} -> ${defName}`;
      })
      .join(', ');
    const msg = `${activePlayer.name} declares attackers: ${summary}.`;
    events.push(msg);
    appendLog(state, 'combat', msg, { actorPlayerId: playerId });
  } else {
    const msg = `${activePlayer.name} declares no attackers.`;
    events.push(msg);
    appendLog(state, 'combat', msg, { actorPlayerId: playerId });
  }

  return { ok: true };
}

/** Validate and execute `DECLARE_BLOCKERS` on mutable draft `state` (CR 509.1). */
export function executeDeclareBlockers(
  state: GameState,
  playerId: string,
  declarations: Array<{ blockerId: string; blockingAttackerId: string }>,
  events: string[]
): { ok: boolean; error?: string } {
  if (state.step !== 'declare_blockers') {
    return { ok: false, error: 'Blockers can only be declared during the Declare Blockers step.' };
  }
  const priorityPlayer = state.players[state.priorityPlayerIndex];
  if (!priorityPlayer || priorityPlayer.id !== playerId) {
    return { ok: false, error: 'You do not have priority to declare blockers.' };
  }
  if (hasDefenderDeclaredBlockers(state, playerId)) {
    return { ok: false, error: 'You have already declared blockers this combat.' };
  }

  const incomingForPlayer = state.combat.attackers.filter(
    (a) => a.defendingPlayerId === playerId
  );
  if (incomingForPlayer.length === 0 && declarations.length > 0) {
    return { ok: false, error: 'You are not being attacked by any creatures.' };
  }

  const seenBlockers = new Set<string>();
  const blockersPerAttacker = new Map<string, string[]>();

  for (const decl of declarations) {
    if (seenBlockers.has(decl.blockerId)) {
      return { ok: false, error: 'A creature can only block one attacker.' };
    }
    const blocker = state.cards[decl.blockerId];
    if (!blocker || blocker.controllerId !== playerId || blocker.zone !== 'battlefield') {
      return { ok: false, error: 'You do not control that blocker on the battlefield.' };
    }

    const attackerEntry = incomingForPlayer.find((a) => a.attackerId === decl.blockingAttackerId);
    if (!attackerEntry) {
      return { ok: false, error: 'Target attacker is not attacking you.' };
    }

    const blockReason = getBlockIneligibilityReason(state, decl.blockerId, decl.blockingAttackerId);
    if (blockReason !== null) {
      const bName = blocker.card.name;
      const aName = state.cards[decl.blockingAttackerId]?.card.name ?? decl.blockingAttackerId;
      return { ok: false, error: `${bName} cannot legally block ${aName} (${blockReason}).` };
    }

    seenBlockers.add(decl.blockerId);
    const arr = blockersPerAttacker.get(decl.blockingAttackerId) ?? [];
    arr.push(decl.blockerId);
    blockersPerAttacker.set(decl.blockingAttackerId, arr);
  }

  // Enforce Menace: an attacker with Menace must be blocked by 0 or >= 2 creatures!
  for (const [attackerId, blkIds] of blockersPerAttacker) {
    const atkKws = getEffectiveKeywords(state, attackerId);
    if (hasKeyword(atkKws, 'menace') && blkIds.length === 1) {
      const aName = state.cards[attackerId]?.card.name ?? attackerId;
      return {
        ok: false,
        error: `${aName} has Menace and cannot be blocked by fewer than two creatures.`,
      };
    }
  }

  for (const atk of incomingForPlayer) {
    const newBlockers = blockersPerAttacker.get(atk.attackerId) ?? [];
    atk.blockerIds = newBlockers;
    atk.blocked = newBlockers.length > 0;
  }

  const allBlockers: CombatBlocker[] = [];
  for (const atk of state.combat.attackers) {
    for (const blkId of atk.blockerIds) {
      allBlockers.push({ blockerId: blkId, blockingAttackerId: atk.attackerId });
    }
  }
  state.combat.blockers = allBlockers;

  const defender = state.players.find((p) => p.id === playerId);
  if (declarations.length > 0) {
    const summary = declarations
      .map((d) => {
        const bName = state.cards[d.blockerId]?.card.name ?? d.blockerId;
        const aName = state.cards[d.blockingAttackerId]?.card.name ?? d.blockingAttackerId;
        return `${bName} blocks ${aName}`;
      })
      .join(', ');
    const msg = `${defender?.name ?? playerId} declares blockers: ${summary}.`;
    events.push(msg);
    appendLog(state, 'combat', msg, { actorPlayerId: playerId });
  } else {
    const msg = `${defender?.name ?? playerId} declares no blockers.`;
    events.push(msg);
    appendLog(state, 'combat', msg, { actorPlayerId: playerId });
  }

  return { ok: true };
}

/** Check if any creature currently in combat has First Strike or Double Strike. */
export function hasFirstStrikeDamageStep(state: GameState): boolean {
  if (!state.combat.active || state.combat.attackers.length === 0) return false;
  for (const atk of state.combat.attackers) {
    const atkCard = state.cards[atk.attackerId];
    if (atkCard && atkCard.zone === 'battlefield') {
      const kws = getEffectiveKeywords(state, atk.attackerId);
      if (hasKeyword(kws, 'first strike') || hasKeyword(kws, 'double strike')) {
        return true;
      }
    }
    for (const blkId of atk.blockerIds) {
      const blkCard = state.cards[blkId];
      if (blkCard && blkCard.zone === 'battlefield') {
        const kws = getEffectiveKeywords(state, blkId);
        if (hasKeyword(kws, 'first strike') || hasKeyword(kws, 'double strike')) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Compute whether an attacker deals combat damage in the given step (CR 510.4). */
function attackerDealsDamageInStep(
  state: GameState,
  attackerId: string,
  isFirstStrikeStep: boolean
): boolean {
  const atkCard = state.cards[attackerId];
  if (!atkCard || atkCard.zone !== 'battlefield' || isPhasedOut(atkCard)) return false;
  const atkKws = getEffectiveKeywords(state, attackerId);
  const atkHasFS = hasKeyword(atkKws, 'first strike');
  const atkHasDS = hasKeyword(atkKws, 'double strike');
  const atkDealtFS = hasInternalTag(atkCard, 'dealt_first_strike_damage');
  return isFirstStrikeStep
    ? atkHasFS || atkHasDS
    : state.combat.damageAssigned
      ? !atkDealtFS || atkHasDS
      : !atkHasFS || atkHasDS;
}

/** Compute minimum lethal damage needed for `blockerId` given attacker's Deathtouch & pre-existing marked damage (CR 510.1c / 702.2c). */
function computeBlockerLethalNeeded(
  state: GameState,
  blockerId: string,
  attackerHasDeathtouch: boolean
): number {
  const blkPt = getEffectivePowerToughness(state, blockerId);
  if (!blkPt || blkPt.remainingToughness <= 0) return 0;
  return attackerHasDeathtouch ? 1 : blkPt.remainingToughness;
}

/**
 * Pure engine helper computing a legal MTG CR 510.1c / 702.2 / 702.19 default combat damage
 * assignment for `attackerId` (optionally using a custom `blockerOrder` permutation).
 */
export function computeDefaultDamageAssignment(
  state: GameState,
  attackerId: string,
  customBlockerOrder?: string[]
): CombatDamageAssignment | null {
  const atk = state.combat.attackers.find((a) => a.attackerId === attackerId);
  if (!atk) return null;
  const atkCard = state.cards[attackerId];
  if (!atkCard || atkCard.zone !== 'battlefield' || isPhasedOut(atkCard)) return null;

  const atkPt = getEffectivePowerToughness(state, attackerId);
  const atkKws = getEffectiveKeywords(state, attackerId);
  const atkHasTrample = hasKeyword(atkKws, 'trample');
  const atkHasDeathtouch = hasKeyword(atkKws, 'deathtouch');

  const activeBlockerIds = atk.blockerIds.filter((id) => {
    const b = state.cards[id];
    return Boolean(b && b.zone === 'battlefield' && !isPhasedOut(b));
  });

  // Use customBlockerOrder only if it is an exact permutation of activeBlockerIds
  let blockerOrder = [...activeBlockerIds];
  if (customBlockerOrder && customBlockerOrder.length === activeBlockerIds.length) {
    const activeSet = new Set(activeBlockerIds);
    const seen = new Set<string>();
    const validCustom = customBlockerOrder.every((id) => {
      if (!activeSet.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (validCustom) {
      blockerOrder = [...customBlockerOrder];
    }
  }

  let remainingPower = Math.max(0, atkPt?.power ?? 0);
  const blockerDamage: Record<string, number> = {};
  for (const bid of blockerOrder) {
    blockerDamage[bid] = 0;
  }

  for (let i = 0; i < blockerOrder.length; i++) {
    const bid = blockerOrder[i];
    if (remainingPower <= 0) {
      blockerDamage[bid] = 0;
      continue;
    }
    const neededLethal = computeBlockerLethalNeeded(state, bid, atkHasDeathtouch);
    const isLastBlocker = i === blockerOrder.length - 1;
    const assigned =
      isLastBlocker && !atkHasTrample
        ? remainingPower
        : Math.min(remainingPower, neededLethal);
    blockerDamage[bid] = assigned;
    remainingPower -= assigned;
  }

  const trampleOverflow = atkHasTrample ? remainingPower : 0;
  return {
    attackerId,
    blockerOrder,
    blockerDamage,
    ...(atkHasTrample ? { trampleOverflow } : {}),
  };
}

/**
 * Inspect active combat attackers when entering `first_strike_damage` or `combat_damage`.
 * Returns a `PendingDamageAssignment` ONLY if the active attacking player has opted in via
 * `manualCombatDamageAssignment === true` (human, non-eliminated) AND at least one attacker
 * dealing combat damage in this step is blocked by 2+ active creatures.
 */
export function buildPendingDamageAssignment(
  state: GameState,
  isFirstStrikeStep: boolean
): PendingDamageAssignment | null {
  if (!state.combat.active || state.combat.attackers.length === 0) return null;
  const activePlayer = state.players[state.activePlayerIndex];
  if (
    !activePlayer ||
    activePlayer.eliminated ||
    activePlayer.isBot ||
    !activePlayer.manualCombatDamageAssignment
  ) {
    return null;
  }

  const pendingAttackers: PendingAttackerDamageInfo[] = [];

  for (const atk of state.combat.attackers) {
    const atkCard = state.cards[atk.attackerId];
    if (!atkCard || atkCard.zone !== 'battlefield' || isPhasedOut(atkCard)) continue;
    if (atkCard.controllerId !== activePlayer.id) continue;
    if (!attackerDealsDamageInStep(state, atk.attackerId, isFirstStrikeStep)) continue;

    const atkPt = getEffectivePowerToughness(state, atk.attackerId);
    if (!atkPt || atkPt.power <= 0) continue;

    const activeBlockerIds = atk.blockerIds.filter((id) => {
      const b = state.cards[id];
      return Boolean(b && b.zone === 'battlefield' && !isPhasedOut(b));
    });
    if (activeBlockerIds.length < 2) continue;

    const atkKws = getEffectiveKeywords(state, atk.attackerId);
    const hasTrample = hasKeyword(atkKws, 'trample');
    const hasDeathtouch = hasKeyword(atkKws, 'deathtouch');
    const hasFirstStrike = hasKeyword(atkKws, 'first strike');
    const hasDoubleStrike = hasKeyword(atkKws, 'double strike');
    const hasLifelink = hasKeyword(atkKws, 'lifelink');

    const blockers: CombatDamageBlockerInfo[] = activeBlockerIds.map((bid) => {
      const bCard = state.cards[bid];
      const bPt = getEffectivePowerToughness(state, bid);
      const bKws = getEffectiveKeywords(state, bid);
      return {
        blockerId: bid,
        cardName: bCard?.card.name ?? bid,
        power: bPt?.power ?? 0,
        toughness: bPt?.toughness ?? 0,
        damageMarked: bCard?.damageMarked ?? 0,
        remainingToughness: bPt?.remainingToughness ?? 0,
        lethalNeeded: computeBlockerLethalNeeded(state, bid, hasDeathtouch),
        keywords: bKws,
      };
    });

    const defaultAssignment = computeDefaultDamageAssignment(state, atk.attackerId);
    if (!defaultAssignment) continue;

    const defendingPlayer = state.players.find((p) => p.id === atk.defendingPlayerId);
    const defendingPw =
      atk.defendingPlaneswalkerId &&
      state.cards[atk.defendingPlaneswalkerId]?.zone === 'battlefield' &&
      !isPhasedOut(state.cards[atk.defendingPlaneswalkerId])
        ? state.cards[atk.defendingPlaneswalkerId]
        : undefined;

    pendingAttackers.push({
      attackerId: atk.attackerId,
      cardName: atkCard.card.name,
      power: atkPt.power,
      toughness: atkPt.toughness,
      hasTrample,
      hasDeathtouch,
      hasFirstStrike,
      hasDoubleStrike,
      hasLifelink,
      defendingPlayerId: atk.defendingPlayerId,
      defendingPlayerName: defendingPlayer?.name ?? atk.defendingPlayerId,
      defendingPlaneswalkerId: defendingPw?.instanceId,
      defendingPlaneswalkerName: defendingPw?.card.name,
      blockers,
      defaultAssignment,
    });
  }

  if (pendingAttackers.length === 0) return null;

  return {
    id: `dmg_assign_${state.actionSequence}_${state.turnNumber}_${isFirstStrikeStep ? 'fs' : 'reg'}`,
    playerId: activePlayer.id,
    isFirstStrikeStep,
    attackers: pendingAttackers,
  };
}

/**
 * Strictly validate an `ASSIGN_COMBAT_DAMAGE` payload against MTG CR 510.1c / 702.2 / 702.19:
 * - Covers every multi-blocked attacker in `pending.attackers` with no duplicates or extras
 * - Each `blockerOrder` is an exact permutation of that attacker's active blockers
 * - Total damage assigned (blockers + trampleOverflow) equals attacker's combat power
 * - Every blocker earlier in `blockerOrder` receives at least `lethalNeeded` damage before
 *   any damage is assigned to subsequent blockers or trample overflow
 * - `trampleOverflow > 0` is only legal if the attacker has Trample
 */
export function validateCombatDamageAssignment(
  _state: GameState,
  pending: PendingDamageAssignment,
  assignments: CombatDamageAssignment[]
): { ok: boolean; error?: string; perAttackerErrors: Record<string, string> } {
  const perAttackerErrors: Record<string, string> = {};
  if (!Array.isArray(assignments)) {
    return { ok: false, error: 'Combat damage assignments must be an array.', perAttackerErrors };
  }

  const expectedByAttacker = new Map<string, PendingAttackerDamageInfo>();
  for (const atkInfo of pending.attackers) {
    expectedByAttacker.set(atkInfo.attackerId, atkInfo);
  }

  const seenAttackers = new Set<string>();
  for (const asgn of assignments) {
    if (!asgn || typeof asgn.attackerId !== 'string') {
      return { ok: false, error: 'Malformed combat damage assignment entry.', perAttackerErrors };
    }
    if (seenAttackers.has(asgn.attackerId)) {
      return {
        ok: false,
        error: `Duplicate combat damage assignment for attacker ${asgn.attackerId}.`,
        perAttackerErrors,
      };
    }
    const atkInfo = expectedByAttacker.get(asgn.attackerId);
    if (!atkInfo) {
      return {
        ok: false,
        error: `Unexpected attacker in combat damage assignment: ${asgn.attackerId}.`,
        perAttackerErrors,
      };
    }
    seenAttackers.add(asgn.attackerId);

    const blockerMap = new Map<string, CombatDamageBlockerInfo>();
    for (const b of atkInfo.blockers) {
      blockerMap.set(b.blockerId, b);
    }

    if (!Array.isArray(asgn.blockerOrder) || asgn.blockerOrder.length !== atkInfo.blockers.length) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} must order all ${atkInfo.blockers.length} blockers.`;
      continue;
    }

    const seenBlockers = new Set<string>();
    let orderValid = true;
    for (const bid of asgn.blockerOrder) {
      if (!blockerMap.has(bid) || seenBlockers.has(bid)) {
        orderValid = false;
        break;
      }
      seenBlockers.add(bid);
    }
    if (!orderValid) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} has an invalid or duplicate blocker order.`;
      continue;
    }

    const damageRecord = asgn.blockerDamage ?? {};
    let damageValuesValid = true;
    for (const [k, v] of Object.entries(damageRecord)) {
      if (!blockerMap.has(k) && v !== 0) {
        damageValuesValid = false;
        break;
      }
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
        damageValuesValid = false;
        break;
      }
    }
    if (!damageValuesValid) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} has invalid blocker damage amounts (must be non-negative integers).`;
      continue;
    }

    const overflow = asgn.trampleOverflow ?? 0;
    if (typeof overflow !== 'number' || !Number.isInteger(overflow) || overflow < 0) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} has an invalid trample overflow amount.`;
      continue;
    }
    if (overflow > 0 && !atkInfo.hasTrample) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} does not have Trample and cannot assign overflow damage.`;
      continue;
    }

    const expectedPower = Math.max(0, atkInfo.power);
    let totalAssigned = overflow;
    for (const bid of asgn.blockerOrder) {
      totalAssigned += damageRecord[bid] ?? 0;
    }
    if (totalAssigned !== expectedPower) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} must assign exactly ${expectedPower} combat damage (currently ${totalAssigned}).`;
      continue;
    }

    // CR 510.1c / 702.2 / 702.19: Each blocker in order must receive at least lethal damage
    // before any damage can be assigned to a subsequent blocker or trample overflow.
    for (let i = 0; i < asgn.blockerOrder.length; i++) {
      const bid = asgn.blockerOrder[i];
      const bInfo = blockerMap.get(bid)!;
      const dmg = damageRecord[bid] ?? 0;
      let laterDamage = overflow;
      for (let j = i + 1; j < asgn.blockerOrder.length; j++) {
        laterDamage += damageRecord[asgn.blockerOrder[j]] ?? 0;
      }
      if (laterDamage > 0 && dmg < bInfo.lethalNeeded) {
        perAttackerErrors[atkInfo.attackerId] =
          `${atkInfo.cardName} must assign at least ${bInfo.lethalNeeded} lethal damage to ${bInfo.cardName} before assigning damage to later blockers${atkInfo.hasTrample ? ' or trample overflow' : ''}.`;
        break;
      }
    }
  }

  for (const atkInfo of pending.attackers) {
    if (!seenAttackers.has(atkInfo.attackerId)) {
      perAttackerErrors[atkInfo.attackerId] =
        `Missing combat damage assignment for ${atkInfo.cardName}.`;
    }
  }

  const firstError = Object.values(perAttackerErrors)[0];
  return firstError
    ? { ok: false, error: firstError, perAttackerErrors }
    : { ok: true, perAttackerErrors };
}

/**
 * Resolve either the First Strike combat damage step (`isFirstStrikeStep = true`)
 * or the regular combat damage step (`isFirstStrikeStep = false`).
 * Strictly follows CR 510.2 -> CR 704.3 -> CR 510.3a:
 *   1. All combat damage & Lifelink life gain apply simultaneously
 *   2. State-Based Actions run (lethal damage, 0 loyalty, life/commander damage eliminations)
 *   3. Combat-damage-to-player & life-gain triggers go on the stack
 */
export function resolveCombatDamage(
  state: GameState,
  isFirstStrikeStep: boolean,
  events: string[],
  customAssignments?: Map<string, CombatDamageAssignment>
): void {
  if (!state.combat.active || state.combat.attackers.length === 0) return;

  const damageToCreatures = new Map<
    string,
    { amount: number; deathtouch: boolean; sourceId: string }
  >();
  const damageToPlaneswalkers = new Map<
    string,
    { amount: number; sourceName: string; sourceId: string }
  >();
  const damageToPlayers: Array<{
    playerId: string;
    amount: number;
    sourceInstanceId: string;
    sourceControllerId: string;
    isCommander: boolean;
    sourceName: string;
  }> = [];
  const lifeGainedByPlayer = new Map<string, number>();

  const addCreatureDamage = (
    id: string,
    amount: number,
    deathtouch: boolean,
    sourceId: string
  ): number => {
    if (amount <= 0) return 0;
    const rep = applyDamageReplacements(state, sourceId, { kind: 'creature', id }, amount, true);
    if (rep.prevented || rep.finalAmount <= 0) return 0;
    const prev = damageToCreatures.get(id) ?? { amount: 0, deathtouch: false, sourceId };
    prev.amount += rep.finalAmount;
    prev.deathtouch = prev.deathtouch || deathtouch;
    damageToCreatures.set(id, prev);
    return rep.finalAmount;
  };

  const addPlaneswalkerDamage = (
    id: string,
    amount: number,
    sourceName: string,
    sourceId: string
  ): number => {
    if (amount <= 0) return 0;
    const rep = applyDamageReplacements(state, sourceId, { kind: 'creature', id }, amount, true);
    if (rep.prevented || rep.finalAmount <= 0) return 0;
    const prev = damageToPlaneswalkers.get(id) ?? { amount: 0, sourceName, sourceId };
    prev.amount += rep.finalAmount;
    damageToPlaneswalkers.set(id, prev);
    return rep.finalAmount;
  };

  const addLifelink = (controllerId: string, amount: number) => {
    if (amount <= 0) return;
    lifeGainedByPlayer.set(controllerId, (lifeGainedByPlayer.get(controllerId) ?? 0) + amount);
  };

  for (const atk of state.combat.attackers) {
    const atkCard = state.cards[atk.attackerId];
    if (!atkCard || atkCard.zone !== 'battlefield' || isPhasedOut(atkCard)) continue;

    const atkPt = getEffectivePowerToughness(state, atk.attackerId);
    const atkKws = getEffectiveKeywords(state, atk.attackerId);
    const atkHasFS = hasKeyword(atkKws, 'first strike');
    const atkHasDS = hasKeyword(atkKws, 'double strike');
    const atkDealtFS = hasInternalTag(atkCard, 'dealt_first_strike_damage');
    // CR 510.4: In the second combat damage step, creatures that didn't deal first-strike damage OR have Double Strike deal damage
    const atkDealsNow = isFirstStrikeStep
      ? atkHasFS || atkHasDS
      : state.combat.damageAssigned
        ? !atkDealtFS || atkHasDS
        : !atkHasFS || atkHasDS;
    if (isFirstStrikeStep && atkDealsNow) {
      setInternalTag(atkCard, 'dealt_first_strike_damage', '1');
    }
    const atkHasTrample = hasKeyword(atkKws, 'trample');
    const atkHasDeathtouch = hasKeyword(atkKws, 'deathtouch');
    const atkHasLifelink = hasKeyword(atkKws, 'lifelink');

    const activeBlockerIds = atk.blockerIds.filter((id) => {
      const b = state.cards[id];
      return Boolean(b && b.zone === 'battlefield' && !isPhasedOut(b));
    });

    const defendingPw =
      atk.defendingPlaneswalkerId &&
      state.cards[atk.defendingPlaneswalkerId]?.zone === 'battlefield' &&
      !isPhasedOut(state.cards[atk.defendingPlaneswalkerId])
        ? state.cards[atk.defendingPlaneswalkerId]
        : null;

    const dealToDefender = (amount: number): number => {
      if (amount <= 0) return 0;
      if (defendingPw) {
        return addPlaneswalkerDamage(defendingPw.instanceId, amount, atkCard.card.name, atk.attackerId);
      }
      // CR 702.19d: If attacking a planeswalker that left the battlefield, only Trample carries excess damage over to the defending player
      if (!atk.defendingPlaneswalkerId || atkHasTrample) {
        const rep = applyDamageReplacements(
          state,
          atk.attackerId,
          { kind: 'player', id: atk.defendingPlayerId },
          amount,
          true
        );
        if (rep.prevented || rep.finalAmount <= 0) return 0;
        damageToPlayers.push({
          playerId: atk.defendingPlayerId,
          amount: rep.finalAmount,
          sourceInstanceId: atk.attackerId,
          sourceControllerId: atkCard.controllerId,
          isCommander: atkCard.isCommander,
          sourceName: atkCard.card.name,
        });
        return rep.finalAmount;
      }
      return 0;
    };

    // Attacker deals damage
    if (atkDealsNow && atkPt && atkPt.power > 0) {
      let remainingPower = atkPt.power;
      let totalDealtByAtk = 0;

      if (!atk.blocked) {
        totalDealtByAtk += dealToDefender(remainingPower);
      } else if (activeBlockerIds.length === 0) {
        if (atkHasTrample) {
          totalDealtByAtk += dealToDefender(remainingPower);
        }
      } else {
        const customAsgn = customAssignments?.get(atk.attackerId);
        if (customAsgn) {
          atk.blockerIds = [...customAsgn.blockerOrder];
          for (const blkId of customAsgn.blockerOrder) {
            const assigned = Math.max(0, Math.trunc(customAsgn.blockerDamage[blkId] ?? 0));
            if (assigned > 0) {
              const actualDealt = addCreatureDamage(blkId, assigned, atkHasDeathtouch, atk.attackerId);
              remainingPower -= assigned;
              totalDealtByAtk += actualDealt;
            }
          }
          const overflow = Math.max(0, Math.trunc(customAsgn.trampleOverflow ?? 0));
          if (overflow > 0 && atkHasTrample) {
            totalDealtByAtk += dealToDefender(overflow);
            remainingPower -= overflow;
          }
        } else {
          for (let i = 0; i < activeBlockerIds.length && remainingPower > 0; i++) {
            const blkId = activeBlockerIds[i];
            const blkCard = state.cards[blkId];
            const blkPt = getEffectivePowerToughness(state, blkId);
            if (!blkPt || !blkCard) continue;

            const neededLethal =
              blkPt.remainingToughness <= 0
                ? 0
                : atkHasDeathtouch
                ? 1
                : blkPt.remainingToughness;
            const isLastBlocker = i === activeBlockerIds.length - 1;

            const assigned =
              isLastBlocker && !atkHasTrample
                ? remainingPower
                : Math.min(remainingPower, neededLethal);

            if (assigned > 0) {
              const actualDealt = addCreatureDamage(blkId, assigned, atkHasDeathtouch, atk.attackerId);
              remainingPower -= assigned;
              totalDealtByAtk += actualDealt;
            }
          }

          if (remainingPower > 0 && atkHasTrample) {
            totalDealtByAtk += dealToDefender(remainingPower);
          }
        }
      }

      if (atkHasLifelink && totalDealtByAtk > 0) {
        addLifelink(atkCard.controllerId, totalDealtByAtk);
      }
    }

    // Blockers deal damage back to attacker simultaneously
    for (const blkId of activeBlockerIds) {
      const blkCard = state.cards[blkId];
      if (!blkCard || blkCard.zone !== 'battlefield') continue;

      const blkPt = getEffectivePowerToughness(state, blkId);
      const blkKws = getEffectiveKeywords(state, blkId);
      const blkHasFS = hasKeyword(blkKws, 'first strike');
      const blkHasDS = hasKeyword(blkKws, 'double strike');
      const blkDealtFS = hasInternalTag(blkCard, 'dealt_first_strike_damage');
      const blkDealsNow = isFirstStrikeStep
        ? blkHasFS || blkHasDS
        : state.combat.damageAssigned
          ? !blkDealtFS || blkHasDS
          : !blkHasFS || blkHasDS;
      if (isFirstStrikeStep && blkDealsNow) {
        setInternalTag(blkCard, 'dealt_first_strike_damage', '1');
      }

      if (blkDealsNow && blkPt && blkPt.power > 0) {
        const blkHasDeathtouch = hasKeyword(blkKws, 'deathtouch');
        const blkHasLifelink = hasKeyword(blkKws, 'lifelink');
        const actualDealt = addCreatureDamage(atk.attackerId, blkPt.power, blkHasDeathtouch, blkId);
        if (blkHasLifelink && actualDealt > 0) {
          addLifelink(blkCard.controllerId, actualDealt);
        }
      }
    }
  }

  // 1. Apply ALL combat damage AND Lifelink simultaneously (CR 510.2)
  for (const [id, dmg] of damageToCreatures) {
    const inst = state.cards[id];
    if (!inst || inst.zone !== 'battlefield') continue;
    inst.damageMarked += dmg.amount;
    if (dmg.deathtouch) {
      setInternalTag(inst, 'deathtouch_damaged', '1');
    }
    const msg = `${inst.card.name} takes ${dmg.amount} combat damage.`;
    events.push(msg);
    appendLog(state, 'damage', msg, { cardName: inst.card.name, instanceId: id });
  }

  for (const [pwId, dmg] of damageToPlaneswalkers) {
    const pw = state.cards[pwId];
    if (!pw || pw.zone !== 'battlefield') continue;
    const pwRes = damagePlaneswalker(state, pwId, dmg.amount);
    events.push(...pwRes.events);
  }

  const actuallyDamagedPlayers: typeof damageToPlayers = [];
  for (const pd of damageToPlayers) {
    const player = state.players.find((p) => p.id === pd.playerId);
    if (!player || player.eliminated) continue;
    const lifeRep = applyLifeChangeReplacements(state, player.id, -pd.amount);
    if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
      player.life += lifeRep.finalDelta;
      recordTurnLifeChange(state, player.id, lifeRep.finalDelta);
    }

    if (pd.isCommander) {
      player.commanderDamageTaken[pd.sourceInstanceId] =
        (player.commanderDamageTaken[pd.sourceInstanceId] ?? 0) + pd.amount;
      const cmdTotal = player.commanderDamageTaken[pd.sourceInstanceId];
      const msg = `${pd.sourceName} deals ${pd.amount} commander combat damage to ${player.name} (life: ${player.life}, commander damage: ${cmdTotal}).`;
      events.push(msg);
      appendLog(state, 'damage', msg, {
        actorPlayerId: player.id,
        cardName: pd.sourceName,
        instanceId: pd.sourceInstanceId,
      });
    } else {
      const msg = `${pd.sourceName} deals ${pd.amount} combat damage to ${player.name} (life: ${player.life}).`;
      events.push(msg);
      appendLog(state, 'damage', msg, {
        actorPlayerId: player.id,
        cardName: pd.sourceName,
        instanceId: pd.sourceInstanceId,
      });
    }
    actuallyDamagedPlayers.push(pd);
  }

  const actuallyGainedLifePlayers: string[] = [];
  for (const [controllerId, gain] of lifeGainedByPlayer) {
    const player = state.players.find((p) => p.id === controllerId);
    if (!player || player.eliminated) continue;
    const lifeRep = applyLifeChangeReplacements(state, controllerId, gain);
    if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
      player.life += lifeRep.finalDelta;
      recordTurnLifeChange(state, controllerId, lifeRep.finalDelta);
      actuallyGainedLifePlayers.push(controllerId);
      const msg = `${player.name} gains ${lifeRep.finalDelta} life from Lifelink (life: ${player.life}).`;
      events.push(msg);
      appendLog(state, 'damage', msg, { actorPlayerId: controllerId });
    }
  }

  state.combat.damageAssigned = true;

  // 2. Capture & fire combat-damage / lifelink triggers and Monarch transfer BEFORE lethal combat SBAs
  // remove dying creatures from the battlefield (CR 510.3a / CR 603.2 / CR 722.2).
  // Use a per-step `batchedTriggerKeys` set so "one or more creatures..." triggers fire once per
  // damaged player while per-creature triggers (e.g. Toski, Edric, Coastal Piracy) still fire per hit.
  const combatDamageBatchKeys = new Set<string>();
  for (const pd of actuallyDamagedPlayers) {
    handleMonarchCombatTransfer(state, pd.sourceControllerId, pd.playerId, events);
    fireTriggers(
      state,
      'deals_combat_damage_to_player',
      {
        sourceInstanceId: pd.sourceInstanceId,
        targetPlayerId: pd.playerId,
        damageAmount: pd.amount,
        batchedTriggerKeys: combatDamageBatchKeys,
      },
      events
    );
  }
  for (const controllerId of actuallyGainedLifePlayers) {
    fireTriggers(state, 'gain_life', { actorPlayerId: controllerId }, events);
  }

  // 3. Run State-Based Actions IMMEDIATELY after combat damage & trigger capture (CR 704.3):
  // kills lethally damaged creatures (firing 'dies' triggers), destroys 0-loyalty planeswalkers,
  // and eliminates players at <=0 life / >=21 commander damage (cleaning up eliminated players' stack items).
  runStateBasedActions(state, events, (deadId, deadCtrl) => {
    fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events);
  });
}
