import type {
  BotDifficulty,
  CardData,
  CardInstance,
  CombatDamageAssignment,
  CompiledCardEffect,
  Deck,
  EngineStepResult,
  GameAction,
  GameSettings,
  GameState,
  GameStateSnapshot,
  ManaColor,
  ManaPool,
  MatchPlayerResult,
  MatchRecord,
  Phase,
  PlayerState,
  StackItem,
  Step,
  TargetRef,
  ZoneType,
} from '@/types';
import {
  createFallbackCardData,
  createTokenCardInstance,
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasFlash,
  hasKeyword,
  hasLandBackFace,
  isActiveCreature,
  isArtifact,
  isAura,
  isCreature,
  isEnchantment,
  isInstant,
  isLand,
  isLegendary,
  isPlaneswalker,
  isSorcery,
  registerDynamicStaticResolvers,
  registerLayerBatchResolver,
  registerLayerCharacteristicsResolver,
} from './cardUtils';
import {
  buildPendingDamageAssignment,
  executeDeclareAttackers,
  executeDeclareBlockers,
  getEligibleAttackers,
  getEligibleBlockers,
  hasDefenderDeclaredBlockers,
  hasFirstStrikeDamageStep,
  resolveCombatDamage,
  validateCombatDamageAssignment,
} from './combat';
import { compileCard, compileModalModeClauses } from './compiler';
import {
  evaluateDynamicCostReduction,
  evaluateDynamicStaticKeywords,
  evaluateDynamicStaticPTBonus,
} from './dynamicRuntime';
import {
  drawCardsForPlayer,
  fireTriggers,
  getRequiredTargetKind,
  getRequiredTargetKindForCard,
  registerMechanicsEffectHooks,
  resolveTopOfStack,
  type RequiredTargetKind,
} from './effects';
import { evaluateCardCharacteristics, evaluateContinuousEffects } from './layers';
import {
  executeManualTabletopAction,
  getFullManualLegalActions,
  handleFullManualActivateAbility,
  handleFullManualCastSpell,
  handleFullManualDeclareAttackers,
  handleFullManualDeclareBlockers,
  handleFullManualPlayLand,
  handleFullManualTapForMana,
  isCardPermanentFace,
  isFullManualMode,
  resolveFullManualStackItem,
} from './manualActions';
import {
  activateCycling,
  buildModalPendingChoice,
  canActivateCycling,
  clearExpiredGoadsForPlayer,
  createStormCopies,
  exileIfFlashback,
  getMonarch,
  getSelectedModeClauses,
  handleMonarchEndStepDraw,
  handleMonarchPlayerLeftGame,
  hasCascade,
  hasStorm,
  parseModalChoices,
  phaseInPlayerBoard,
  resolveCascade,
  resolveEvokeSacrifice,
  validateGoadAttackDeclarations,
} from './mechanics';
import {
  activateLoyaltyAbility,
  canActivateLoyaltyAbility,
  getStartingLoyalty,
  isActiveFacePlaneswalker,
  parseLoyaltyAbilities,
} from './planeswalkers';
import { syncStaticRevealState } from './privacy';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  evaluateEnteredTapped,
  isPhasedOut,
} from './replacements';
import {
  collectPlayerManaSources,
  computeAutoTapPlan,
  createEmptyManaPool,
  getActiveHighTideCount,
  getManaSourceInfo,
  parseManaCost,
  payManaCost,
} from './mana';
import { hashStringToSeed, shuffleArray } from './rng';
import {
  getExtendedSpellCostReduction,
  isFreeWithCommander,
} from './runtimeHandlers';
import {
  appendLog,
  canTargetPermanent,
  checkWinCondition,
  createEmptyTurnStats,
  eliminatePlayer,
  flushTriggerQueueAPNAP,
  getInternalTagValue,
  hasInternalTag,
  isLegalAuraHost,
  moveCardToZone,
  recordTurnLandPlayed,
  recordTurnLifeChange,
  recordTurnSpellCast,
  removeInternalTag,
  removePermanentFromCombat,
  resetTurnStats,
  runStateBasedActions,
  setInternalTag,
  shufflePlayerLibrary,
} from './sba';

// Wire CR 613 Layer pipeline & dynamic static evaluators into `cardUtils`, and mechanics hooks into `effects` at module load
registerLayerCharacteristicsResolver(evaluateCardCharacteristics);
registerLayerBatchResolver((state) => evaluateContinuousEffects(state, { battlefieldOnly: true }));
registerDynamicStaticResolvers({
  evaluatePTBonus: evaluateDynamicStaticPTBonus,
  evaluateKeywords: evaluateDynamicStaticKeywords,
});
registerMechanicsEffectHooks({ resolveEvokeSacrifice, exileIfFlashback });

type ParsedExtActCost =
  | { kind: 'rem_counter_self'; counterType: string; count: number }
  | { kind: 'sac_other_creature'; count: number }
  | { kind: 'sac_land'; count: number }
  | { kind: 'sac_food'; count: number }
  | { kind: 'sac_treasure'; count: number; isX?: boolean }
  | { kind: 'sac_artifact'; count: number; other?: boolean }
  | { kind: 'exile_gy'; filter: 'creature' | 'card'; count: number }
  | { kind: 'tap_creatures'; tribe: string | null; count: number; other?: boolean }
  | { kind: 'mill'; count: number }
  | { kind: 'untap_self' };

const EXT_WORD_TO_NUM: Record<string, number> = {
  a: 1,
  an: 1,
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

function parseExtCountToken(tok: string): number | null {
  const low = tok.toLowerCase();
  if (/^\d+$/.test(low)) return parseInt(low, 10);
  return EXT_WORD_TO_NUM[low] ?? null;
}

/** Parse supported extended activation cost tags encoded in `ext_act:<tag>:<n>`. Returns `null` if unsupported. */
function parseSupportedExtendedActCost(effectId: string): ParsedExtActCost[] | null {
  if (!effectId.startsWith('ext_act:')) return [];
  const parts = effectId.split(':');
  // Format without extended cost tag is `ext_act:<n>` (2 parts)
  if (parts.length < 3 || !parts[1]) return [];
  // Middle parts between `ext_act` and trailing numeric index are cost tags
  const rawTags = parts.slice(1, -1);
  if (rawTags.length === 0) return [];
  const out: ParsedExtActCost[] = [];
  for (const raw of rawTags) {
    const tag = raw.toLowerCase();
    // 1. Remove N <counter> counters from self: `rem_1_supply_self`, `rem_1_page_self`, `rem_1_+1/+1_self`
    const remM = tag.match(/^rem_(\d+)_(.+)_self$/);
    if (remM) {
      out.push({ kind: 'rem_counter_self', count: parseInt(remM[1], 10), counterType: remM[2] });
      continue;
    }
    // 2. Sacrifice another creature: `sac_other_creature_1`, `sac_another_creature`
    const sacOtherCreatM = tag.match(/^sac_other_creatures?_(\d+)$/);
    if (sacOtherCreatM) {
      out.push({ kind: 'sac_other_creature', count: parseInt(sacOtherCreatM[1], 10) });
      continue;
    }
    if (tag === 'sac_another_creature') {
      out.push({ kind: 'sac_other_creature', count: 1 });
      continue;
    }
    // 3. Sacrifice land(s): `sac_land_1`, `sac_a_land`
    const sacLandM = tag.match(/^sac_lands?_(\d+)$/);
    if (sacLandM) {
      out.push({ kind: 'sac_land', count: parseInt(sacLandM[1], 10) });
      continue;
    }
    if (tag === 'sac_a_land') {
      out.push({ kind: 'sac_land', count: 1 });
      continue;
    }
    // 4. Sacrifice Food(s): `sac_food_1`, `sac_foods_3`, `sac_a_food`, `sac_three_foods`
    const sacFoodM = tag.match(/^sac_foods?_(\d+)$/);
    if (sacFoodM) {
      out.push({ kind: 'sac_food', count: parseInt(sacFoodM[1], 10) });
      continue;
    }
    const sacFoodWordM = tag.match(/^sac_(a|an|one|two|three|four|five|\d+)_foods?$/);
    if (sacFoodWordM) {
      const n = parseExtCountToken(sacFoodWordM[1]);
      if (n !== null) {
        out.push({ kind: 'sac_food', count: n });
        continue;
      }
    }
    // 5. Sacrifice Treasure(s): `sac_treasure_1`, `sac_treasures_x`, `sac_a_treasure`
    const sacTreasM = tag.match(/^sac_treasures?_(\d+|x)$/);
    if (sacTreasM) {
      out.push({
        kind: 'sac_treasure',
        count: sacTreasM[1] === 'x' ? 1 : parseInt(sacTreasM[1], 10),
        isX: sacTreasM[1] === 'x',
      });
      continue;
    }
    if (tag === 'sac_a_treasure') {
      out.push({ kind: 'sac_treasure', count: 1 });
      continue;
    }
    // 6. Sacrifice artifact(s): `sac_artifacts_3`, `sac_artifact_1`, `sac_other_artifact_1`
    const sacArtM = tag.match(/^sac_(other_)?artifacts?_(\d+)$/);
    if (sacArtM) {
      out.push({ kind: 'sac_artifact', count: parseInt(sacArtM[2], 10), other: Boolean(sacArtM[1]) });
      continue;
    }
    // 7. Exile cards/creatures from your graveyard: `exile_gy_creature_2`, `exile_gy_card_1`
    const exGyM = tag.match(/^exile_gy_(creature|card)s?_(\d+)$/);
    if (exGyM) {
      out.push({ kind: 'exile_gy', filter: exGyM[1] as 'creature' | 'card', count: parseInt(exGyM[2], 10) });
      continue;
    }
    // 8. Tap untapped creatures/tribe: `tap_10_elf`, `tap_1_creature`, `tap_ten_untapped_elves_you_control`
    const tapNumM = tag.match(/^tap_(\d+)_(?:untapped_)?([a-z]+)$/);
    if (tapNumM) {
      const filter = tapNumM[2].replace(/s$/, '');
      out.push({
        kind: 'tap_creatures',
        count: parseInt(tapNumM[1], 10),
        tribe: filter === 'creature' ? null : filter === 'elve' ? 'elf' : filter,
      });
      continue;
    }
    const tapWordM = tag.match(/^tap_(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)_(other_)?untapped_([a-z]+?)(?:_you_control)?$/);
    if (tapWordM) {
      const n = parseExtCountToken(tapWordM[1]);
      if (n !== null) {
        const rawT = tapWordM[3];
        const normT = rawT === 'elves' ? 'elf' : rawT === 'allies' ? 'ally' : rawT.replace(/s$/, '');
        out.push({
          kind: 'tap_creatures',
          count: n,
          tribe: normT === 'creature' ? null : normT,
          other: Boolean(tapWordM[2]),
        });
        continue;
      }
    }
    // 9. Mill N cards: `mill_a_card`, `mill_2_cards`
    const millM = tag.match(/^mill_(a|an|one|two|three|four|five|\d+)_cards?$/);
    if (millM) {
      const n = parseExtCountToken(millM[1]);
      if (n !== null) {
        out.push({ kind: 'mill', count: n });
        continue;
      }
    }
    // 10. Untap symbol {Q}
    if (tag === 'untap') {
      out.push({ kind: 'untap_self' });
      continue;
    }
    // Unrecognized or intentionally guarded tag (e.g. generic `sac_creature_1` per #63 guardrail!)
    return null;
  }
  return out;
}

/** Check if an `ext_act:` effect ID carries an unsupported extended cost tag (cannot be activated for free!). */
function hasUnsupportedExtendedActCost(effectId: string): boolean {
  return parseSupportedExtendedActCost(effectId) === null;
}

function isFoodPermanentOnBoard(state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== 'battlefield' || isPhasedOut(inst) || inst.faceDown) return false;
  if (inst.card.typeLine.toLowerCase().includes('food')) return true;
  if (isArtifact(inst.card)) {
    const hasRagost = state.zones.battlefield.some((id) => {
      const p = state.cards[id];
      return Boolean(
        p &&
          !isPhasedOut(p) &&
          !p.faceDown &&
          p.controllerId === inst.controllerId &&
          p.card.name.trim().toLowerCase() === 'ragost, deft gastronaut'
      );
    });
    if (hasRagost) return true;
  }
  return false;
}

function canPayExtendedActCosts(
  state: GameState,
  playerId: string,
  perm: CardInstance,
  costs: ParsedExtActCost[],
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  for (const c of costs) {
    switch (c.kind) {
      case 'rem_counter_self': {
        if ((perm.counters[c.counterType] ?? 0) < c.count) return false;
        break;
      }
      case 'sac_other_creature': {
        const count = state.zones.battlefield.filter((id) => {
          if (id === perm.instanceId) return false;
          const p = state.cards[id];
          return Boolean(
            p &&
              !isPhasedOut(p) &&
              p.controllerId === playerId &&
              (layerMap?.[id]?.isCreature ?? isActiveCreature(p, state.turnNumber))
          );
        }).length;
        if (count < c.count) return false;
        break;
      }
      case 'sac_land': {
        const count = state.zones.battlefield.filter((id) => {
          const p = state.cards[id];
          return Boolean(p && !isPhasedOut(p) && p.controllerId === playerId && isLand(p.card));
        }).length;
        if (count < c.count) return false;
        break;
      }
      case 'sac_food': {
        const count = state.zones.battlefield.filter((id) => {
          const p = state.cards[id];
          return Boolean(p && p.controllerId === playerId && isFoodPermanentOnBoard(state, p));
        }).length;
        if (count < c.count) return false;
        break;
      }
      case 'sac_treasure': {
        const count = state.zones.battlefield.filter((id) => {
          const p = state.cards[id];
          return Boolean(
            p && !isPhasedOut(p) && p.controllerId === playerId && p.card.typeLine.toLowerCase().includes('treasure')
          );
        }).length;
        if (count < c.count) return false;
        break;
      }
      case 'sac_artifact': {
        const count = state.zones.battlefield.filter((id) => {
          if (c.other && id === perm.instanceId) return false;
          const p = state.cards[id];
          return Boolean(
            p && !isPhasedOut(p) && p.controllerId === playerId && (layerMap?.[id]?.isArtifact ?? isArtifact(p.card))
          );
        }).length;
        if (count < c.count) return false;
        break;
      }
      case 'exile_gy': {
        const gy = state.zones.graveyards[playerId] ?? [];
        const count = gy.filter((id) => {
          const card = state.cards[id];
          if (!card) return false;
          return c.filter === 'card' || isCreature(card.card);
        }).length;
        if (count < c.count) return false;
        break;
      }
      case 'tap_creatures': {
        const count = state.zones.battlefield.filter((id) => {
          if (c.other && id === perm.instanceId) return false;
          const p = state.cards[id];
          if (!p || isPhasedOut(p) || p.controllerId !== playerId || p.tapped) return false;
          if (!(layerMap?.[id]?.isCreature ?? isActiveCreature(p, state.turnNumber))) return false;
          if (!c.tribe) return true;
          const tl = getActiveFaceTypeLine(p).toLowerCase();
          return tl.includes(c.tribe) || hasKeyword(getEffectiveKeywords(state, id, layerMap), 'changeling');
        }).length;
        if (count < c.count) return false;
        break;
      }
      case 'mill': {
        if ((state.zones.libraries[playerId]?.length ?? 0) < c.count) return false;
        break;
      }
      case 'untap_self': {
        if (!perm.tapped) return false;
        if (
          (layerMap?.[perm.instanceId]?.isCreature ?? isActiveCreature(perm, state.turnNumber)) &&
          perm.summoningSick &&
          !hasKeyword(getEffectiveKeywords(state, perm.instanceId, layerMap), 'haste')
        ) {
          return false;
        }
        break;
      }
    }
  }
  return true;
}

function payExtendedActCosts(
  state: GameState,
  playerId: string,
  perm: CardInstance,
  costs: ParsedExtActCost[],
  events: string[]
): { xPaid?: number } {
  let xPaid: number | undefined;
  const sortExpendable = (ids: string[]): string[] =>
    [...ids].sort((a, b) => {
      const ca = state.cards[a];
      const cb = state.cards[b];
      const aTok = ca?.isToken ? 0 : 1;
      const bTok = cb?.isToken ? 0 : 1;
      if (aTok !== bTok) return aTok - bTok;
      const aCmd = ca?.isCommander ? 1 : 0;
      const bCmd = cb?.isCommander ? 1 : 0;
      if (aCmd !== bCmd) return aCmd - bCmd;
      return (ca?.card.cmc ?? 0) - (cb?.card.cmc ?? 0);
    });

  for (const c of costs) {
    switch (c.kind) {
      case 'rem_counter_self': {
        const nextVal = Math.max(0, (perm.counters[c.counterType] ?? 0) - c.count);
        if (nextVal <= 0) delete perm.counters[c.counterType];
        else perm.counters[c.counterType] = nextVal;
        events.push(`Removed ${c.count} ${c.counterType} counter(s) from ${perm.card.name}.`);
        break;
      }
      case 'sac_other_creature': {
        const cands = sortExpendable(
          state.zones.battlefield.filter((id) => {
            if (id === perm.instanceId) return false;
            const p = state.cards[id];
            return Boolean(p && !isPhasedOut(p) && p.controllerId === playerId && isActiveCreature(p, state.turnNumber));
          })
        ).slice(0, c.count);
        let lastPow = 0;
        for (const sid of cands) {
          const pt = getEffectivePowerToughness(state, sid);
          lastPow = Math.max(0, pt?.power ?? 0);
          moveCardToZone(state, sid, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) =>
              fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
          fireTriggers(state, 'sacrifice', { sourceInstanceId: sid, actorPlayerId: playerId }, events);
        }
        setInternalTag(perm, 'last_sac_power', String(lastPow));
        xPaid = lastPow;
        break;
      }
      case 'sac_land': {
        const cands = sortExpendable(
          state.zones.battlefield.filter((id) => {
            const p = state.cards[id];
            return Boolean(p && !isPhasedOut(p) && p.controllerId === playerId && isLand(p.card));
          })
        ).slice(0, c.count);
        for (const sid of cands) {
          moveCardToZone(state, sid, 'graveyard', { events });
          fireTriggers(state, 'sacrifice', { sourceInstanceId: sid, actorPlayerId: playerId }, events);
        }
        break;
      }
      case 'sac_food': {
        const cands = sortExpendable(
          state.zones.battlefield.filter((id) => {
            const p = state.cards[id];
            return Boolean(p && p.controllerId === playerId && isFoodPermanentOnBoard(state, p));
          })
        ).slice(0, c.count);
        for (const sid of cands) {
          moveCardToZone(state, sid, 'graveyard', { events });
          fireTriggers(state, 'sacrifice', { sourceInstanceId: sid, actorPlayerId: playerId }, events);
        }
        break;
      }
      case 'sac_treasure': {
        const allTreas = sortExpendable(
          state.zones.battlefield.filter((id) => {
            const p = state.cards[id];
            return Boolean(
              p && !isPhasedOut(p) && p.controllerId === playerId && p.card.typeLine.toLowerCase().includes('treasure')
            );
          })
        );
        const takeCount = c.isX ? Math.min(allTreas.length, Math.max(1, allTreas.length)) : c.count;
        const cands = allTreas.slice(0, takeCount);
        for (const sid of cands) {
          moveCardToZone(state, sid, 'graveyard', { events });
          fireTriggers(state, 'sacrifice', { sourceInstanceId: sid, actorPlayerId: playerId }, events);
        }
        if (c.isX) xPaid = cands.length;
        break;
      }
      case 'sac_artifact': {
        const cands = sortExpendable(
          state.zones.battlefield.filter((id) => {
            if (c.other && id === perm.instanceId) return false;
            const p = state.cards[id];
            return Boolean(p && !isPhasedOut(p) && p.controllerId === playerId && isArtifact(p.card));
          })
        ).slice(0, c.count);
        for (const sid of cands) {
          moveCardToZone(state, sid, 'graveyard', { events });
          fireTriggers(state, 'sacrifice', { sourceInstanceId: sid, actorPlayerId: playerId }, events);
        }
        break;
      }
      case 'exile_gy': {
        const gy = [...(state.zones.graveyards[playerId] ?? [])];
        const cands = gy
          .filter((id) => {
            const card = state.cards[id];
            return Boolean(card && (c.filter === 'card' || isCreature(card.card)));
          })
          .slice(0, c.count);
        for (const eid of cands) {
          moveCardToZone(state, eid, 'exile', { events });
        }
        break;
      }
      case 'tap_creatures': {
        const cands = state.zones.battlefield
          .filter((id) => {
            if (c.other && id === perm.instanceId) return false;
            const p = state.cards[id];
            if (!p || isPhasedOut(p) || p.controllerId !== playerId || p.tapped) return false;
            if (!isActiveCreature(p, state.turnNumber)) return false;
            if (!c.tribe) return true;
            const tl = getActiveFaceTypeLine(p).toLowerCase();
            return tl.includes(c.tribe) || hasKeyword(getEffectiveKeywords(state, id), 'changeling');
          })
          .slice(0, c.count);
        for (const tid of cands) {
          const tCard = state.cards[tid];
          if (tCard) tCard.tapped = true;
        }
        break;
      }
      case 'mill': {
        const lib = state.zones.libraries[playerId] ?? [];
        for (let i = 0; i < c.count && lib.length > 0; i++) {
          const topId = lib[0];
          if (topId) moveCardToZone(state, topId, 'graveyard', { events });
        }
        break;
      }
      case 'untap_self': {
        perm.tapped = false;
        break;
      }
    }
  }
  return { xPaid };
}

/** Check if an opponent is locked out by Grand Abolisher or Drana and Linvala, or Single Combat / Aggressive Mining. */
function getPlayerCastOrActivateRestriction(
  state: GameState,
  playerId: string,
  kind: 'cast' | 'activate' | 'land',
  subjectCard?: CardInstance,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): string | null {
  const activePlayer = state.players[state.activePlayerIndex];

  if (kind === 'land') {
    for (const id of state.zones.battlefield) {
      const p = state.cards[id];
      if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== playerId) continue;
      if (layerMap?.[id]?.abilitiesRemoved) continue;
      if (p.card.name.trim().toLowerCase() === 'aggressive mining') {
        return "You can't play lands (Aggressive Mining).";
      }
    }
    return null;
  }

  for (const id of state.zones.battlefield) {
    const p = state.cards[id];
    if (!p || isPhasedOut(p) || p.faceDown) continue;
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    const n = p.card.name.trim().toLowerCase();
    // Grand Abolisher: during controller's turn, opponents can't cast spells or activate abilities of artifacts, creatures, or enchantments.
    if (n === 'grand abolisher' && p.controllerId !== playerId && activePlayer?.id === p.controllerId) {
      if (kind === 'cast') {
        return "Opponents can't cast spells during Grand Abolisher's controller's turn.";
      }
      if (
        kind === 'activate' &&
        subjectCard &&
        (isArtifact(subjectCard.card) || isCreature(subjectCard.card) || isEnchantment(subjectCard.card))
      ) {
        return "Opponents can't activate abilities of artifacts, creatures, or enchantments during Grand Abolisher's controller's turn.";
      }
    }
    // Drana and Linvala: Activated abilities of creatures your opponents control can't be activated.
    if (
      n === 'drana and linvala' &&
      p.controllerId !== playerId &&
      kind === 'activate' &&
      subjectCard &&
      (layerMap?.[subjectCard.instanceId]?.isCreature ?? isActiveCreature(subjectCard, state.turnNumber))
    ) {
      return "Activated abilities of creatures you control can't be activated (Drana and Linvala).";
    }
  }

  // Single Combat: players can't cast creature or planeswalker spells until caster's next turn
  if (kind === 'cast' && subjectCard && (isCreature(subjectCard.card) || isPlaneswalker(subjectCard.card))) {
    for (const id in state.cards) {
      const c = state.cards[id];
      if (!c.notes || !c.notes.includes('__cant_cast_creature_pw_until:')) continue;
      return "Players can't cast creature or planeswalker spells until next turn (Single Combat).";
    }
  }

  // Mandate of Peace: opponents can't cast spells this turn
  if (kind === 'cast') {
    for (const id in state.cards) {
      const c = state.cards[id];
      if (!c.notes || !c.notes.includes('__opps_cant_cast_turn:')) continue;
      const casterId = getInternalTagValue(c, 'opps_cant_cast_turn');
      if (casterId && casterId !== playerId) {
        return "Your opponents can't cast spells this turn (Mandate of Peace).";
      }
    }
  }

  // Kutzil, Malamet Exemplar / Voice of Victory: Your opponents can't cast spells during your turn
  if (kind === 'cast') {
    for (const id of state.zones.battlefield) {
      const p = state.cards[id];
      if (!p || isPhasedOut(p) || p.faceDown || p.controllerId === playerId) continue;
      if (layerMap?.[id]?.abilitiesRemoved) continue;
      const n = p.card.name.trim().toLowerCase();
      if (
        (n === 'kutzil, malamet exemplar' || n === 'voice of victory') &&
        activePlayer?.id === p.controllerId
      ) {
        return `Opponents can't cast spells during ${p.card.name}'s controller's turn.`;
      }
    }
  }
  return null;
}

/** Heartstone & Professor Hojo: Activated ability cost reduction. */
function applyActivatedAbilityCostReduction(
  state: GameState,
  perm: CardInstance,
  rawCost: ReturnType<typeof parseManaCost>,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  options?: { targetsOwnCreature?: boolean }
): { cost: ReturnType<typeof parseManaCost>; usedHojoId?: string } {
  let genericRed = 0;
  let usedHojoId: string | undefined;

  // Heartstone: Activated abilities of creatures cost {1} less to activate (can't reduce below 1 mana).
  if (
    (layerMap?.[perm.instanceId]?.isCreature ?? isActiveCreature(perm, state.turnNumber)) &&
    rawCost.generic > 0
  ) {
    const heartstoneCount = state.zones.battlefield.filter((id) => {
      const p = state.cards[id];
      return Boolean(
        p &&
          !isPhasedOut(p) &&
          !p.faceDown &&
          !layerMap?.[id]?.abilitiesRemoved &&
          p.card.name.trim().toLowerCase() === 'heartstone'
      );
    }).length;
    if (heartstoneCount > 0) {
      const totalMana = getReducedTotalManaCost(rawCost);
      if (totalMana > 1) {
        genericRed += Math.min(rawCost.generic, totalMana - 1, heartstoneCount);
      }
    }
  }

  // Professor Hojo: The first activated ability you activate during your turn that targets a creature you control costs {2} less to activate.
  const activePlayer = state.players[state.activePlayerIndex];
  if (options?.targetsOwnCreature && activePlayer?.id === perm.controllerId) {
    const hojoId = state.zones.battlefield.find((id) => {
      const p = state.cards[id];
      return Boolean(
        p &&
          !isPhasedOut(p) &&
          !p.faceDown &&
          !layerMap?.[id]?.abilitiesRemoved &&
          p.controllerId === perm.controllerId &&
          p.card.name.trim().toLowerCase() === 'professor hojo' &&
          getInternalTagValue(p, 'hojo_used_turn') !== String(state.turnNumber)
      );
    });
    if (hojoId) {
      usedHojoId = hojoId;
      const remGeneric = Math.max(0, rawCost.generic - genericRed);
      if (remGeneric > 0) {
        genericRed += Math.min(remGeneric, 2);
      }
    }
  }

  if (genericRed <= 0) return { cost: rawCost, usedHojoId };
  return {
    cost: {
      ...rawCost,
      generic: rawCost.generic - genericRed,
      cmc: Math.max(0, rawCost.cmc - genericRed),
    },
    usedHojoId,
  };
}

/** Check graveyard cast permission granted by Edgar, Master Machinist (artifact + finality) or Banon, the Returners' Leader (creature). */
function getGraveyardCastPermission(
  state: GameState,
  player: PlayerState,
  cardInst: CardInstance,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): { allowed: boolean; edgarId?: string; banonId?: string } {
  if (cardInst.zone !== 'graveyard' || cardInst.ownerId !== player.id) {
    return { allowed: false };
  }
  const activePlayer = state.players[state.activePlayerIndex];
  if (activePlayer?.id !== player.id) return { allowed: false };
  for (const id of state.zones.battlefield) {
    const p = state.cards[id];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== player.id) continue;
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    const n = p.card.name.trim().toLowerCase();
    if (
      n === 'edgar, master machinist' &&
      isArtifact(cardInst.card) &&
      getInternalTagValue(p, 'edgar_gy_used') !== String(state.turnNumber)
    ) {
      return { allowed: true, edgarId: id };
    }
    if (
      n === "banon, the returners' leader" &&
      isCreature(cardInst.card) &&
      getInternalTagValue(p, 'banon_gy_used') !== String(state.turnNumber)
    ) {
      return { allowed: true, banonId: id };
    }
  }
  return { allowed: false };
}

/** Vadmir, New Blood: Whenever you commit a crime (target an opponent or anything they control/own in GY/stack), put a +1/+1 counter on Vadmir (once each turn). */
function fireVadmirCrimeTriggers(
  state: GameState,
  actorPlayerId: string,
  targets: TargetRef[],
  events: string[]
): void {
  if (targets.length === 0) return;
  const committedCrime = targets.some((ref) => {
    if (ref.type === 'player') return ref.playerId !== actorPlayerId;
    if (ref.type === 'stack') {
      const si = state.stack.find((s) => s.id === ref.stackItemId);
      return Boolean(si && si.controllerId !== actorPlayerId);
    }
    const c = state.cards[ref.instanceId];
    if (!c) return false;
    if (c.zone === 'battlefield') return c.controllerId !== actorPlayerId;
    if (c.zone === 'graveyard') return c.ownerId !== actorPlayerId;
    return false;
  });
  if (!committedCrime) return;
  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  for (const id of state.zones.battlefield) {
    const p = state.cards[id];
    if (
      !p ||
      isPhasedOut(p) ||
      p.faceDown ||
      p.controllerId !== actorPlayerId ||
      layerMap?.[id]?.abilitiesRemoved
    ) {
      continue;
    }
    if (
      p.card.name.trim().toLowerCase() === 'vadmir, new blood' &&
      getInternalTagValue(p, 'vadmir_crime_turn') !== String(state.turnNumber)
    ) {
      setInternalTag(p, 'vadmir_crime_turn', String(state.turnNumber));
      const rep = applyCounterReplacements(state, id, '+1/+1', 1, 'effect', { actingPlayerId: actorPlayerId });
      if (rep.finalAmount > 0) {
        p.counters['+1/+1'] = (p.counters['+1/+1'] ?? 0) + rep.finalAmount;
        events.push(`Vadmir, New Blood triggers on crime (+${rep.finalAmount} +1/+1 counter).`);
      }
    }
  }
}

