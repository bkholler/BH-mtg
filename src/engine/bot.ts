import type { CardData, CardInstance, CompiledCardEffect, GameAction, GameState, PlayerState, TargetRef } from '@/types';
import {
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  isArtifact,
  isAura,
  isCreature,
  isEquipment,
  isInstant,
  isLand,
  isSorcery,
} from './cardUtils';
import {
  canCreatureBlockAttacker,
  createCombatBlockContext,
  getEligibleAttackers,
  getEligibleBlockers,
  hasDefenderDeclaredBlockers,
} from './combat';
import { compileCard, compileModalModeClauses } from './compiler';
import { getRequiredTargetKind, getRequiredTargetKindForCard } from './effects';
import { evaluateContinuousEffects, type ComputedCardCharacteristics } from './layers';
import {
  collectPlayerManaSources,
  computeAutoTapPlan,
  getActiveHighTideCount,
  getTotalMana,
  parseManaCost,
  type ManaSourceInfo,
} from './mana';
import { getGoadConstraints, getSelectedModeClauses, parseModalChoices } from './mechanics';
import {
  applyAction,
  computeEffectiveSpellCost,
  getLegalActions,
  getLegalModalModeIndices,
  getLegalTargetsForCardSpell,
  getLegalTargetsForKind,
} from './reducer';
import { applyLifeChangeReplacements } from './replacements';
import { canTargetPermanent } from './sba';

function scoreCreatureThreatFromStats(
  inst: CardInstance,
  pt: ReturnType<typeof getEffectivePowerToughness>,
  kws: readonly string[]
): number {
  let score = (pt?.power ?? 0) * 2 + (pt?.toughness ?? 0);
  if (inst.isCommander) score += 5;
  if (hasKeyword(kws, 'flying')) score += 2;
  if (hasKeyword(kws, 'trample')) score += 2;
  if (hasKeyword(kws, 'deathtouch')) score += 2;
  if (hasKeyword(kws, 'lifelink')) score += 1.5;
  if (hasKeyword(kws, 'double strike')) score += 3;
  return score;
}

function scoreCreatureThreat(
  state: GameState,
  instanceId: string,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): number {
  const inst = state.cards[instanceId];
  if (!inst) return 0;
  const pt = getEffectivePowerToughness(state, instanceId, boardLayerMap);
  const kws = getEffectiveKeywords(state, instanceId, boardLayerMap);
  return scoreCreatureThreatFromStats(inst, pt, kws);
}

function isHostileAuraCard(card: CardData): boolean {
  const nameLower = card.name.trim().toLowerCase();
  const oracle = (card.oracleText ?? '').toLowerCase();
  if (
    nameLower === 'control magic' ||
    nameLower === 'darksteel mutation' ||
    nameLower === 'unable to scream' ||
    nameLower === 'imprisoned in the moon' ||
    nameLower === 'song of the dryads' ||
    nameLower === "kenrith's transformation" ||
    nameLower === 'lignify' ||
    nameLower === 'pacifism' ||
    nameLower === 'witness protection' ||
    nameLower === 'frogify' ||
    nameLower === 'overwhelming splendor'
  ) {
    return true;
  }
  return (
    card.typeLine.toLowerCase().includes('curse') ||
    /you control enchanted|loses all abilities|can't attack|can't block|doesn't untap|gets -\d+\/-\d+/i.test(
      oracle
    )
  );
}

function isPositiveTargetSpell(card: CardData, compiledEffects: CompiledCardEffect[]): boolean {
  if (isAura(card)) {
    return !isHostileAuraCard(card);
  }
  const oracle = (card.oracleText ?? '').toLowerCase();
  if (/\b(?:destroy|exile|deals?\s+(?:\d+|x)\s+damage|-\d+\/-\d+|fight|bite|goad|tap target)\b/.test(oracle)) {
    return false;
  }
  return compiledEffects.some((e) =>
    e.actions.some(
      (a) =>
        a.type === 'pump_until_eot' ||
        (a.type === 'add_counters' && a.counterType === '+1/+1') ||
        (a.type === 'scripted_handler' &&
          (a.scriptId === 'snakeskin_veil' ||
            a.scriptId === 'mother_of_runes' ||
            a.scriptId === 'cant_be_blocked_eot' ||
            a.scriptId.startsWith('pump_eot:') ||
            a.scriptId.startsWith('grant_keywords_eot:') ||
            a.scriptId.startsWith('v4:grant_eot:')))
    )
  );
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
  const reqKind = getRequiredTargetKindForCard(card.card, compiled.effects);
  return (
    reqKind === 'spell' ||
    reqKind === 'noncreature_spell' ||
    reqKind === 'instant_spell' ||
    reqKind === 'sorcery_spell' ||
    compiled.effects.some((e) => e.actions.some((a) => a.type === 'counter_spell'))
  );
}

