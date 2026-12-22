import type { CombatAttacker, CombatBlocker, GameState } from '@/types';
import {
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasKeyword,
  isActiveCreature,
  isPlaneswalker,
} from './cardUtils';
import { fireTriggers } from './effects';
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
import { appendLog, hasInternalTag, runStateBasedActions, setInternalTag } from './sba';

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

  const eligible: string[] = [];
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.controllerId !== playerId || !isActiveCreature(inst, state.turnNumber)) continue;
    if (inst.tapped) continue;

    const canBlockAtLeastOne = incomingAttackers.some((atk) =>
      canCreatureBlockAttacker(state, id, atk.attackerId)
    );
    if (canBlockAtLeastOne) {
      eligible.push(id);
    }
  }
  return eligible;
}

/** Check keyword evasion rules (Flying / Reach) for a single blocker -> attacker pair. */
export function canCreatureBlockAttacker(
  state: GameState,
  blockerId: string,
  attackerId: string
): boolean {
  const blocker = state.cards[blockerId];
  const attacker = state.cards[attackerId];
  if (!blocker || !attacker) return false;
  if (blocker.zone !== 'battlefield' || attacker.zone !== 'battlefield') return false;
  if (!isActiveCreature(blocker, state.turnNumber) || !isActiveCreature(attacker, state.turnNumber)) return false;
  if (blocker.tapped) return false;

  const atkKws = getEffectiveKeywords(state, attackerId);
  const blkKws = getEffectiveKeywords(state, blockerId);

  if (hasKeyword(atkKws, 'flying')) {
    if (!hasKeyword(blkKws, 'flying') && !hasKeyword(blkKws, 'reach')) {
      return false;
    }
  }

  // Unblockable checks: Rogue's Passage / temp EOT unblockable, Whispersilk Cloak / attached unblockable, intrinsic unblockable
  if (hasInternalTag(attacker, 'unblockable_eot')) {
    return false;
  }
  const atkOracle = (attacker.card.oracleText ?? '').toLowerCase();
  if (
    new RegExp(`(?:^|\\n)(?:${attacker.card.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|this creature) can't be blocked\\.?$`, 'm').test(atkOracle)
  ) {
    return false;
  }
  for (const bfId of state.zones.battlefield) {
    const att = state.cards[bfId];
    if (att && !isPhasedOut(att) && att.attachedTo === attackerId) {
      const attName = att.card.name.toLowerCase();
      const attOracle = (att.card.oracleText ?? '').toLowerCase();
      if (
        attName === 'whispersilk cloak' ||
        /(?:equipped|enchanted) creature can't be blocked\b/.test(attOracle)
      ) {
        return false;
      }
    }
  }

  return true;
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
      if (
        !pw ||
        pw.zone !== 'battlefield' ||
        isPhasedOut(pw) ||
        !isPlaneswalker(pw.card) ||
        pw.controllerId !== defender.id
      ) {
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

  // Tap attackers (unless Vigilance) and fire attack triggers
  for (const atk of combatAttackers) {
    const inst = state.cards[atk.attackerId];
    if (!inst) continue;
    const kws = getEffectiveKeywords(state, atk.attackerId);
    if (!hasKeyword(kws, 'vigilance')) {
      inst.tapped = true;
    }
    fireTriggers(state, 'attacks', { sourceInstanceId: atk.attackerId, actorPlayerId: playerId }, events);
  }

  state.combat = {
    active: combatAttackers.length > 0,
    attackers: combatAttackers,
    blockers: [],
    damageAssigned: false,
  };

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

    if (!canCreatureBlockAttacker(state, decl.blockerId, decl.blockingAttackerId)) {
      const bName = blocker.card.name;
      const aName = state.cards[decl.blockingAttackerId]?.card.name ?? decl.blockingAttackerId;
      return { ok: false, error: `${bName} cannot legally block ${aName}.` };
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
  events: string[]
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
    const atkDealsNow = isFirstStrikeStep ? atkHasFS || atkHasDS : !atkHasFS || atkHasDS;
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
      if (!atk.defendingPlaneswalkerId) {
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
      const blkDealsNow = isFirstStrikeStep ? blkHasFS || blkHasDS : !blkHasFS || blkHasDS;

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
      actuallyGainedLifePlayers.push(controllerId);
      const msg = `${player.name} gains ${lifeRep.finalDelta} life from Lifelink (life: ${player.life}).`;
      events.push(msg);
      appendLog(state, 'damage', msg, { actorPlayerId: controllerId });
    }
  }

  state.combat.damageAssigned = true;

  // 2. Run State-Based Actions IMMEDIATELY after combat damage & Lifelink (CR 704.3)
  runStateBasedActions(state, events, (deadId, deadCtrl) => {
    fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events);
  });

  // 3. Fire triggered abilities & Monarch transfer onto stack AFTER SBAs (CR 510.3a & CR 722.2)
  for (const pd of actuallyDamagedPlayers) {
    handleMonarchCombatTransfer(state, pd.sourceControllerId, pd.playerId, events);
    fireTriggers(
      state,
      'deals_combat_damage_to_player',
      { sourceInstanceId: pd.sourceInstanceId, targetPlayerId: pd.playerId },
      events
    );
  }
  for (const controllerId of actuallyGainedLifePlayers) {
    fireTriggers(state, 'gain_life', { actorPlayerId: controllerId }, events);
  }
}