/** Resolve the 0-based loyalty ability index on a Planeswalker for an `ext_loyalty:` effect. */
function findLoyaltyAbilityIndex(card: CardInstance['card'], eff: CompiledCardEffect): number {
  const abilities = parseLoyaltyAbilities(card);
  const byLine = abilities.findIndex(
    (a) => a.fullLine.trim().toLowerCase() === eff.description.trim().toLowerCase()
  );
  if (byLine !== -1) return byLine;
  const byText = abilities.findIndex((a) =>
    eff.description.toLowerCase().includes(a.text.toLowerCase())
  );
  return byText;
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  startingLife: 40,
  commanderDamageThreshold: 21,
  poisonThreshold: 10,
  freeFirstMulligan: true,
  allowUndo: true,
  softLegalityWarnings: true,
  format: 'commander',
  rulesMode: 'auto',
};

const MAX_UNDO_SNAPSHOTS = 20;

const STEP_TO_PHASE: Record<Step, Phase> = {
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

function cloneStackItem(item: StackItem): StackItem {
  return {
    ...item,
    targets: item.targets.map((t) => ({ ...t })),
    chosenModes: item.chosenModes ? item.chosenModes.slice() : undefined,
    manaPaid: item.manaPaid ? { ...item.manaPaid } : undefined,
  };
}

function cloneFlatRecord<V>(rec: Record<string, V>): Record<string, V> {
  const out: Record<string, V> = {};
  for (const k in rec) {
    out[k] = rec[k];
  }
  return out;
}

function cloneZoneRecord(rec: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const k in rec) {
    out[k] = rec[k].slice();
  }
  return out;
}

function cloneCounters(rec: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k in rec) {
    out[k] = rec[k];
  }
  return out;
}

function cloneCardInstance(c: CardInstance): CardInstance {
  // Explicit monomorphic copy (avoids megamorphic `{ ...c }` spread across 400+ cards per action!)
  // Shares immutable `CardData` (`c.card`) while isolating EVERY mutable field & container!
  return {
    instanceId: c.instanceId,
    card: c.card,
    ownerId: c.ownerId,
    controllerId: c.controllerId,
    zone: c.zone,
    tapped: c.tapped,
    summoningSick: c.summoningSick,
    damageMarked: c.damageMarked,
    counters: cloneCounters(c.counters),
    powerMod: c.powerMod,
    toughnessMod: c.toughnessMod,
    tempPowerMod: c.tempPowerMod,
    tempToughnessMod: c.tempToughnessMod,
    attachedTo: c.attachedTo,
    isCommander: c.isCommander,
    isToken: c.isToken,
    customGroup: c.customGroup,
    automationTier: c.automationTier,
    grantedKeywords: c.grantedKeywords.length === 0 ? [] : c.grantedKeywords.slice(),
    tempGrantedKeywords: c.tempGrantedKeywords
      ? c.tempGrantedKeywords.length === 0
        ? []
        : c.tempGrantedKeywords.slice()
      : undefined,
    removedKeywords: c.removedKeywords
      ? c.removedKeywords.length === 0
        ? []
        : c.removedKeywords.slice()
      : undefined,
    faceDown: c.faceDown,
    activeFaceIndex: c.activeFaceIndex,
    enteredBattlefieldTurn: c.enteredBattlefieldTurn,
    cantUntapNextUntap: c.cantUntapNextUntap,
    notes: c.notes,
    note: c.note,
    basePowerOverride: c.basePowerOverride,
    baseToughnessOverride: c.baseToughnessOverride,
    phasedOut: c.phasedOut,
    revealedToAll: c.revealedToAll,
    visibleToPlayerIds: c.visibleToPlayerIds
      ? c.visibleToPlayerIds.length === 0
        ? []
        : c.visibleToPlayerIds.slice()
      : undefined,
    revealedTo: c.revealedTo
      ? c.revealedTo.length === 0
        ? []
        : c.revealedTo.slice()
      : undefined,
  };
}

function deepCloneState(state: GameState): GameState {
  // Share immutable `CardData` references (`card: orig.card`) and immutable `GameLogEntry` objects
  // (`log: state.log.slice()`) while cleanly cloning every mutable `CardInstance` and state field!
  const clonedCards: GameState['cards'] = {};
  const srcCards = state.cards;
  for (const id in srcCards) {
    clonedCards[id] = cloneCardInstance(srcCards[id]);
  }

  return {
    ...state,
    settings: { ...state.settings },
    passedPriorityPlayerIds: state.passedPriorityPlayerIds.slice(),
    players: state.players.map((p) => ({
      ...p,
      playerCounters: p.playerCounters ? cloneFlatRecord(p.playerCounters) : undefined,
      emblems: p.emblems ? p.emblems.map((e) => ({ ...e })) : undefined,
      commanderDamageTaken: cloneFlatRecord(p.commanderDamageTaken),
      commanderTax: cloneFlatRecord(p.commanderTax),
      manaPool: {
        W: p.manaPool.W,
        U: p.manaPool.U,
        B: p.manaPool.B,
        R: p.manaPool.R,
        G: p.manaPool.G,
        C: p.manaPool.C,
      },
      commanders: p.commanders.slice(),
      cardsCastThisGame: cloneFlatRecord(p.cardsCastThisGame),
      deckCardNames: p.deckCardNames ? p.deckCardNames.slice() : undefined,
    })),
    cards: clonedCards,
    zones: {
      libraries: cloneZoneRecord(state.zones.libraries),
      hands: cloneZoneRecord(state.zones.hands),
      battlefield: state.zones.battlefield.slice(),
      graveyards: cloneZoneRecord(state.zones.graveyards),
      exile: state.zones.exile.slice(),
      command: cloneZoneRecord(state.zones.command),
    },
    stack: state.stack.map(cloneStackItem),
    combat: {
      active: state.combat.active,
      damageAssigned: state.combat.damageAssigned,
      attackers: state.combat.attackers.map((a) => ({ ...a, blockerIds: a.blockerIds.slice() })),
      blockers: state.combat.blockers.map((b) => ({ ...b })),
    },
    pendingChoice: state.pendingChoice
      ? {
          ...state.pendingChoice,
          options: state.pendingChoice.options.map((o) => ({
            ...o,
            target: o.target ? { ...o.target } : undefined,
          })),
          candidateInstanceIds: state.pendingChoice.candidateInstanceIds
            ? state.pendingChoice.candidateInstanceIds.slice()
            : undefined,
          deferredTriggerOrderIds: state.pendingChoice.deferredTriggerOrderIds
            ? state.pendingChoice.deferredTriggerOrderIds.slice()
            : undefined,
          undoRequest: state.pendingChoice.undoRequest
            ? {
                ...state.pendingChoice.undoRequest,
                approvals: { ...state.pendingChoice.undoRequest.approvals },
              }
            : undefined,
        }
      : null,
    pendingTriggerOrder: state.pendingTriggerOrder
      ? {
          ...state.pendingTriggerOrder,
          items: state.pendingTriggerOrder.items.map(cloneStackItem),
          remainingQueue: state.pendingTriggerOrder.remainingQueue
            ? state.pendingTriggerOrder.remainingQueue.map(cloneStackItem)
            : undefined,
        }
      : undefined,
    pendingDamageAssignment: state.pendingDamageAssignment
      ? {
          ...state.pendingDamageAssignment,
          attackers: state.pendingDamageAssignment.attackers.map((a) => ({
            ...a,
            blockers: a.blockers.map((b) => ({ ...b, keywords: b.keywords.slice() })),
            defaultAssignment: {
              ...a.defaultAssignment,
              blockerOrder: a.defaultAssignment.blockerOrder.slice(),
              blockerDamage: cloneFlatRecord(a.defaultAssignment.blockerDamage),
            },
          })),
        }
      : undefined,
    turnStats: state.turnStats
      ? {
          spellsCastThisTurn: state.turnStats.spellsCastThisTurn,
          creaturesDiedThisTurn: state.turnStats.creaturesDiedThisTurn,
          creaturesDiedByPlayer: cloneFlatRecord(state.turnStats.creaturesDiedByPlayer),
          lifeGainedByPlayer: cloneFlatRecord(state.turnStats.lifeGainedByPlayer),
          lifeLostByPlayer: cloneFlatRecord(state.turnStats.lifeLostByPlayer),
          landsPlayedByPlayer: cloneFlatRecord(state.turnStats.landsPlayedByPlayer),
        }
      : undefined,
    log: state.log.slice(),
    winnerIds: state.winnerIds ? state.winnerIds.slice() : undefined,
    markers: state.markers
      ? {
          ...state.markers,
          ringLevelByPlayer: state.markers.ringLevelByPlayer
            ? cloneFlatRecord(state.markers.ringLevelByPlayer)
            : undefined,
          citysBlessingByPlayer: state.markers.citysBlessingByPlayer
            ? { ...state.markers.citysBlessingByPlayer }
            : undefined,
          dungeonRoomByPlayer: state.markers.dungeonRoomByPlayer
            ? cloneFlatRecord(state.markers.dungeonRoomByPlayer)
            : undefined,
        }
      : undefined,
    activePeeks: state.activePeeks
      ? state.activePeeks.map((pk) => ({
          ...pk,
          cardInstanceIds: pk.cardInstanceIds.slice(),
        }))
      : undefined,
    extraTurnQueue: state.extraTurnQueue ? state.extraTurnQueue.slice() : undefined,
    // Undo snapshots are immutable once created — shallow-copy array only (avoids O(N^2) JSON cloning!)
    undoHistory: state.undoHistory ? state.undoHistory.slice() : undefined,
  };
}

function getNextAlivePlayerIndex(state: GameState, fromIndex: number): number {
  const n = state.players.length;
  for (let offset = 1; offset <= n; offset++) {
    const idx = (fromIndex + offset) % n;
    if (!state.players[idx].eliminated) {
      return idx;
    }
  }
  return fromIndex;
}

function getAlivePlayers(state: GameState): PlayerState[] {
  return state.players.filter((p) => !p.eliminated);
}

function getExtraLandDropsForPlayer(state: GameState, playerId: string): number {
  let extra = 0;
  let layerMap: ReturnType<typeof evaluateContinuousEffects> | null | undefined;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.controllerId !== playerId) continue;
    const compiled = compileCard(inst.card);
    let cardExtra = 0;
    for (const eff of compiled.effects) {
      if (eff.timing !== 'static') continue;
      for (const act of eff.actions) {
        if (act.type === 'extra_land_drop') {
          cardExtra += act.amount;
        }
      }
    }
    if (cardExtra <= 0) continue;
    if (layerMap === undefined) {
      layerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    }
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    extra += cardExtra;
  }
  return extra;
}

function hasUnlimitedHandSize(state: GameState, playerId: string): boolean {
  let layerMap: ReturnType<typeof evaluateContinuousEffects> | null | undefined;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.controllerId !== playerId) continue;
    if (
      inst.card.name.toLowerCase() !== 'reliquary tower' &&
      !/no maximum hand size/i.test(inst.card.oracleText ?? '')
    ) {
      continue;
    }
    if (layerMap === undefined) {
      layerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    }
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    return true;
  }
  return false;
}

function emptyAllManaPools(state: GameState): void {
  for (const p of state.players) {
    p.manaPool = createEmptyManaPool();
  }
}

function countOwnElvesAndFaeries(state: GameState, playerId: string): number {
  let count = 0;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.faceDown || inst.controllerId !== playerId) continue;
    const tl = getActiveFaceTypeLine(inst);
    const hasTribe = /\belf\b/i.test(tl) || /\bfaerie\b/i.test(tl);
    const isChangeling =
      hasKeyword(getEffectiveKeywords(state, id), 'changeling') ||
      hasKeyword(inst.card.keywords ?? [], 'changeling') ||
      /\bchangeling\b/i.test(inst.card.oracleText ?? '');
    if (hasTribe || isChangeling) count += 1;
  }
  return count;
}

interface ExilePlayPermission {
  allowed: boolean;
  allowLand: boolean;
  freeCast: boolean;
  anyMana: boolean;
  maralenId?: string;
  evelynId?: string;
}

export function getExilePlayPermission(
  state: GameState,
  player: PlayerState,
  cardInst: CardInstance
): ExilePlayPermission {
  if (cardInst.zone !== 'exile') {
    return { allowed: false, allowLand: false, freeCast: false, anyMana: false };
  }

  // 1. Maralen once-per-turn free cast from exile ("cast a spell exiled with Maralen THIS TURN", NOT prior turns or lands!)
  const maralenTag =
    getInternalTagValue(cardInst, 'maralen_exiled') ??
    getInternalTagValue(cardInst, 'maralen_free_cast');
  if (maralenTag) {
    const [ctrlId, maralenId, exiledTurnStr] = maralenTag.split('@');
    if (
      ctrlId === player.id &&
      maralenId &&
      exiledTurnStr !== undefined &&
      Number(exiledTurnStr) === state.turnNumber
    ) {
      const maralenPerm = state.cards[maralenId];
      const activePlayer = state.players[state.activePlayerIndex];
      if (
        maralenPerm &&
        maralenPerm.zone === 'battlefield' &&
        maralenPerm.controllerId === player.id &&
        !isPhasedOut(maralenPerm) &&
        !maralenPerm.faceDown &&
        activePlayer?.id === player.id &&
        getInternalTagValue(maralenPerm, 'maralen_free_cast_used') !== String(state.turnNumber) &&
        cardInst.card.cmc <= countOwnElvesAndFaeries(state, player.id)
      ) {
        return { allowed: true, allowLand: false, freeCast: true, anyMana: true, maralenId };
      }
    }
  }

  // 1b. Evelyn, the Covetous — once each turn, play a card from exile with a collection counter exiled by an ability you controlled (any color mana)
  const evelynTag = getInternalTagValue(cardInst, 'evelyn_exiled_by');
  if (evelynTag && (cardInst.counters['collection'] ?? 0) > 0) {
    const exilers = evelynTag.split(',');
    if (exilers.includes(player.id)) {
      const evelynPermId = state.zones.battlefield.find((id) => {
        const p = state.cards[id];
        return Boolean(
          p &&
            !isPhasedOut(p) &&
            !p.faceDown &&
            p.controllerId === player.id &&
            p.card.name.trim().toLowerCase() === 'evelyn, the covetous' &&
            getInternalTagValue(p, 'evelyn_play_used') !== String(state.turnNumber)
        );
      });
      if (evelynPermId) {
        return { allowed: true, allowLand: true, freeCast: false, anyMana: true, maralenId: undefined, evelynId: evelynPermId };
      }
    }
  }

  // 2. Generic free-cast exile tag (`free_cast_exile`: `${playerId}@${expiresTurn|forever}` — spells only, NOT lands!)
  const freeExile = getInternalTagValue(cardInst, 'free_cast_exile');
  if (freeExile) {
    const [ctrlId, exp] = freeExile.split('@');
    if (ctrlId === player.id && (!exp || exp === 'forever' || state.turnNumber <= Number(exp))) {
      return { allowed: true, allowLand: false, freeCast: true, anyMana: true };
    }
  }

  const anyManaTag = getInternalTagValue(cardInst, 'any_mana_exile');
  const anyMana = anyManaTag === player.id || anyManaTag === '1';

  // 3. Impulse draw tag (`impulse_playable`: `${playerId}@${expiresTurn|forever}` — allows playing lands & casting spells!)
  const impulseTag = getInternalTagValue(cardInst, 'impulse_playable');
  if (impulseTag) {
    const [ctrlId, exp] = impulseTag.split('@');
    if (ctrlId === player.id && (!exp || exp === 'forever' || state.turnNumber <= Number(exp))) {
      return { allowed: true, allowLand: true, freeCast: false, anyMana };
    }
  }

  // 4. Legacy split impulse tags (`impulse_playable_by` + `impulse_expires_turn` — allows playing lands & casting spells!)
  const impulseBy = getInternalTagValue(cardInst, 'impulse_playable_by');
  if (impulseBy === player.id) {
    const exp = getInternalTagValue(cardInst, 'impulse_expires_turn');
    if (!exp || exp === 'forever' || state.turnNumber <= Number(exp)) {
      return { allowed: true, allowLand: true, freeCast: false, anyMana };
    }
  }

  return { allowed: false, allowLand: false, freeCast: false, anyMana: false };
}

function clearExilePlayTags(cardInst: CardInstance): void {
  removeInternalTag(cardInst, 'impulse_playable');
  removeInternalTag(cardInst, 'impulse_playable_by');
  removeInternalTag(cardInst, 'impulse_expires_turn');
  removeInternalTag(cardInst, 'maralen_exiled');
  removeInternalTag(cardInst, 'maralen_free_cast');
  removeInternalTag(cardInst, 'free_cast_exile');
  removeInternalTag(cardInst, 'any_mana_exile');
  removeInternalTag(cardInst, 'evelyn_exiled_by');
}

const TOP_OF_LIBRARY_NAMES = new Set<string>([
  'future sight',
  'magus of the future',
  "bolas's citadel",
  'experimental frenzy',
  'the reality chip',
  'oracle of mul daya',
  'courser of kruphix',
  'augur of autumn',
  'radha, heart of keld',
  'case of the locked hothouse',
  'realmwalker',
  'vizier of the menagerie',
  "garruk's horde",
  'elsha of the infinite',
  'mystic forge',
  'melek, izzet paragon',
  'galea, kindler of hope',
]);

function getTopOfLibraryPlayPermission(
  state: GameState,
  player: PlayerState,
  cardInst: CardInstance,
  mode: 'land' | 'spell',
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  const lib = state.zones.libraries[player.id] ?? [];
  if (lib.length === 0 || lib[0] !== cardInst.instanceId) return false;

  let resolvedLayers = layerMap;
  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || perm.faceDown || perm.controllerId !== player.id) continue;
    const pName = perm.card.name.toLowerCase();
    const oracleRaw = perm.card.oracleText ?? '';
    const oracle = oracleRaw.toLowerCase();
    // Fast pre-filter: skip cards that cannot possibly grant top-of-library play!
    if (!TOP_OF_LIBRARY_NAMES.has(pName) && !oracle.includes('top of your library')) continue;
    if (isPhasedOut(perm)) continue;
    if (resolvedLayers === undefined) {
      resolvedLayers = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    }
    if (resolvedLayers?.[id]?.abilitiesRemoved) continue;

    const compiled = compileCard(perm.card);
    const staticScripts = compiled.effects
      .filter((e) => e.timing === 'static')
      .flatMap((e) => e.actions)
      .filter((a): a is { type: 'scripted_handler'; scriptId: string } => a.type === 'scripted_handler')
      .map((a) => a.scriptId);

    const hasGenericTopPlay =
      pName === 'future sight' ||
      pName === 'magus of the future' ||
      pName === "bolas's citadel" ||
      pName === 'experimental frenzy' ||
      (pName === 'the reality chip' && Boolean(perm.attachedTo)) ||
      staticScripts.includes('v4:static:ability:play_from_top') ||
      /play\s+lands\s+and\s+cast\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(oracle);

    if (mode === 'land') {
      if (
        hasGenericTopPlay ||
        pName === 'oracle of mul daya' ||
        pName === 'courser of kruphix' ||
        pName === 'augur of autumn' ||
        pName === 'radha, heart of keld' ||
        pName === 'case of the locked hothouse' ||
        staticScripts.includes('static_engine:play_lands_top') ||
        /play\s+lands\s+from\s+the\s+top\s+of\s+your\s+library/.test(oracle)
      ) {
        return true;
      }
    } else {
      if (
        hasGenericTopPlay ||
        /you\s+may\s+cast\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(oracle)
      ) {
        return true;
      }
      if (
        pName === 'realmwalker' ||
        staticScripts.includes('v4:static:ability:play_tribe_from_top')
      ) {
        if (isCreature(cardInst.card)) {
          const chosenType = getInternalTagValue(perm, 'chosen_type');
          if (!chosenType) return true;
          const tl = getActiveFaceTypeLine(cardInst);
          const escaped = chosenType.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const isChangeling =
            hasKeyword(cardInst.card.keywords ?? [], 'changeling') ||
            /\bchangeling\b/i.test(cardInst.card.oracleText ?? '');
          if (isChangeling || new RegExp(`\\b${escaped}\\b`, 'i').test(tl)) return true;
        }
      }
      if (
        (pName === 'vizier of the menagerie' ||
          pName === 'augur of autumn' ||
          pName === "garruk's horde" ||
          pName === 'case of the locked hothouse' ||
          /cast\s+creature\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(oracle)) &&
        isCreature(cardInst.card)
      ) {
        return true;
      }
      if (
        (pName === 'elsha of the infinite' ||
          /cast\s+noncreature\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(oracle)) &&
        !isCreature(cardInst.card)
      ) {
        return true;
      }
      if (
        (pName === 'mystic forge' ||
          /cast\s+artifact\s+spells?\s+and\s+colorless\s+spells?\s+from\s+the\s+top\s+of\s+your\s+library/.test(oracle)) &&
        (isArtifact(cardInst.card) || cardInst.card.colors.length === 0)
      ) {
        return true;
      }
      if (
        (pName === 'melek, izzet paragon' ||
          /cast\s+instant\s+and\s+sorcery\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(oracle)) &&
        (isInstant(cardInst.card) || isSorcery(cardInst.card))
      ) {
        return true;
      }
      if (
        pName === 'galea, kindler of hope' &&
        (cardInst.card.typeLine.toLowerCase().includes('aura') ||
          cardInst.card.typeLine.toLowerCase().includes('equipment'))
      ) {
        return true;
      }
    }
  }
  return false;
}

const GRAVEYARD_LAND_PLAY_NAMES = new Set<string>([
  'crucible of worlds',
  'ramunap excavator',
  'ancient greenwarden',
  'conduit of worlds',
]);

function canPlayLandFromGraveyard(
  state: GameState,
  playerId: string,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  let resolvedLayers = layerMap;
  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || perm.faceDown || perm.controllerId !== playerId) continue;
    const pName = perm.card.name.toLowerCase();
    const oracle = perm.card.oracleText ?? '';
    if (!GRAVEYARD_LAND_PLAY_NAMES.has(pName) && !oracle.toLowerCase().includes('graveyard')) continue;
    if (isPhasedOut(perm)) continue;
    if (resolvedLayers === undefined) {
      resolvedLayers = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    }
    if (resolvedLayers?.[id]?.abilitiesRemoved) continue;
    if (
      GRAVEYARD_LAND_PLAY_NAMES.has(pName) ||
      /play\s+lands\s+from\s+your\s+graveyard/i.test(oracle)
    ) {
      return true;
    }
  }
  return false;
}

const GLOBAL_FLASH_GRANTOR_NAMES = new Set<string>([
  'tidal barracuda',
  'high fae trickster',
  'leyline of anticipation',
  'vedalken orrery',
  'teferi, mage of zhalfir',
  "yeva, nature's herald",
  'shimmer myr',
  "liberator, urza's battlethopter",
  'gandalf the white',
  "raff capashen, ship's mage",
  'valley floodcaller',
  'elsha of the infinite',
]);

interface FlashGrantorEntry {
  pName: string;
  oracle: string;
  grantsAll: boolean;
}

/** Collect all active flash-granting permanents for `playerId` ONCE per `getLegalActions` call! */
function collectGlobalFlashGrantors(
  state: GameState,
  playerId: string,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): FlashGrantorEntry[] {
  const grantors: FlashGrantorEntry[] = [];
  let resolvedLayers = layerMap;

  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || perm.faceDown) continue;
    const pName = perm.card.name.toLowerCase();
    if (pName !== 'tidal barracuda' && perm.controllerId !== playerId) continue;

    const oracle = (perm.card.oracleText ?? '').toLowerCase();
    if (!GLOBAL_FLASH_GRANTOR_NAMES.has(pName) && !oracle.includes('as though they had flash')) {
      continue;
    }
    if (isPhasedOut(perm)) continue;
    if (resolvedLayers === undefined) {
      resolvedLayers = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    }
    if (resolvedLayers?.[id]?.abilitiesRemoved) continue;

    let grantsAll =
      pName === 'tidal barracuda' ||
      pName === 'high fae trickster' ||
      pName === 'leyline of anticipation' ||
      pName === 'vedalken orrery' ||
      /you\s+may\s+cast\s+spells\s+as\s+though\s+they\s+had\s+flash/.test(oracle);

    if (!grantsAll && !GLOBAL_FLASH_GRANTOR_NAMES.has(pName)) {
      const compiled = compileCard(perm.card);
      grantsAll = compiled.effects.some(
        (e) =>
          e.timing === 'static' &&
          e.actions.some(
            (a) =>
              a.type === 'scripted_handler' &&
              (a.scriptId === 'v4:static:ability:spells_flash' ||
                a.scriptId === 'v4:static:ability:grant_flash' ||
                a.scriptId === 'static_engine:grant_flash')
          )
      );
    }

    grantors.push({ pName, oracle, grantsAll });
    if (grantsAll) return grantors; // Short-circuit: unrestricted flash applies to all spells!
  }
  return grantors;
}

function matchesGlobalFlashGrantors(
  state: GameState,
  playerId: string,
  cardInst: CardInstance,
  grantors: FlashGrantorEntry[]
): boolean {
  if (grantors.length === 0) return false;
  const isFromTop = (state.zones.libraries[playerId]?.[0] ?? null) === cardInst.instanceId;
  for (const { pName, oracle, grantsAll } of grantors) {
    if (grantsAll) return true;
    if (
      (pName === 'teferi, mage of zhalfir' ||
        /you\s+may\s+cast\s+creature\s+spells\s+as\s+though\s+they\s+had\s+flash/.test(oracle)) &&
      isCreature(cardInst.card)
    ) {
      return true;
    }
    if (
      (pName === "yeva, nature's herald" ||
        /you\s+may\s+cast\s+green\s+creature\s+spells\s+as\s+though\s+they\s+had\s+flash/.test(oracle)) &&
      isCreature(cardInst.card) &&
      cardInst.card.colors.includes('G')
    ) {
      return true;
    }
    if (
      (pName === 'shimmer myr' || pName === "liberator, urza's battlethopter") &&
      (isArtifact(cardInst.card) ||
        (pName === "liberator, urza's battlethopter" && cardInst.card.colors.length === 0))
    ) {
      return true;
    }
    if (
      pName === 'gandalf the white' &&
      (isLegendary(cardInst.card) || isArtifact(cardInst.card))
    ) {
      return true;
    }
    if (
      pName === "raff capashen, ship's mage" &&
      (isArtifact(cardInst.card) ||
        isLegendary(cardInst.card) ||
        cardInst.card.typeLine.toLowerCase().includes('saga'))
    ) {
      return true;
    }
    if (pName === 'valley floodcaller' && !isCreature(cardInst.card)) {
      return true;
    }
    if (pName === 'elsha of the infinite' && isFromTop && !isCreature(cardInst.card)) {
      return true;
    }
  }
  return false;
}

function playerHasGlobalFlash(
  state: GameState,
  playerId: string,
  cardInst: CardInstance
): boolean {
  const grantors = collectGlobalFlashGrantors(state, playerId);
  return matchesGlobalFlashGrantors(state, playerId, cardInst, grantors);
}

/** Sum the total mana value of an effective (already-reduced) `ManaCost` for `any_mana_exile` generic payment. */
export function getReducedTotalManaCost(cost: ReturnType<typeof parseManaCost>): number {
  let total = cost.generic + cost.W + cost.U + cost.B + cost.R + cost.G + cost.C;
  if (cost.hybrid) {
    for (const h of cost.hybrid) {
      const numericPart = h.split('/').find((p) => /^\d+$/.test(p));
      total += numericPart ? parseInt(numericPart, 10) : 1;
    }
  }
  if (cost.phyrexian) {
    total += cost.phyrexian.length;
  }
  return total;
}

export function computeEffectiveSpellCost(
  state: GameState,
  player: PlayerState,
  cardInst: CardInstance,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): { cost: ReturnType<typeof parseManaCost>; additionalGeneric: number } {
  const exilePerm = getExilePlayPermission(state, player, cardInst);
  if (exilePerm.allowed && exilePerm.freeCast) {
    return { cost: parseManaCost(''), additionalGeneric: 0 };
  }

  const tax =
    cardInst.zone === 'command' && cardInst.isCommander
      ? (player.commanderTax[cardInst.instanceId] ?? 0)
      : 0;

  if (isFreeWithCommander(state, player, cardInst, precomputedLayerMap)) {
    return { cost: parseManaCost(''), additionalGeneric: tax };
  }

  const activeFaceMana =
    cardInst.activeFaceIndex !== undefined
      ? cardInst.card.cardFaces?.[cardInst.activeFaceIndex]?.manaCost
      : undefined;
  const baseCost = parseManaCost(activeFaceMana ?? cardInst.card.manaCost);

  // Opponent spell taxes (CR 601.2f: add taxes BEFORE subtracting cost reductions!)
  let spellTax = 0;
  const resolvedLayers =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  for (const bfId of state.zones.battlefield) {
    const p = state.cards[bfId];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId === player.id) continue;
    if (resolvedLayers?.[bfId]?.abilitiesRemoved) continue;
    const pName = p.card.name.trim().toLowerCase();
    if (pName === 'grand arbiter augustin iv') {
      spellTax += 1;
    } else if (
      pName.startsWith('reidane, god of the worthy') &&
      p.activeFaceIndex !== 1 &&
      !isCreature(cardInst.card) &&
      (cardInst.card.cmc ?? 0) >= 4
    ) {
      spellTax += 2;
    } else if (
      pName === 'aven interrupter' &&
      (cardInst.zone === 'graveyard' || cardInst.zone === 'exile')
    ) {
      spellTax += 2;
    }
  }

  const reduction =
    getExtendedSpellCostReduction(state, player, cardInst, precomputedLayerMap) +
    evaluateDynamicCostReduction(state, player, cardInst, { skipExtendedHandled: true });
  let remainingTax = tax + spellTax;
  if (reduction > 0) {
    // CR 601.2f: Cost reductions apply to total cost = base generic + additional costs (including Commander tax & opponent taxes!)
    const usedOnBase = Math.min(baseCost.generic, reduction);
    baseCost.generic -= usedOnBase;
    baseCost.cmc = Math.max(0, baseCost.cmc - usedOnBase);
    const leftover = reduction - usedOnBase;
    if (leftover > 0 && remainingTax > 0) {
      remainingTax = Math.max(0, remainingTax - leftover);
    }
  }
  return { cost: baseCost, additionalGeneric: remainingTax };
}

/**
 * Determine which mode indices of a cast-time modal spell currently have legal targets (CR 601.2c / 700.2).
 */
export function getLegalModalModeIndices(
  state: GameState,
  playerId: string,
  card: CardData,
  modalSpec: NonNullable<ReturnType<typeof parseModalChoices>>,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): number[] {
  const legalIndices: number[] = [];
  for (const mode of modalSpec.modes) {
    const modeEffects = compileModalModeClauses(card, [mode.text]);
    const reqKind = getRequiredTargetKind(modeEffects);
    if (!reqKind || getLegalTargetsForKind(state, playerId, reqKind, precomputedLayerMap).length > 0) {
      legalIndices.push(mode.index);
    }
  }
  return legalIndices;
}

