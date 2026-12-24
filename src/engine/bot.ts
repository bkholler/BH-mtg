import type { CardInstance, GameAction, GameState, TargetRef } from '@/types';
import {
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasKeyword,
  isArtifact,
  isCreature,
  isEquipment,
  isInstant,
  isLand,
  isSorcery,
} from './cardUtils';
import {
  canCreatureBlockAttacker,
  getEligibleAttackers,
  getEligibleBlockers,
  hasDefenderDeclaredBlockers,
} from './combat';
import { compileCard } from './compiler';
import { getRequiredTargetKind } from './effects';
import { getGoadConstraints } from './mechanics';
import { applyAction, getLegalActions } from './reducer';
import { canTargetPermanent } from './sba';

function scoreCreatureThreat(state: GameState, instanceId: string): number {
  const inst = state.cards[instanceId];
  if (!inst) return 0;
  const pt = getEffectivePowerToughness(state, instanceId);
  const kws = getEffectiveKeywords(state, instanceId);
  let score = (pt?.power ?? 0) * 2 + (pt?.toughness ?? 0);
  if (inst.isCommander) score += 5;
  if (hasKeyword(kws, 'flying')) score += 2;
  if (hasKeyword(kws, 'trample')) score += 2;
  if (hasKeyword(kws, 'deathtouch')) score += 2;
  if (hasKeyword(kws, 'lifelink')) score += 1.5;
  if (hasKeyword(kws, 'double strike')) score += 3;
  return score;
}

function isRampCard(card: CardInstance): boolean {
  const lower = card.card.name.toLowerCase();
  if (
    lower === 'sol ring' ||
    lower === 'arcane signet' ||
    lower === 'cultivate' ||
    lower === "kodama's reach" ||
    lower === 'rampant growth' ||
    lower === 'farseek' ||
    lower === 'mind stone' ||
    lower === 'fellwar stone' ||
    lower === 'chromatic lantern' ||
    lower === 'llanowar elves' ||
    lower === 'birds of paradise' ||
    lower === 'sakura-tribe elder' ||
    lower.includes('signet') ||
    lower.includes('talisman')
  ) {
    return true;
  }
  const compiled = compileCard(card.card);
  return compiled.effects.some(
    (e) =>
      e.timing === 'mana_ability' ||
      e.actions.some((a) => a.type === 'ramp_basic_land' || a.type === 'extra_land_drop')
  );
}

function isRemovalSpell(card: CardInstance): boolean {
  const compiled = compileCard(card.card);
  return compiled.effects.some((e) =>
    e.actions.some(
      (a) =>
        a.type === 'destroy' ||
        a.type === 'exile' ||
        a.type === 'bounce' ||
        a.type === 'deal_damage' ||
        (a.type === 'scripted_handler' &&
          (a.scriptId === 'swords_to_plowshares' ||
            a.scriptId === 'path_to_exile' ||
            a.scriptId === 'beast_within' ||
            a.scriptId === 'generous_gift' ||
            a.scriptId === 'chaos_warp' ||
            a.scriptId === 'cyclonic_rift' ||
            a.scriptId === 'control_magic' ||
            a.scriptId === 'act_of_treason' ||
            a.scriptId === 'gain_control_creature' ||
            a.scriptId === 'gain_control_creature_eot' ||
            a.scriptId === 'gain_control_permanent' ||
            a.scriptId === 'gain_control_nonland_permanent'))
    )
  );
}

function isCounterspell(card: CardInstance): boolean {
  const compiled = compileCard(card.card);
  return compiled.effects.some((e) => e.actions.some((a) => a.type === 'counter_spell'));
}