function chooseTargetForBotSpell(
  state: GameState,
  botId: string,
  card: CardInstance,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): TargetRef[] | null {
  // Cast-time modal spells (Abrade, Warping Wail, Over the Edge, Collective Resistance) defer mode & target
  // selection to `RESOLVE_CHOICE` (`modal` -> `targeting`); verify at least one sensible legal mode exists!
  const modalSpec = parseModalChoices(card.card.oracleText ?? '', card.card.typeLine);
  if (modalSpec) {
    const legalModeIndices = getLegalModalModeIndices(state, botId, card.card, modalSpec, boardLayerMap);
    const minUnique = modalSpec.allowDuplicates
      ? modalSpec.minSelections > 0
        ? 1
        : 0
      : modalSpec.minSelections;
    if (legalModeIndices.length < minUnique) return null;
    // Avoid casting a pure removal modal spell (like Abrade) when ONLY the bot's own permanents are legal targets
    const hasSensibleMode = legalModeIndices.some((idx) => {
      const mode = modalSpec.modes[idx];
      if (!mode) return false;
      const modeEffects = compileModalModeClauses(card.card, [mode.text]);
      const req = getRequiredTargetKind(modeEffects);
      if (!req) return true;
      if (req === 'own_creature' || req === 'own_permanent' || req === 'own_land') return true;
      const tlist = getLegalTargetsForKind(state, botId, req, boardLayerMap);
      return tlist.some((ref) =>
        ref.type === 'card'
          ? state.cards[ref.instanceId]?.controllerId !== botId
          : ref.type === 'player'
            ? ref.playerId !== botId
            : state.stack.find((s) => s.id === ref.stackItemId)?.controllerId !== botId
      );
    });
    return hasSensibleMode ? [] : null;
  }

  const compiled = compileCard(card.card);
  const reqKind = getRequiredTargetKindForCard(card.card, compiled.effects);
  if (!reqKind) return [];

  // Single source of truth: draw STRICTLY from `getLegalTargetsForCardSpell` (includes exact Aura host checks)
  const legalTargets = getLegalTargetsForCardSpell(state, botId, card, reqKind, boardLayerMap);
  if (legalTargets.length === 0) return null;

  if (
    reqKind === 'spell' ||
    reqKind === 'noncreature_spell' ||
    reqKind === 'instant_spell' ||
    reqKind === 'sorcery_spell'
  ) {
    for (const ref of legalTargets) {
      if (ref.type !== 'stack') continue;
      const item = state.stack.find((s) => s.id === ref.stackItemId);
      if (!item || item.controllerId === botId) continue;
      if ((item.card?.cmc ?? 0) >= 3 || (item.card && (isSorcery(item.card) || isInstant(item.card)))) {
        return [ref];
      }
    }
    return null;
  }

  if (reqKind === 'player') {
    const oppRefs = legalTargets
      .filter((r): r is { type: 'player'; playerId: string } => r.type === 'player' && r.playerId !== botId)
      .sort((a, b) => {
        const pa = state.players.find((p) => p.id === a.playerId);
        const pb = state.players.find((p) => p.id === b.playerId);
        return (pb?.life ?? 0) - (pa?.life ?? 0);
      });
    return oppRefs.length > 0 ? [oppRefs[0]] : null;
  }

  if (
    reqKind === 'own_graveyard_creature' ||
    reqKind === 'any_graveyard_creature' ||
    reqKind === 'graveyard_card'
  ) {
    const isGyHate = /\bexile\b/i.test(card.card.oracleText ?? '');
    const cardRefs = legalTargets.filter((r): r is { type: 'card'; instanceId: string } => r.type === 'card');
    const pool = isGyHate
      ? cardRefs.filter((r) => state.cards[r.instanceId]?.ownerId !== botId)
      : cardRefs;
    const sorted = [...pool].sort((a, b) => {
      const ca = state.cards[a.instanceId];
      const cb = state.cards[b.instanceId];
      return (cb?.card.cmc ?? 0) - (ca?.card.cmc ?? 0);
    });
    return sorted.length > 0 ? [sorted[0]] : null;
  }

  const cardRefs = legalTargets.filter((r): r is { type: 'card'; instanceId: string } => r.type === 'card');
  const permScoreCache = new Map<string, number>();
  const scorePerm = (id: string) => {
    let s = permScoreCache.get(id);
    if (s !== undefined) return s;
    const c = state.cards[id];
    if (!c) {
      s = 0;
    } else if (isCreature(c.card)) {
      s = scoreCreatureThreat(state, id, boardLayerMap) + 10;
    } else {
      s = (c.card.cmc ?? 0) * 2 + (isLand(c.card) ? 1 : 5);
    }
    permScoreCache.set(id, s);
    return s;
  };

  // Positive buffs / own-target spells / beneficial Auras (e.g. Rancor, Combat Research, Utopia Sprawl, Snakeskin Veil, Tyvar's Stand)
  if (
    reqKind === 'own_creature' ||
    reqKind === 'own_land' ||
    reqKind === 'own_permanent' ||
    reqKind === 'forest' ||
    isPositiveTargetSpell(card.card, compiled.effects)
  ) {
    const ownRefs = cardRefs
      .filter((r) => state.cards[r.instanceId]?.controllerId === botId)
      .sort((a, b) => scorePerm(b.instanceId) - scorePerm(a.instanceId));
    return ownRefs.length > 0 ? [ownRefs[0]] : null;
  }

  // Hostile removal / debuff Auras / Control Magic: target highest-threat OPPONENT permanent
  const oppRefs = cardRefs
    .filter((r) => state.cards[r.instanceId]?.controllerId !== botId)
    .sort((a, b) => scorePerm(b.instanceId) - scorePerm(a.instanceId));
  if (oppRefs.length > 0) {
    return [oppRefs[0]];
  }

  // Fallback for `any` damage spell: target opponent with lowest life
  if (reqKind === 'any') {
    const oppPlayerRefs = legalTargets
      .filter((r): r is { type: 'player'; playerId: string } => r.type === 'player' && r.playerId !== botId)
      .sort((a, b) => {
        const pa = state.players.find((p) => p.id === a.playerId);
        const pb = state.players.find((p) => p.id === b.playerId);
        return (pa?.life ?? 999) - (pb?.life ?? 999);
      });
    if (oppPlayerRefs.length > 0) return [oppPlayerRefs[0]];
  }

  return null;
}