export function getLegalTargetsForKind(
  state: GameState,
  controllerId: string,
  kind: RequiredTargetKind,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  excludeStackItemId?: string
): TargetRef[] {
  const refs: TargetRef[] = [];
  if (kind === 'player') {
    for (const p of state.players) {
      if (!p.eliminated) {
        refs.push({ type: 'player', playerId: p.id });
      }
    }
    return refs;
  }

  if (
    kind === 'spell' ||
    kind === 'noncreature_spell' ||
    kind === 'instant_spell' ||
    kind === 'sorcery_spell'
  ) {
    for (let i = state.stack.length - 1; i >= 0; i--) {
      const item = state.stack[i];
      if (item.kind !== 'spell') continue;
      if (excludeStackItemId && item.id === excludeStackItemId) continue;
      if (kind === 'noncreature_spell' && item.card && isCreature(item.card)) continue;
      if (kind === 'sorcery_spell' && (!item.card || !isSorcery(item.card))) continue;
      if (kind === 'instant_spell' && (!item.card || !isInstant(item.card))) continue;
      refs.push({ type: 'stack', stackItemId: item.id });
    }
    return refs;
  }

  if (
    kind === 'graveyard_card' ||
    kind === 'own_graveyard_creature' ||
    kind === 'any_graveyard_creature'
  ) {
    const ownerIds =
      kind === 'own_graveyard_creature' ? [controllerId] : state.players.map((p) => p.id);
    for (const pid of ownerIds) {
      for (const id of state.zones.graveyards[pid] ?? []) {
        const inst = state.cards[id];
        if (!inst) continue;
        if (
          (kind === 'own_graveyard_creature' || kind === 'any_graveyard_creature') &&
          !isCreature(inst.card)
        ) {
          continue;
        }
        refs.push({ type: 'card', instanceId: id });
      }
    }
    return refs;
  }

  const resolvedLayerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : kind === 'forest' && hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;

  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst) continue;
    // Check O(1) type/controller filters BEFORE `canTargetPermanent` (avoids keyword/layer checks on mismatched types!)
    if (kind === 'creature' && !isCreature(inst.card)) continue;
    if (kind === 'artifact' && !isArtifact(inst.card)) continue;
    if (kind === 'enchantment' && !isEnchantment(inst.card)) continue;
    if (kind === 'artifact_or_enchantment' && !isArtifact(inst.card) && !isEnchantment(inst.card))
      continue;
    if (kind === 'own_creature' && (inst.controllerId !== controllerId || !isCreature(inst.card)))
      continue;
    if (kind === 'opponent_creature' && (inst.controllerId === controllerId || !isCreature(inst.card)))
      continue;
    if (kind === 'land' && !isLand(inst.card)) continue;
    if (kind === 'own_land' && (inst.controllerId !== controllerId || !isLand(inst.card))) continue;
    if (kind === 'forest') {
      const chars = resolvedLayerMap?.[id];
      const isForest = chars
        ? chars.subtypes.some((s) => s.toLowerCase() === 'forest')
        : inst.card.typeLine.toLowerCase().includes('forest');
      if (!isForest) continue;
    }
    if (kind === 'own_permanent' && inst.controllerId !== controllerId) continue;
    if (kind === 'nonland_permanent' && isLand(inst.card)) continue;
    if (kind === 'creature_or_planeswalker' && !isCreature(inst.card) && !isPlaneswalker(inst.card))
      continue;
    if (
      kind === 'creature_land_or_planeswalker' &&
      !isCreature(inst.card) &&
      !isLand(inst.card) &&
      !isPlaneswalker(inst.card)
    ) {
      continue;
    }
    if (kind === 'any' && !isCreature(inst.card) && !isPlaneswalker(inst.card)) continue;
    if (!canTargetPermanent(state, id, controllerId, precomputedLayerMap)) continue;
    refs.push({ type: 'card', instanceId: id });
  }

  if (kind === 'any') {
    for (const p of state.players) {
      if (!p.eliminated) {
        refs.push({ type: 'player', playerId: p.id });
      }
    }
  }

  return refs;
}

/**
 * Card-aware target list: delegates to `getLegalTargetsForKind` and enforces exact `isLegalAuraHost`
 * (including basic land subtypes like `Enchant Mountain you control` and CR 613 Layer 4 subtypes like
 * `Yavimaya, Cradle of Growth` / `Blood Moon`) so cast-time legality and resolution attachment NEVER disagree!
 */
export function getLegalTargetsForCardSpell(
  state: GameState,
  controllerId: string,
  cardInst: CardInstance,
  kind: RequiredTargetKind,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): TargetRef[] {
  const baseTargets = getLegalTargetsForKind(state, controllerId, kind, precomputedLayerMap);
  if (
    !isAura(cardInst.card) ||
    kind === 'player' ||
    kind === 'any_graveyard_creature' ||
    kind === 'own_graveyard_creature' ||
    kind === 'graveyard_card'
  ) {
    return baseTargets;
  }
  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const auraWithCaster: CardInstance =
    cardInst.controllerId === controllerId ? cardInst : { ...cardInst, controllerId };
  return baseTargets.filter((ref) => {
    if (ref.type !== 'card') return false;
    const host = state.cards[ref.instanceId];
    return Boolean(host && isLegalAuraHost(auraWithCaster, host, layerMap, state));
  });
}

/** Validate an explicit `TargetRef` against a spell's required target kind (CR 601.2c). */
function isValidExplicitTarget(
  state: GameState,
  controllerId: string,
  ref: TargetRef,
  reqKind: RequiredTargetKind | null,
  sourceCardInst?: CardInstance,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  if (ref.type === 'player') {
    if (reqKind && reqKind !== 'any' && reqKind !== 'player') return false;
    return state.players.some((p) => p.id === ref.playerId && !p.eliminated);
  }
  if (ref.type === 'stack') {
    const sItem = state.stack.find((s) => s.id === ref.stackItemId);
    if (!sItem || sItem.kind !== 'spell') return false;
    if (reqKind === 'noncreature_spell' && sItem.card && isCreature(sItem.card)) return false;
    if (reqKind === 'sorcery_spell' && (!sItem.card || !isSorcery(sItem.card))) return false;
    if (reqKind === 'instant_spell' && (!sItem.card || !isInstant(sItem.card))) return false;
    if (
      reqKind &&
      reqKind !== 'spell' &&
      reqKind !== 'noncreature_spell' &&
      reqKind !== 'sorcery_spell' &&
      reqKind !== 'instant_spell'
    ) {
      return false;
    }
    return true;
  }
  // ref.type === 'card'
  const card = state.cards[ref.instanceId];
  if (!card) return false;

  if (
    reqKind === 'graveyard_card' ||
    reqKind === 'own_graveyard_creature' ||
    reqKind === 'any_graveyard_creature'
  ) {
    if (card.zone !== 'graveyard') return false;
    if (reqKind === 'own_graveyard_creature') {
      return card.ownerId === controllerId && isCreature(card.card);
    }
    if (reqKind === 'any_graveyard_creature') {
      return isCreature(card.card);
    }
    return true;
  }

  // If no explicit reqKind (e.g. scripted Eternal Witness / custom GY card) and target is in graveyard, allow it cleanly!
  if (!reqKind && card.zone === 'graveyard') {
    return true;
  }

  if (!canTargetPermanent(state, ref.instanceId, controllerId, precomputedLayerMap)) return false;

  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : (sourceCardInst && isAura(sourceCardInst.card)) || reqKind === 'forest'
        ? hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null
        : null;

  // Enforce exact `isLegalAuraHost` parity for battlefield Aura spells (Chained to the Rocks, Utopia Sprawl + Yavimaya, etc.)
  if (sourceCardInst && isAura(sourceCardInst.card)) {
    const auraWithCaster: CardInstance =
      sourceCardInst.controllerId === controllerId
        ? sourceCardInst
        : { ...sourceCardInst, controllerId };
    if (!isLegalAuraHost(auraWithCaster, card, layerMap, state)) return false;
  }

  if (!reqKind) return true;

  switch (reqKind) {
    case 'creature':
      return isCreature(card.card);
    case 'artifact':
      return isArtifact(card.card);
    case 'enchantment':
      return isEnchantment(card.card);
    case 'artifact_or_enchantment':
      return isArtifact(card.card) || isEnchantment(card.card);
    case 'nonland_permanent':
      return !isLand(card.card);
    case 'own_creature':
      return isCreature(card.card) && card.controllerId === controllerId;
    case 'opponent_creature':
      return isCreature(card.card) && card.controllerId !== controllerId;
    case 'land':
      return isLand(card.card);
    case 'own_land':
      return isLand(card.card) && card.controllerId === controllerId;
    case 'forest': {
      const chars = layerMap?.[card.instanceId];
      return chars
        ? chars.subtypes.some((s) => s.toLowerCase() === 'forest')
        : card.card.typeLine.toLowerCase().includes('forest');
    }
    case 'own_permanent':
      return card.controllerId === controllerId;
    case 'creature_or_planeswalker':
      return isCreature(card.card) || isPlaneswalker(card.card);
    case 'creature_land_or_planeswalker':
      return isCreature(card.card) || isLand(card.card) || isPlaneswalker(card.card);
    case 'permanent':
      return true;
    case 'any':
      return isCreature(card.card) || isPlaneswalker(card.card);
    default:
      return false;
  }
}

/**
 * Create a fresh, deterministic Commander `GameState` starting in the London Mulligan phase.
 */
export function createGame(options: {
  gameId?: string;
  roomId?: string;
  players: Array<{
    id: string;
    uid: string;
    name: string;
    isBot?: boolean;
    botDifficulty?: BotDifficulty;
    deck: Deck;
  }>;
  settings?: Partial<GameSettings>;
  rngSeed?: number;
}): GameState {
  const settings: GameSettings = {
    ...DEFAULT_GAME_SETTINGS,
    ...(options.settings ?? {}),
    format: 'commander',
  };

  const gameId = options.gameId ?? `game_${Date.now()}`;
  let seed =
    options.rngSeed !== undefined
      ? options.rngSeed >>> 0
      : hashStringToSeed(`${gameId}:${options.players.map((p) => p.id).join(',')}`);

  const cards: Record<string, CardInstance> = {};
  const libraries: Record<string, string[]> = {};
  const hands: Record<string, string[]> = {};
  const graveyards: Record<string, string[]> = {};
  const command: Record<string, string[]> = {};
  const players: PlayerState[] = [];

  let instanceCounter = 0;
  const makeInstanceId = () => `c_${++instanceCounter}`;

  options.players.forEach((pOpt, seatIndex) => {
    const pid = pOpt.id;
    libraries[pid] = [];
    hands[pid] = [];
    graveyards[pid] = [];
    command[pid] = [];

    const commanderIds: string[] = [];
    const commanderTax: Record<string, number> = {};
    const deckCardNames: string[] = [];

    // Place commanders in Command Zone
    for (const cmdEntry of pOpt.deck.commanders) {
      const qty = Math.max(1, cmdEntry.quantity);
      const cardData = cmdEntry.card ?? createFallbackCardData({ ...cmdEntry, isCommander: true });
      const { tier } = compileCard(cardData);
      for (let q = 0; q < qty; q++) {
        const id = makeInstanceId();
        cards[id] = {
          instanceId: id,
          card: cardData,
          ownerId: pid,
          controllerId: pid,
          zone: 'command',
          tapped: false,
          summoningSick: false,
          damageMarked: 0,
          counters: {},
          powerMod: 0,
          toughnessMod: 0,
          tempPowerMod: 0,
          tempToughnessMod: 0,
          isCommander: true,
          isToken: false,
          automationTier: tier,
          grantedKeywords: [],
          tempGrantedKeywords: [],
        };
        command[pid].push(id);
        commanderIds.push(id);
        commanderTax[id] = 0;
        deckCardNames.push(cardData.name);
      }
    }

    // Place mainboard cards into Library
    const rawLibraryIds: string[] = [];
    for (const entry of pOpt.deck.cards) {
      const qty = Math.max(0, entry.quantity);
      const cardData = entry.card ?? createFallbackCardData(entry);
      const { tier } = compileCard(cardData);
      for (let q = 0; q < qty; q++) {
        const id = makeInstanceId();
        cards[id] = {
          instanceId: id,
          card: cardData,
          ownerId: pid,
          controllerId: pid,
          zone: 'library',
          tapped: false,
          summoningSick: false,
          damageMarked: 0,
          counters: {},
          powerMod: 0,
          toughnessMod: 0,
          tempPowerMod: 0,
          tempToughnessMod: 0,
          isCommander: false,
          isToken: false,
          automationTier: tier,
          grantedKeywords: [],
          tempGrantedKeywords: [],
        };
        rawLibraryIds.push(id);
        deckCardNames.push(cardData.name);
      }
    }

    // Deterministically shuffle library
    const shuffled = shuffleArray(rawLibraryIds, seed);
    seed = shuffled.nextSeed;
    libraries[pid] = shuffled.value;

    // Draw opening hand of 7 cards
    const openingCount = Math.min(7, libraries[pid].length);
    for (let i = 0; i < openingCount; i++) {
      const topId = libraries[pid].shift()!;
      cards[topId].zone = 'hand';
      hands[pid].push(topId);
    }

    players.push({
      id: pid,
      uid: pOpt.uid,
      name: pOpt.name,
      isBot: Boolean(pOpt.isBot),
      botDifficulty: pOpt.botDifficulty ?? (pOpt.isBot ? 'standard' : undefined),
      seatIndex,
      deckId: pOpt.deck.id,
      deckName: pOpt.deck.name,
      life: settings.startingLife,
      poison: 0,
      commanderDamageTaken: {},
      commanderTax,
      manaPool: createEmptyManaPool(),
      landPlaysRemaining: 1,
      landPlaysPerTurn: 1,
      mulliganCount: 0,
      hasKeptHand: false,
      eliminated: false,
      commanders: commanderIds,
      autoPass: false,
      holdFullControl: false,
      manualTriggerOrdering: false,
      manualCombatDamageAssignment: false,
      cardsCastThisGame: {},
      cardsCastThisTurn: 0,
      spellsCastThisTurn: 0,
      creaturesDiedThisTurn: 0,
      lifeGainedThisTurn: 0,
      lifeLostThisTurn: 0,
      landsPlayedThisTurn: 0,
      deckCardNames,
    });
  });

  const now = new Date().toISOString();
  const state: GameState = {
    gameId,
    roomId: options.roomId,
    format: 'commander',
    settings,
    status: 'mulligan',
    turnNumber: 0,
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    passedPriorityPlayerIds: [],
    phase: 'beginning',
    step: 'untap',
    players,
    cards,
    zones: {
      libraries,
      hands,
      battlefield: [],
      graveyards,
      exile: [],
      command,
    },
    stack: [],
    combat: {
      active: false,
      attackers: [],
      blockers: [],
      damageAssigned: false,
    },
    pendingChoice: null,
    turnStats: createEmptyTurnStats(),
    log: [],
    rngSeed: seed,
    actionSequence: 0,
    startedAt: now,
    undoHistory: [],
  };

  appendLog(
    state,
    'system',
    `Commander match initialized (${players.length} player${players.length === 1 ? '' : 's'}, ${settings.startingLife} starting life). Mulligan phase begun.`
  );

  return state;
}

/**
 * Compute all legal actions currently available to `playerId`.
 */
export function getLegalActions(
  state: GameState,
  playerId: string,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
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
  if (isFullManualMode(state)) {
    return getFullManualLegalActions(state, playerId);
  }
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) return empty;
  if (
    state.pendingChoice !== null ||
    Boolean(state.pendingTriggerOrder) ||
    Boolean(state.pendingDamageAssignment)
  ) {
    return empty;
  }

  const activePlayer = state.players[state.activePlayerIndex];
  const priorityPlayer = state.players[state.priorityPlayerIndex];
  const hasPriority = priorityPlayer?.id === playerId;
  const isActive = activePlayer?.id === playerId;
  const isMainPhase = state.step === 'precombat_main' || state.step === 'postcombat_main';
  const stackEmpty = state.stack.length === 0;
  const sorceryTiming = hasPriority && isActive && isMainPhase && stackEmpty;

  // Defending players during `declare_blockers` do NOT hold priority yet, so evaluate CR 613 layers
  // whenever either `hasPriority` OR `state.step === 'declare_blockers'` (ensuring `canBlockIds` honors
  // Archetype of Imagination / Humility / Levitation / Skulk / face-down isolation!).
  const boardLayerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : (hasPriority || state.step === 'declare_blockers') && hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;

  // 1. Playable lands (hand, MDFC back-face lands, impulse-playable exile, top of library, graveyard with Crucible)
  const playableLandIds: string[] = [];
  if (
    sorceryTiming &&
    player.landPlaysRemaining > 0 &&
    getPlayerCastOrActivateRestriction(state, playerId, 'land', undefined, boardLayerMap) === null
  ) {
    for (const id of state.zones.hands[playerId] ?? []) {
      const c = state.cards[id];
      if (c && (isLand(c.card) || hasLandBackFace(c.card))) {
        playableLandIds.push(id);
      }
    }
    for (const id of state.zones.exile) {
      const c = state.cards[id];
      if (c && (isLand(c.card) || hasLandBackFace(c.card))) {
        const perm = getExilePlayPermission(state, player, c);
        if (perm.allowed && perm.allowLand) {
          playableLandIds.push(id);
        }
      }
    }
    const topLibId = state.zones.libraries[playerId]?.[0];
    if (topLibId) {
      const topCard = state.cards[topLibId];
      if (
        topCard &&
        (isLand(topCard.card) || hasLandBackFace(topCard.card)) &&
        getTopOfLibraryPlayPermission(state, player, topCard, 'land', boardLayerMap)
      ) {
        playableLandIds.push(topLibId);
      }
    }
    if (canPlayLandFromGraveyard(state, playerId, boardLayerMap)) {
      for (const id of state.zones.graveyards[playerId] ?? []) {
        const c = state.cards[id];
        if (c && (isLand(c.card) || hasLandBackFace(c.card))) {
          playableLandIds.push(id);
        }
      }
    }
  }

  // 2. Tap for mana sources (hoist High Tide & sorted mana sources ONCE for all auto-tap checks below!)
  const highTideCount = hasPriority ? getActiveHighTideCount(state) : 0;
  const manaCollection = hasPriority
    ? collectPlayerManaSources(state, playerId, boardLayerMap, highTideCount)
    : { sourceIds: [] as string[], sortedSources: [] };
  const canTapForManaIds = manaCollection.sourceIds;
  const sortedManaSources = manaCollection.sortedSources;

  // 3. Castable spells (from hand, command zone, playable exile, and top of library)
  const castableSpellIds: string[] = [];
  if (hasPriority) {
    const candidateIds: string[] = [
      ...(state.zones.hands[playerId] ?? []),
      ...(state.zones.command[playerId] ?? []),
    ];
    for (const id of state.zones.exile) {
      const c = state.cards[id];
      if (c && getExilePlayPermission(state, player, c).allowed) {
        candidateIds.push(id);
      }
    }
    const topLibId = state.zones.libraries[playerId]?.[0];
    if (topLibId) {
      const topCard = state.cards[topLibId];
      if (topCard && getTopOfLibraryPlayPermission(state, player, topCard, 'spell', boardLayerMap)) {
        candidateIds.push(topLibId);
      }
    }
    for (const id of state.zones.graveyards[playerId] ?? []) {
      const c = state.cards[id];
      if (c && getGraveyardCastPermission(state, player, c, boardLayerMap).allowed) {
        candidateIds.push(id);
      }
    }

    // Hoist global flash grantor scan ONCE outside the candidate loop (only needed when !sorceryTiming!)
    const flashGrantors = sorceryTiming
      ? []
      : collectGlobalFlashGrantors(state, playerId, boardLayerMap);

    for (const id of candidateIds) {
      const c = state.cards[id];
      if (!c || isLand(c.card)) continue;
      if (getPlayerCastOrActivateRestriction(state, playerId, 'cast', c, boardLayerMap) !== null) continue;
      if (!sorceryTiming) {
        const isTimelyWardWithCmd =
          c.card.name.trim().toLowerCase() === 'timely ward' &&
          state.zones.battlefield.some((bid) => {
            const b = state.cards[bid];
            return Boolean(b && !isPhasedOut(b) && b.isCommander && isCreature(b.card) && canTargetPermanent(state, bid, playerId, boardLayerMap));
          });
        const instantSpeed =
          isInstant(c.card) ||
          hasFlash(c.card, getEffectiveKeywords(state, id, boardLayerMap)) ||
          matchesGlobalFlashGrantors(state, playerId, c, flashGrantors) ||
          isTimelyWardWithCmd;
        if (!instantSpeed) continue;
      }

      const compiled = compileCard(c.card);
      const modalSpec = parseModalChoices(c.card.oracleText ?? '', c.card.typeLine);
      if (modalSpec) {
        const legalModes = getLegalModalModeIndices(state, playerId, c.card, modalSpec, boardLayerMap);
        const minUnique = modalSpec.allowDuplicates
          ? modalSpec.minSelections > 0
            ? 1
            : 0
          : modalSpec.minSelections;
        if (legalModes.length < minUnique) {
          continue;
        }
      } else {
        const reqTarget = getRequiredTargetKindForCard(c.card, compiled.effects);
        if (
          reqTarget &&
          getLegalTargetsForCardSpell(state, playerId, c, reqTarget, boardLayerMap).length === 0
        ) {
          continue;
        }
      }

      const { cost, additionalGeneric } = computeEffectiveSpellCost(state, player, c, boardLayerMap);
      const exilePerm = c.zone === 'exile' ? getExilePlayPermission(state, player, c) : null;
      const canPay =
        computeAutoTapPlan(
          state,
          playerId,
          cost,
          additionalGeneric,
          0,
          boardLayerMap,
          highTideCount,
          sortedManaSources
        ) !== null ||
        (Boolean(exilePerm?.anyMana) &&
          computeAutoTapPlan(
            state,
            playerId,
            { ...parseManaCost(''), generic: getReducedTotalManaCost(cost) },
            additionalGeneric,
            0,
            boardLayerMap,
            highTideCount,
            sortedManaSources
          ) !== null);
      if (canPay) {
        castableSpellIds.push(id);
      }
    }
  }

  // 4. Activatable permanents (non-mana activated abilities + Planeswalker loyalty abilities)
  const activatablePermanentIds: string[] = [];
  if (hasPriority) {
    let hasOwnCreatureChecked = false;
    let hasOwnCreatureCached = false;
    const checkHasOwnCreature = () => {
      if (!hasOwnCreatureChecked) {
        hasOwnCreatureChecked = true;
        for (const bid of state.zones.battlefield) {
          const b = state.cards[bid];
          if (b && !isPhasedOut(b) && b.controllerId === playerId && isCreature(b.card)) {
            hasOwnCreatureCached = true;
            break;
          }
        }
      }
      return hasOwnCreatureCached;
    };

    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || c.controllerId !== playerId || isPhasedOut(c)) continue;
      // CR 613 Layer 6: Permanents with abilities removed cannot activate abilities
      if (boardLayerMap?.[id]?.abilitiesRemoved) continue;

      // Planeswalker loyalty abilities (CR 306.5d) — check active face so Valki front face isn't treated as Tibalt!
      if (isActiveFacePlaneswalker(c)) {
        const loyaltyAbilities = parseLoyaltyAbilities(c.card);
        if (loyaltyAbilities.some((a) => canActivateLoyaltyAbility(state, playerId, id, a.index))) {
          activatablePermanentIds.push(id);
          continue;
        }
      }

      if (getPlayerCastOrActivateRestriction(state, playerId, 'activate', c, boardLayerMap) !== null) {
        continue;
      }

      const compiled = compileCard(c.card);
      const canActivate = compiled.effects.some((eff) => {
        if (eff.timing !== 'activated') return false;
        const parsedExtCosts = parseSupportedExtendedActCost(eff.id);
        if (parsedExtCosts === null) return false;
        if (eff.id.startsWith('ext_loyalty:')) {
          const lIdx = findLoyaltyAbilityIndex(c.card, eff);
          return lIdx !== -1 && canActivateLoyaltyAbility(state, playerId, id, lIdx);
        }
        const isEquip = eff.actions.some((a) => a.type === 'equip');
        const isSorceryOnly = isEquip || /\bactivate\s+only\s+as\s+a\s+sorcery\b/i.test(eff.description ?? '');
        if (isSorceryOnly && !sorceryTiming) return false;
        if (
          /\bactivate\s+only\s+once\s+each\s+turn\b/i.test(eff.description ?? '') &&
          getInternalTagValue(c, `act_used_turn_${eff.id}`) === String(state.turnNumber)
        ) {
          return false;
        }
        if (isEquip && !checkHasOwnCreature()) return false;
        if (parsedExtCosts.length > 0 && !canPayExtendedActCosts(state, playerId, c, parsedExtCosts, boardLayerMap)) {
          return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'commander_effect:lathril_drain_10')) {
          const otherUntappedElves = state.zones.battlefield.filter((bid) => {
            if (bid === id) return false;
            const e = state.cards[bid];
            if (!e || isPhasedOut(e) || e.controllerId !== playerId || e.tapped) return false;
            const tl = getActiveFaceTypeLine(e).toLowerCase();
            return tl.includes('elf') || hasKeyword(getEffectiveKeywords(state, bid, boardLayerMap), 'changeling');
          }).length;
          if (otherUntappedElves < 10) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:morcant_proliferate')) {
          const untappedElves = state.zones.battlefield.filter((bid) => {
            const e = state.cards[bid];
            if (!e || isPhasedOut(e) || e.controllerId !== playerId || e.tapped) return false;
            const tl = getActiveFaceTypeLine(e).toLowerCase();
            return tl.includes('elf') || hasKeyword(getEffectiveKeywords(state, bid, boardLayerMap), 'changeling');
          }).length;
          if (untappedElves < 3) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:peregrin_sac_foods')) {
          const foodCnt = state.zones.battlefield.filter((bid) => {
            const f = state.cards[bid];
            return Boolean(f && !isPhasedOut(f) && f.controllerId === playerId && f.card.typeLine.toLowerCase().includes('food'));
          }).length;
          if (foodCnt < 3) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:high_market_sac')) {
          if (!checkHasOwnCreature()) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:aggressive_mining_sac')) {
          const hasOwnLand = state.zones.battlefield.some((bid) => {
            const l = state.cards[bid];
            return Boolean(l && !isPhasedOut(l) && l.controllerId === playerId && isLand(l.card));
          });
          if (!hasOwnLand) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:coin_of_fate_act')) {
          const gyCreas = (state.zones.graveyards[playerId] ?? []).filter((gid) => state.cards[gid] && isCreature(state.cards[gid].card)).length;
          if (gyCreas < 2) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:kirol_copy_trigger')) {
          const untappedCreas = state.zones.battlefield.filter((bid) => {
            const cr = state.cards[bid];
            return Boolean(cr && !isPhasedOut(cr) && cr.controllerId === playerId && !cr.tapped && isCreature(cr.card));
          }).length;
          const hasOwnTrig = state.stack.some((s) => s.kind === 'triggered_ability' && s.controllerId === playerId);
          if (untappedCreas < 2 || !hasOwnTrig) return false;
        }
        const reqActTarget = isEquip ? 'own_creature' : getRequiredTargetKind([eff], false, true);
        if (reqActTarget && getLegalTargetsForKind(state, playerId, reqActTarget, boardLayerMap).length === 0) {
          return false;
        }
        if (eff.activationCost?.tap) {
          if (c.tapped) return false;
          if (
            (boardLayerMap?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
            c.summoningSick &&
            !hasKeyword(getEffectiveKeywords(state, id, boardLayerMap), 'haste')
          ) {
            return false;
          }
        }
        if (eff.activationCost?.mana) {
          const actCost = applyActivatedAbilityCostReduction(
            state,
            c,
            parseManaCost(eff.activationCost.mana),
            boardLayerMap,
            { targetsOwnCreature: isEquip || reqActTarget === 'own_creature' }
          ).cost;
          if (
            computeAutoTapPlan(
              state,
              playerId,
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
          if (player.life < eff.activationCost.life) return false;
          // CR 119.4: A player whose life total can't change (Platinum Emperion / Teferi's Protection) cannot pay life > 0!
          if (applyLifeChangeReplacements(state, playerId, -eff.activationCost.life).blocked) {
            return false;
          }
        }
        if (
          eff.activationCost?.discard &&
          (state.zones.hands[playerId]?.length ?? 0) < eff.activationCost.discard
        ) {
          return false;
        }
        return true;
      });
      if (canActivate) {
        activatablePermanentIds.push(id);
        continue;
      }
      // Ragost, Deft Gastronaut grants every artifact you control "{2}, {T}, Sacrifice: Gain 3 life"
      const hasRagost = state.zones.battlefield.some((bid) => {
        const bp = state.cards[bid];
        return Boolean(
          bp &&
            !isPhasedOut(bp) &&
            !bp.faceDown &&
            !boardLayerMap?.[bid]?.abilitiesRemoved &&
            bp.controllerId === playerId &&
            bp.card.name.trim().toLowerCase() === 'ragost, deft gastronaut'
        );
      });
      if (
        hasRagost &&
        !c.tapped &&
        (boardLayerMap?.[id]?.isArtifact ?? isArtifact(c.card)) &&
        computeAutoTapPlan(state, playerId, parseManaCost('{2}'), 0, 0, boardLayerMap, highTideCount, sortedManaSources) !== null
      ) {
        activatablePermanentIds.push(id);
        continue;
      }
      // Clan Crafter grants commander creatures you own "{2}, Sacrifice an artifact: +1/+1 counter and draw a card"
      const hasClanCrafter = state.zones.battlefield.some((bid) => {
        const bp = state.cards[bid];
        return Boolean(
          bp &&
            !isPhasedOut(bp) &&
            !bp.faceDown &&
            !boardLayerMap?.[bid]?.abilitiesRemoved &&
            bp.controllerId === playerId &&
            bp.card.name.trim().toLowerCase() === 'clan crafter'
        );
      });
      if (
        hasClanCrafter &&
        c.isCommander &&
        c.ownerId === playerId &&
        (boardLayerMap?.[id]?.isCreature ?? isCreature(c.card)) &&
        state.zones.battlefield.some((bid) => {
          const a = state.cards[bid];
          return Boolean(a && !isPhasedOut(a) && a.controllerId === playerId && isArtifact(a.card));
        }) &&
        computeAutoTapPlan(state, playerId, parseManaCost('{2}'), 0, 0, boardLayerMap, highTideCount, sortedManaSources) !== null
      ) {
        activatablePermanentIds.push(id);
      }
    }
  }

  const canAttackIds = hasPriority ? getEligibleAttackers(state, playerId, boardLayerMap) : [];
  const canBlockIds = getEligibleBlockers(state, playerId, boardLayerMap);

  return {
    canPlayLand: playableLandIds.length > 0,
    playableLandIds,
    castableSpellIds,
    activatablePermanentIds,
    canTapForManaIds,
    canAttackIds,
    canBlockIds,
    canPassPriority: hasPriority,
    hasPriority,
  };
}

function recordUndoSnapshot(state: GameState, label: string): void {
  if (!state.settings.allowUndo) return;
  const copy: GameState = {
    ...state,
    undoHistory: undefined,
  };
  const snapshot: GameStateSnapshot = {
    sequence: state.actionSequence,
    turnNumber: state.turnNumber,
    activePlayerId: state.players[state.activePlayerIndex]?.id ?? '',
    label,
    serializedState: JSON.stringify(copy),
  };
  const history = state.undoHistory ?? (state.undoHistory = []);
  history.push(snapshot);
  if (history.length > MAX_UNDO_SNAPSHOTS) {
    history.splice(0, history.length - MAX_UNDO_SNAPSHOTS);
  }
}