function chooseTargetForBotSpell(
  state: GameState,
  botId: string,
  card: CardInstance
): TargetRef[] | null {
  const compiled = compileCard(card.card);
  const reqKind = getRequiredTargetKind(compiled.effects);
  if (!reqKind) return [];

  if (reqKind === 'spell' || reqKind === 'noncreature_spell') {
    for (let i = state.stack.length - 1; i >= 0; i--) {
      const item = state.stack[i];
      if (item.kind !== 'spell' || item.controllerId === botId) continue;
      if (reqKind === 'noncreature_spell' && item.card && isCreature(item.card)) continue;
      // Only spend counterspells on meaningful opponent spells (CMC >= 3 or removal/board wipe)
      if ((item.card?.cmc ?? 0) >= 3 || (item.card && (isSorcery(item.card) || isInstant(item.card)))) {
        return [{ type: 'stack', stackItemId: item.id }];
      }
    }
    return null;
  }

  if (reqKind === 'own_creature') {
    const ownCreatures = state.zones.battlefield
      .filter((id) => {
        const c = state.cards[id];
        return c && c.controllerId === botId && isCreature(c.card) && canTargetPermanent(state, id, botId);
      })
      .sort((a, b) => scoreCreatureThreat(state, b) - scoreCreatureThreat(state, a));
    return ownCreatures.length > 0 ? [{ type: 'card', instanceId: ownCreatures[0] }] : null;
  }

  // Hostile permanent targeting: pick highest-threat opposing target
  const oppTargets = state.zones.battlefield
    .filter((id) => {
      const c = state.cards[id];
      if (!c || c.controllerId === botId || !canTargetPermanent(state, id, botId)) return false;
      if (reqKind === 'creature') return isCreature(c.card);
      if (reqKind === 'nonland_permanent') return !isLand(c.card);
      if (reqKind === 'any') return isCreature(c.card);
      return !isLand(c.card);
    })
    .sort((a, b) => scoreCreatureThreat(state, b) - scoreCreatureThreat(state, a));

  if (oppTargets.length > 0) {
    return [{ type: 'card', instanceId: oppTargets[0] }];
  }

  // Fallback for `any` damage spell: target opponent with lowest life
  if (reqKind === 'any') {
    const opp = state.players
      .filter((p) => p.id !== botId && !p.eliminated)
      .sort((a, b) => a.life - b.life)[0];
    if (opp) return [{ type: 'player', playerId: opp.id }];
  }

  return null;
}

/**
 * Compute the next smart heuristic `GameAction` for `botPlayerId`, or `null` if the bot
 * has no action to take right now.
 */