function canBotPayActivatedEffect(
  state: GameState,
  bot: PlayerState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null,
  highTideCount?: number,
  sortedManaSources?: readonly ManaSourceInfo[]
): boolean {
  if (eff.timing !== 'activated') return false;
  if (eff.id.startsWith('ext_act:')) {
    const parts = eff.id.split(':');
    if (parts.length >= 3 && parts[1].length > 0) return false;
  }
  if (eff.activationCost?.tap) {
    if (perm.tapped) return false;
    if (
      isCreature(perm.card) &&
      perm.summoningSick &&
      !hasKeyword(getEffectiveKeywords(state, perm.instanceId, boardLayerMap), 'haste')
    ) {
      return false;
    }
  }
  if (eff.activationCost?.mana) {
    const actCost = parseManaCost(eff.activationCost.mana);
    if (
      computeAutoTapPlan(
        state,
        bot.id,
        actCost,
        0,
        0,
        boardLayerMap,
        highTideCount,
        sortedManaSources
      ) === null
    ) {
      return false;
    }
  }
  if (eff.activationCost?.life && eff.activationCost.life > 0) {
    if (bot.life < eff.activationCost.life) return false;
    if (applyLifeChangeReplacements(state, bot.id, -eff.activationCost.life).blocked) return false;
  }
  if (
    eff.activationCost?.discard &&
    (state.zones.hands[bot.id]?.length ?? 0) < eff.activationCost.discard
  ) {
    return false;
  }
  return true;
}