function setStep(state: GameState, step: Step): void {
  state.step = step;
  state.phase = STEP_TO_PHASE[step];
  state.passedPriorityPlayerIds = [];
}

/** Enter a new turn for `state.players[state.activePlayerIndex]`: runs Untap automatically, then enters Upkeep. */
function beginNewTurn(state: GameState, events: string[]): void {
  if (state.status !== 'playing') return;

  // Ensure activePlayerIndex points to a living player
  if (state.players[state.activePlayerIndex]?.eliminated) {
    state.activePlayerIndex = getNextAlivePlayerIndex(state, state.activePlayerIndex);
  }

  state.turnNumber += 1;
  const active = state.players[state.activePlayerIndex];
  if (!active || active.eliminated) {
    checkWinCondition(state, events);
    return;
  }

  const fullManual = isFullManualMode(state);
  if (!fullManual) {
    emptyAllManaPools(state);
  }
  setStep(state, 'untap');
  state.combat = { active: false, attackers: [], blockers: [], damageAssigned: false };

  const turnMsg = `--- Turn ${state.turnNumber}: ${active.name}'s turn ---`;
  events.push(turnMsg);
  appendLog(state, 'turn', turnMsg, { actorPlayerId: active.id });

  if (!fullManual) {
    // CR 502.1: Phasing in happens at the very beginning of active player's untap step BEFORE untapping!
    phaseInPlayerBoard(state, active.id, events);
    // Expire "until your next turn" player protections (Teferi's Protection & The One Ring)
    for (const id in state.cards) {
      const inst = state.cards[id];
      if (!inst.notes) continue;
      if (inst.ownerId === active.id || inst.controllerId === active.id) {
        if (inst.notes.includes('teferis_protection:')) {
          removeInternalTag(inst, '__teferis_protection');
          removeInternalTag(inst, 'teferis_protection');
        }
      }
      if (
        inst.notes &&
        inst.notes.includes('__protection_from_everything_until_next_turn:') &&
        getInternalTagValue(inst, 'protection_from_everything_until_next_turn') === active.id
      ) {
        removeInternalTag(inst, 'protection_from_everything_until_next_turn');
      }
      // Expire Lightning, Army of One Stagger and Single Combat restrictions at the start of caster's next turn
      if (inst.notes && inst.notes.includes(`__stagger_double_dmg:`)) {
        const stagVal = getInternalTagValue(inst, 'stagger_double_dmg') ?? '';
        if (stagVal.endsWith(`@${active.id}`) || stagVal === active.id) {
          removeInternalTag(inst, 'stagger_double_dmg');
        }
      }
      if (inst.notes && inst.notes.includes('__cant_cast_creature_pw_until:')) {
        if (getInternalTagValue(inst, 'cant_cast_creature_pw_until') === active.id) {
          removeInternalTag(inst, 'cant_cast_creature_pw_until');
        }
      }
    }
    // CR 701.38b: Goad effects created by `active` expire as `active`'s next turn begins
    clearExpiredGoadsForPlayer(state, active.id);
  }

  // Untap step (no priority in MTG): honor Crackdown, Meekstone, Smoke, dont_untap_next_turn, and Bender's Waterskin
  const untapLayerMap = !fullManual && hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  let hasCrackdown = false;
  let hasMeekstone = false;
  let hasSmoke = false;
  if (!fullManual) {
    for (const bfId of state.zones.battlefield) {
      const p = state.cards[bfId];
      if (!p || isPhasedOut(p) || p.faceDown || untapLayerMap?.[bfId]?.abilitiesRemoved) continue;
      const n = p.card.name.trim().toLowerCase();
      if (n === 'crackdown') hasCrackdown = true;
      else if (n === 'meekstone') hasMeekstone = true;
      else if (n === 'smoke') hasSmoke = true;
    }
  }

  // Smoke allows active player to untap at most ONE creature during their untap step (pick highest-power tapped creature)
  let smokeChosenCreatureId: string | null = null;
  if (hasSmoke) {
    let bestPow = -999;
    for (const id of state.zones.battlefield) {
      const inst = state.cards[id];
      if (!inst || inst.controllerId !== active.id || isPhasedOut(inst) || !inst.tapped) continue;
      if (!(untapLayerMap?.[id]?.isCreature ?? isActiveCreature(inst, state.turnNumber))) continue;
      if (inst.cantUntapNextUntap || hasInternalTag(inst, 'dont_untap_next_turn')) continue;
      const pt = getEffectivePowerToughness(state, id, untapLayerMap);
      const pow = pt?.power ?? 0;
      if (pow > bestPow) {
        bestPow = pow;
        smokeChosenCreatureId = id;
      }
    }
  }

  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst)) continue;

    // Bender's Waterskin: "Untap this artifact during each other player's untap step."
    if (
      !fullManual &&
      inst.controllerId !== active.id &&
      !inst.faceDown &&
      !untapLayerMap?.[id]?.abilitiesRemoved &&
      inst.card.name.trim().toLowerCase() === "bender's waterskin"
    ) {
      inst.tapped = false;
      continue;
    }

    if (inst.controllerId !== active.id) continue;
    inst.summoningSick = false;

    if (inst.cantUntapNextUntap || hasInternalTag(inst, 'dont_untap_next_turn')) {
      inst.cantUntapNextUntap = false;
      removeInternalTag(inst, 'dont_untap_next_turn');
      continue;
    }
    if (!fullManual && inst.tapped && (untapLayerMap?.[id]?.isCreature ?? isActiveCreature(inst, state.turnNumber))) {
      const pt = getEffectivePowerToughness(state, id, untapLayerMap);
      const pow = pt?.power ?? 0;
      const colors = untapLayerMap?.[id]?.colors ?? inst.card.colors;
      if (hasMeekstone && pow >= 3) continue;
      if (hasCrackdown && pow >= 3 && !colors.includes('W')) continue;
      if (hasSmoke && id !== smokeChosenCreatureId) continue;
    }
    inst.tapped = false;
  }

  const extraLands = fullManual ? 0 : getExtraLandDropsForPlayer(state, active.id);
  active.landPlaysPerTurn = 1 + extraLands;
  active.landPlaysRemaining = active.landPlaysPerTurn;
  // CR 702.40 (Storm) & per-turn telemetry: Reset all turn counters cleanly at the start of every turn!
  resetTurnStats(state);

  // Immediately advance from Untap -> Upkeep
  setStep(state, 'upkeep');
  state.priorityPlayerIndex = state.activePlayerIndex;
  if (!fullManual) {
    fireTriggers(state, 'upkeep', { actorPlayerId: active.id }, events);
    runStateBasedActions(state, events, (deadId, deadCtrl) =>
      fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
    );
  }
}

/** Finish cleanup step (after any required discard down to 7) and advance to the next player's turn. */
function completeCleanupAndStartNextTurn(state: GameState, events: string[]): void {
  const fullManual = isFullManualMode(state);

  // Clear marked damage, until-end-of-turn buffs/keywords, and (in auto mode) temporary control steals
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst) continue;
    inst.damageMarked = 0;
    inst.tempPowerMod = 0;
    inst.tempToughnessMod = 0;
    inst.tempGrantedKeywords = [];
    removeInternalTag(inst, 'deathtouch_damaged');
    removeInternalTag(inst, 'unblockable_eot');
    removeInternalTag(inst, 'dealt_first_strike_damage');
    removeInternalTag(inst, 'liquimetal_artifact_turn');
    removeInternalTag(inst, 'polymorphists_jest_turn');
    removeInternalTag(inst, 'distorting_lens_color');
    removeInternalTag(inst, 'touch_of_darkness_turn');
    removeInternalTag(inst, 'nonflying_cant_block_turn');
    removeInternalTag(inst, 'obscuring_haze_turn');
    removeInternalTag(inst, 'galadhrim_ambush_turn');
    removeInternalTag(inst, 'comeuppance_turn');
    removeInternalTag(inst, 'judgment_of_alexander_turn');
    removeInternalTag(inst, 'opps_cant_cast_turn');
    removeInternalTag(inst, 'mirror_strike_turn');
    removeInternalTag(inst, 'strength_of_will_turn');
    removeInternalTag(inst, 'persist_eot');

    if (!fullManual) {
      const prevCtrl = getInternalTagValue(inst, 'return_control_eot');
      if (prevCtrl !== null) {
        const prevPlayer = state.players.find((p) => p.id === prevCtrl && !p.eliminated);
        const nextControllerId = prevPlayer ? prevPlayer.id : inst.ownerId;
        if (inst.controllerId !== nextControllerId) {
          inst.controllerId = nextControllerId;
          inst.summoningSick = isCreature(inst.card);
          removePermanentFromCombat(state, inst.instanceId);
        }
        removeInternalTag(inst, 'return_control_eot');
        const returnName =
          state.players.find((p) => p.id === inst.controllerId)?.name ?? inst.controllerId;
        const msg = `Control of ${inst.card.name} returns to ${returnName}.`;
        events.push(msg);
        appendLog(state, 'zone', msg, {
          actorPlayerId: inst.controllerId,
          cardName: inst.card.name,
          instanceId: inst.instanceId,
        });
      }
    }
  }

  if (!fullManual) {
    emptyAllManaPools(state);
  }
  state.combat = { active: false, attackers: [], blockers: [], damageAssigned: false };

  if (!fullManual) {
    runStateBasedActions(state, events, (deadId, deadCtrl) =>
      fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
    );
    if (state.status === 'finished') return;
  }

  // Check manual extraTurnQueue first (FIFO), then granted auto extra turns
  let extraTurnPlayerIdx = -1;
  if (state.extraTurnQueue && state.extraTurnQueue.length > 0) {
    while (state.extraTurnQueue.length > 0) {
      const queuedId = state.extraTurnQueue.shift()!;
      const idx = state.players.findIndex((pl) => pl.id === queuedId && !pl.eliminated);
      if (idx !== -1) {
        extraTurnPlayerIdx = idx;
        const p = state.players[idx];
        const msg = `${p.name} takes an extra turn!`;
        events.push(msg);
        appendLog(state, 'system', msg, { actorPlayerId: p.id });
        break;
      }
    }
    if (state.extraTurnQueue.length === 0) state.extraTurnQueue = undefined;
  }

  if (extraTurnPlayerIdx === -1 && !fullManual) {
    // Scan `state.cards` ONCE for any `__player_extra_turns:` tag instead of O(P * N) Object.values()!
    let extraTurnCardsByOwner: Map<string, CardInstance> | null = null;
    for (const id in state.cards) {
      const c = state.cards[id];
      if (!c.notes || !c.notes.includes('__player_extra_turns:')) continue;
      if ((parseInt(getInternalTagValue(c, 'player_extra_turns') ?? '0', 10) || 0) > 0) {
        if (!extraTurnCardsByOwner) extraTurnCardsByOwner = new Map();
        if (!extraTurnCardsByOwner.has(c.ownerId)) {
          extraTurnCardsByOwner.set(c.ownerId, c);
        }
      }
    }
    if (extraTurnCardsByOwner) {
      const activePlayer = state.players[state.activePlayerIndex];
      const candidatePlayers = activePlayer
        ? [activePlayer, ...state.players.filter((p) => p.id !== activePlayer.id)]
        : state.players;
      for (const p of candidatePlayers) {
        if (p.eliminated) continue;
        const extraTurnCard = extraTurnCardsByOwner.get(p.id);
        if (extraTurnCard) {
          const remaining =
            (parseInt(getInternalTagValue(extraTurnCard, 'player_extra_turns') ?? '0', 10) || 0) - 1;
          if (remaining > 0) {
            setInternalTag(extraTurnCard, 'player_extra_turns', String(remaining));
          } else {
            removeInternalTag(extraTurnCard, 'player_extra_turns');
          }
          extraTurnPlayerIdx = state.players.findIndex((pl) => pl.id === p.id);
          const msg = `${p.name} takes an extra turn!`;
          events.push(msg);
          appendLog(state, 'system', msg, { actorPlayerId: p.id });
          break;
        }
      }
    }
  }

  state.activePlayerIndex =
    extraTurnPlayerIdx >= 0
      ? extraTurnPlayerIdx
      : getNextAlivePlayerIndex(state, state.activePlayerIndex);
  beginNewTurn(state, events);
}