export function computeBotAction(state: GameState, botPlayerId: string): GameAction | null {
  if (state.status === 'finished') return null;

  const bot = state.players.find((p) => p.id === botPlayerId);
  if (!bot || bot.eliminated) return null;

  // 1. Resolve PendingChoice if targeted at this bot
  if (state.pendingChoice && state.pendingChoice.playerId === botPlayerId) {
    const choice = state.pendingChoice;
    switch (choice.kind) {
      case 'undo_approval':
        return {
          type: 'RESPOND_UNDO',
          playerId: botPlayerId,
          choiceId: choice.id,
          approved: true,
        };

      case 'commander_zone_replacement':
        return {
          type: 'RESOLVE_CHOICE',
          playerId: botPlayerId,
          choiceId: choice.id,
          selectedIds: ['command_zone'],
          approved: true,
        };

      case 'discard': {
        const hand = choice.candidateInstanceIds ?? state.zones.hands[botPlayerId] ?? [];
        const sorted = [...hand].sort(
          (a, b) => (state.cards[b]?.card.cmc ?? 0) - (state.cards[a]?.card.cmc ?? 0)
        );
        return {
          type: 'RESOLVE_CHOICE',
          playerId: botPlayerId,
          choiceId: choice.id,
          selectedIds: sorted.slice(0, choice.minSelections),
        };
      }

      case 'scry': {
        const candidates = choice.candidateInstanceIds ?? [];
        const myLands = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return c && c.controllerId === botPlayerId && isLand(c.card);
        }).length;
        const bottomIds: string[] = [];
        const topIds: string[] = [];
        for (const cid of candidates) {
          const c = state.cards[cid];
          if (!c) continue;
          const keep =
            (isLand(c.card) && myLands < 5) || (!isLand(c.card) && myLands >= 3);
          if (keep) topIds.push(cid);
          else bottomIds.push(cid);
        }
        return {
          type: 'RESOLVE_CHOICE',
          playerId: botPlayerId,
          choiceId: choice.id,
          scryTopOrderIds: topIds,
          scryBottomIds: bottomIds,
        };
      }

      case 'tutor': {
        const opts = choice.options;
        // Prefer ramp early, high-impact creature/spell later
        const picked =
          opts.find((o) => o.label.toLowerCase() === 'sol ring') ??
          opts.find((o) => o.instanceId && isCreature(state.cards[o.instanceId].card)) ??
          opts[0];
        return {
          type: 'RESOLVE_CHOICE',
          playerId: botPlayerId,
          choiceId: choice.id,
          selectedIds: picked ? [picked.id] : [],
        };
      }

      case 'targeting':
      case 'modal':
      case 'manual_resolve':
      case 'mulligan_bottom': {
        const picked = choice.options.slice(0, choice.minSelections).map((o) => o.id);
        return {
          type: 'RESOLVE_CHOICE',
          playerId: botPlayerId,
          choiceId: choice.id,
          selectedIds: picked,
        };
      }
    }
  }

  // 2. London Mulligan decision
  if (state.status === 'mulligan') {
    if (bot.hasKeptHand) return null;
    // In Full Manual mode, bots act as passive dummy seats: keep opening hand cleanly
    if (state.settings.rulesMode === 'full_manual') {
      return { type: 'KEEP_HAND', playerId: botPlayerId, bottomInstanceIds: [] };
    }
    const handIds = state.zones.hands[botPlayerId] ?? [];
    const landIds = handIds.filter((id) => state.cards[id] && isLand(state.cards[id].card));
    const nonLandIds = handIds.filter((id) => !landIds.includes(id));

    const shouldKeep =
      bot.mulliganCount >= 2 || (landIds.length >= 2 && landIds.length <= 5) || handIds.length < 7;

    if (!shouldKeep) {
      return { type: 'TAKE_MULLIGAN', playerId: botPlayerId };
    }

    const requiredBottom = Math.max(
      0,
      bot.mulliganCount - (state.settings.freeFirstMulligan ? 1 : 0)
    );
    const bottomCandidates = [
      ...(landIds.length > 4 ? landIds.slice(4) : []),
      ...[...nonLandIds].sort(
        (a, b) => (state.cards[b]?.card.cmc ?? 0) - (state.cards[a]?.card.cmc ?? 0)
      ),
      ...landIds,
    ];
    const bottomInstanceIds = Array.from(new Set(bottomCandidates)).slice(0, requiredBottom);

    return {
      type: 'KEEP_HAND',
      playerId: botPlayerId,
      bottomInstanceIds,
    };
  }

  // 3. Playing phase decisions
  const priorityPlayer = state.players[state.priorityPlayerIndex];
  if (!priorityPlayer || priorityPlayer.id !== botPlayerId) {
    return null;
  }

  // In Full Manual mode, never auto-dump cards for free; bot passes priority cleanly
  if (state.settings.rulesMode === 'full_manual') {
    return { type: 'PASS_PRIORITY', playerId: botPlayerId };
  }

  const legal = getLegalActions(state, botPlayerId);
  const activePlayer = state.players[state.activePlayerIndex];
  const isActive = activePlayer?.id === botPlayerId;

  // 3a. Declare Blockers (when bot is defending incoming attackers and hasn't declared blockers yet)
  if (state.step === 'declare_blockers') {
    const incoming = state.combat.attackers.filter((a) => a.defendingPlayerId === botPlayerId);
    const alreadyDeclared = hasDefenderDeclaredBlockers(state, botPlayerId);
    if (incoming.length > 0 && !alreadyDeclared) {
      const availableBlockers = getEligibleBlockers(state, botPlayerId);
      if (availableBlockers.length > 0) {
        const blocks: Array<{ blockerId: string; blockingAttackerId: string }> = [];
        const usedBlockers = new Set<string>();

        const totalIncomingPower = incoming.reduce((sum, a) => {
          const pt = getEffectivePowerToughness(state, a.attackerId);
          return sum + Math.max(0, pt?.power ?? 0);
        }, 0);
        const isLethalIncoming = totalIncomingPower >= bot.life;

        // Sort attackers by highest threat first
        const sortedIncoming = [...incoming].sort(
          (a, b) => scoreCreatureThreat(state, b.attackerId) - scoreCreatureThreat(state, a.attackerId)
        );

        for (const atk of sortedIncoming) {
          const atkPt = getEffectivePowerToughness(state, atk.attackerId);
          const atkKws = getEffectiveKeywords(state, atk.attackerId);
          const needsTwo = hasKeyword(atkKws, 'menace');
          const candidates = availableBlockers.filter(
            (bid) => !usedBlockers.has(bid) && canCreatureBlockAttacker(state, bid, atk.attackerId)
          );
          if (candidates.length === 0) continue;
          if (needsTwo && candidates.length < 2) continue;

          if (needsTwo) {
            if (isLethalIncoming || (atkPt?.power ?? 0) >= 4) {
              blocks.push(
                { blockerId: candidates[0], blockingAttackerId: atk.attackerId },
                { blockerId: candidates[1], blockingAttackerId: atk.attackerId }
              );
              usedBlockers.add(candidates[0]);
              usedBlockers.add(candidates[1]);
            }
            continue;
          }

          // Prefer a blocker that survives combat or trades favorably; chump block if lethal incoming
          const favorable = candidates.find((bid) => {
            const bPt = getEffectivePowerToughness(state, bid);
            if (!bPt || !atkPt) return false;
            const survives = bPt.toughness > atkPt.power && !hasKeyword(atkKws, 'deathtouch');
            const killsAttacker =
              bPt.power >= atkPt.toughness || hasKeyword(getEffectiveKeywords(state, bid), 'deathtouch');
            return survives || (killsAttacker && scoreCreatureThreat(state, atk.attackerId) >= scoreCreatureThreat(state, bid));
          });

          const chosenBlocker =
            favorable ??
            (isLethalIncoming || (state.cards[atk.attackerId]?.isCommander && (atkPt?.power ?? 0) >= 5)
              ? [...candidates].sort((a, b) => scoreCreatureThreat(state, a) - scoreCreatureThreat(state, b))[0]
              : undefined);

          if (chosenBlocker) {
            blocks.push({ blockerId: chosenBlocker, blockingAttackerId: atk.attackerId });
            usedBlockers.add(chosenBlocker);
          }
        }

        if (blocks.length > 0) {
          return {
            type: 'DECLARE_BLOCKERS',
            playerId: botPlayerId,
            blockers: blocks,
          };
        }
      }
      return {
        type: 'DECLARE_BLOCKERS',
        playerId: botPlayerId,
        blockers: [],
      };
    }
    return { type: 'PASS_PRIORITY', playerId: botPlayerId };
  }

  // 3b. Declare Attackers
  if (state.step === 'declare_attackers' && isActive && state.combat.attackers.length === 0) {
    const eligible = getEligibleAttackers(state, botPlayerId);
    const opponents = state.players.filter((p) => p.id !== botPlayerId && !p.eliminated);
    if (eligible.length > 0 && opponents.length > 0) {
      // Pick opponent with fewest untapped blockers, breaking ties by lowest life
      const rankedOpponents = [...opponents].sort((a, b) => {
        const aBlockers = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return c && c.controllerId === a.id && isCreature(c.card) && !c.tapped;
        }).length;
        const bBlockers = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return c && c.controllerId === b.id && isCreature(c.card) && !c.tapped;
        }).length;
        return aBlockers - bBlockers || a.life - b.life;
      });

      const targetOpp = rankedOpponents[0];
      const oppMaxBlockerPower = state.zones.battlefield.reduce((max, id) => {
        const c = state.cards[id];
        if (!c || c.controllerId !== targetOpp.id || !isCreature(c.card) || c.tapped) return max;
        const pt = getEffectivePowerToughness(state, id);
        return Math.max(max, pt?.power ?? 0);
      }, 0);

      const declarations: Array<{ attackerId: string; defendingPlayerId: string }> = [];
      for (const atkId of eligible) {
        const goad = getGoadConstraints(state, atkId);
        if (goad.mustAttack && goad.requiredDefendingPlayerIds.length > 0) {
          const legalTarget =
            rankedOpponents.find((o) => goad.requiredDefendingPlayerIds.includes(o.id)) ??
            opponents.find((o) => goad.requiredDefendingPlayerIds.includes(o.id));
          if (legalTarget) {
            declarations.push({ attackerId: atkId, defendingPlayerId: legalTarget.id });
            continue;
          }
        }
        const pt = getEffectivePowerToughness(state, atkId);
        if (!pt || pt.power <= 0) continue;
        const kws = getEffectiveKeywords(state, atkId);
        const safe =
          oppMaxBlockerPower === 0 ||
          hasKeyword(kws, 'flying') ||
          hasKeyword(kws, 'indestructible') ||
          hasKeyword(kws, 'vigilance') ||
          pt.toughness > oppMaxBlockerPower ||
          (bot.botDifficulty !== 'casual' && pt.power >= 3);
        if (safe) {
          declarations.push({ attackerId: atkId, defendingPlayerId: targetOpp.id });
        }
      }

      if (declarations.length > 0) {
        return {
          type: 'DECLARE_ATTACKERS',
          playerId: botPlayerId,
          attackers: declarations,
        };
      }
    }
    return { type: 'PASS_PRIORITY', playerId: botPlayerId };
  }

  // 3c. Stack interaction (counter big opposing spells if bot holds counterspell)
  if (state.stack.length > 0) {
    for (const spellId of legal.castableSpellIds) {
      const card = state.cards[spellId];
      if (!card || !isCounterspell(card)) continue;
      const targets = chooseTargetForBotSpell(state, botPlayerId, card);
      if (targets && targets.length > 0) {
        return {
          type: 'CAST_SPELL',
          playerId: botPlayerId,
          instanceId: spellId,
          targets,
        };
      }
    }
    return { type: 'PASS_PRIORITY', playerId: botPlayerId };
  }

  // 3d. Main Phase decisions (when active & stack is empty)
  if (isActive && (state.step === 'precombat_main' || state.step === 'postcombat_main')) {
    // Priority 1: Play a land (prefer rainbow lands and colors missing from battlefield)
    if (legal.canPlayLand && legal.playableLandIds.length > 0) {
      const existingColors = new Set<string>();
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && c.controllerId === botPlayerId && isLand(c.card)) {
          for (const m of c.card.producedMana ?? []) existingColors.add(m);
        }
      }
      const landScore = (id: string) => {
        const c = state.cards[id];
        if (!c) return 0;
        let score = 0;
        const nameLower = c.card.name.toLowerCase();
        if (nameLower === 'command tower') score += 20;
        const entersTapped = /enters(?: the battlefield)? tapped/i.test(c.card.oracleText ?? '');
        if (!entersTapped) score += 5;
        const produced = c.card.producedMana ?? [];
        if (produced.some((m) => !existingColors.has(m))) score += 12;
        score += produced.length;
        return score;
      };
      const bestLand = [...legal.playableLandIds].sort((a, b) => landScore(b) - landScore(a))[0];
      return { type: 'PLAY_LAND', playerId: botPlayerId, instanceId: bestLand };
    }

    // Priority 2: Cast spells in strategic order:
    // Ramp -> Commander -> Creatures / Enchantments / Artifacts -> Draw -> Removal (if opponent has threats)
    if (legal.castableSpellIds.length > 0) {
      const scored = legal.castableSpellIds
        .map((id) => {
          const inst = state.cards[id];
          if (!inst) return { id, priority: -1, targets: null as TargetRef[] | null };
          if (isCounterspell(inst)) return { id, priority: -1, targets: null };

          const targets = chooseTargetForBotSpell(state, botPlayerId, inst);
          if (targets === null) return { id, priority: -1, targets: null };

          let priority = 30;
          if (isRampCard(inst)) priority = 90;
          else if (inst.isCommander && inst.zone === 'command') priority = 80;
          else if (isCreature(inst.card)) priority = 65 + Math.min(10, inst.card.cmc);
          else if (isEquipment(inst.card) || isArtifact(inst.card)) priority = 55;
          else if (isRemovalSpell(inst)) {
            // Avoid casting board wipe when bot is ahead on creatures
            const isWipe = /all creatures/i.test(inst.card.oracleText ?? '');
            const ownCount = state.zones.battlefield.filter(
              (bid) => state.cards[bid]?.controllerId === botPlayerId && isCreature(state.cards[bid].card)
            ).length;
            const oppCount = state.zones.battlefield.filter(
              (bid) => state.cards[bid]?.controllerId !== botPlayerId && isCreature(state.cards[bid].card)
            ).length;
            if (isWipe && oppCount <= ownCount) {
              return { id, priority: -1, targets: null };
            }
            priority = oppCount > 0 ? 50 : -1;
          }

          return { id, priority, targets };
        })
        .filter((s) => s.priority >= 0)
        .sort((a, b) => b.priority - a.priority);

      if (scored.length > 0) {
        return {
          type: 'CAST_SPELL',
          playerId: botPlayerId,
          instanceId: scored[0].id,
          targets: scored[0].targets ?? undefined,
        };
      }
    }

    // Priority 3: Activate unattached Equipment or ramp-sacrifice creatures (e.g. Sakura-Tribe Elder, Evolving Wilds)
    for (const permId of legal.activatablePermanentIds) {
      const perm = state.cards[permId];
      if (!perm) continue;
      const compiled = compileCard(perm.card);

      // Equip unattached equipment to strongest creature (never re-equip if already attached!)
      const equipEff = compiled.effects.find(
        (e) => e.timing === 'activated' && e.actions.some((a) => a.type === 'equip')
      );
      if (equipEff && !perm.attachedTo) {
        const bestCreature = state.zones.battlefield
          .filter((id) => {
            const c = state.cards[id];
            return (
              c &&
              c.controllerId === botPlayerId &&
              isCreature(c.card) &&
              canTargetPermanent(state, id, botPlayerId)
            );
          })
          .sort((a, b) => scoreCreatureThreat(state, b) - scoreCreatureThreat(state, a))[0];
        if (bestCreature) {
          return {
            type: 'ACTIVATE_ABILITY',
            playerId: botPlayerId,
            instanceId: permId,
            effectId: equipEff.id,
            targets: [{ type: 'card', instanceId: bestCreature }],
          };
        }
      }

      // Activate ramp sacrifice abilities (Evolving Wilds, Terramorphic Expanse, Sakura-Tribe Elder)
      const rampEff = compiled.effects.find(
        (e) =>
          e.timing === 'activated' &&
          e.actions.some((a) => a.type === 'ramp_basic_land')
      );
      if (rampEff) {
        return {
          type: 'ACTIVATE_ABILITY',
          playerId: botPlayerId,
          instanceId: permId,
          effectId: rampEff.id,
        };
      }
    }
  }

  return { type: 'PASS_PRIORITY', playerId: botPlayerId };
}