function computeMaxAffordableX(
  state: GameState,
  bot: PlayerState,
  inst: CardInstance,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null,
  highTideCount: number,
  sortedManaSources: readonly ManaSourceInfo[]
): number {
  const { cost, additionalGeneric } = computeEffectiveSpellCost(state, bot, inst, boardLayerMap);
  if (cost.xCount <= 0) return 0;

  let upperMana = getTotalMana(bot.manaPool);
  for (let i = 0; i < sortedManaSources.length; i++) {
    const info = sortedManaSources[i];
    upperMana +=
      Math.max(0, info.amount - info.requiresGenericInput) +
      (info.highTideBonusBlue ?? 0) +
      (info.bonusMana?.length ?? 0);
  }

  let lo = 1;
  let hi = Math.min(20, Math.floor(upperMana / cost.xCount));
  let best = 0;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (
      computeAutoTapPlan(
        state,
        bot.id,
        cost,
        additionalGeneric,
        mid,
        boardLayerMap,
        highTideCount,
        sortedManaSources
      ) !== null
    ) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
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

      case 'modal': {
        // Pick ONLY valid modes that currently have legal targets (defensively filters even if choice wasn't pre-filtered)
        const stackItem = state.stack.find((s) => s.id === choice.stackItemId);
        let candidateOpts = choice.options;
        if (stackItem?.card) {
          const legalOpts = choice.options.filter((opt) => {
            const m = opt.id.match(/^mode_(\d+)/) ?? opt.id.match(/(\d+)$/);
            if (!m) return true;
            const idx = parseInt(m[1], 10);
            const clauses = getSelectedModeClauses(stackItem.card!.oracleText ?? '', [idx]);
            if (clauses.length === 0) return true;
            const effs = compileModalModeClauses(stackItem.card!, clauses);
            const req = getRequiredTargetKind(effs);
            return !req || getLegalTargetsForKind(state, botPlayerId, req, undefined, stackItem.id).length > 0;
          });
          if (legalOpts.length >= choice.minSelections) {
            candidateOpts = legalOpts;
          }
        }
        const picked = candidateOpts.slice(0, choice.minSelections).map((o) => o.id);
        // Defensive fallback: if a manually-constructed allowDuplicates choice had fewer options than minSelections
        while (picked.length < choice.minSelections && candidateOpts.length > 0) {
          picked.push(candidateOpts[picked.length % candidateOpts.length].id);
        }
        return {
          type: 'RESOLVE_CHOICE',
          playerId: botPlayerId,
          choiceId: choice.id,
          selectedIds: picked,
        };
      }

      case 'targeting': {
        const stackItem = state.stack.find((s) => s.id === choice.stackItemId);
        const wantOwn = Boolean(
          stackItem?.card &&
            isPositiveTargetSpell(
              stackItem.card,
              stackItem.compiledEffects ?? compileCard(stackItem.card).effects
            )
        );
        const tgtLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const optScores = new Map<string, number>();
        for (const o of choice.options) {
          let sc = 50;
          if (o.target?.type === 'card') {
            const c = state.cards[o.target.instanceId];
            if (!c) {
              sc = 0;
            } else {
              const isOwn = c.controllerId === botPlayerId;
              const sideBonus = wantOwn ? (isOwn ? 100 : 0) : isOwn ? 0 : 100;
              sc =
                sideBonus +
                (isCreature(c.card) ? scoreCreatureThreat(state, c.instanceId, tgtLayerMap) : c.card.cmc);
            }
          } else if (o.target?.type === 'player') {
            sc = o.target.playerId !== botPlayerId ? 80 : 0;
          }
          optScores.set(o.id, sc);
        }
        const scoredOpts = [...choice.options].sort(
          (a, b) => (optScores.get(b.id) ?? 0) - (optScores.get(a.id) ?? 0)
        );
        const picked = scoredOpts.slice(0, choice.minSelections).map((o) => o.id);
        return {
          type: 'RESOLVE_CHOICE',
          playerId: botPlayerId,
          choiceId: choice.id,
          selectedIds: picked,
        };
      }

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

  const activePlayer = state.players[state.activePlayerIndex];
  const isActive = activePlayer?.id === botPlayerId;

  // 3a. Declare Blockers (when bot is defending incoming attackers and hasn't declared blockers yet)
  if (state.step === 'declare_blockers') {
    const incoming = state.combat.attackers.filter((a) => a.defendingPlayerId === botPlayerId);
    const alreadyDeclared = hasDefenderDeclaredBlockers(state, botPlayerId);
    if (incoming.length > 0 && !alreadyDeclared) {
      // Hoist ONE boardLayerMap + CombatBlockContext for the entire blocker-assignment step!
      const boardLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const blockCtx = createCombatBlockContext(state, boardLayerMap);
      const availableBlockers = getEligibleBlockers(state, botPlayerId, boardLayerMap, blockCtx);
      if (availableBlockers.length > 0) {
        const blocks: Array<{ blockerId: string; blockingAttackerId: string }> = [];
        const usedBlockers = new Set<string>();

        // Precompute threat, P/T, and keywords ONCE per attacker and blocker (eliminates O(A × B × BF)!)
        const threatById = new Map<string, number>();
        const getThreat = (id: string): number => {
          let t = threatById.get(id);
          if (t === undefined) {
            const inst = state.cards[id];
            t = inst
              ? scoreCreatureThreatFromStats(inst, blockCtx.getPT(id), blockCtx.getKeywords(id))
              : 0;
            threatById.set(id, t);
          }
          return t;
        };

        let totalIncomingPower = 0;
        for (const a of incoming) {
          const pt = blockCtx.getPT(a.attackerId);
          totalIncomingPower += Math.max(0, pt?.power ?? 0);
        }
        const isLethalIncoming = totalIncomingPower >= bot.life;

        // Sort attackers by highest threat first
        const sortedIncoming = [...incoming].sort(
          (a, b) => getThreat(b.attackerId) - getThreat(a.attackerId)
        );

        for (const atk of sortedIncoming) {
          const atkPt = blockCtx.getPT(atk.attackerId);
          const atkKws = blockCtx.getKeywords(atk.attackerId);
          const atkHasDeathtouch = hasKeyword(atkKws, 'deathtouch');
          const atkThreat = getThreat(atk.attackerId);
          const needsTwo = hasKeyword(atkKws, 'menace');
          const candidates = availableBlockers.filter(
            (bid) =>
              !usedBlockers.has(bid) &&
              canCreatureBlockAttacker(state, bid, atk.attackerId, boardLayerMap, blockCtx)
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
            const bPt = blockCtx.getPT(bid);
            if (!bPt || !atkPt) return false;
            const survives = bPt.toughness > atkPt.power && !atkHasDeathtouch;
            const killsAttacker =
              bPt.power >= atkPt.toughness || hasKeyword(blockCtx.getKeywords(bid), 'deathtouch');
            return survives || (killsAttacker && atkThreat >= getThreat(bid));
          });

          const chosenBlocker =
            favorable ??
            (isLethalIncoming || (state.cards[atk.attackerId]?.isCommander && (atkPt?.power ?? 0) >= 5)
              ? [...candidates].sort((a, b) => getThreat(a) - getThreat(b))[0]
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
    const boardLayerMap = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    const eligible = getEligibleAttackers(state, botPlayerId, boardLayerMap);
    const opponents = state.players.filter((p) => p.id !== botPlayerId && !p.eliminated);
    if (eligible.length > 0 && opponents.length > 0) {
      // Precompute untapped blocker counts per opponent in a single battlefield pass!
      const oppBlockerCounts = new Map<string, number>();
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !c.tapped && isCreature(c.card)) {
          oppBlockerCounts.set(c.controllerId, (oppBlockerCounts.get(c.controllerId) ?? 0) + 1);
        }
      }
      // Pick opponent with fewest untapped blockers, breaking ties by lowest life
      const rankedOpponents = [...opponents].sort(
        (a, b) =>
          (oppBlockerCounts.get(a.id) ?? 0) - (oppBlockerCounts.get(b.id) ?? 0) || a.life - b.life
      );

      const targetOpp = rankedOpponents[0];
      let oppMaxBlockerPower = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || c.controllerId !== targetOpp.id || !isCreature(c.card) || c.tapped) continue;
        const pt = getEffectivePowerToughness(state, id, boardLayerMap);
        if (pt && pt.power > oppMaxBlockerPower) oppMaxBlockerPower = pt.power;
      }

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
        const pt = getEffectivePowerToughness(state, atkId, boardLayerMap);
        if (!pt || pt.power <= 0) continue;
        const kws = getEffectiveKeywords(state, atkId, boardLayerMap);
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
    // Fast-path: if bot has NO counterspell in any castable zone (hand, command, exile, top of library), pass in O(H)!
    let mayHaveCounterspell = false;
    const handIds = state.zones.hands[botPlayerId] ?? [];
    for (let i = 0; i < handIds.length; i++) {
      const c = state.cards[handIds[i]];
      if (c && !isLand(c.card) && isCounterspell(c)) {
        mayHaveCounterspell = true;
        break;
      }
    }
    if (!mayHaveCounterspell) {
      const cmdIds = state.zones.command[botPlayerId] ?? [];
      for (let i = 0; i < cmdIds.length; i++) {
        const c = state.cards[cmdIds[i]];
        if (c && !isLand(c.card) && isCounterspell(c)) {
          mayHaveCounterspell = true;
          break;
        }
      }
    }
    if (!mayHaveCounterspell) {
      const topLibId = state.zones.libraries[botPlayerId]?.[0];
      if (topLibId) {
        const topCard = state.cards[topLibId];
        if (topCard && !isLand(topCard.card) && isCounterspell(topCard)) {
          mayHaveCounterspell = true;
        }
      }
    }
    if (!mayHaveCounterspell) {
      for (let i = 0; i < state.zones.exile.length; i++) {
        const c = state.cards[state.zones.exile[i]];
        if (c && !isLand(c.card) && isCounterspell(c)) {
          mayHaveCounterspell = true;
          break;
        }
      }
    }
    if (!mayHaveCounterspell) {
      return { type: 'PASS_PRIORITY', playerId: botPlayerId };
    }

    const boardLayerMap = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    const legal = getLegalActions(state, botPlayerId, boardLayerMap);
    for (const spellId of legal.castableSpellIds) {
      const card = state.cards[spellId];
      if (!card || !isCounterspell(card)) continue;
      const targets = chooseTargetForBotSpell(state, botPlayerId, card, boardLayerMap);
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
    const boardLayerMap = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    const legal = getLegalActions(state, botPlayerId, boardLayerMap);

    // Priority 1: Play a land (prefer rainbow lands and colors missing from battlefield)
    if (legal.canPlayLand && legal.playableLandIds.length > 0) {
      const existingColors = new Set<string>();
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && c.controllerId === botPlayerId && isLand(c.card)) {
          for (const m of c.card.producedMana ?? []) existingColors.add(m);
        }
      }
      const landScores = new Map<string, number>();
      for (const id of legal.playableLandIds) {
        const c = state.cards[id];
        let score = 0;
        if (c) {
          const nameLower = c.card.name.toLowerCase();
          if (nameLower === 'command tower') score += 20;
          const entersTapped = /enters(?: the battlefield)? tapped/i.test(c.card.oracleText ?? '');
          if (!entersTapped) score += 5;
          const produced = c.card.producedMana ?? [];
          if (produced.some((m) => !existingColors.has(m))) score += 12;
          score += produced.length;
        }
        landScores.set(id, score);
      }
      const bestLand = [...legal.playableLandIds].sort(
        (a, b) => (landScores.get(b) ?? 0) - (landScores.get(a) ?? 0)
      )[0];
      return { type: 'PLAY_LAND', playerId: botPlayerId, instanceId: bestLand };
    }

    // Lazily collect sorted mana sources once if needed for X-spells or activated abilities
    let manaInfoCache: { highTideCount: number; sortedSources: ManaSourceInfo[] } | null = null;
    const getManaCache = () => {
      if (!manaInfoCache) {
        const highTideCount = getActiveHighTideCount(state);
        const { sortedSources } = collectPlayerManaSources(state, botPlayerId, boardLayerMap, highTideCount);
        manaInfoCache = { highTideCount, sortedSources };
      }
      return manaInfoCache;
    };

    // Priority 2: Cast spells in strategic order:
    // Ramp -> Commander -> Creatures / Auras / Enchantments / Artifacts -> Draw -> Removal (if opponent has threats)
    if (legal.castableSpellIds.length > 0) {
      let creatureCounts: { ownCount: number; oppCount: number } | null = null;
      const getCreatureCounts = () => {
        if (!creatureCounts) {
          let ownCount = 0;
          let oppCount = 0;
          for (const bid of state.zones.battlefield) {
            const c = state.cards[bid];
            if (!c || !isCreature(c.card)) continue;
            if (c.controllerId === botPlayerId) ownCount += 1;
            else oppCount += 1;
          }
          creatureCounts = { ownCount, oppCount };
        }
        return creatureCounts;
      };

      const scored = legal.castableSpellIds
        .map((id) => {
          const inst = state.cards[id];
          if (!inst) return { id, priority: -1, targets: null as TargetRef[] | null, xValue: undefined as number | undefined };
          if (isCounterspell(inst)) return { id, priority: -1, targets: null, xValue: undefined };

          // Compute excess available mana for {X} spells; skip casting {X} spells when max affordable X === 0!
          const { cost } = computeEffectiveSpellCost(state, bot, inst, boardLayerMap);
          let xValue: number | undefined;
          if (cost.xCount > 0) {
            const { highTideCount, sortedSources } = getManaCache();
            const bestX = computeMaxAffordableX(state, bot, inst, boardLayerMap, highTideCount, sortedSources);
            if (bestX < 1) {
              return { id, priority: -1, targets: null, xValue: undefined };
            }
            xValue = bestX;
          }

          const targets = chooseTargetForBotSpell(state, botPlayerId, inst, boardLayerMap);
          if (targets === null) return { id, priority: -1, targets: null, xValue: undefined };

          let priority = 30;
          if (isRampCard(inst)) priority = 90;
          else if (inst.isCommander && inst.zone === 'command') priority = 80;
          else if (isCreature(inst.card)) priority = 65 + Math.min(10, inst.card.cmc);
          else if (isAura(inst.card)) priority = 58;
          else if (isEquipment(inst.card) || isArtifact(inst.card)) priority = 55;
          else if (isRemovalSpell(inst)) {
            // Avoid casting board wipe when bot is ahead on creatures
            const isWipe = /all creatures/i.test(inst.card.oracleText ?? '');
            const { ownCount, oppCount } = getCreatureCounts();
            if (isWipe && oppCount <= ownCount) {
              return { id, priority: -1, targets: null, xValue: undefined };
            }
            priority = targets.length > 0 || oppCount > 0 ? 50 : -1;
          }

          return { id, priority, targets, xValue };
        })
        .filter((s) => s.priority >= 0)
        .sort((a, b) => b.priority - a.priority);

      if (scored.length > 0) {
        return {
          type: 'CAST_SPELL',
          playerId: botPlayerId,
          instanceId: scored[0].id,
          targets: scored[0].targets ?? undefined,
          xValue: scored[0].xValue,
        };
      }
    }

    // Priority 3: Activate unattached Equipment or ramp-sacrifice creatures (verifying EACH specific ability's cost!)
    if (legal.activatablePermanentIds.length > 0) {
      const { highTideCount, sortedSources } = getManaCache();
      for (const permId of legal.activatablePermanentIds) {
        const perm = state.cards[permId];
        if (!perm) continue;
        const compiled = compileCard(perm.card);

        // Equip unattached equipment to strongest creature (check THAT specific equip/reconfigure ability is payable!)
        if (!perm.attachedTo) {
          const affordableEquipEff = compiled.effects.find(
            (e) =>
              e.timing === 'activated' &&
              e.actions.some((a) => a.type === 'equip') &&
              canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources)
          );
          if (affordableEquipEff) {
            const equipCandidates = state.zones.battlefield.filter((id) => {
              const c = state.cards[id];
              return (
                c &&
                c.controllerId === botPlayerId &&
                isCreature(c.card) &&
                id !== permId &&
                canTargetPermanent(state, id, botPlayerId, boardLayerMap)
              );
            });
            const eqThreatCache = new Map<string, number>();
            for (const cid of equipCandidates) {
              eqThreatCache.set(cid, scoreCreatureThreat(state, cid, boardLayerMap));
            }
            const bestCreature = equipCandidates.sort(
              (a, b) => (eqThreatCache.get(b) ?? 0) - (eqThreatCache.get(a) ?? 0)
            )[0];
            if (bestCreature) {
              return {
                type: 'ACTIVATE_ABILITY',
                playerId: botPlayerId,
                instanceId: permId,
                effectId: affordableEquipEff.id,
                targets: [{ type: 'card', instanceId: bestCreature }],
              };
            }
          }
        }

        // Activate ramp sacrifice abilities (Evolving Wilds, Terramorphic Expanse, Sakura-Tribe Elder)
        const rampEff = compiled.effects.find(
          (e) =>
            e.timing === 'activated' &&
            e.actions.some((a) => a.type === 'ramp_basic_land') &&
            canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources)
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