/** Advance from the current step to the next step in MTG turn order. */
function advanceToNextStep(state: GameState, events: string[]): void {
  if (state.status !== 'playing') return;

  const fullManual = isFullManualMode(state);
  if (!fullManual) {
    emptyAllManaPools(state);
  }
  const active = state.players[state.activePlayerIndex];

  switch (state.step) {
    case 'untap': {
      setStep(state, 'upkeep');
      state.priorityPlayerIndex = state.activePlayerIndex;
      if (!fullManual && active) fireTriggers(state, 'upkeep', { actorPlayerId: active.id }, events);
      break;
    }

    case 'upkeep': {
      setStep(state, 'draw');
      state.priorityPlayerIndex = state.activePlayerIndex;
      if (!fullManual) {
        // Commander Rule 103.8c: In 1v1 (2 players), starting player skips Turn 1 draw;
        // in 3+ player Commander pods and Solo Goldfish (1 player), starting player draws on Turn 1.
        const skipFirstTurnDraw = state.turnNumber === 1 && state.players.length === 2;
        const hasSolitaryConfinement = Boolean(
          active &&
            state.zones.battlefield.some((bfId) => {
              const p = state.cards[bfId];
              return Boolean(
                p &&
                  !isPhasedOut(p) &&
                  !p.faceDown &&
                  p.controllerId === active.id &&
                  p.card.name.trim().toLowerCase() === 'solitary confinement'
              );
            })
        );
        if (active && !active.eliminated && !skipFirstTurnDraw && !hasSolitaryConfinement) {
          drawCardsForPlayer(state, active.id, 1, events, false, true);
        } else if (hasSolitaryConfinement && active) {
          events.push(`${active.name} skips their draw step (Solitary Confinement).`);
        }
        if (active && !active.eliminated) {
          fireTriggers(state, 'draw_step', { actorPlayerId: active.id }, events);
        }
        runStateBasedActions(state, events, (deadId, deadCtrl) =>
          fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
        );
        if (state.status === 'playing' && active?.eliminated) {
          state.activePlayerIndex = getNextAlivePlayerIndex(state, state.activePlayerIndex);
          beginNewTurn(state, events);
        }
      }
      break;
    }

    case 'draw': {
      setStep(state, 'precombat_main');
      state.priorityPlayerIndex = state.activePlayerIndex;
      // CR 714.3b: At the beginning of active player's precombat main phase, put a lore counter on each Saga they control and trigger matching chapter
      if (!fullManual && active && !active.eliminated) {
        for (const bfId of [...state.zones.battlefield]) {
          const saga = state.cards[bfId];
          if (!saga || isPhasedOut(saga) || saga.controllerId !== active.id) continue;
          // Skip transformed back faces (e.g. Reflection of Kiki-Jiki is no longer a Saga!)
          if (saga.activeFaceIndex === 1) continue;
          const activeFaceType =
            saga.activeFaceIndex !== undefined && saga.card.cardFaces?.[saga.activeFaceIndex]?.typeLine
              ? saga.card.cardFaces[saga.activeFaceIndex].typeLine
              : saga.card.typeLine;
          if (!activeFaceType.toLowerCase().includes('saga')) continue;
          const nextLore = (saga.counters['lore'] ?? 0) + 1;
          saga.counters['lore'] = nextLore;
          const compiled = compileCard(saga.card);
          const chapterEffs = compiled.effects.filter(
            (e) =>
              e.id.startsWith(`saga_ch_${nextLore}`) ||
              e.id.includes(`_ch${nextLore}_`) ||
              (nextLore === 1 && e.id.includes('_ch1_2_')) ||
              (nextLore === 2 && e.id.includes('_ch1_2_')) ||
              (nextLore === 2 && e.id.includes('_ch2_3_')) ||
              (nextLore === 3 && e.id.includes('_ch2_3_'))
          );
          for (const eff of chapterEffs) {
            state.stack.push({
              id: `stk_saga_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
              kind: 'triggered_ability',
              sourceInstanceId: bfId,
              controllerId: active.id,
              cardName: saga.card.name,
              card: saga.card,
              abilityText: eff.description,
              targets: [],
              automationTier: eff.tier,
              compiledEffects: [eff],
              createdAtTurn: state.turnNumber,
            });
            events.push(`${saga.card.name} advances to Chapter ${nextLore}.`);
          }
          // CR 714.4: Sacrifice Saga after final chapter (default 3) — UNLESS final chapter transforms it (e.g. Fable of the Mirror-Breaker)!
          const maxChapter = Math.max(
            3,
            ...compiled.effects
              .map((e) => {
                const m = e.id.match(/(?:saga_ch_|_ch)(\d+)/);
                return m ? parseInt(m[1], 10) : 0;
              })
          );
          const transformsOnFinalChapter =
            saga.card.layout === 'transform' ||
            chapterEffs.some((e) =>
              e.actions.some(
                (a) => a.type === 'scripted_handler' && a.scriptId.includes('v4:transform_self')
              )
            ) ||
            /exile\s+this\s+saga,\s*then\s+return\s+it\s+to\s+the\s+battlefield\s+transformed/i.test(
              saga.card.oracleText ?? ''
            );
          if (nextLore >= maxChapter && !transformsOnFinalChapter) {
            moveCardToZone(state, bfId, 'graveyard', { events });
            events.push(`${saga.card.name} is sacrificed after its final chapter.`);
          }
        }
        fireTriggers(state, 'precombat_main', { actorPlayerId: active.id }, events);
      }
      break;
    }

    case 'precombat_main': {
      setStep(state, 'beginning_of_combat');
      state.priorityPlayerIndex = state.activePlayerIndex;
      if (!fullManual && active && !active.eliminated) {
        fireTriggers(state, 'beginning_of_combat', { actorPlayerId: active.id }, events);
      }
      break;
    }

    case 'beginning_of_combat': {
      setStep(state, 'declare_attackers');
      state.priorityPlayerIndex = state.activePlayerIndex;
      break;
    }

    case 'declare_attackers': {
      if (state.combat.attackers.length === 0) {
        // No attackers declared -> skip declare_blockers & combat damage steps cleanly
        setStep(state, 'end_of_combat');
        state.priorityPlayerIndex = state.activePlayerIndex;
      } else {
        setStep(state, 'declare_blockers');
        // CR 509.1: Give initial priority to the first living defending player in APNAP turn order
        const attackedPlayerIds = new Set(state.combat.attackers.map((a) => a.defendingPlayerId));
        let firstDefIdx = -1;
        for (let offset = 1; offset <= state.players.length; offset++) {
          const idx = (state.activePlayerIndex + offset) % state.players.length;
          const cand = state.players[idx];
          if (cand && !cand.eliminated && attackedPlayerIds.has(cand.id)) {
            firstDefIdx = idx;
            break;
          }
        }
        state.priorityPlayerIndex = firstDefIdx !== -1 ? firstDefIdx : state.activePlayerIndex;
      }
      break;
    }

    case 'declare_blockers': {
      if (hasFirstStrikeDamageStep(state)) {
        setStep(state, 'first_strike_damage');
        if (!fullManual) {
          const pendingDmg = buildPendingDamageAssignment(state, true);
          if (pendingDmg) {
            state.pendingDamageAssignment = pendingDmg;
            state.priorityPlayerIndex = state.activePlayerIndex;
            break;
          }
          resolveCombatDamage(state, true, events);
        }
        if (state.status === 'playing') {
          state.priorityPlayerIndex = state.players[state.activePlayerIndex]?.eliminated
            ? getNextAlivePlayerIndex(state, state.activePlayerIndex)
            : state.activePlayerIndex;
        }
      } else {
        setStep(state, 'combat_damage');
        if (!fullManual) {
          const pendingDmg = buildPendingDamageAssignment(state, false);
          if (pendingDmg) {
            state.pendingDamageAssignment = pendingDmg;
            state.priorityPlayerIndex = state.activePlayerIndex;
            break;
          }
          resolveCombatDamage(state, false, events);
        }
        if (state.status === 'playing') {
          state.priorityPlayerIndex = state.players[state.activePlayerIndex]?.eliminated
            ? getNextAlivePlayerIndex(state, state.activePlayerIndex)
            : state.activePlayerIndex;
        }
      }
      break;
    }

    case 'first_strike_damage': {
      setStep(state, 'combat_damage');
      if (!fullManual) {
        const pendingDmg = buildPendingDamageAssignment(state, false);
        if (pendingDmg) {
          state.pendingDamageAssignment = pendingDmg;
          state.priorityPlayerIndex = state.activePlayerIndex;
          break;
        }
        resolveCombatDamage(state, false, events);
      }
      if (state.status === 'playing') {
        state.priorityPlayerIndex = state.players[state.activePlayerIndex]?.eliminated
          ? getNextAlivePlayerIndex(state, state.activePlayerIndex)
          : state.activePlayerIndex;
      }
      break;
    }

    case 'combat_damage': {
      setStep(state, 'end_of_combat');
      state.priorityPlayerIndex = state.activePlayerIndex;
      break;
    }

    case 'end_of_combat': {
      for (const id of state.zones.battlefield) {
        const inst = state.cards[id];
        if (inst) removeInternalTag(inst, 'dealt_first_strike_damage');
      }
      state.combat = { active: false, attackers: [], blockers: [], damageAssigned: false };
      // Exile any permanents/tokens tagged `exile_at_end_of_combat` (e.g. Delina, Wild Mage copy tokens!)
      if (!fullManual) {
        for (const bfId of [...state.zones.battlefield]) {
          const perm = state.cards[bfId];
          if (!perm || isPhasedOut(perm)) continue;
          const eocTag = getInternalTagValue(perm, 'exile_at_end_of_combat');
          if (eocTag !== null && (eocTag === String(state.turnNumber) || eocTag === '1' || eocTag === 'true')) {
            moveCardToZone(state, bfId, 'exile', { events });
            events.push(`${perm.card.name} is exiled at end of combat.`);
          }
        }
      }
      // Check for granted extra combat phase across ALL cards owned/controlled by active player (Aurelia & v4:extra_combat)
      const parseExtraCombatCount = (raw: string | null): number => {
        if (!raw) return 0;
        const turnPrefix = `${state.turnNumber}:`;
        if (raw === String(state.turnNumber)) return 1;
        if (raw.startsWith(turnPrefix)) {
          return Math.max(0, parseInt(raw.slice(turnPrefix.length), 10) || 0);
        }
        return 0;
      };
      const extraCombatSource = active
        ? Object.values(state.cards).find(
            (c) =>
              c &&
              (c.controllerId === active.id || c.ownerId === active.id) &&
              parseExtraCombatCount(getInternalTagValue(c, 'aurelia_extra_combat')) > 0
          )
        : undefined;
      const dynamicExtraCombatCard =
        !extraCombatSource && active
          ? Object.values(state.cards).find(
              (c) =>
                c &&
                c.ownerId === active.id &&
                (parseInt(getInternalTagValue(c, 'player_extra_combats') ?? '0', 10) || 0) > 0
            )
          : undefined;
      if (extraCombatSource) {
        const rem = parseExtraCombatCount(getInternalTagValue(extraCombatSource, 'aurelia_extra_combat')) - 1;
        if (rem > 0) {
          setInternalTag(extraCombatSource, 'aurelia_extra_combat', `${state.turnNumber}:${rem}`);
        } else {
          removeInternalTag(extraCombatSource, 'aurelia_extra_combat');
        }
        setStep(state, 'beginning_of_combat');
        state.priorityPlayerIndex = state.activePlayerIndex;
        const msg = `${extraCombatSource.card.name} begins an additional combat phase!`;
        events.push(msg);
        appendLog(state, 'combat', msg, {
          actorPlayerId: active?.id,
          cardName: extraCombatSource.card.name,
        });
        if (!fullManual && active && !active.eliminated) {
          fireTriggers(state, 'beginning_of_combat', { actorPlayerId: active.id }, events);
        }
      } else if (dynamicExtraCombatCard) {
        const rem =
          (parseInt(getInternalTagValue(dynamicExtraCombatCard, 'player_extra_combats') ?? '0', 10) || 0) - 1;
        if (rem > 0) {
          setInternalTag(dynamicExtraCombatCard, 'player_extra_combats', String(rem));
        } else {
          removeInternalTag(dynamicExtraCombatCard, 'player_extra_combats');
        }
        setStep(state, 'beginning_of_combat');
        state.priorityPlayerIndex = state.activePlayerIndex;
        const msg = `${active?.name ?? 'Active player'} begins an additional combat phase!`;
        events.push(msg);
        appendLog(state, 'combat', msg, {
          actorPlayerId: active?.id,
          cardName: dynamicExtraCombatCard.card.name,
        });
        if (!fullManual && active && !active.eliminated) {
          fireTriggers(state, 'beginning_of_combat', { actorPlayerId: active.id }, events);
        }
      } else {
        setStep(state, 'postcombat_main');
        state.priorityPlayerIndex = state.activePlayerIndex;
        if (!fullManual && active && !active.eliminated) {
          fireTriggers(state, 'postcombat_main', { actorPlayerId: active.id }, events);
        }
      }
      break;
    }

    case 'postcombat_main': {
      setStep(state, 'end_step');
      state.priorityPlayerIndex = state.activePlayerIndex;
      if (!fullManual && active) {
        handleMonarchEndStepDraw(state, active.id, events);
        fireTriggers(state, 'end_step', { actorPlayerId: active.id }, events);
      }
      break;
    }

    case 'end_step': {
      setStep(state, 'cleanup');
      // Enforce max hand size 7 during cleanup in auto mode (unless player controls Reliquary Tower, etc.)
      if (!fullManual && active && !active.eliminated && !hasUnlimitedHandSize(state, active.id)) {
        const hand = state.zones.hands[active.id] ?? [];
        if (hand.length > 7) {
          const excess = hand.length - 7;
          if (active.isBot) {
            // Bots automatically discard highest-CMC cards down to 7
            const sorted = [...hand].sort(
              (a, b) => (state.cards[b]?.card.cmc ?? 0) - (state.cards[a]?.card.cmc ?? 0)
            );
            for (let i = 0; i < excess; i++) {
              const cid = sorted[i];
              if (cid) moveCardToZone(state, cid, 'graveyard', { events });
            }
            const msg = `${active.name} discards ${excess} card(s) to hand size during cleanup.`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: active.id });
          } else {
            // Human player chooses exact cards to discard down to 7
            state.pendingChoice = {
              id: `choice_cleanup_discard_${state.actionSequence}_${state.turnNumber}`,
              kind: 'discard',
              playerId: active.id,
              prompt: `Cleanup: Discard ${excess} card${excess === 1 ? '' : 's'} to hand size (7).`,
              minSelections: excess,
              maxSelections: excess,
              options: hand.map((id) => ({
                id,
                label: state.cards[id]?.card.name ?? 'Card',
                description: state.cards[id]?.card.typeLine,
                instanceId: id,
              })),
              candidateInstanceIds: [...hand],
            };
            return;
          }
        }
      }
      completeCleanupAndStartNextTurn(state, events);
      break;
    }

    case 'cleanup': {
      completeCleanupAndStartNextTurn(state, events);
      break;
    }
  }
}

function hasFloatingMana(player: PlayerState): boolean {
  return (
    player.manaPool.W > 0 ||
    player.manaPool.U > 0 ||
    player.manaPool.B > 0 ||
    player.manaPool.R > 0 ||
    player.manaPool.G > 0 ||
    player.manaPool.C > 0
  );
}

function hasCyclableCardInHand(state: GameState, playerId: string): boolean {
  const handIds = state.zones.hands[playerId] ?? [];
  return handIds.some((id) => canActivateCycling(state, playerId, id));
}

function hasOwnActiveCreature(state: GameState, playerId: string): boolean {
  return state.zones.battlefield.some((id) => {
    const inst = state.cards[id];
    return Boolean(
      inst &&
        inst.controllerId === playerId &&
        !isPhasedOut(inst) &&
        isActiveCreature(inst, state.turnNumber)
    );
  });
}

function getEffectiveOracleTextForTriggerCheck(inst: CardInstance): string {
  if (
    inst.activeFaceIndex !== undefined &&
    inst.card.cardFaces?.[inst.activeFaceIndex]?.oracleText !== undefined
  ) {
    return inst.card.cardFaces[inst.activeFaceIndex].oracleText ?? '';
  }
  return inst.card.oracleText ?? '';
}

function hasStepTriggerForPlayer(
  state: GameState,
  playerId: string,
  step: Step,
  isActive: boolean
): boolean {
  if (step === 'end_step' && isActive && getMonarch(state) === playerId) {
    return true;
  }

  let pattern: RegExp | null = null;
  if (step === 'upkeep') {
    pattern = isActive
      ? /at the beginning of (?:your|each(?: player's)?) upkeep/i
      : /at the beginning of (?:each(?: (?:other )?player's| opponent's)?|an opponent's) upkeep/i;
  } else if (step === 'draw') {
    pattern = isActive
      ? /at the beginning of (?:your|each(?: player's)?) draw step/i
      : /at the beginning of (?:each(?: (?:other )?player's| opponent's)?|an opponent's) draw step/i;
  } else if (step === 'beginning_of_combat') {
    pattern = isActive
      ? /at the beginning of combat(?:\s+on\s+(?:your|each(?:\s+player's)?)\s+turn|,)/i
      : /at the beginning of combat on (?:each(?: (?:other )?player's| opponent's)?|an opponent's) turn/i;
  } else if (step === 'end_step') {
    pattern = isActive
      ? /at the beginning of (?:your|each|the(?: next)?) end step/i
      : /at the beginning of (?:each(?: (?:other )?player's| opponent's)?|an opponent's) end step/i;
  }

  if (!pattern) return false;

  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || inst.controllerId !== playerId || isPhasedOut(inst) || inst.faceDown) continue;
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    const text = getEffectiveOracleTextForTriggerCheck(inst);
    if (text && pattern.test(text)) {
      return true;
    }
  }
  return false;
}

function hasImmediatePriorityResponse(
  state: GameState,
  player: PlayerState,
  legal: ReturnType<typeof getLegalActions>
): boolean {
  return (
    legal.castableSpellIds.length > 0 ||
    legal.activatablePermanentIds.length > 0 ||
    hasFloatingMana(player) ||
    hasCyclableCardInHand(state, player.id)
  );
}

/**
 * Determine whether an empty Upkeep or Draw step can be safely auto-skipped for `playerId`
 * (when the user has the "Auto-Skip Empty Upkeep & Draw" table preference enabled).
 * Never skips Main, Combat, End Step, stack items, triggers, floating mana, or legal responses.
 */
export function shouldAutoSkipEmptyBeginningStep(state: GameState, playerId: string): boolean {
  if (isFullManualMode(state)) return false;
  if (
    state.status !== 'playing' ||
    state.pendingChoice !== null ||
    Boolean(state.pendingTriggerOrder) ||
    Boolean(state.pendingDamageAssignment)
  ) {
    return false;
  }
  if (state.step !== 'upkeep' && state.step !== 'draw') return false;
  if (state.stack.length > 0) return false;

  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.isBot || player.eliminated || player.holdFullControl) return false;

  const priorityPlayer = state.players[state.priorityPlayerIndex];
  if (priorityPlayer?.id !== playerId) return false;

  const activePlayer = state.players[state.activePlayerIndex];
  const isActive = activePlayer?.id === playerId;
  const legal = getLegalActions(state, playerId);
  if (!legal.hasPriority || !legal.canPassPriority) return false;
  if (hasImmediatePriorityResponse(state, player, legal)) return false;
  if (hasStepTriggerForPlayer(state, playerId, state.step, isActive)) return false;

  return true;
}

/**
 * Determine whether `playerId` (with `autoPass === true` and `holdFullControl === false`)
 * should automatically pass priority in the current step.
 *
 * Guarantees Auto mode ALWAYS stops on meaningful phases:
 * - Active player's Main 1 (`precombat_main`) and Main 2 (`postcombat_main`)
 * - Active player's Combat (`declare_attackers`) when controlling creatures or eligible attackers
 * - Active player's `end_step` when holding playable instants/abilities, cycling, floating mana, or end-step triggers
 * - Defending player's `declare_blockers` when eligible blockers haven't been declared
 * - Any step with playable instants, activatable abilities, cycling, floating mana, matching triggers, or manual stack items
 */
export function shouldAutoPassPriority(
  state: GameState,
  playerId: string,
  options?: { skipEmptyUpkeepDraw?: boolean }
): boolean {
  if (isFullManualMode(state)) return false;
  if (
    state.status !== 'playing' ||
    state.pendingChoice !== null ||
    Boolean(state.pendingTriggerOrder) ||
    Boolean(state.pendingDamageAssignment)
  ) {
    return false;
  }

  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated || !player.autoPass || player.holdFullControl) return false;

  const priorityPlayer = state.players[state.priorityPlayerIndex];
  if (priorityPlayer?.id !== playerId) return false;

  const activePlayer = state.players[state.activePlayerIndex];
  const isActive = activePlayer?.id === playerId;
  const legal = getLegalActions(state, playerId);
  if (!legal.hasPriority || !legal.canPassPriority) return false;

  // Global hard stops: never blow past playable spells, abilities, cycling, floating mana,
  // manual stack items, own triggers on stack, or step-matching triggers on the battlefield.
  if (hasImmediatePriorityResponse(state, player, legal)) return false;
  if (state.stack.some((item) => item.requiresManualResolution || item.automationTier === 'manual')) {
    return false;
  }
  if (state.stack.some((item) => item.kind === 'triggered_ability' && item.controllerId === playerId)) {
    return false;
  }
  if (hasStepTriggerForPlayer(state, playerId, state.step, isActive)) return false;

  if (isActive) {
    // Always stop on Main 1 and Main 2 on your own turn
    if (state.step === 'precombat_main' || state.step === 'postcombat_main') {
      return false;
    }

    // Never auto-pass on your own turn while anything is on the stack
    if (state.stack.length > 0) {
      return false;
    }

    // Respect optional "Auto-Skip Empty Upkeep & Draw" preference when explicitly disabled
    if (
      (state.step === 'upkeep' || state.step === 'draw') &&
      options?.skipEmptyUpkeepDraw === false
    ) {
      return false;
    }

    // Stop on Declare Attackers whenever active player controls creatures or eligible attackers
    if (state.step === 'declare_attackers' && state.combat.attackers.length === 0) {
      if (legal.canAttackIds.length > 0 || hasOwnActiveCreature(state, playerId)) {
        return false;
      }
    }

    return true;
  }

  // Opponent's turn: never auto-pass defending player during declare_blockers with undeclared eligible blockers
  if (
    state.step === 'declare_blockers' &&
    state.combat.attackers.some((a) => a.defendingPlayerId === playerId) &&
    getEligibleBlockers(state, playerId).length > 0 &&
    !hasDefenderDeclaredBlockers(state, playerId)
  ) {
    return false;
  }

  return true;
}

/**
 * Pass priority for `playerId`, automatically skipping any subsequent players with
 * `autoPass === true` and `holdFullControl === false` when `shouldAutoPassPriority` allows it.
 */
function processPassPriority(
  state: GameState,
  playerId: string,
  events: string[]
): { manualAssistNeeded?: EngineStepResult['manualAssistNeeded'] } {
  let manualAssistNeeded: EngineStepResult['manualAssistNeeded'];

  // If a defending player passes priority with an empty stack in declare_blockers without having declared blockers,
  // record their 0-blocker declaration cleanly so multiplayer priority never ping-pongs back to them (CR 509.1).
  if (
    state.step === 'declare_blockers' &&
    state.stack.length === 0 &&
    state.combat.attackers.some((a) => a.defendingPlayerId === playerId) &&
    !hasDefenderDeclaredBlockers(state, playerId)
  ) {
    const defPlayer = state.players.find((p) => p.id === playerId);
    const msg = `${defPlayer?.name ?? playerId} declares no blockers.`;
    events.push(msg);
    appendLog(state, 'combat', msg, { actorPlayerId: playerId });
  }

  if (!state.passedPriorityPlayerIds.includes(playerId)) {
    state.passedPriorityPlayerIds.push(playerId);
  }

  for (let guard = 0; guard < state.players.length + 2; guard++) {
    const alive = getAlivePlayers(state);
    const allPassed = alive.every((p) => state.passedPriorityPlayerIds.includes(p.id));

    if (allPassed) {
      state.passedPriorityPlayerIds = [];
      if (state.stack.length > 0) {
        const topItem = state.stack[state.stack.length - 1];
        if (
          isFullManualMode(state) ||
          (topItem?.kind === 'spell' &&
            topItem.isCopy &&
            !state.cards[topItem.sourceInstanceId] &&
            topItem.card &&
            isCardPermanentFace(topItem.card))
        ) {
          resolveFullManualStackItem(state, { mode: 'resolve' }, events);
        } else {
          const res = resolveTopOfStack(state);
          events.push(...res.events);
          if (res.manualAssistNeeded) manualAssistNeeded = res.manualAssistNeeded;
        }
        if (state.status === 'finished') return { manualAssistNeeded };

        // Active player gets priority after every stack item resolves
        if (state.players[state.activePlayerIndex]?.eliminated) {
          state.activePlayerIndex = getNextAlivePlayerIndex(state, state.activePlayerIndex);
          beginNewTurn(state, events);
        } else {
          state.priorityPlayerIndex = state.activePlayerIndex;
        }
        return { manualAssistNeeded };
      }

      // Stack is empty -> advance step
      advanceToNextStep(state, events);
      return { manualAssistNeeded };
    }

    // Move priority to next non-eliminated player in APNAP order
    const nextIdx = getNextAlivePlayerIndex(state, state.priorityPlayerIndex);
    state.priorityPlayerIndex = nextIdx;
    const nextPlayer = state.players[nextIdx];

    if (!nextPlayer || nextPlayer.eliminated) continue;
    if (state.passedPriorityPlayerIds.includes(nextPlayer.id)) continue;

    // Check unified auto-pass rules (stops on Main 1/2, Combat with creatures/attackers/blockers,
    // End Step triggers/instants, floating mana, cycling, and manual stack items).
    if (shouldAutoPassPriority(state, nextPlayer.id)) {
      if (
        state.step === 'declare_blockers' &&
        state.stack.length === 0 &&
        state.combat.attackers.some((a) => a.defendingPlayerId === nextPlayer.id) &&
        !hasDefenderDeclaredBlockers(state, nextPlayer.id)
      ) {
        const msg = `${nextPlayer.name} declares no blockers.`;
        events.push(msg);
        appendLog(state, 'combat', msg, { actorPlayerId: nextPlayer.id });
      }
      state.passedPriorityPlayerIds.push(nextPlayer.id);
      continue;
    }

    break;
  }

  return { manualAssistNeeded };
}

function executeAutoTap(
  state: GameState,
  player: PlayerState,
  taps: NonNullable<ReturnType<typeof computeAutoTapPlan>>['taps'],
  events: string[]
): void {
  for (const tap of taps) {
    const src = state.cards[tap.instanceId];
    if (!src) continue;
    src.tapped = true;
    if (tap.consumedColors && tap.consumedColors.length > 0) {
      for (const c of tap.consumedColors) {
        if (player.manaPool[c] > 0) {
          player.manaPool[c] -= 1;
        }
      }
    }
    if (tap.bundle) {
      for (const c of tap.bundle) {
        player.manaPool[c] += 1;
      }
    } else {
      player.manaPool[tap.color] += tap.amount;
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
      const dmgRep = applyDamageReplacements(
        state,
        src.instanceId,
        { kind: 'player', id: player.id },
        tap.painDamage,
        false
      );
      if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
        const lifeRep = applyLifeChangeReplacements(state, player.id, -dmgRep.finalAmount);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          player.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, player.id, lifeRep.finalDelta);
          if (lifeRep.finalDelta < 0) {
            fireTriggers(
              state,
              'lose_life',
              { actorPlayerId: player.id, xValue: Math.abs(lifeRep.finalDelta) },
              events
            );
          }
        }
        events.push(`${src.card.name} deals ${dmgRep.finalAmount} damage to ${player.name}.`);
      }
    }
    fireTriggers(
      state,
      'tap_for_mana',
      { sourceInstanceId: src.instanceId, actorPlayerId: player.id },
      events
    );
  }
  if (taps.length > 0) {
    events.push(`${player.name} taps ${taps.length} mana source(s).`);
  }
}

/**
 * Inspect newly-added simultaneous triggered abilities at the top of `state.stack` after an action
 * (CR 117.5 / CR 603.3b). If NO living non-bot player with `manualTriggerOrdering === true` controls
 * 2+ triggers in the batch, leaves `state.stack` 100% untouched (zero regression for default/bot games).
 *
 * Strict mutual exclusion with `state.pendingChoice`: if a `PendingChoice` (e.g. cast-time modal/target
 * or ETB target choice like Agent of Treachery + Panharmonicon) is active, defers trigger ordering via
 * `state.pendingChoice.deferredTriggerOrderIds` until `RESOLVE_CHOICE` clears `pendingChoice` so stack
 * items are NEVER spliced away from an active targeting choice!
 */
function finalizePendingTriggerOrder(
  state: GameState,
  preActionStackIds: Set<string>,
  events: string[]
): void {
  if (state.status !== 'playing' || isFullManualMode(state) || state.pendingTriggerOrder) {
    return;
  }

  let tailStart = state.stack.length;
  while (tailStart > 0) {
    const item = state.stack[tailStart - 1];
    if (item.kind !== 'triggered_ability' || preActionStackIds.has(item.id)) {
      break;
    }
    tailStart -= 1;
  }

  const newCount = state.stack.length - tailStart;
  if (newCount < 2) return;

  const newTriggers = state.stack.slice(tailStart);
  const countByController = new Map<string, number>();
  for (const item of newTriggers) {
    countByController.set(item.controllerId, (countByController.get(item.controllerId) ?? 0) + 1);
  }

  const needsPrompt = Array.from(countByController.entries()).some(([ctrlId, count]) => {
    if (count < 2) return false;
    const player = state.players.find((p) => p.id === ctrlId);
    return Boolean(player && !player.eliminated && !player.isBot && player.manualTriggerOrdering);
  });
  if (!needsPrompt) return;

  // Mutual exclusion: keep items on `state.stack` while a PendingChoice is active (CR 601.2c -> 603.3)
  if (state.pendingChoice !== null) {
    const existing = state.pendingChoice.deferredTriggerOrderIds ?? [];
    const merged = Array.from(new Set([...existing, ...newTriggers.map((t) => t.id)]));
    state.pendingChoice.deferredTriggerOrderIds = merged;
    return;
  }

  // Remove the newly-added trigger tail and re-flush in strict APNAP order
  state.stack.splice(tailStart);
  const apnapQueue: StackItem[] = [];
  const seenControllers = new Set<string>();
  const playerCount = state.players.length;
  for (let offset = 0; offset < playerCount; offset++) {
    const pIdx = (state.activePlayerIndex + offset) % playerCount;
    const p = state.players[pIdx];
    if (!p) continue;
    seenControllers.add(p.id);
    for (const item of newTriggers) {
      if (item.controllerId === p.id) {
        apnapQueue.push(item);
      }
    }
  }
  for (const item of newTriggers) {
    if (!seenControllers.has(item.controllerId)) {
      apnapQueue.push(item);
    }
  }

  flushTriggerQueueAPNAP(state, apnapQueue, events);
}

/** Auto-flush `state.pendingTriggerOrder` immediately in default APNAP order (bot / preference fallback). */
function autoFlushPendingTriggerOrder(state: GameState, events: string[]): void {
  const pending = state.pendingTriggerOrder;
  if (!pending) return;
  state.pendingTriggerOrder = undefined;
  const ctrl = state.players.find((p) => p.id === pending.controllerId);
  if (ctrl && !ctrl.eliminated) {
    for (const item of pending.items) {
      state.stack.push(item);
    }
  }
  if (pending.remainingQueue && pending.remainingQueue.length > 0) {
    flushTriggerQueueAPNAP(state, pending.remainingQueue, events);
  }
}

/** Drain ALL pending simultaneous triggers (including remainingQueue) onto the stack without prompting again. */
function flushAllPendingTriggerOrders(state: GameState, events: string[]): void {
  while (state.pendingTriggerOrder) {
    const pending = state.pendingTriggerOrder;
    state.pendingTriggerOrder = undefined;
    const ctrl = state.players.find((p) => p.id === pending.controllerId);
    if (ctrl && !ctrl.eliminated) {
      for (const item of pending.items) {
        state.stack.push(item);
      }
    }
    if (pending.remainingQueue && pending.remainingQueue.length > 0) {
      for (const item of pending.remainingQueue) {
        const owner = state.players.find((p) => p.id === item.controllerId);
        if (owner && !owner.eliminated) {
          state.stack.push(item);
        }
      }
    }
  }
  if (events.length < 0) return;
}

/** Auto-resolve `state.pendingDamageAssignment` using engine default assignments (bot / preference fallback). */
function autoResolvePendingDamageAssignment(state: GameState, events: string[]): void {
  const pending = state.pendingDamageAssignment;
  if (!pending) return;
  state.pendingDamageAssignment = undefined;
  const map = new Map<string, CombatDamageAssignment>();
  for (const atkInfo of pending.attackers) {
    map.set(atkInfo.attackerId, atkInfo.defaultAssignment);
  }
  resolveCombatDamage(state, pending.isFirstStrikeStep, events, map);
  if (state.status === 'playing') {
    if (state.players[state.activePlayerIndex]?.eliminated) {
      state.activePlayerIndex = getNextAlivePlayerIndex(state, state.activePlayerIndex);
      beginNewTurn(state, events);
    } else {
      state.priorityPlayerIndex = state.activePlayerIndex;
    }
    state.passedPriorityPlayerIds = [];
  }
}

/**
 * Reconcile an active `pendingDamageAssignment` after a defender concedes or a manual/sandbox board mutation
 * removes/changes blockers or attackers. Replaces with recomputed metadata if multi-blocked attackers remain,
 * or clears and immediately resolves remaining combat damage if none remain!
 */
function reconcilePendingDamageAssignment(state: GameState, events: string[]): void {
  if (state.status !== 'playing' || !state.pendingDamageAssignment) return;
  const wasFS = state.pendingDamageAssignment.isFirstStrikeStep;
  const recomputed = buildPendingDamageAssignment(state, wasFS);
  if (recomputed) {
    state.pendingDamageAssignment = recomputed;
    return;
  }
  state.pendingDamageAssignment = undefined;
  const inDamageStep = state.step === 'first_strike_damage' || state.step === 'combat_damage';
  const damageAlreadyDoneForThisStep = wasFS && state.combat.damageAssigned;
  if (
    inDamageStep &&
    state.combat.active &&
    state.combat.attackers.length > 0 &&
    !damageAlreadyDoneForThisStep
  ) {
    resolveCombatDamage(state, wasFS, events);
    if (state.status === 'playing') {
      if (state.players[state.activePlayerIndex]?.eliminated) {
        state.activePlayerIndex = getNextAlivePlayerIndex(state, state.activePlayerIndex);
        beginNewTurn(state, events);
      } else {
        state.priorityPlayerIndex = state.activePlayerIndex;
      }
      state.passedPriorityPlayerIds = [];
    }
  }
}

/**
 * Pure, deterministic state transition reducer.
 * Never mutates the input `state`; returns `{ state: nextState, ok, error?, events, manualAssistNeeded? }`.
 */
export function applyAction(state: GameState, action: GameAction): EngineStepResult {
  if (action.type === 'TABLE_ARROW') {
    return { state, ok: true, events: [] };
  }
  const res = applyActionCore(state, action);
  if (res.ok) {
    syncStaticRevealState(res.state);
  }
  return res;
}

function applyActionCore(state: GameState, action: GameAction): EngineStepResult {
  const next = deepCloneState(state);
  const events: string[] = [];
  const preActionStackIds = new Set(next.stack.map((s) => s.id));

  const fail = (error: string): EngineStepResult => ({
    state,
    ok: false,
    error,
    events: [],
  });

  const finish = (manualAssistNeeded?: EngineStepResult['manualAssistNeeded']): EngineStepResult => {
    finalizePendingTriggerOrder(next, preActionStackIds, events);
    if (next.status === 'playing') {
      checkWinCondition(next, events);
    }
    if (next.status === 'playing') {
      if (next.pendingChoice) {
        const choiceOwner = next.players.find((pl) => pl.id === next.pendingChoice?.playerId);
        if (!choiceOwner || choiceOwner.eliminated) {
          next.pendingChoice = null;
        }
      }
      if (
        next.players[next.activePlayerIndex]?.eliminated &&
        next.stack.length === 0 &&
        !next.pendingChoice &&
        !next.pendingDamageAssignment &&
        !next.pendingTriggerOrder
      ) {
        next.activePlayerIndex = getNextAlivePlayerIndex(next, next.activePlayerIndex);
        beginNewTurn(next, events);
      }
      if (next.status === 'playing' && next.players[next.priorityPlayerIndex]?.eliminated) {
        next.priorityPlayerIndex = getNextAlivePlayerIndex(next, next.priorityPlayerIndex);
      }
    }
    return {
      state: next,
      ok: true,
      events,
      ...(manualAssistNeeded ? { manualAssistNeeded } : {}),
    };
  };

  // Always allow chat and undo response / toggle controls cleanly
  if (action.type === 'SEND_CHAT') {
    const sender = next.players.find((p) => p.id === action.playerId);
    const cleaned = (action.message ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 500);
    if (!cleaned) return fail('Chat message cannot be empty.');
    next.actionSequence += 1;
    const msg = `${sender?.name ?? action.playerId}: ${cleaned}`;
    appendLog(next, 'chat', msg, { actorPlayerId: action.playerId });
    return { state: next, ok: true, events: [msg] };
  }

  if (action.type === 'SYSTEM_PLAYER_PRESENCE') {
    const target = next.players.find((p) => p.id === action.targetPlayerId);
    const displayName = (action.playerName ?? target?.name ?? action.targetPlayerId)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 60);
    if (!displayName) return fail('Player name cannot be empty.');
    next.actionSequence += 1;
    const msg =
      action.status === 'left'
        ? `${displayName} left the game.`
        : `${displayName} rejoined the game.`;
    appendLog(next, 'system', msg, { actorPlayerId: action.targetPlayerId });
    return { state: next, ok: true, events: [msg] };
  }

  if (action.type === 'TOGGLE_AUTO_PASS') {
    const p = next.players.find((pl) => pl.id === action.playerId);
    if (!p) return fail('Player not found.');
    p.autoPass = action.enabled !== undefined ? action.enabled : !p.autoPass;
    next.actionSequence += 1;
    return { state: next, ok: true, events: [`${p.name} auto-pass: ${p.autoPass ? 'ON' : 'OFF'}`] };
  }

  if (action.type === 'TOGGLE_FULL_CONTROL') {
    const p = next.players.find((pl) => pl.id === action.playerId);
    if (!p) return fail('Player not found.');
    p.holdFullControl = action.enabled !== undefined ? action.enabled : !p.holdFullControl;
    next.actionSequence += 1;
    return {
      state: next,
      ok: true,
      events: [`${p.name} full control: ${p.holdFullControl ? 'ON' : 'OFF'}`],
    };
  }

  if (action.type === 'SET_PLAYER_PREFERENCES') {
    const p = next.players.find((pl) => pl.id === action.playerId);
    if (!p) return fail('Player not found.');
    const changes: string[] = [];
    if (action.manualTriggerOrdering !== undefined) {
      p.manualTriggerOrdering = Boolean(action.manualTriggerOrdering);
      changes.push(`manual trigger ordering: ${p.manualTriggerOrdering ? 'ON' : 'OFF'}`);
    }
    if (action.manualCombatDamageAssignment !== undefined) {
      p.manualCombatDamageAssignment = Boolean(action.manualCombatDamageAssignment);
      changes.push(`manual combat damage: ${p.manualCombatDamageAssignment ? 'ON' : 'OFF'}`);
    }
    next.actionSequence += 1;
    // Prevent deadlocks if a player toggles manual prompts OFF while currently holding one
    if (
      action.manualTriggerOrdering === false &&
      next.pendingTriggerOrder?.controllerId === p.id
    ) {
      autoFlushPendingTriggerOrder(next, events);
    }
    if (
      action.manualCombatDamageAssignment === false &&
      next.pendingDamageAssignment?.playerId === p.id
    ) {
      autoResolvePendingDamageAssignment(next, events);
      finalizePendingTriggerOrder(next, preActionStackIds, events);
    }
    if (changes.length > 0) {
      events.push(`${p.name} updated preferences (${changes.join(', ')}).`);
    }
    return { state: next, ok: true, events };
  }

  if (action.type === 'SET_CUSTOM_GROUP') {
    const card = next.cards[action.instanceId];
    if (!card) return fail('Card not found.');
    card.customGroup = action.customGroup ? action.customGroup.trim().slice(0, 40) : undefined;
    next.actionSequence += 1;
    const msg = card.customGroup
      ? `${card.card.name} grouped under "${card.customGroup}".`
      : `${card.card.name} removed from custom group.`;
    appendLog(next, 'manual', msg, {
      actorPlayerId: action.playerId,
      cardName: card.card.name,
      instanceId: card.instanceId,
      isManualOverride: true,
    });
    return { state: next, ok: true, events: [msg] };
  }

  if (action.type === 'REQUEST_UNDO') {
    if (!next.settings.allowUndo) {
      return fail('Undo is disabled in game settings.');
    }
    if (next.pendingChoice !== null) {
      return fail('Resolve the active pending choice before requesting undo.');
    }
    const history = next.undoHistory ?? [];
    if (history.length === 0) {
      return fail('No previous state available to undo.');
    }
    const targetSnap =
      action.targetSequence !== undefined
        ? history.find((s) => s.sequence === action.targetSequence)
        : history[history.length - 1];
    if (!targetSnap) {
      return fail('Requested undo snapshot was not found.');
    }
    const requester = next.players.find((p) => p.id === action.playerId);
    const hostPlayer = next.players[0];
    next.actionSequence += 1;
    next.pendingChoice = {
      id: `choice_undo_${next.actionSequence}`,
      kind: 'undo_approval',
      playerId: hostPlayer.id,
      prompt: `${requester?.name ?? action.playerId} requested Undo to "${targetSnap.label}"${action.reason ? ` (${action.reason})` : ''}.`,
      minSelections: 1,
      maxSelections: 1,
      options: [
        { id: 'approve', label: 'Approve Undo' },
        { id: 'deny', label: 'Deny Undo' },
      ],
      undoRequest: {
        requestedByPlayerId: action.playerId,
        targetSequence: targetSnap.sequence,
        reason: action.reason,
        approvals: {},
      },
    };
    const msg = `${requester?.name ?? action.playerId} requested an undo.`;
    events.push(msg);
    appendLog(next, 'undo', msg, { actorPlayerId: action.playerId });
    return { state: next, ok: true, events };
  }

  if (action.type === 'RESPOND_UNDO') {
    const choice = next.pendingChoice;
    if (!choice || choice.kind !== 'undo_approval' || choice.id !== action.choiceId) {
      return fail('No matching undo approval request is pending.');
    }
    if (action.playerId !== choice.playerId) {
      return fail('Only the room host can approve or deny an undo request.');
    }
    const req = choice.undoRequest;
    if (!req) return fail('Malformed undo request.');

    if (!action.approved) {
      next.pendingChoice = null;
      next.actionSequence += 1;
      const msg = 'Undo request was denied.';
      events.push(msg);
      appendLog(next, 'undo', msg, { actorPlayerId: action.playerId });
      return { state: next, ok: true, events };
    }

    const history = next.undoHistory ?? [];
    const snapIdx = history.findIndex((s) => s.sequence === req.targetSequence);
    if (snapIdx === -1) return fail('Undo snapshot no longer available.');

    const restored = JSON.parse(history[snapIdx].serializedState) as GameState;
    restored.undoHistory = history.slice(0, snapIdx);
    restored.pendingChoice = null;
    restored.actionSequence = next.actionSequence + 1;
    const msg = `Undo approved: rolled back to "${history[snapIdx].label}".`;
    events.push(msg);
    appendLog(restored, 'undo', msg, { actorPlayerId: action.playerId });
    return { state: restored, ok: true, events };
  }

  if (next.status === 'finished') {
    return fail('Game has already finished.');
  }

  // Handle ORDER_TRIGGERS (MTG Arena APNAP simultaneous trigger ordering)
  if (action.type === 'ORDER_TRIGGERS') {
    if (next.pendingChoice !== null) {
      return fail(`Pending choice (${next.pendingChoice.kind}) must be resolved before ordering triggers.`);
    }
    const pending = next.pendingTriggerOrder;
    if (!pending) {
      return fail('No pending simultaneous trigger ordering to resolve.');
    }
    if (action.playerId !== pending.controllerId) {
      return fail('Only the controller of these simultaneous triggers may order them.');
    }

    let orderedItems: StackItem[] = [];
    if (action.autoOrder) {
      orderedItems = [...pending.items];
    } else {
      if (!Array.isArray(action.orderedItemIds) || action.orderedItemIds.length !== pending.items.length) {
        return fail(
          `Must specify an exact ordering of all ${pending.items.length} simultaneous triggers.`
        );
      }
      const itemById = new Map<string, StackItem>(pending.items.map((item) => [item.id, item]));
      const seen = new Set<string>();
      for (const id of action.orderedItemIds) {
        if (seen.has(id)) {
          return fail(`Duplicate trigger ID in trigger order: ${id}.`);
        }
        const item = itemById.get(id);
        if (!item) {
          return fail(`Unknown trigger ID in trigger order: ${id}.`);
        }
        seen.add(id);
        orderedItems.push(item);
      }
    }

    const ctrl = next.players.find((p) => p.id === pending.controllerId);
    recordUndoSnapshot(next, `${ctrl?.name ?? pending.controllerId} orders triggers`);
    next.actionSequence += 1;
    next.pendingTriggerOrder = undefined;

    for (const item of orderedItems) {
      next.stack.push(item);
    }

    const firstToResolve = orderedItems[orderedItems.length - 1]?.cardName ?? 'Trigger';
    const lastToResolve = orderedItems[0]?.cardName ?? 'Trigger';
    const msg = `${ctrl?.name ?? pending.controllerId} orders ${orderedItems.length} simultaneous triggers (resolves first: ${firstToResolve}; resolves last: ${lastToResolve}).`;
    events.push(msg);
    appendLog(next, 'ability', msg, { actorPlayerId: pending.controllerId });

    if (pending.remainingQueue && pending.remainingQueue.length > 0) {
      flushTriggerQueueAPNAP(next, pending.remainingQueue, events);
    }

    next.passedPriorityPlayerIds = [];
    return { state: next, ok: true, events };
  }

  // Handle ASSIGN_COMBAT_DAMAGE (MTG Arena multi-blocker combat damage assignment stepper)
  if (action.type === 'ASSIGN_COMBAT_DAMAGE') {
    if (next.pendingChoice !== null) {
      return fail(`Pending choice (${next.pendingChoice.kind}) must be resolved before assigning combat damage.`);
    }
    const pending = next.pendingDamageAssignment;
    if (!pending) {
      return fail('No pending combat damage assignment to resolve.');
    }
    if (action.playerId !== pending.playerId) {
      return fail('Only the attacking player may assign combat damage.');
    }

    const submitted = action.useDefault
      ? pending.attackers.map((a) => a.defaultAssignment)
      : action.assignments;
    const validation = validateCombatDamageAssignment(next, pending, submitted);
    if (!validation.ok) {
      return fail(validation.error ?? 'Invalid combat damage assignment.');
    }

    const attackerPlayer = next.players.find((p) => p.id === pending.playerId);
    recordUndoSnapshot(next, `${attackerPlayer?.name ?? pending.playerId} assigns combat damage`);
    next.actionSequence += 1;
    next.pendingDamageAssignment = undefined;

    const assignmentMap = new Map<string, CombatDamageAssignment>();
    for (const asgn of submitted) {
      assignmentMap.set(asgn.attackerId, asgn);
    }

    resolveCombatDamage(next, pending.isFirstStrikeStep, events, assignmentMap);

    if (next.status === 'playing') {
      if (next.players[next.activePlayerIndex]?.eliminated) {
        next.activePlayerIndex = getNextAlivePlayerIndex(next, next.activePlayerIndex);
        beginNewTurn(next, events);
      } else {
        next.priorityPlayerIndex = next.activePlayerIndex;
      }
      next.passedPriorityPlayerIds = [];
    }

    return finish();
  }

  // Handle RESOLVE_CHOICE when a pendingChoice is active
  if (action.type === 'RESOLVE_CHOICE') {
    const choice = next.pendingChoice;
    if (!choice || choice.id !== action.choiceId) {
      return fail('No matching pending choice found.');
    }
    if (choice.playerId !== action.playerId) {
      return fail('Only the prompted player can resolve this choice.');
    }

    // Undo approval routed through RESOLVE_CHOICE
    if (choice.kind === 'undo_approval') {
      const approved =
        action.approved !== undefined
          ? action.approved
          : (action.selectedIds ?? []).includes('approve');
      return applyAction(state, {
        type: 'RESPOND_UNDO',
        playerId: action.playerId,
        choiceId: action.choiceId,
        approved,
      });
    }

    recordUndoSnapshot(next, `Resolve choice: ${choice.kind}`);
    next.actionSequence += 1;
    const selected = action.selectedIds ?? [];
    const deferredTriggerOrderIds = choice.deferredTriggerOrderIds ?? [];

    switch (choice.kind) {
      case 'targeting': {
        if (selected.length < choice.minSelections || selected.length > choice.maxSelections) {
          return fail(`Select between ${choice.minSelections} and ${choice.maxSelections} target(s).`);
        }
        const stackItem = next.stack.find((s) => s.id === choice.stackItemId);
        if (stackItem) {
          const targets: TargetRef[] = [];
          for (const selId of selected) {
            const opt = choice.options.find((o) => o.id === selId);
            if (opt?.target) targets.push(opt.target);
          }
          stackItem.targets = targets;
          for (const ref of targets) {
            if (ref.type === 'card' && next.cards[ref.instanceId]?.zone === 'battlefield') {
              fireTriggers(
                next,
                'becomes_target',
                { sourceInstanceId: ref.instanceId, actorPlayerId: choice.playerId },
                events
              );
            }
          }
          fireVadmirCrimeTriggers(next, choice.playerId, targets, events);
        }
        next.pendingChoice = null;
        events.push(`Targets chosen for ${choice.cardName ?? 'spell'}.`);
        break;
      }

      case 'scry': {
        const candidates = choice.candidateInstanceIds ?? [];
        const candidateSet = new Set(candidates);
        const bottomIds = action.scryBottomIds ?? selected;
        const topIds =
          action.scryTopOrderIds ?? candidates.filter((id) => !bottomIds.includes(id));

        // Strictly validate that topIds + bottomIds form a duplicate-free partition of candidates
        const combined = [...topIds, ...bottomIds];
        const uniqueCombined = new Set(combined);
        if (
          combined.length !== candidates.length ||
          uniqueCombined.size !== candidates.length ||
          combined.some((id) => !candidateSet.has(id))
        ) {
          return fail('Scry/Surveil selection must partition the exact revealed top cards with no duplicates.');
        }

        const isSurveil = choice.id.startsWith('choice_surveil');
        const lib = next.zones.libraries[choice.playerId] ?? [];
        for (const id of candidates) {
          const idx = lib.indexOf(id);
          if (idx !== -1) lib.splice(idx, 1);
          const c = next.cards[id];
          if (c) {
            c.revealedTo = undefined;
            c.revealedToAll = false;
            c.visibleToPlayerIds = undefined;
            removeInternalTag(c, 'static_top_reveal');
          }
        }
        for (let i = topIds.length - 1; i >= 0; i--) {
          lib.unshift(topIds[i]);
        }
        if (isSurveil) {
          // CR 701.42: Surveil puts rejected cards into graveyard (NOT bottom of library!)
          for (const id of bottomIds) {
            moveCardToZone(next, id, 'graveyard', { events });
          }
          events.push(`Surveil complete (${topIds.length} top, ${bottomIds.length} graveyard).`);
        } else {
          for (const id of bottomIds) {
            lib.push(id);
          }
          events.push(`Scry complete (${topIds.length} top, ${bottomIds.length} bottom).`);
        }
        next.pendingChoice = null;

        // Execute deferred post-scry/post-surveil draw (e.g. Opt: Scry 1, THEN draw 1 — zero duplication!)
        const drawMatch = choice.id.match(/_draw(\d+)_/);
        if (drawMatch) {
          const drawAmt = parseInt(drawMatch[1], 10);
          if (drawAmt > 0) {
            drawCardsForPlayer(next, choice.playerId, drawAmt, events);
          }
        }
        break;
      }

      case 'tutor': {
        const chosenId = selected[0];
        if (chosenId && (next.zones.libraries[choice.playerId] ?? []).includes(chosenId)) {
          const toBattlefield = /battlefield/i.test(choice.prompt);
          const toTop = /top_of_library/i.test(choice.prompt);
          if (toTop) {
            shufflePlayerLibrary(next, choice.playerId);
            moveCardToZone(next, chosenId, 'library', {
              toOwnerId: choice.playerId,
              position: 'top',
              revealTo: choice.revealTutoredCard ? ['all'] : undefined,
              events,
            });
          } else if (toBattlefield) {
            const foundCard = next.cards[chosenId];
            let entersTapped = /\btapped\b/i.test(choice.prompt);
            if (foundCard) {
              foundCard.controllerId = choice.playerId;
              const tappedEval = evaluateEnteredTapped(next, chosenId);
              if (tappedEval.entersTapped && !tappedEval.hasAmuletOfVigor) {
                entersTapped = true;
              }
            }
            moveCardToZone(next, chosenId, 'battlefield', {
              toOwnerId: choice.playerId,
              tapped: entersTapped,
              events,
              onEnteredBattlefield: (enteredId) => {
                fireTriggers(
                  next,
                  'etb',
                  { sourceInstanceId: enteredId, actorPlayerId: choice.playerId },
                  events
                );
                const enteredCard = next.cards[enteredId];
                if (enteredCard && isLand(enteredCard.card)) {
                  fireTriggers(
                    next,
                    'landfall',
                    { sourceInstanceId: enteredId, actorPlayerId: choice.playerId },
                    events
                  );
                }
              },
            });
            shufflePlayerLibrary(next, choice.playerId);
          } else {
            moveCardToZone(next, chosenId, 'hand', {
              toOwnerId: choice.playerId,
              revealTo: choice.revealTutoredCard ? ['all'] : undefined,
              events,
            });
            shufflePlayerLibrary(next, choice.playerId);
          }
          events.push(`Found card with ${choice.cardName ?? 'tutor'} and shuffled library.`);
        } else {
          shufflePlayerLibrary(next, choice.playerId);
          events.push(`Declined tutor search and shuffled library.`);
        }
        next.pendingChoice = null;
        break;
      }

      case 'discard': {
        if (selected.length < choice.minSelections || selected.length > choice.maxSelections) {
          return fail(`You must discard exactly ${choice.minSelections} card(s).`);
        }
        const hand = next.zones.hands[choice.playerId] ?? [];
        for (const id of selected) {
          if (!hand.includes(id)) {
            return fail('Selected discard card is not in your hand.');
          }
        }
        for (const id of selected) {
          moveCardToZone(next, id, 'graveyard', { events });
          fireTriggers(next, 'discard', { sourceInstanceId: id, actorPlayerId: choice.playerId }, events);
        }
        next.pendingChoice = null;
        events.push(`Discarded ${selected.length} card(s).`);
        if (next.step === 'cleanup') {
          completeCleanupAndStartNextTurn(next, events);
        }
        break;
      }

      case 'commander_zone_replacement': {
        const cmdId = choice.sourceInstanceId;
        if (cmdId && next.cards[cmdId]) {
          const moveToCmd = selected.includes('command_zone') || action.approved === true;
          if (moveToCmd) {
            moveCardToZone(next, cmdId, 'command', { skipCommanderReplacement: true, events });
            events.push(`${next.cards[cmdId].card.name} moved to Command Zone.`);
          }
        }
        next.pendingChoice = null;
        break;
      }

      case 'mulligan_bottom': {
        if (choice.id.startsWith('choice_brainstorm_top_')) {
          if (selected.length < choice.minSelections || selected.length > choice.maxSelections) {
            return fail(`Brainstorm requires putting ${choice.minSelections} card(s) on top of your library.`);
          }
          const hand = next.zones.hands[choice.playerId] ?? [];
          const uniqueSel = new Set(selected);
          if (uniqueSel.size !== selected.length || selected.some((id) => !hand.includes(id))) {
            return fail('Selected Brainstorm cards must be distinct cards in your hand.');
          }
          // Put selected cards on top of library in reverse so selected[0] is on top
          for (let i = selected.length - 1; i >= 0; i--) {
            moveCardToZone(next, selected[i], 'library', {
              position: 'top',
              skipCommanderReplacement: true,
              events,
            });
          }
          next.pendingChoice = null;
          events.push(`Put ${selected.length} card(s) on top of library (Brainstorm).`);
          break;
        }
        next.pendingChoice = null;
        events.push(`Resolved choice (${choice.kind}).`);
        break;
      }

      case 'modal': {
        if (selected.length < choice.minSelections || selected.length > choice.maxSelections) {
          return fail(
            `Must select between ${choice.minSelections} and ${choice.maxSelections} mode(s).`
          );
        }
        const validOptionIds = new Set(choice.options.map((o) => o.id));
        if (selected.some((sid) => !validOptionIds.has(sid))) {
          return fail('Selected mode option is invalid.');
        }

        // Hylda of the Icy Crown triggered modal choice (pay {1} -> 4/4 Elemental / +1/+1 counters / scry 2 + draw 1 / decline)
        if (choice.id.startsWith('choice_hylda_')) {
          const pickedMode = selected[0];
          const pHylda = next.players.find((pl) => pl.id === choice.playerId);
          next.pendingChoice = null;
          if (!pHylda || pickedMode === 'mode_decline') {
            events.push(`${pHylda?.name ?? choice.playerId} declines Hylda of the Icy Crown's trigger.`);
            break;
          }
          const oneMana = parseManaCost('{1}');
          const plan = computeAutoTapPlan(next, pHylda.id, oneMana, 0, 0);
          if (!plan) {
            events.push(`${pHylda.name} cannot pay {1} for Hylda of the Icy Crown.`);
            break;
          }
          executeAutoTap(next, pHylda, plan.taps, events);
          const rem = payManaCost(pHylda.manaPool, oneMana, 0, 0);
          if (rem) pHylda.manaPool = rem;
          if (pickedMode === 'mode_0') {
            const tokId = `tok_hylda_${next.actionSequence}_${Object.keys(next.cards).length}`;
            next.cards[tokId] = createTokenCardInstance({
              instanceId: tokId,
              controllerId: pHylda.id,
              name: 'Elemental',
              power: 4,
              toughness: 4,
              colors: ['W', 'U'],
              typeLine: 'Token Creature — Elemental',
              turnNumber: next.turnNumber,
            });
            next.zones.battlefield.push(tokId);
            fireTriggers(next, 'etb', { sourceInstanceId: tokId, actorPlayerId: pHylda.id }, events);
            events.push(`${pHylda.name} pays {1} for Hylda and creates a 4/4 white and blue Elemental token.`);
          } else if (pickedMode === 'mode_1') {
            for (const bfId of next.zones.battlefield) {
              const c = next.cards[bfId];
              if (!c || isPhasedOut(c) || c.controllerId !== pHylda.id || !isCreature(c.card)) continue;
              const rep = applyCounterReplacements(next, bfId, '+1/+1', 1, 'effect', { actingPlayerId: pHylda.id });
              if (rep.finalAmount > 0) {
                c.counters['+1/+1'] = (c.counters['+1/+1'] ?? 0) + rep.finalAmount;
                fireTriggers(next, 'counters_put', { sourceInstanceId: bfId, actorPlayerId: pHylda.id, counterType: '+1/+1' }, events);
              }
            }
            events.push(`${pHylda.name} pays {1} for Hylda and puts a +1/+1 counter on each creature they control.`);
          } else if (pickedMode === 'mode_2') {
            const lib = next.zones.libraries[pHylda.id] ?? [];
            const topCards = lib.slice(0, Math.min(2, lib.length));
            if (topCards.length > 0 && !next.pendingChoice) {
              next.pendingChoice = {
                id: `choice_scry_draw1_${next.actionSequence}_${next.log.length}`,
                kind: 'scry',
                playerId: pHylda.id,
                prompt: 'Hylda Scry 2 (then draw a card): Choose cards to put on the bottom of your library.',
                sourceInstanceId: choice.sourceInstanceId,
                cardName: 'Hylda of the Icy Crown',
                minSelections: 0,
                maxSelections: topCards.length,
                options: topCards.map((id) => ({
                  id,
                  label: next.cards[id]?.card.name ?? 'Card',
                  description: next.cards[id]?.card.typeLine,
                  instanceId: id,
                })),
                candidateInstanceIds: topCards,
              };
            } else {
              drawCardsForPlayer(next, pHylda.id, 1, events);
            }
            events.push(`${pHylda.name} pays {1} for Hylda (Scry 2, then draw a card).`);
          }
          break;
        }

        const stackItem = next.stack.find((s) => s.id === choice.stackItemId);
        const modalSpecForChoice = stackItem?.card
          ? parseModalChoices(stackItem.card.oracleText ?? '', stackItem.card.typeLine)
          : null;
        if (!modalSpecForChoice?.allowDuplicates && new Set(selected).size !== selected.length) {
          return fail('Duplicate mode selections are not allowed.');
        }

        const chosenIndices = selected
          .map((sid) => {
            const m = sid.match(/^mode_(\d+)/) ?? sid.match(/(\d+)$/);
            return m ? parseInt(m[1], 10) : NaN;
          })
          .filter((n) => !Number.isNaN(n));

        let nextCompiledEffects = stackItem?.compiledEffects;
        let modalLegalTargets: TargetRef[] = [];
        let needsModalTarget = false;
        if (stackItem && stackItem.card && chosenIndices.length > 0) {
          const modeClauses = getSelectedModeClauses(stackItem.card.oracleText ?? '', chosenIndices);
          if (modeClauses.length > 0) {
            // CR 601.2c: Validate EVERY chosen mode has legal targets before committing modal selection!
            for (const clause of modeClauses) {
              const singleModeEffects = compileModalModeClauses(stackItem.card, [clause]);
              const reqSingle = getRequiredTargetKind(singleModeEffects);
              if (reqSingle && stackItem.targets.length === 0) {
                const legalForClause = getLegalTargetsForKind(
                  next,
                  choice.playerId,
                  reqSingle,
                  undefined,
                  stackItem.id
                );
                if (legalForClause.length === 0) {
                  return fail(`Selected mode for ${stackItem.cardName} has no legal targets.`);
                }
                if (!needsModalTarget) {
                  modalLegalTargets = legalForClause;
                  needsModalTarget = true;
                }
              }
            }
            const compiledModeEffs = compileModalModeClauses(stackItem.card, modeClauses);
            const hasManualFallback = compiledModeEffs.some((e) => e.actions.some((a) => a.type === 'manual_fallback'));
            const origIsScripted =
              stackItem.automationTier === 'scripted' &&
              Boolean(stackItem.compiledEffects?.some((e) => e.timing === 'spell_resolution'));
            if (!hasManualFallback || !origIsScripted) {
              nextCompiledEffects = compiledModeEffs;
            }
          }
        }

        // Fallback single-effect target check if mode clauses were not separately compiled
        if (stackItem && nextCompiledEffects && stackItem.targets.length === 0 && !needsModalTarget) {
          const reqModeTarget = getRequiredTargetKind(nextCompiledEffects);
          if (reqModeTarget) {
            modalLegalTargets = getLegalTargetsForKind(
              next,
              choice.playerId,
              reqModeTarget,
              undefined,
              stackItem.id
            );
            if (modalLegalTargets.length === 0) {
              return fail(`Selected mode for ${stackItem.cardName} has no legal targets.`);
            }
            needsModalTarget = true;
          }
        }

        if (stackItem) {
          stackItem.chosenModes = chosenIndices;
          if (nextCompiledEffects) {
            stackItem.compiledEffects = nextCompiledEffects;
          }
        }
        next.pendingChoice = null;
        events.push(`Chosen mode(s) for ${choice.cardName ?? 'modal spell'}.`);

        // CR 601.2c: If chosen mode(s) require a target and none was supplied yet, open a targeting PendingChoice!
        if (stackItem && needsModalTarget && modalLegalTargets.length > 0) {
          next.pendingChoice = {
            id: `choice_target_${next.actionSequence}_${next.stack.length}`,
            kind: 'targeting',
            playerId: choice.playerId,
            prompt: `Choose target for ${stackItem.cardName}`,
            sourceInstanceId: stackItem.sourceInstanceId,
            stackItemId: stackItem.id,
            cardName: stackItem.cardName,
            minSelections: 1,
            maxSelections: 1,
            options: modalLegalTargets.map((t, idx) => ({
              id: `tgt_${idx}`,
              label:
                t.type === 'card'
                  ? next.cards[t.instanceId]?.card.name ?? t.instanceId
                  : t.type === 'player'
                  ? next.players.find((p) => p.id === t.playerId)?.name ?? t.playerId
                  : next.stack.find((s) => s.id === t.stackItemId)?.cardName ?? t.stackItemId,
              target: t,
              instanceId: t.type === 'card' ? t.instanceId : undefined,
            })),
            ...(deferredTriggerOrderIds.length > 0
              ? { deferredTriggerOrderIds }
              : {}),
          };
        }
        break;
      }

      case 'manual_resolve': {
        next.pendingChoice = null;
        events.push(`Resolved choice (${choice.kind}).`);
        break;
      }
    }

    runStateBasedActions(next, events, (deadId, deadCtrl) =>
      fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
    );
    // If all chained PendingChoices have now cleared, release any deferred simultaneous triggers for APNAP ordering
    if (next.pendingChoice === null && deferredTriggerOrderIds.length > 0) {
      for (const id of deferredTriggerOrderIds) {
        preActionStackIds.delete(id);
      }
    }
    return finish();
  }

  // Always allow Concede and Tabletop Assist manual actions even when a choice is pending
  if (action.type === 'CONCEDE') {
    const p = next.players.find((pl) => pl.id === action.playerId);
    if (!p) return fail('Player not found.');
    if (p.eliminated) return fail('Player is already eliminated.');
    recordUndoSnapshot(next, `${p.name} concedes`);
    next.actionSequence += 1;
    eliminatePlayer(next, p, 'concede', events);
    handleMonarchPlayerLeftGame(next, p.id, events);
    checkWinCondition(next, events);
    if (next.status === 'playing') {
      if (next.players[next.activePlayerIndex]?.id === p.id) {
        // Flush/clear stale prompts from the conceding active player's turn before starting the next turn
        flushAllPendingTriggerOrders(next, events);
        // Mark flushed old-turn stack items as pre-existing so `finish()` only captures new-turn upkeep triggers
        for (const existing of next.stack) {
          preActionStackIds.add(existing.id);
        }
        next.pendingDamageAssignment = undefined;
        next.activePlayerIndex = getNextAlivePlayerIndex(next, next.activePlayerIndex);
        beginNewTurn(next, events);
      } else {
        if (next.players[next.priorityPlayerIndex]?.id === p.id) {
          next.priorityPlayerIndex = getNextAlivePlayerIndex(next, next.priorityPlayerIndex);
        }
        reconcilePendingDamageAssignment(next, events);
      }
    }
    return finish();
  }

  // Tabletop Assist & Rules Sandbox Manual Actions (always available!)
  if (
    action.type.startsWith('MANUAL_') ||
    action.type.startsWith('SANDBOX_') ||
    action.type === 'UNTAP_ALL'
  ) {
    recordUndoSnapshot(next, `Manual action: ${action.type}`);
    next.actionSequence += 1;

    if (action.type.startsWith('MANUAL_') || action.type === 'UNTAP_ALL') {
      const manualRes = executeManualTabletopAction(next, action, events);
      if (!manualRes.ok) {
        return fail(manualRes.error ?? 'Manual tabletop action failed.');
      }
      if (!isFullManualMode(next)) {
        runStateBasedActions(next, events, (deadId, deadCtrl) =>
          fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
        );
        reconcilePendingDamageAssignment(next, events);
      }
      return finish();
    }

    switch (action.type) {
      case 'SANDBOX_SPAWN_CARD': {
        const target = next.players.find((p) => p.id === action.targetPlayerId);
        if (!target) return fail('Target player not found.');
        const count = Math.max(1, Math.min(10, Math.floor(action.count ?? 1)));
        const { tier } = compileCard(action.card);
        const targetZone: ZoneType = action.zone === 'stack' ? 'hand' : action.zone;
        const markCommander = Boolean(action.isCommander || targetZone === 'command');

        for (let i = 0; i < count; i++) {
          const id = `sbx_${next.actionSequence}_${i}_${Object.keys(next.cards).length}`;
          const counters: Record<string, number> = {};
          const frontIsPw = (action.card.cardFaces?.[0]?.typeLine ?? action.card.typeLine)
            .toLowerCase()
            .includes('planeswalker');
          if (targetZone === 'battlefield' && frontIsPw) {
            const startLoyalty = getStartingLoyalty(action.card);
            if (startLoyalty > 0) {
              counters.loyalty = startLoyalty;
            }
          }

          const inst: CardInstance = {
            instanceId: id,
            card: action.card,
            ownerId: target.id,
            controllerId: target.id,
            zone: targetZone,
            tapped: targetZone === 'battlefield' ? Boolean(action.tapped) : false,
            summoningSick:
              targetZone === 'battlefield' && isCreature(action.card)
                ? Boolean(action.summoningSick)
                : false,
            damageMarked: 0,
            counters,
            powerMod: 0,
            toughnessMod: 0,
            tempPowerMod: 0,
            tempToughnessMod: 0,
            isCommander: markCommander,
            isToken: false,
            automationTier: tier,
            grantedKeywords: [],
            tempGrantedKeywords: [],
            enteredBattlefieldTurn: targetZone === 'battlefield' ? next.turnNumber : undefined,
          };

          next.cards[id] = inst;

          if (targetZone === 'battlefield') {
            next.zones.battlefield.push(id);
            if (action.triggerEtb) {
              fireTriggers(next, 'etb', { sourceInstanceId: id, actorPlayerId: target.id }, events);
            }
          } else if (targetZone === 'hand') {
            if (!next.zones.hands[target.id]) next.zones.hands[target.id] = [];
            next.zones.hands[target.id].push(id);
          } else if (targetZone === 'graveyard') {
            if (!next.zones.graveyards[target.id]) next.zones.graveyards[target.id] = [];
            next.zones.graveyards[target.id].push(id);
          } else if (targetZone === 'exile') {
            next.zones.exile.push(id);
          } else if (targetZone === 'command') {
            if (!next.zones.command[target.id]) next.zones.command[target.id] = [];
            next.zones.command[target.id].push(id);
          } else if (targetZone === 'library') {
            if (!next.zones.libraries[target.id]) next.zones.libraries[target.id] = [];
            next.zones.libraries[target.id].unshift(id);
          }

          if (markCommander && !target.commanders.includes(id)) {
            target.commanders.push(id);
            target.commanderTax[id] = target.commanderTax[id] ?? 0;
          }
        }

        const msg = `[Sandbox] Spawned ${count > 1 ? `${count}x ` : ''}${action.card.name} to ${target.name}'s ${targetZone}.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: action.card.name,
          isManualOverride: true,
        });
        break;
      }

      case 'SANDBOX_ADD_MANA': {
        const target = next.players.find((p) => p.id === action.targetPlayerId);
        if (!target) return fail('Target player not found.');
        if (action.clear) {
          target.manaPool = createEmptyManaPool();
        }
        const colors: ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];
        const addedParts: string[] = [];
        for (const color of colors) {
          const delta = action.mana[color] ?? 0;
          if (delta !== 0) {
            target.manaPool[color] = Math.max(0, (target.manaPool[color] ?? 0) + delta);
            addedParts.push(`${delta > 0 ? '+' : ''}${delta}{${color}}`);
          }
        }
        const msg = action.clear && addedParts.length === 0
          ? `[Sandbox] Cleared ${target.name}'s mana pool.`
          : `[Sandbox] Adjusted ${target.name}'s mana (${addedParts.join(' ') || 'updated'}).`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
        break;
      }

      case 'SANDBOX_SET_PHASE': {
        next.status = 'playing';
        for (const p of next.players) {
          p.hasKeptHand = true;
        }
        const prevActiveIdx = next.activePlayerIndex;
        if (action.activePlayerId) {
          const idx = next.players.findIndex((p) => p.id === action.activePlayerId);
          if (idx >= 0) {
            next.activePlayerIndex = idx;
          }
        }
        const activeP = next.players[next.activePlayerIndex];
        if (action.resetLandPlays !== false && activeP) {
          const extra = getExtraLandDropsForPlayer(next, activeP.id);
          activeP.landPlaysPerTurn = 1 + extra;
          activeP.landPlaysRemaining = activeP.landPlaysPerTurn;
          activeP.landsPlayedThisTurn = 0;
          if (next.turnStats) {
            next.turnStats.landsPlayedByPlayer[activeP.id] = 0;
          }
        }
        setStep(next, action.step);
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
          next.priorityPlayerIndex = pIdx >= 0 ? pIdx : next.activePlayerIndex;
        } else {
          next.priorityPlayerIndex = next.activePlayerIndex;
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
        const msg = `[Sandbox] Jumped to ${action.step.replace(/_/g, ' ')} (${activeP?.name ?? 'Active player'}'s turn).`;
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
        break;
      }

      case 'SANDBOX_REMOVE_CARD': {
        const card = next.cards[action.instanceId];
        if (!card) return fail('Card not found.');
        removePermanentFromCombat(next, action.instanceId);
        next.stack = next.stack.filter((s) => s.sourceInstanceId !== action.instanceId);
        next.zones.battlefield = next.zones.battlefield.filter((id) => id !== action.instanceId);
        next.zones.exile = next.zones.exile.filter((id) => id !== action.instanceId);
        for (const p of next.players) {
          next.zones.hands[p.id] = (next.zones.hands[p.id] ?? []).filter((id) => id !== action.instanceId);
          next.zones.graveyards[p.id] = (next.zones.graveyards[p.id] ?? []).filter((id) => id !== action.instanceId);
          next.zones.libraries[p.id] = (next.zones.libraries[p.id] ?? []).filter((id) => id !== action.instanceId);
          next.zones.command[p.id] = (next.zones.command[p.id] ?? []).filter((id) => id !== action.instanceId);
          p.commanders = p.commanders.filter((id) => id !== action.instanceId);
          delete p.commanderTax[action.instanceId];
        }
        delete next.cards[action.instanceId];
        const msg = `[Sandbox] Removed ${card.card.name} from the game.`;
        events.push(msg);
        appendLog(next, 'manual', msg, {
          actorPlayerId: action.playerId,
          cardName: card.card.name,
          isManualOverride: true,
        });
        break;
      }

      case 'SANDBOX_RESET_BOARD': {
        const removedIds = new Set<string>([
          ...next.zones.battlefield,
          ...next.zones.exile,
          ...Object.values(next.zones.graveyards).flat(),
          ...(action.clearHands ? Object.values(next.zones.hands).flat() : []),
        ]);
        for (const item of next.stack) {
          if (item.sourceInstanceId) removedIds.add(item.sourceInstanceId);
        }
        next.zones.battlefield = [];
        next.zones.exile = [];
        next.stack = [];
        next.pendingChoice = null;
        next.pendingTriggerOrder = undefined;
        next.pendingDamageAssignment = undefined;
        next.combat = { active: false, attackers: [], blockers: [], damageAssigned: false };
        next.markers = undefined;
        next.monarchPlayerId = undefined;
        next.activePeeks = undefined;
        next.extraTurnQueue = undefined;
        next.status = 'playing';
        next.winnerId = undefined;
        next.winnerIds = undefined;
        next.completedAt = undefined;
        setStep(next, 'precombat_main');
        next.activePlayerIndex = 0;
        next.priorityPlayerIndex = 0;

        for (const p of next.players) {
          next.zones.graveyards[p.id] = [];
          if (action.clearHands) next.zones.hands[p.id] = [];
          p.life = action.resetLife ?? next.settings.startingLife;
          p.poison = 0;
          p.playerCounters = undefined;
          p.emblems = undefined;
          p.commanderDamageTaken = {};
          p.eliminated = false;
          p.eliminatedReason = undefined;
          p.eliminationOrder = undefined;
          p.hasKeptHand = true;
          p.landPlaysRemaining = 1;
          p.landPlaysPerTurn = 1;
          p.cardsCastThisTurn = 0;
        }
        resetTurnStats(next);
        for (const rid of removedIds) {
          const inst = next.cards[rid];
          if (inst?.isCommander) {
            inst.zone = 'command';
            inst.tapped = false;
            inst.damageMarked = 0;
            inst.counters = {};
            inst.powerMod = 0;
            inst.toughnessMod = 0;
            inst.tempPowerMod = 0;
            inst.tempToughnessMod = 0;
            inst.grantedKeywords = [];
            inst.tempGrantedKeywords = [];
            inst.removedKeywords = undefined;
            inst.basePowerOverride = undefined;
            inst.baseToughnessOverride = undefined;
            inst.phasedOut = undefined;
            inst.faceDown = false;
            inst.activeFaceIndex = undefined;
            inst.revealedToAll = false;
            inst.visibleToPlayerIds = undefined;
            inst.cantUntapNextUntap = undefined;
            inst.note = undefined;
            if (!next.zones.command[inst.ownerId]?.includes(rid)) {
              next.zones.command[inst.ownerId] = [...(next.zones.command[inst.ownerId] ?? []), rid];
            }
          } else {
            delete next.cards[rid];
          }
        }
        const msg = '[Sandbox] Reset battlefield, stack, graveyards, and life totals.';
        events.push(msg);
        appendLog(next, 'manual', msg, { actorPlayerId: action.playerId, isManualOverride: true });
        break;
      }
    }

    if (!isFullManualMode(next)) {
      runStateBasedActions(next, events, (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );
      reconcilePendingDamageAssignment(next, events);
    }
    return finish();
  }

  // Full-Manual sync: auto-flush any lingering auto-mode prompts so full_manual never desyncs
  if (isFullManualMode(next)) {
    if (next.pendingTriggerOrder) {
      flushAllPendingTriggerOrders(next, events);
    }
    if (next.pendingDamageAssignment) {
      next.pendingDamageAssignment = undefined;
    }
  }

  // Block regular gameplay actions while a pending choice must be resolved (top precedence)
  if (next.pendingChoice !== null) {
    return fail(`Pending choice (${next.pendingChoice.kind}) must be resolved first.`);
  }

  // Bot / eliminated safety fallback: never allow AI bots or eliminated seats to soft-lock on pending manual prompts
  if (next.pendingTriggerOrder) {
    let flushedAny = false;
    while (next.pendingTriggerOrder) {
      const trigCtrl = next.players.find((p) => p.id === next.pendingTriggerOrder!.controllerId);
      if (!trigCtrl || trigCtrl.eliminated || trigCtrl.isBot) {
        autoFlushPendingTriggerOrder(next, events);
        flushedAny = true;
      } else {
        break;
      }
    }
    if (flushedAny) {
      next.actionSequence += 1;
      return { state: next, ok: true, events };
    }
    return fail('Pending simultaneous trigger ordering must be resolved first.');
  }

  if (next.pendingDamageAssignment) {
    const dmgCtrl = next.players.find((p) => p.id === next.pendingDamageAssignment!.playerId);
    if (!dmgCtrl || dmgCtrl.eliminated || dmgCtrl.isBot) {
      next.actionSequence += 1;
      autoResolvePendingDamageAssignment(next, events);
      return finish();
    }
    return fail('Pending combat damage assignment must be resolved first.');
  }

  // Mulligan phase handling
  if (next.status === 'mulligan') {
    const player = next.players.find((p) => p.id === action.playerId);
    if (!player) return fail('Player not found.');
    if (player.hasKeptHand) return fail('You have already kept your opening hand.');

    if (action.type === 'TAKE_MULLIGAN') {
      if (player.mulliganCount >= 7) {
        return fail('Maximum mulligans reached.');
      }
      recordUndoSnapshot(next, `${player.name} takes a mulligan`);
      next.actionSequence += 1;

      // Return current hand to library, shuffle, draw 7 (London Mulligan)
      const currentHand = [...(next.zones.hands[player.id] ?? [])];
      for (const cid of currentHand) {
        moveCardToZone(next, cid, 'library', {
          toOwnerId: player.id,
          position: 'bottom',
          skipCommanderReplacement: true,
        });
      }
      shufflePlayerLibrary(next, player.id);
      const drawCount = Math.min(7, next.zones.libraries[player.id].length);
      drawCardsForPlayer(next, player.id, drawCount, events, true);
      player.mulliganCount += 1;

      const bottomRequired = Math.max(
        0,
        player.mulliganCount - (next.settings.freeFirstMulligan ? 1 : 0)
      );
      const msg = `${player.name} takes Mulligan #${player.mulliganCount}${
        bottomRequired === 0 ? ' (free first mulligan)' : ` (will bottom ${bottomRequired} on keep)`
      }.`;
      events.push(msg);
      appendLog(next, 'system', msg, { actorPlayerId: player.id });
      return { state: next, ok: true, events };
    }

    if (action.type === 'KEEP_HAND') {
      const requiredBottom = Math.max(
        0,
        player.mulliganCount - (next.settings.freeFirstMulligan ? 1 : 0)
      );
      const bottomIds = action.bottomInstanceIds ?? [];
      if (bottomIds.length !== requiredBottom) {
        return fail(
          `Must select exactly ${requiredBottom} card(s) to put on the bottom of your library.`
        );
      }
      const uniqueBottoms = new Set(bottomIds);
      if (uniqueBottoms.size !== bottomIds.length) {
        return fail('Duplicate card selected to put on bottom.');
      }
      const hand = next.zones.hands[player.id] ?? [];
      for (const bid of bottomIds) {
        if (!hand.includes(bid)) {
          return fail('Selected bottom card is not in your hand.');
        }
      }

      recordUndoSnapshot(next, `${player.name} keeps hand`);
      next.actionSequence += 1;

      for (const bid of bottomIds) {
        moveCardToZone(next, bid, 'library', {
          toOwnerId: player.id,
          position: 'bottom',
          skipCommanderReplacement: true,
        });
      }
      player.hasKeptHand = true;
      const msg = `${player.name} keeps a ${next.zones.hands[player.id].length}-card hand.`;
      events.push(msg);
      appendLog(next, 'system', msg, { actorPlayerId: player.id });

      // If all players have kept, begin Turn 1!
      if (next.players.every((p) => p.hasKeptHand || p.eliminated)) {
        next.status = 'playing';
        next.activePlayerIndex = 0;
        beginNewTurn(next, events);
      }

      return finish();
    }

    return fail('Only KEEP_HAND or TAKE_MULLIGAN is allowed during the mulligan phase.');
  }

  // Playing phase actions
  const player = next.players.find((p) => p.id === action.playerId);
  if (!player || player.eliminated) return fail('Active player not found or eliminated.');

  // Full-Manual Tabletop Mode bypasses mana/timing/land/sick/target/trigger/SBA restrictions cleanly!
  if (isFullManualMode(next)) {
    switch (action.type) {
      case 'PLAY_LAND': {
        recordUndoSnapshot(next, `${player.name} plays a land`);
        next.actionSequence += 1;
        const res = handleFullManualPlayLand(next, action, events);
        return res.ok ? { state: next, ok: true, events } : fail(res.error ?? 'Failed to play land.');
      }
      case 'CAST_SPELL': {
        recordUndoSnapshot(next, `${player.name} casts a spell`);
        next.actionSequence += 1;
        const res = handleFullManualCastSpell(next, action, events);
        return res.ok ? { state: next, ok: true, events } : fail(res.error ?? 'Failed to cast spell.');
      }
      case 'ACTIVATE_ABILITY': {
        recordUndoSnapshot(next, `${player.name} activates an ability`);
        next.actionSequence += 1;
        const res = handleFullManualActivateAbility(next, action, events);
        return res.ok ? { state: next, ok: true, events } : fail(res.error ?? 'Failed to activate ability.');
      }
      case 'TAP_FOR_MANA': {
        recordUndoSnapshot(next, `${player.name} taps for mana`);
        next.actionSequence += 1;
        const res = handleFullManualTapForMana(next, action, events);
        return res.ok ? { state: next, ok: true, events } : fail(res.error ?? 'Failed to tap for mana.');
      }
      case 'DECLARE_ATTACKERS': {
        recordUndoSnapshot(next, `${player.name} declares attackers`);
        next.actionSequence += 1;
        const res = handleFullManualDeclareAttackers(next, action, events);
        return res.ok ? { state: next, ok: true, events } : fail(res.error ?? 'Invalid attacker declaration.');
      }
      case 'DECLARE_BLOCKERS': {
        recordUndoSnapshot(next, `${player.name} declares blockers`);
        next.actionSequence += 1;
        const res = handleFullManualDeclareBlockers(next, action, events);
        return res.ok ? { state: next, ok: true, events } : fail(res.error ?? 'Invalid blocker declaration.');
      }
      case 'PASS_PRIORITY': {
        next.actionSequence += 1;
        const { manualAssistNeeded } = processPassPriority(next, player.id, events);
        return { state: next, ok: true, events, manualAssistNeeded };
      }
      case 'ADVANCE_STEP': {
        next.actionSequence += 1;
        if (next.stack.length === 0) {
          advanceToNextStep(next, events);
          return { state: next, ok: true, events };
        }
        const { manualAssistNeeded } = processPassPriority(next, player.id, events);
        return { state: next, ok: true, events, manualAssistNeeded };
      }
      default:
        return fail(`Unsupported action type: ${(action as { type: string }).type}`);
    }
  }

  const activePlayer = next.players[next.activePlayerIndex];
  const priorityPlayer = next.players[next.priorityPlayerIndex];
  const hasPriority = priorityPlayer?.id === player.id;
  const isActive = activePlayer?.id === player.id;
  const isMainPhase = next.step === 'precombat_main' || next.step === 'postcombat_main';

  switch (action.type) {
    case 'PLAY_LAND': {
      if (!hasPriority || !isActive) {
        return fail('You can only play a land when you are the active player with priority.');
      }
      if (!isMainPhase || next.stack.length > 0) {
        return fail('You can only play a land during your main phase when the stack is empty.');
      }
      if (player.landPlaysRemaining <= 0) {
        return fail('You have no land plays remaining this turn.');
      }
      const landRestriction = getPlayerCastOrActivateRestriction(next, player.id, 'land');
      if (landRestriction) {
        return fail(landRestriction);
      }
      const land = next.cards[action.instanceId];
      if (!land) {
        return fail('Land card not found.');
      }
      const fromHand = (next.zones.hands[player.id] ?? []).includes(action.instanceId);
      const exileLandPerm = land.zone === 'exile' ? getExilePlayPermission(next, player, land) : null;
      const fromExile = Boolean(exileLandPerm?.allowed && exileLandPerm?.allowLand);
      const fromTop = getTopOfLibraryPlayPermission(next, player, land, 'land');
      const fromGy =
        (next.zones.graveyards[player.id] ?? []).includes(action.instanceId) &&
        canPlayLandFromGraveyard(next, player.id);

      if (!fromHand && !fromExile && !fromTop && !fromGy) {
        return fail('Land card is not in a playable zone.');
      }
      const playingBackFace = !isLand(land.card) && hasLandBackFace(land.card);
      if (!isLand(land.card) && !playingBackFace) {
        return fail('Selected card is not a land.');
      }

      recordUndoSnapshot(next, `${player.name} plays ${land.card.name}`);
      next.actionSequence += 1;
      player.landPlaysRemaining -= 1;
      recordTurnLandPlayed(next, player.id);
      next.passedPriorityPlayerIds = [];

      if (fromExile) {
        if (exileLandPerm?.evelynId && next.cards[exileLandPerm.evelynId]) {
          setInternalTag(next.cards[exileLandPerm.evelynId], 'evelyn_play_used', String(next.turnNumber));
        }
        clearExilePlayTags(land);
      }
      if (playingBackFace) {
        land.activeFaceIndex = 1;
      }

      land.controllerId = player.id;
      const tappedEval = evaluateEnteredTapped(next, land.instanceId);
      const entersTapped = tappedEval.entersTapped && !tappedEval.hasAmuletOfVigor;
      moveCardToZone(next, land.instanceId, 'battlefield', {
        toOwnerId: player.id,
        tapped: entersTapped,
        events,
        onEnteredBattlefield: (enteredId) => {
          // CR 714.3a: Land Sagas (e.g. Urza's Saga) enter with a lore counter and trigger Chapter I immediately
          if (land.card.typeLine.toLowerCase().includes('saga')) {
            const rep = applyCounterReplacements(next, enteredId, 'lore', 1, 'etb');
            land.counters['lore'] = (land.counters['lore'] ?? 0) + rep.finalAmount;
            const sagaCompiled = compileCard(land.card);
            for (const se of sagaCompiled.effects) {
              if (se.id.startsWith('saga_ch_1') || se.id.includes('_ch1_')) {
                next.stack.push({
                  id: `stk_saga_etb_${next.actionSequence}_${next.stack.length + 1}_${enteredId}`,
                  kind: 'triggered_ability',
                  sourceInstanceId: enteredId,
                  controllerId: player.id,
                  cardName: land.card.name,
                  card: land.card,
                  abilityText: se.description,
                  targets: [],
                  automationTier: se.tier,
                  compiledEffects: [se],
                  createdAtTurn: next.turnNumber,
                });
              }
            }
          }
          fireTriggers(next, 'etb', { sourceInstanceId: enteredId, actorPlayerId: player.id }, events);
          fireTriggers(next, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: player.id }, events);
        },
      });

      const msg = `${player.name} plays ${land.card.name}${entersTapped ? ' (tapped)' : ''}.`;
      events.push(msg);
      appendLog(next, 'zone', msg, {
        actorPlayerId: player.id,
        cardName: land.card.name,
        instanceId: land.instanceId,
      });

      runStateBasedActions(next, events, (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );
      return finish();
    }

    case 'TAP_FOR_MANA': {
      if (!hasPriority) {
        return fail('You do not have priority to tap for mana.');
      }
      const perm = next.cards[action.instanceId];
      if (!perm) return fail('Permanent not found.');
      const info = getManaSourceInfo(next, perm, player.id);
      if (!info) {
        return fail(`${perm.card.name} cannot be tapped for mana right now.`);
      }

      // Validate generic activation input (e.g. Ravnica Signets require {1}) BEFORE mutating state or snapshotting
      let poolAfterSignetInput = player.manaPool;
      if (info.requiresGenericInput > 0) {
        const genericCost = parseManaCost(`{${info.requiresGenericInput}}`);
        const afterPay = payManaCost(player.manaPool, genericCost);
        if (!afterPay) {
          return fail(`${perm.card.name} requires {${info.requiresGenericInput}} to activate.`);
        }
        poolAfterSignetInput = afterPay;
      }

      recordUndoSnapshot(next, `${player.name} taps ${perm.card.name}`);
      next.actionSequence += 1;
      player.manaPool = poolAfterSignetInput;
      perm.tapped = true;

      if (info.producesMultiBundle) {
        for (const c of info.producesMultiBundle) {
          player.manaPool[c] += 1;
        }
        if (info.highTideBonusBlue && info.highTideBonusBlue > 0) {
          player.manaPool.U += info.highTideBonusBlue;
        }
        if (info.bonusMana && info.bonusMana.length > 0) {
          for (const bc of info.bonusMana) {
            player.manaPool[bc] += 1;
          }
        }
        const msg = `${player.name} taps ${perm.card.name} for ${info.producesMultiBundle.map((c) => `{${c}}`).join('')}.`;
        events.push(msg);
        appendLog(next, 'ability', msg, {
          actorPlayerId: player.id,
          cardName: perm.card.name,
          instanceId: perm.instanceId,
        });
      } else {
        let chosenColor: ManaColor = info.colors[0] ?? 'C';
        if (action.color && (info.anyColor || info.colors.includes(action.color))) {
          chosenColor = action.color;
        }
        // When tapping for a color granted solely by Chromatic Lantern / Urborg / Yavimaya (outside native baseColors),
        // produce 1 painless mana instead of native multi-mana/pain (e.g. Ancient Tomb tapped for {U} adds 1 {U}, 0 pain)!
        const usingGrantedColor = Boolean(info.baseColors && !info.baseColors.includes(chosenColor));
        const producedAmount = usingGrantedColor ? 1 : info.amount;
        player.manaPool[chosenColor] += producedAmount;
        if (info.highTideBonusBlue && info.highTideBonusBlue > 0) {
          player.manaPool.U += info.highTideBonusBlue;
        }
        if (info.bonusMana && info.bonusMana.length > 0) {
          for (const bc of info.bonusMana) {
            player.manaPool[bc] += 1;
          }
        }

        // Apply pain damage (Talismans, Painlands, City of Brass, Mana Confluence, Ancient Tomb) via CR 614/615 replacements
        const dealsPain =
          !usingGrantedColor &&
          info.painDamage &&
          info.painDamage > 0 &&
          (!info.painColors || info.painColors.includes(chosenColor));
        if (dealsPain && info.painDamage) {
          const dmgRep = applyDamageReplacements(
            next,
            perm.instanceId,
            { kind: 'player', id: player.id },
            info.painDamage,
            false
          );
          if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
            const lifeRep = applyLifeChangeReplacements(next, player.id, -dmgRep.finalAmount);
            if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
              player.life += lifeRep.finalDelta;
              recordTurnLifeChange(next, player.id, lifeRep.finalDelta);
              if (lifeRep.finalDelta < 0) {
                fireTriggers(
                  next,
                  'lose_life',
                  { actorPlayerId: player.id, xValue: Math.abs(lifeRep.finalDelta) },
                  events
                );
              }
            }
            events.push(`${perm.card.name} deals ${dmgRep.finalAmount} damage to ${player.name}.`);
          }
        }

        const msg = `${player.name} taps ${perm.card.name} for ${producedAmount} {${chosenColor}}.`;
        events.push(msg);
        appendLog(next, 'ability', msg, {
          actorPlayerId: player.id,
          cardName: perm.card.name,
          instanceId: perm.instanceId,
        });
      }

      fireTriggers(
        next,
        'tap_for_mana',
        { sourceInstanceId: perm.instanceId, actorPlayerId: player.id },
        events
      );

      runStateBasedActions(next, events, (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );
      return finish();
    }

    case 'CAST_SPELL': {
      if (!hasPriority) return fail('You do not have priority.');
      const cardInst = next.cards[action.instanceId];
      if (!cardInst) return fail('Card not found.');
      if (isLand(cardInst.card)) return fail('Lands are played with PLAY_LAND, not CAST_SPELL.');
      const castRestriction = getPlayerCastOrActivateRestriction(next, player.id, 'cast', cardInst);
      if (castRestriction) return fail(castRestriction);

      const originalZone: ZoneType = cardInst.zone;
      const fromHand = (next.zones.hands[player.id] ?? []).includes(cardInst.instanceId);
      const fromCommand = (next.zones.command[player.id] ?? []).includes(cardInst.instanceId);
      const exilePerm = getExilePlayPermission(next, player, cardInst);
      const fromExile = exilePerm.allowed;
      const fromTop = getTopOfLibraryPlayPermission(next, player, cardInst, 'spell');
      const gyPerm = getGraveyardCastPermission(next, player, cardInst);
      const fromGy = gyPerm.allowed;

      if (!fromHand && !fromCommand && !fromExile && !fromTop && !fromGy) {
        return fail('Card must be in your hand, Command Zone, or a playable exile/library/graveyard slot to cast.');
      }

      const timelyWardFlash =
        cardInst.card.name.trim().toLowerCase() === 'timely ward' &&
        (action.targets && action.targets.length > 0
          ? action.targets.some((t) => t.type === 'card' && Boolean(next.cards[t.instanceId]?.isCommander))
          : next.zones.battlefield.some((bid) => {
              const b = next.cards[bid];
              return Boolean(b && !isPhasedOut(b) && b.isCommander && isCreature(b.card));
            }));
      const instantSpeed =
        isInstant(cardInst.card) ||
        hasFlash(cardInst.card, getEffectiveKeywords(next, cardInst.instanceId)) ||
        playerHasGlobalFlash(next, player.id, cardInst) ||
        timelyWardFlash;
      if (!instantSpeed && (!isActive || !isMainPhase || next.stack.length > 0)) {
        return fail('Sorcery-speed spells can only be cast during your main phase with an empty stack.');
      }

      // Check modal pre-selection & targeting validity (CR 700.2 / 601.2c)
      const compiled = compileCard(cardInst.card);
      const modalSpec = parseModalChoices(cardInst.card.oracleText ?? '', cardInst.card.typeLine);
      let effectiveEffects = compiled.effects;
      let legalModalModeIndices: number[] | undefined;
      if (modalSpec) {
        if (action.chosenModes && action.chosenModes.length > 0) {
          if (
            action.chosenModes.length < modalSpec.minSelections ||
            action.chosenModes.length > modalSpec.maxSelections
          ) {
            return fail(
              `${cardInst.card.name} requires selecting between ${modalSpec.minSelections} and ${modalSpec.maxSelections} mode(s).`
            );
          }
          if (
            action.chosenModes.some((idx) => idx < 0 || idx >= modalSpec.modes.length) ||
            (!modalSpec.allowDuplicates && new Set(action.chosenModes).size !== action.chosenModes.length)
          ) {
            return fail(`Invalid or duplicate mode selection for ${cardInst.card.name}.`);
          }
          const modeClauses = getSelectedModeClauses(cardInst.card.oracleText ?? '', action.chosenModes);
          if (modeClauses.length > 0) {
            for (const clause of modeClauses) {
              const singleEffs = compileModalModeClauses(cardInst.card, [clause]);
              const reqSingle = getRequiredTargetKind(singleEffs);
              if (reqSingle && getLegalTargetsForKind(next, player.id, reqSingle).length === 0) {
                return fail(`Selected mode for ${cardInst.card.name} has no legal targets.`);
              }
            }
            const compiledModeEffs = compileModalModeClauses(cardInst.card, modeClauses);
            const hasManualFallback = compiledModeEffs.some((e) => e.actions.some((a) => a.type === 'manual_fallback'));
            const origIsScripted =
              compiled.tier === 'scripted' &&
              compiled.effects.some((e) => e.timing === 'spell_resolution');
            if (!hasManualFallback || !origIsScripted) {
              effectiveEffects = compiledModeEffs;
            }
          }
        } else {
          // Block casting modal spells unless at least `minSelections` modes currently have legal targets (prevents human Abrade deadlock!)
          legalModalModeIndices = getLegalModalModeIndices(next, player.id, cardInst.card, modalSpec);
          const minUnique = modalSpec.allowDuplicates
            ? modalSpec.minSelections > 0
              ? 1
              : 0
            : modalSpec.minSelections;
          if (legalModalModeIndices.length < minUnique) {
            return fail(`No legal modes with valid targets available for ${cardInst.card.name}.`);
          }
        }
      }

      const deferTargetsToModalChoice = Boolean(
        modalSpec && (!action.chosenModes || action.chosenModes.length === 0)
      );
      const reqTarget = deferTargetsToModalChoice
        ? null
        : getRequiredTargetKindForCard(cardInst.card, effectiveEffects);
      const targets: TargetRef[] = action.targets ? [...action.targets] : [];

      if (targets.length > 0) {
        for (const ref of targets) {
          if (!isValidExplicitTarget(next, player.id, ref, reqTarget, cardInst)) {
            return fail(
              `Invalid target for ${cardInst.card.name} (wrong type, wrong zone, or protected by Hexproof/Shroud).`
            );
          }
        }
      } else if (reqTarget) {
        const legalTargets = getLegalTargetsForCardSpell(next, player.id, cardInst, reqTarget);
        if (legalTargets.length === 0) {
          return fail(`No legal targets available for ${cardInst.card.name}.`);
        }
        if (
          reqTarget === 'spell' ||
          reqTarget === 'noncreature_spell' ||
          reqTarget === 'sorcery_spell' ||
          reqTarget === 'instant_spell'
        ) {
          targets.push(legalTargets[0]);
        }
      }

      const xValue = Math.max(0, action.xValue ?? 0);
      const { cost: rawCost, additionalGeneric } = computeEffectiveSpellCost(next, player, cardInst);
      let costToPay = rawCost;
      let tapPlan = computeAutoTapPlan(next, player.id, costToPay, additionalGeneric, xValue);
      if (!tapPlan && exilePerm.anyMana) {
        const reducedGeneric = getReducedTotalManaCost(rawCost);
        costToPay = { ...parseManaCost(''), generic: reducedGeneric, xCount: rawCost.xCount, cmc: reducedGeneric };
        tapPlan = computeAutoTapPlan(next, player.id, costToPay, additionalGeneric, xValue);
      }
      if (!tapPlan) {
        return fail(
          `Not enough mana to cast ${cardInst.card.name}${additionalGeneric > 0 ? ` (includes +${additionalGeneric} commander tax)` : ''}.`
        );
      }

      recordUndoSnapshot(next, `${player.name} casts ${cardInst.card.name}`);
      next.actionSequence += 1;

      // Auto-tap required mana sources & deduct exact mana cost
      executeAutoTap(next, player, tapPlan.taps, events);
      const remainingPool = payManaCost(player.manaPool, costToPay, additionalGeneric, xValue);
      if (!remainingPool) {
        return fail('Mana payment failed unexpectedly.');
      }
      player.manaPool = remainingPool;

      // Record Maralen / Evelyn / Edgar / Banon once-per-turn cast usage & clear exile play tags
      if (fromExile) {
        if (exilePerm.maralenId && next.cards[exilePerm.maralenId]) {
          setInternalTag(next.cards[exilePerm.maralenId], 'maralen_free_cast_used', String(next.turnNumber));
        }
        if (exilePerm.evelynId && next.cards[exilePerm.evelynId]) {
          setInternalTag(next.cards[exilePerm.evelynId], 'evelyn_play_used', String(next.turnNumber));
        }
        clearExilePlayTags(cardInst);
      }
      if (fromGy) {
        if (gyPerm.edgarId && next.cards[gyPerm.edgarId]) {
          setInternalTag(next.cards[gyPerm.edgarId], 'edgar_gy_used', String(next.turnNumber));
          setInternalTag(cardInst, 'finality_on_etb', '1');
        }
        if (gyPerm.banonId && next.cards[gyPerm.banonId]) {
          setInternalTag(next.cards[gyPerm.banonId], 'banon_gy_used', String(next.turnNumber));
        }
      }

      // Casting an MDFC as a spell uses its front face
      if (cardInst.activeFaceIndex === 1) {
        cardInst.activeFaceIndex = 0;
      }

      // Increment Commander tax (+2 generic per prior Command Zone cast)
      if (fromCommand && cardInst.isCommander) {
        player.commanderTax[cardInst.instanceId] =
          (player.commanderTax[cardInst.instanceId] ?? 0) + 2;
      }

      // Move card to stack & push StackItem (LIFO)
      moveCardToZone(next, cardInst.instanceId, 'stack', {
        skipCommanderReplacement: true,
        events,
      });

      const stackItem: StackItem = {
        id: `stk_${next.actionSequence}_${cardInst.instanceId}`,
        kind: 'spell',
        sourceInstanceId: cardInst.instanceId,
        controllerId: player.id,
        cardName: cardInst.card.name,
        card: cardInst.card,
        targets,
        chosenModes: action.chosenModes,
        xValue:
          rawCost.xCount > 0 || (action.xValue !== undefined && action.xValue > 0)
            ? xValue
            : undefined,
        automationTier: compiled.tier,
        compiledEffects: effectiveEffects,
        requiresManualResolution: compiled.tier === 'manual',
        createdAtTurn: next.turnNumber,
      };
      next.stack.push(stackItem);

      // Unbound Flourishing: Double X on permanent X spells; copy instant/sorcery X spells
      if (rawCost.xCount > 0 && xValue > 0) {
        const castLayerMap = hasActiveLayerEffects(next)
          ? evaluateContinuousEffects(next, { battlefieldOnly: true })
          : null;
        const unboundCount = next.zones.battlefield.filter((bid) => {
          const bp = next.cards[bid];
          return Boolean(
            bp &&
              !isPhasedOut(bp) &&
              !bp.faceDown &&
              !castLayerMap?.[bid]?.abilitiesRemoved &&
              bp.controllerId === player.id &&
              bp.card.name.trim().toLowerCase() === 'unbound flourishing'
          );
        }).length;
        if (unboundCount > 0) {
          if (isInstant(cardInst.card) || isSorcery(cardInst.card)) {
            for (let ui = 0; ui < unboundCount; ui++) {
              next.stack.push({
                ...stackItem,
                id: `${stackItem.id}_unbound_copy_${ui + 1}`,
                isCopy: true,
                targets: targets.map((t) => ({ ...t })),
              });
            }
            events.push(`Unbound Flourishing copies ${cardInst.card.name} ${unboundCount} time(s).`);
          } else {
            const doubledX = xValue * Math.pow(2, unboundCount);
            stackItem.xValue = doubledX;
            events.push(`Unbound Flourishing doubles X for ${cardInst.card.name} (${xValue} -> ${doubledX}).`);
          }
        }
      }

      // Track casts for pod stats
      player.cardsCastThisGame[cardInst.card.name] =
        (player.cardsCastThisGame[cardInst.card.name] ?? 0) + 1;
      recordTurnSpellCast(next, player.id);

      // Reset passed priority so everyone gets a chance to respond
      next.passedPriorityPlayerIds = [];

      const zoneSuffix = fromCommand
        ? ' from the Command Zone'
        : fromExile
        ? ' from exile'
        : fromTop
        ? ' from top of library'
        : '';
      const msg = `${player.name} casts ${cardInst.card.name}${zoneSuffix}.`;
      events.push(msg);
      appendLog(next, 'cast', msg, {
        actorPlayerId: player.id,
        cardName: cardInst.card.name,
        instanceId: cardInst.instanceId,
      });

      // Open targeting choice if spell needed a target and none was supplied
      if (reqTarget && targets.length === 0) {
        const legalTargets = getLegalTargetsForCardSpell(next, player.id, cardInst, reqTarget);
        next.pendingChoice = {
          id: `choice_target_${next.actionSequence}`,
          kind: 'targeting',
          playerId: player.id,
          prompt: `Choose target for ${cardInst.card.name}`,
          sourceInstanceId: cardInst.instanceId,
          stackItemId: stackItem.id,
          cardName: cardInst.card.name,
          minSelections: 1,
          maxSelections: 1,
          options: legalTargets.map((t, idx) => ({
            id: `tgt_${idx}`,
            label:
              t.type === 'card'
                ? next.cards[t.instanceId]?.card.name ?? t.instanceId
                : t.type === 'player'
                ? next.players.find((p) => p.id === t.playerId)?.name ?? t.playerId
                : next.stack.find((s) => s.id === t.stackItemId)?.cardName ?? t.stackItemId,
            target: t,
            instanceId: t.type === 'card' ? t.instanceId : undefined,
          })),
        };
      }

      // Handle Modal spell choices (`Choose one —`, `Choose two —`) if caller didn't pre-select `chosenModes`
      if (modalSpec && (!action.chosenModes || action.chosenModes.length === 0) && !next.pendingChoice) {
        next.pendingChoice = buildModalPendingChoice({
          state: next,
          playerId: player.id,
          cardName: cardInst.card.name,
          oracleText: cardInst.card.oracleText ?? '',
          cardTypeLine: cardInst.card.typeLine,
          allowedModeIndices: legalModalModeIndices,
          sourceInstanceId: cardInst.instanceId,
          stackItemId: stackItem.id,
        });
      }

      // Fire `becomes_target` triggers for any explicit battlefield permanent targets + Vadmir crime trigger
      for (const ref of targets) {
        if (ref.type === 'card' && next.cards[ref.instanceId]?.zone === 'battlefield') {
          fireTriggers(
            next,
            'becomes_target',
            { sourceInstanceId: ref.instanceId, actorPlayerId: player.id },
            events
          );
        }
      }
      fireVadmirCrimeTriggers(next, player.id, targets, events);

      // Trigger Storm (CR 702.40) and Cascade (CR 702.85) cast triggers!
      if (hasStorm(cardInst.card)) {
        createStormCopies(next, stackItem, events);
      }
      if (hasCascade(cardInst.card)) {
        resolveCascade(next, player.id, cardInst.card.cmc, { acceptCast: true, events });
      }

      // CR 603.2: Fire stack self-cast triggers ("When you cast this spell...", e.g. Cityscape Leveler, Ulamog, Hydroid Krasis)
      for (const selfEff of compiled.effects) {
        if (selfEff.timing !== 'triggered' || selfEff.trigger !== 'cast_spell') continue;
        const isSelfCast =
          selfEff.id.includes('cast_self') ||
          /^when(?:ever)?\s+you\s+cast\s+this\s+spell\b/i.test(selfEff.description ?? '');
        if (!isSelfCast) continue;
        if (/\b(?:cascade|storm)\b/i.test(selfEff.description ?? '')) continue;
        if (next.stack.length > 40) break;
        next.stack.push({
          id: `stk_${next.actionSequence}_${next.stack.length + 1}_${cardInst.instanceId}_cast`,
          kind: 'triggered_ability',
          sourceInstanceId: cardInst.instanceId,
          controllerId: player.id,
          cardName: cardInst.card.name,
          card: cardInst.card,
          abilityText: selfEff.description,
          targets: targets.map((t) => ({ ...t })),
          xValue: stackItem.xValue,
          automationTier: selfEff.tier,
          compiledEffects: [selfEff],
          createdAtTurn: next.turnNumber,
        });
        const castTrigMsg = `${cardInst.card.name}'s cast trigger goes on the stack.`;
        events.push(castTrigMsg);
        appendLog(next, 'ability', castTrigMsg, {
          actorPlayerId: player.id,
          cardName: cardInst.card.name,
          instanceId: cardInst.instanceId,
        });
      }

      // Fire `cast_spell` triggers (e.g. Rhystic Study, Niv-Mizzet, Parun, Prosper, Ivy)
      fireTriggers(
        next,
        'cast_spell',
        {
          actorPlayerId: player.id,
          spellCard: cardInst,
          spellTargets: targets,
          castFromZone: originalZone,
          xValue: stackItem.xValue,
        },
        events
      );

      // Extra land drop update if needed happens on resolution; run SBAs
      runStateBasedActions(next, events, (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );

      return finish();
    }

    case 'ACTIVATE_ABILITY': {
      if (!hasPriority) return fail('You do not have priority.');
      const perm = next.cards[action.instanceId];
      if (!perm) return fail('Card not found.');

      // Support Cycling from hand (CR 702.29) when card is in controller's hand!
      if (perm.zone === 'hand' && perm.ownerId === player.id && canActivateCycling(next, player.id, perm.instanceId)) {
        recordUndoSnapshot(next, `${player.name} cycles ${perm.card.name}`);
        next.actionSequence += 1;
        const cycRes = activateCycling(next, player.id, perm.instanceId);
        if (!cycRes.ok) return fail(cycRes.error ?? 'Failed to cycle card.');
        events.push(...cycRes.events);
        fireTriggers(next, 'discard', { sourceInstanceId: perm.instanceId, actorPlayerId: player.id }, events);
        runStateBasedActions(next, events, (deadId, deadCtrl) =>
          fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
        );
        return finish();
      }

      if (perm.zone !== 'battlefield' || perm.controllerId !== player.id || isPhasedOut(perm)) {
        return fail('You do not control that permanent on the battlefield.');
      }

      // CR 613 Layer 6: Permanents with abilities removed (e.g. Humility / Dress Down) cannot activate abilities
      if (hasActiveLayerEffects(next, perm.instanceId)) {
        const permChars = evaluateCardCharacteristics(next, perm.instanceId);
        if (permChars?.abilitiesRemoved) {
          return fail(`${perm.card.name} has lost all abilities.`);
        }
      }

      // Planeswalker loyalty ability routing (CR 306.5d / 606 — check active face so Valki front face isn't treated as Tibalt!)
      if (isActiveFacePlaneswalker(perm)) {
        const loyaltyAbilities = parseLoyaltyAbilities(perm.card);
        if (loyaltyAbilities.length > 0) {
          let loyaltyIdx = action.abilityIndex ?? 0;
          if (action.effectId && action.effectId.startsWith('ext_loyalty:')) {
            const compiledPw = compileCard(perm.card);
            const matchedEff = compiledPw.effects.find((e) => e.id === action.effectId);
            if (matchedEff) {
              const foundIdx = findLoyaltyAbilityIndex(perm.card, matchedEff);
              if (foundIdx !== -1) loyaltyIdx = foundIdx;
            }
          }
          recordUndoSnapshot(next, `${player.name} activates ${perm.card.name} loyalty ability`);
          next.actionSequence += 1;
          const pwRes = activateLoyaltyAbility(next, player.id, perm.instanceId, loyaltyIdx, undefined, {
            targets: action.targets,
            events,
            onDied: (deadId, deadCtrl) =>
              fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
          if (!pwRes.ok) return fail(pwRes.error ?? 'Cannot activate loyalty ability.');
          events.push(...pwRes.events);
          next.passedPriorityPlayerIds = [];
          runStateBasedActions(next, events, (deadId, deadCtrl) =>
            fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
          );
          return finish();
        }
      }

      const actRestriction = getPlayerCastOrActivateRestriction(next, player.id, 'activate', perm);
      if (actRestriction) return fail(actRestriction);

      const compiled = compileCard(perm.card);
      const activatable = compiled.effects.filter(
        (e) => e.timing === 'activated' || e.timing === 'mana_ability'
      );
      // Support Ragost, Deft Gastronaut granted Food ability on any artifact you control & Clan Crafter granted Background ability on commanders you own
      const activeLayerForGrant = hasActiveLayerEffects(next)
        ? evaluateContinuousEffects(next, { battlefieldOnly: true })
        : null;
      const controlsRagost = next.zones.battlefield.some((bid) => {
        const bp = next.cards[bid];
        return Boolean(
          bp &&
            !isPhasedOut(bp) &&
            !bp.faceDown &&
            !activeLayerForGrant?.[bid]?.abilitiesRemoved &&
            bp.controllerId === player.id &&
            bp.card.name.trim().toLowerCase() === 'ragost, deft gastronaut'
        );
      });
      if (controlsRagost && (activeLayerForGrant?.[perm.instanceId]?.isArtifact ?? isArtifact(perm.card))) {
        activatable.push({
          id: 'ragost_food_eat',
          timing: 'activated',
          tier: 'scripted',
          description: '{2}, {T}, Sacrifice this artifact: You gain 3 life. (Ragost, Deft Gastronaut)',
          activationCost: { mana: '{2}', tap: true, sacrificeSelf: true },
          actions: [{ type: 'gain_life', amount: 3, target: 'self' }],
        });
      }
      const controlsClanCrafter = next.zones.battlefield.some((bid) => {
        const bp = next.cards[bid];
        return Boolean(
          bp &&
            !isPhasedOut(bp) &&
            !bp.faceDown &&
            !activeLayerForGrant?.[bid]?.abilitiesRemoved &&
            bp.controllerId === player.id &&
            bp.card.name.trim().toLowerCase() === 'clan crafter'
        );
      });
      if (
        controlsClanCrafter &&
        perm.isCommander &&
        perm.ownerId === player.id &&
        (activeLayerForGrant?.[perm.instanceId]?.isCreature ?? isCreature(perm.card))
      ) {
        activatable.push({
          id: 'ext_act:sac_artifact_1:clan_crafter',
          timing: 'activated',
          tier: 'scripted',
          description: '{2}, Sacrifice an artifact: Put a +1/+1 counter on this creature and draw a card. (Clan Crafter)',
          activationCost: { mana: '{2}' },
          actions: [
            { type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' },
            { type: 'draw', amount: 1, target: 'self' },
          ],
        });
      }
      let chosen: CompiledCardEffect | undefined;
      if (action.effectId) {
        chosen = activatable.find((e) => e.id === action.effectId);
      } else if (action.abilityIndex !== undefined) {
        chosen = activatable[action.abilityIndex];
      } else {
        chosen = activatable.find((e) => e.timing === 'activated') ?? activatable[0];
      }
      if (!chosen) return fail(`${perm.card.name} has no activatable ability.`);

      // #63 rule: NEVER allow activating `ext_act:<tag>:...` abilities with un-enforced extended costs for free!
      const parsedExtCosts = parseSupportedExtendedActCost(chosen.id);
      if (parsedExtCosts === null) {
        return fail(
          `${perm.card.name}'s ability requires an additional cost — resolve via Tabletop Assist.`
        );
      }

      // Route pure mana abilities to TAP_FOR_MANA cleanly
      if (chosen.timing === 'mana_ability') {
        return applyAction(state, {
          type: 'TAP_FOR_MANA',
          playerId: action.playerId,
          instanceId: action.instanceId,
          color: action.manaColorChoice,
        });
      }

      const isEquip = chosen.actions.some((a) => a.type === 'equip');
      const isSorceryOnlyAct =
        isEquip || /\bactivate\s+only\s+as\s+a\s+sorcery\b/i.test(chosen.description ?? '');
      if (isSorceryOnlyAct && (!isActive || !isMainPhase || next.stack.length > 0)) {
        return fail(
          isEquip
            ? 'Equip abilities can only be activated as a sorcery.'
            : `${perm.card.name}'s ability can only be activated as a sorcery.`
        );
      }
      const isOncePerTurnAct = /\bactivate\s+only\s+once\s+each\s+turn\b/i.test(chosen.description ?? '');
      if (
        isOncePerTurnAct &&
        getInternalTagValue(perm, `act_used_turn_${chosen.id}`) === String(next.turnNumber)
      ) {
        return fail(`${perm.card.name}'s ability can only be activated once each turn.`);
      }

      if (parsedExtCosts.length > 0 && !canPayExtendedActCosts(next, player.id, perm, parsedExtCosts)) {
        return fail(`Cannot pay additional activation cost for ${perm.card.name}.`);
      }

      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'commander_effect:lathril_drain_10')) {
        const otherUntappedElves = next.zones.battlefield.filter((bid) => {
          if (bid === perm.instanceId) return false;
          const e = next.cards[bid];
          if (!e || isPhasedOut(e) || e.controllerId !== player.id || e.tapped) return false;
          const tl = getActiveFaceTypeLine(e).toLowerCase();
          return tl.includes('elf') || hasKeyword(getEffectiveKeywords(next, bid), 'changeling');
        }).length;
        if (otherUntappedElves < 10) {
          return fail(`Lathril, Blade of the Elves requires tapping 10 other untapped Elves (only ${otherUntappedElves} available).`);
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:morcant_proliferate')) {
        const untappedElves = next.zones.battlefield.filter((bid) => {
          const e = next.cards[bid];
          if (!e || isPhasedOut(e) || e.controllerId !== player.id || e.tapped) return false;
          const tl = getActiveFaceTypeLine(e).toLowerCase();
          return tl.includes('elf') || hasKeyword(getEffectiveKeywords(next, bid), 'changeling');
        }).length;
        if (untappedElves < 3) {
          return fail(`High Perfect Morcant requires tapping 3 untapped Elves (only ${untappedElves} available).`);
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:peregrin_sac_foods')) {
        const foodCnt = next.zones.battlefield.filter((bid) => {
          const f = next.cards[bid];
          return Boolean(f && !isPhasedOut(f) && f.controllerId === player.id && f.card.typeLine.toLowerCase().includes('food'));
        }).length;
        if (foodCnt < 3) {
          return fail(`Peregrin Took requires sacrificing 3 Foods (only ${foodCnt} available).`);
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:high_market_sac')) {
        const hasCrea = next.zones.battlefield.some((bid) => {
          const cr = next.cards[bid];
          return Boolean(cr && !isPhasedOut(cr) && cr.controllerId === player.id && isCreature(cr.card));
        });
        if (!hasCrea) {
          return fail('High Market requires sacrificing a creature you control.');
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:aggressive_mining_sac')) {
        const hasLand = next.zones.battlefield.some((bid) => {
          const l = next.cards[bid];
          return Boolean(l && !isPhasedOut(l) && l.controllerId === player.id && isLand(l.card));
        });
        if (!hasLand) {
          return fail('Aggressive Mining requires sacrificing a land you control.');
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:coin_of_fate_act')) {
        const gyCreas = (next.zones.graveyards[player.id] ?? []).filter((gid) => next.cards[gid] && isCreature(next.cards[gid].card)).length;
        if (gyCreas < 2) {
          return fail('Coin of Fate requires exiling two creature cards from your graveyard.');
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:kirol_copy_trigger')) {
        const untappedCreas = next.zones.battlefield.filter((bid) => {
          const cr = next.cards[bid];
          return Boolean(cr && !isPhasedOut(cr) && cr.controllerId === player.id && !cr.tapped && isCreature(cr.card));
        }).length;
        const hasOwnTrig = next.stack.some((s) => s.kind === 'triggered_ability' && s.controllerId === player.id);
        if (untappedCreas < 2 || !hasOwnTrig) {
          return fail('Kirol requires tapping two untapped creatures you control and targeting a triggered ability you control.');
        }
      }

      const reqActTarget = isEquip ? 'own_creature' : getRequiredTargetKind([chosen], false, true);
      const actTargets: TargetRef[] = action.targets ? [...action.targets] : [];
      if (isEquip) {
        if (actTargets.length > 0) {
          const ref = actTargets[0];
          if (
            ref.type !== 'card' ||
            !canTargetPermanent(next, ref.instanceId, player.id) ||
            next.cards[ref.instanceId]?.controllerId !== player.id ||
            !isCreature(next.cards[ref.instanceId].card)
          ) {
            return fail('Equip target must be a creature you control that can be targeted.');
          }
        } else {
          const legalEquipTargets = getLegalTargetsForKind(next, player.id, 'own_creature');
          if (legalEquipTargets.length === 0) {
            return fail('No legal creature you control to equip.');
          }
        }
      } else if (reqActTarget) {
        if (actTargets.length > 0) {
          for (const ref of actTargets) {
            if (!isValidExplicitTarget(next, player.id, ref, reqActTarget)) {
              return fail(
                `Invalid target for ${perm.card.name}'s ability (wrong type, wrong zone, or protected by Hexproof/Shroud).`
              );
            }
          }
        } else {
          const legalActTargets = getLegalTargetsForKind(next, player.id, reqActTarget);
          if (legalActTargets.length === 0) {
            return fail(`No legal targets available for ${perm.card.name}'s ability.`);
          }
          if (
            reqActTarget === 'spell' ||
            reqActTarget === 'noncreature_spell' ||
            reqActTarget === 'sorcery_spell' ||
            reqActTarget === 'instant_spell'
          ) {
            actTargets.push(legalActTargets[0]);
          }
        }
      }

      const cost = chosen.activationCost;
      if (cost?.tap) {
        if (perm.tapped) return fail(`${perm.card.name} is already tapped.`);
        if (
          isActiveCreature(perm, next.turnNumber) &&
          perm.summoningSick &&
          !hasKeyword(getEffectiveKeywords(next, perm.instanceId), 'haste')
        ) {
          return fail(`${perm.card.name} has summoning sickness.`);
        }
      }
      if (cost?.life && cost.life > 0) {
        if (player.life < cost.life) {
          return fail('Not enough life to activate ability.');
        }
        // CR 119.4: A player whose life total can't change cannot pay life > 0!
        if (applyLifeChangeReplacements(next, player.id, -cost.life).blocked) {
          return fail("Cannot pay life cost while your life total can't change.");
        }
      }
      if (cost?.discard && (next.zones.hands[player.id]?.length ?? 0) < cost.discard) {
        return fail(`Requires discarding ${cost.discard} card(s) from hand.`);
      }

      const rawActX = (action as { xValue?: number }).xValue;
      const actXValue = Math.max(0, rawActX ?? 0);
      const targetsOwnCreatureForHojo =
        isEquip ||
        reqActTarget === 'own_creature' ||
        actTargets.some(
          (ref) =>
            ref.type === 'card' &&
            next.cards[ref.instanceId]?.controllerId === player.id &&
            isCreature(next.cards[ref.instanceId].card)
        );
      let tapPlan: ReturnType<typeof computeAutoTapPlan> = {
        taps: [],
        resultingPool: player.manaPool,
      };
      const reducedAct = cost?.mana
        ? applyActivatedAbilityCostReduction(next, perm, parseManaCost(cost.mana), undefined, {
            targetsOwnCreature: targetsOwnCreatureForHojo,
          })
        : { cost: null, usedHojoId: undefined };
      const manaCost = reducedAct.cost;
      if (manaCost) {
        tapPlan = computeAutoTapPlan(next, player.id, manaCost, 0, actXValue);
        if (!tapPlan) {
          return fail(`Not enough mana to activate ${perm.card.name}.`);
        }
      }

      recordUndoSnapshot(next, `${player.name} activates ${perm.card.name}`);
      next.actionSequence += 1;

      if (isOncePerTurnAct) {
        setInternalTag(perm, `act_used_turn_${chosen.id}`, String(next.turnNumber));
      }

      // CR 602.2a / 603.3: Put the activated ability onto the stack BEFORE paying costs so triggers
      // fired during cost payment (e.g. Sakura-Tribe Elder sacrifice + Blood Artist + Zulaport Cutthroat)
      // go on top of the activated ability and are captured cleanly by simultaneous trigger ordering!
      const stackItem: StackItem = {
        id: `stk_${next.actionSequence}_${perm.instanceId}`,
        kind: 'activated_ability',
        sourceInstanceId: perm.instanceId,
        controllerId: player.id,
        cardName: perm.card.name,
        card: perm.card,
        abilityText: chosen.description,
        targets: actTargets,
        xValue: (manaCost?.xCount ?? 0) > 0 || (rawActX !== undefined && rawActX > 0) ? actXValue : undefined,
        automationTier: chosen.tier,
        compiledEffects: [chosen],
        createdAtTurn: next.turnNumber,
      };
      next.stack.push(stackItem);
      next.passedPriorityPlayerIds = [];

      if (manaCost && tapPlan) {
        executeAutoTap(next, player, tapPlan.taps, events);
        const rem = payManaCost(player.manaPool, manaCost, 0, actXValue);
        if (!rem) return fail('Failed to pay activation mana cost.');
        player.manaPool = rem;
      }
      if (reducedAct.usedHojoId && next.cards[reducedAct.usedHojoId]) {
        setInternalTag(next.cards[reducedAct.usedHojoId], 'hojo_used_turn', String(next.turnNumber));
        drawCardsForPlayer(next, player.id, 1, events);
        events.push(`Professor Hojo reduces activation cost by {2} and ${player.name} draws a card.`);
      }
      if (cost?.tap) perm.tapped = true;
      if (parsedExtCosts.length > 0) {
        const paidRes = payExtendedActCosts(next, player.id, perm, parsedExtCosts, events);
        if (paidRes.xPaid !== undefined) {
          stackItem.xValue = paidRes.xPaid;
        }
      }
      if (cost?.life) {
        const lifeRep = applyLifeChangeReplacements(next, player.id, -cost.life);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          player.life += lifeRep.finalDelta;
          recordTurnLifeChange(next, player.id, lifeRep.finalDelta);
          if (lifeRep.finalDelta < 0) {
            fireTriggers(
              next,
              'lose_life',
              { actorPlayerId: player.id, xValue: Math.abs(lifeRep.finalDelta) },
              events
            );
          }
        }
      }
      if (cost?.discard && cost.discard > 0) {
        const hand = next.zones.hands[player.id] ?? [];
        for (let di = 0; di < cost.discard; di++) {
          const discId = hand[hand.length - 1];
          if (discId) {
            moveCardToZone(next, discId, 'graveyard', { events });
            fireTriggers(next, 'discard', { sourceInstanceId: discId, actorPlayerId: player.id }, events);
          }
        }
      }
      if (cost?.sacrificeSelf) {
        moveCardToZone(next, perm.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        fireTriggers(next, 'sacrifice', { sourceInstanceId: perm.instanceId, actorPlayerId: player.id }, events);
      }

      for (const ref of actTargets) {
        if (ref.type === 'card' && next.cards[ref.instanceId]?.zone === 'battlefield') {
          fireTriggers(
            next,
            'becomes_target',
            { sourceInstanceId: ref.instanceId, actorPlayerId: player.id },
            events
          );
        }
      }
      fireVadmirCrimeTriggers(next, player.id, actTargets, events);

      if (reqActTarget && actTargets.length === 0) {
        const legalActTargets = getLegalTargetsForKind(next, player.id, reqActTarget);
        next.pendingChoice = {
          id: `choice_target_${next.actionSequence}`,
          kind: 'targeting',
          playerId: player.id,
          prompt: isEquip
            ? `Choose creature to equip ${perm.card.name}`
            : `Choose target for ${perm.card.name}`,
          sourceInstanceId: perm.instanceId,
          stackItemId: stackItem.id,
          cardName: perm.card.name,
          minSelections: 1,
          maxSelections: 1,
          options: legalActTargets.map((t, idx) => ({
            id: `tgt_${idx}`,
            label:
              t.type === 'card'
                ? next.cards[t.instanceId]?.card.name ?? t.instanceId
                : t.type === 'player'
                ? next.players.find((p) => p.id === t.playerId)?.name ?? t.playerId
                : next.stack.find((s) => s.id === t.stackItemId)?.cardName ?? t.stackItemId,
            target: t,
            instanceId: t.type === 'card' ? t.instanceId : undefined,
          })),
        };
      }

      const msg = `${player.name} activates ${perm.card.name}: ${chosen.description}`;
      events.push(msg);
      appendLog(next, 'ability', msg, {
        actorPlayerId: player.id,
        cardName: perm.card.name,
        instanceId: perm.instanceId,
      });

      runStateBasedActions(next, events, (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );
      return finish();
    }

    case 'DECLARE_ATTACKERS': {
      recordUndoSnapshot(next, `${player.name} declares attackers`);
      next.actionSequence += 1;
      // Temporarily tag declared batch counts so attack triggers (Exalted, Aurelia, Mangara) read exact count
      // even if combat.ts populates state.combat after fireTriggers, then clear immediately after.
      const defCounts = new Map<string, number>();
      for (const a of action.attackers) {
        defCounts.set(a.defendingPlayerId, (defCounts.get(a.defendingPlayerId) ?? 0) + 1);
      }
      for (const a of action.attackers) {
        const c = next.cards[a.attackerId];
        if (!c) continue;
        setInternalTag(c, 'declared_attackers_batch', String(action.attackers.length));
        for (const [defId, cnt] of defCounts) {
          setInternalTag(c, `declared_atk_def_${defId}`, String(cnt));
        }
      }
      const res = executeDeclareAttackers(next, player.id, action.attackers, events);
      for (const a of action.attackers) {
        const c = next.cards[a.attackerId];
        if (!c) continue;
        removeInternalTag(c, 'declared_attackers_batch');
        for (const defId of defCounts.keys()) {
          removeInternalTag(c, `declared_atk_def_${defId}`);
        }
      }
      if (!res.ok) return fail(res.error ?? 'Invalid attacker declaration.');
      next.passedPriorityPlayerIds = [];
      // CR 508.8: If no creatures are declared as attackers, skip declare_blockers & combat damage cleanly to end_of_combat
      if (action.attackers.length === 0) {
        setStep(next, 'end_of_combat');
      }
      next.priorityPlayerIndex = next.activePlayerIndex;
      runStateBasedActions(next, events, (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );
      return finish();
    }

    case 'DECLARE_BLOCKERS': {
      recordUndoSnapshot(next, `${player.name} declares blockers`);
      next.actionSequence += 1;
      const res = executeDeclareBlockers(next, player.id, action.blockers, events);
      if (!res.ok) return fail(res.error ?? 'Invalid blocker declaration.');

      // CR 509.1: Advance priority to next living defending player in APNAP order who has NOT yet declared blockers, else active player
      const attackedIds = new Set(next.combat.attackers.map((a) => a.defendingPlayerId));
      let nextDefIdx = -1;
      for (let offset = 1; offset <= next.players.length; offset++) {
        const idx = (next.activePlayerIndex + offset) % next.players.length;
        const cand = next.players[idx];
        if (
          cand &&
          !cand.eliminated &&
          cand.id !== player.id &&
          attackedIds.has(cand.id) &&
          !hasDefenderDeclaredBlockers(next, cand.id)
        ) {
          nextDefIdx = idx;
          break;
        }
      }

      next.passedPriorityPlayerIds = [];
      next.priorityPlayerIndex = nextDefIdx !== -1 ? nextDefIdx : next.activePlayerIndex;

      runStateBasedActions(next, events, (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );
      return finish();
    }

    case 'PASS_PRIORITY': {
      if (!hasPriority) return fail('You do not currently hold priority.');
      // CR 701.38b / 508.1d: Active player cannot bypass Goad by passing out of declare_attackers with 0 attackers
      if (
        next.step === 'declare_attackers' &&
        isActive &&
        next.combat.attackers.length === 0 &&
        next.stack.length === 0
      ) {
        const goadCheck = validateGoadAttackDeclarations(next, player.id, []);
        if (!goadCheck.ok) {
          return fail(goadCheck.error ?? 'Goaded creature must attack this combat.');
        }
      }
      next.actionSequence += 1;
      const { manualAssistNeeded } = processPassPriority(next, player.id, events);
      return finish(manualAssistNeeded);
    }

    case 'ADVANCE_STEP': {
      if (!hasPriority) return fail('You do not currently hold priority.');
      if (
        next.step === 'declare_attackers' &&
        isActive &&
        next.combat.attackers.length === 0 &&
        next.stack.length === 0
      ) {
        const goadCheck = validateGoadAttackDeclarations(next, player.id, []);
        if (!goadCheck.ok) {
          return fail(goadCheck.error ?? 'Goaded creature must attack this combat.');
        }
      }
      next.actionSequence += 1;
      // In Solo Goldfish (1 alive player) with empty stack, immediately advance step
      if (getAlivePlayers(next).length === 1 && next.stack.length === 0) {
        advanceToNextStep(next, events);
        return finish();
      }
      const { manualAssistNeeded } = processPassPriority(next, player.id, events);
      return finish(manualAssistNeeded);
    }

    default:
      return fail(`Unsupported action type: ${(action as { type: string }).type}`);
  }
}

/**
 * Build a persistent `MatchRecord` summary from a completed (or snapshot) `GameState`
 * for Pod Statistics tracking (winrates, commanders, deck inclusions, and actual casts).
 */
export function buildMatchRecordFromGame(
  state: GameState,
  recordedByUid: string,
  roomName?: string
): MatchRecord {
  const completedAt = state.completedAt ?? new Date().toISOString();
  const startedMs = Date.parse(state.startedAt);
  const completedMs = Date.parse(completedAt);
  const durationSeconds =
    Number.isFinite(startedMs) && Number.isFinite(completedMs)
      ? Math.max(0, Math.round((completedMs - startedMs) / 1000))
      : 0;

  const winnerIds = new Set(state.winnerIds ?? (state.winnerId ? [state.winnerId] : []));
  const totalPlayers = state.players.length;

  // Compute placement: winners = 1, eliminated players ordered reverse of eliminationOrder
  const players: MatchPlayerResult[] = state.players.map((p) => {
    const isWinner = winnerIds.has(p.id);
    let placement: number;
    if (isWinner) {
      placement = 1;
    } else if (p.eliminated && p.eliminationOrder !== undefined) {
      placement = Math.max(2, totalPlayers - p.eliminationOrder + 1);
    } else {
      placement = winnerIds.size > 0 ? 2 : 1;
    }

    const cmdCards = p.commanders
      .map((id) => state.cards[id]?.card)
      .filter((c): c is NonNullable<typeof c> => Boolean(c));

    const commanderNames = cmdCards.map((c) => c.name);
    const commanderImageUrl =
      cmdCards[0]?.imageUris?.artCrop ??
      cmdCards[0]?.imageUris?.normal ??
      cmdCards[0]?.imageUris?.small;

    const identitySet = new Set<ManaColor>();
    for (const c of cmdCards) {
      for (const col of c.colorIdentity) {
        if (col !== 'C') identitySet.add(col);
      }
    }

    // Total commander combat damage dealt by this player's commander(s) across all opponents
    let commanderDamageDealt = 0;
    for (const other of state.players) {
      if (other.id === p.id) continue;
      for (const cmdId of p.commanders) {
        commanderDamageDealt += other.commanderDamageTaken[cmdId] ?? 0;
      }
    }

    const deckCardNames =
      p.deckCardNames && p.deckCardNames.length > 0
        ? Array.from(new Set(p.deckCardNames))
        : Array.from(
            new Set(
              Object.values(state.cards)
                .filter((c) => c.ownerId === p.id && !c.isToken)
                .map((c) => c.card.name)
            )
          );

    return {
      playerId: p.id,
      uid: p.uid,
      displayName: p.name,
      isBot: p.isBot,
      seatIndex: p.seatIndex,
      deckId: p.deckId,
      deckName: p.deckName ?? 'Commander Deck',
      commanders: commanderNames,
      commanderImageUrl,
      colorIdentity: (['W', 'U', 'B', 'R', 'G'] as ManaColor[]).filter((c) => identitySet.has(c)),
      placement,
      isWinner,
      eliminatedReason: p.eliminatedReason,
      finalLife: p.life,
      commanderDamageDealt,
      deckCardNames,
      cardsCast: { ...p.cardsCastThisGame },
    };
  });

  players.sort((a, b) => a.placement - b.placement || a.seatIndex - b.seatIndex);

  const winnerPlayer = players.find((p) => p.isWinner);
  const participantUids = Array.from(new Set(state.players.map((p) => p.uid)));

  return {
    id: `match_${state.gameId}_${state.actionSequence}`,
    roomId: state.roomId,
    roomName,
    format: 'commander',
    recordedByUid,
    participantUids,
    playerCount: state.players.length,
    turnsPlayed: state.turnNumber,
    durationSeconds,
    isSoloGoldfish: state.players.length === 1,
    winnerUid: winnerPlayer?.uid,
    winnerName: winnerPlayer?.displayName,
    players,
    startedAt: state.startedAt,
    completedAt,
  };
}

export interface SandboxCardPlacement {
  card: CardData;
  zone: ZoneType;
  count?: number;
  tapped?: boolean;
  summoningSick?: boolean;
  isCommander?: boolean;
  isToken?: boolean;
  counters?: Record<string, number>;
}

export interface CreateSandboxPlayerInput {
  id: string;
  uid: string;
  name: string;
  isBot?: boolean;
  botDifficulty?: BotDifficulty;
  deck: Deck;
  life?: number;
  startingMana?: Partial<ManaPool>;
  clearOpeningHand?: boolean;
  placements?: SandboxCardPlacement[];
}

export interface CreateSandboxGameOptions {
  roomId?: string;
  players: CreateSandboxPlayerInput[];
  settings?: Partial<GameSettings>;
  startingStep?: Step;
  rngSeed?: number;
}

/**
 * Create a ready-to-play Rules Sandbox `GameState` that skips the Mulligan phase, starts
 * directly in Main Phase 1 (or any chosen step), and populates custom hands, boards,
 * commanders, life totals, and floating mana for every seat.
 */
export function createSandboxGame(options: CreateSandboxGameOptions): GameState {
  let state = createGame({
    roomId: options.roomId ?? 'sandbox-local',
    players: options.players.map((p) => ({
      id: p.id,
      uid: p.uid,
      name: p.name,
      isBot: p.isBot,
      botDifficulty: p.botDifficulty,
      deck: p.deck,
    })),
    settings: {
      ...DEFAULT_GAME_SETTINGS,
      allowUndo: true,
      ...(options.settings ?? {}),
    },
    rngSeed: options.rngSeed,
  });

  const actorId = options.players[0]?.id ?? 'p1';
  const step: Step = options.startingStep ?? 'precombat_main';

  // Skip mulligan cleanly into active turn 1 main phase
  const next = deepCloneState(state);
  next.status = 'playing';
  next.turnNumber = 1;
  next.activePlayerIndex = 0;
  next.priorityPlayerIndex = 0;
  setStep(next, step);

  for (const pOpt of options.players) {
    const player = next.players.find((p) => p.id === pOpt.id);
    if (!player) continue;
    player.hasKeptHand = true;
    player.landPlaysRemaining = 1;
    player.landPlaysPerTurn = 1;
    if (typeof pOpt.life === 'number' && Number.isFinite(pOpt.life)) {
      player.life = pOpt.life;
    }
    if (pOpt.clearOpeningHand) {
      const handIds = [...(next.zones.hands[player.id] ?? [])];
      next.zones.hands[player.id] = [];
      for (const hid of handIds) {
        if (next.cards[hid]) {
          next.cards[hid].zone = 'library';
          next.zones.libraries[player.id].push(hid);
        }
      }
    }
    if (pOpt.startingMana) {
      const colors: ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];
      for (const c of colors) {
        const amt = pOpt.startingMana[c] ?? 0;
        if (amt > 0) player.manaPool[c] = amt;
      }
    }
  }
  state = next;

  for (const pOpt of options.players) {
    for (const placement of pOpt.placements ?? []) {
      const beforeIds = new Set(Object.keys(state.cards));
      const res = applyAction(state, {
        type: 'SANDBOX_SPAWN_CARD',
        playerId: actorId,
        targetPlayerId: pOpt.id,
        card: placement.card,
        zone: placement.zone,
        count: placement.count ?? 1,
        tapped: placement.tapped ?? false,
        summoningSick: placement.summoningSick ?? false,
        isCommander: placement.isCommander,
      });
      if (res.ok) {
        state = res.state;
        if (placement.isToken || placement.counters) {
          for (const id of Object.keys(state.cards)) {
            if (beforeIds.has(id)) continue;
            const inst = state.cards[id];
            if (!inst) continue;
            if (placement.isToken) inst.isToken = true;
            if (placement.counters) {
              inst.counters = { ...inst.counters, ...placement.counters };
            }
          }
        }
      }
    }
  }

  // Clear setup undo snapshots so Undo cleanly rolls back user's own test actions
  syncStaticRevealState(state);
  return {
    ...state,
    turnStats: createEmptyTurnStats(),
    undoHistory: [],
  };
}