/**
 * Advance the game through consecutive bot actions up to `maxSteps` without stalling or looping.
 */
export function runBotLoop(
  state: GameState,
  maxSteps = 50
): { state: GameState; actionsExecuted: number; events: string[] } {
  let current = state;
  let actionsExecuted = 0;
  const events: string[] = [];

  for (let step = 0; step < maxSteps; step++) {
    if (current.status === 'finished') break;

    let actingBotId: string | null = null;

    if (current.pendingChoice) {
      const targetPlayer = current.players.find((p) => p.id === current.pendingChoice!.playerId);
      if (targetPlayer && targetPlayer.isBot && !targetPlayer.eliminated) {
        actingBotId = targetPlayer.id;
      }
    } else if (current.status === 'mulligan') {
      const undecidedBot = current.players.find(
        (p) => p.isBot && !p.hasKeptHand && !p.eliminated
      );
      if (undecidedBot) actingBotId = undecidedBot.id;
    } else if (current.status === 'playing') {
      const prioPlayer = current.players[current.priorityPlayerIndex];
      if (prioPlayer && prioPlayer.isBot && !prioPlayer.eliminated) {
        actingBotId = prioPlayer.id;
      }
    }

    if (!actingBotId) break;

    const action = computeBotAction(current, actingBotId);
    if (!action) break;

    let result = applyAction(current, action);
    if (!result.ok && current.status === 'playing' && !current.pendingChoice) {
      // Safe fallback to prevent any stall if a heuristic action was unexpectedly rejected
      result = applyAction(current, { type: 'PASS_PRIORITY', playerId: actingBotId });
    }
    if (!result.ok) break;

    current = result.state;
    actionsExecuted += 1;
    events.push(...result.events);
  }

  return { state: current, actionsExecuted, events };
}
