import type {
  BotDifficulty,
  CardData,
  CardInstance,
  CombatDamageAssignment,
  CompiledCardEffect,
  CompiledEffectAction,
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
  boardMayHaveAbilityRemoval,
  createFallbackCardData,
  createTokenCardInstance,
  effectBelongsToActiveFace,
  getActiveFaceOracleText,
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasFlash,
  hasKeyword,
  hasLandBackFace,
  hasPrintedChangeling,
  isActiveArtifact,
  isActiveCreature,
  isActiveEnchantment,
  isActiveLand,
  isActivePlaneswalker,
  isArtifact,
  isAura,
  isCreature,
  isEnchantment,
  isEquipment,
  isInstant,
  isLand,
  isActiveLegendary,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  isSorcery,
  parseStatNumber,
  registerDynamicStaticResolvers,
  registerLayerBatchResolver,
  registerLayerCharacteristicsResolver,
  sourceBlockedByTargetProtection,
} from './cardUtils';
import {
  buildPendingDamageAssignment,
  executeDeclareAttackers,
  executeDeclareBlockers,
  getEligibleAttackers,
  getEligibleBlockers,
  getMustAttackEachCombatIds,
  hasDefenderDeclaredBlockers,
  hasFirstStrikeDamageStep,
  resolveCombatDamage,
  validateCombatDamageAssignment,
} from './combat';
import { compileCard, compileModalModeClauses } from './compiler';
import {
  evaluateDynamicCostReduction,
  evaluateDynamicMetric,
  evaluateDynamicStaticKeywords,
  evaluateDynamicStaticPTBonus,
  executePipBoyMode,
  getInitiativePlayerId,
  getPlayerEmblems,
  getPlayerEnergy,
  hasCastMatchingSpellThisTurn,
  hasInstanceSubtype,
  isSpellUncounterable,
  matchesSpellCostFilter,
  pushKeyToTheCityUntapTrigger,
  setPlayerEnergy,
  takeInitiativeForPlayer,
} from './dynamicRuntime';
import {
  applyNineLivesPreventCounter,
  drawCardsForPlayer,
  firePreventedPlayerDamageTriggers,
  fireProsperPactBoonTriggers,
  fireSpiritLinkDamageTriggers,
  fireSunDropletDamageTriggers,
  fireTapOpponentCreatureTriggers,
  fireTriggers,
  getRequiredTargetKind,
  getRequiredTargetKindForCard,
  registerMechanicsEffectHooks,
  registerWardEnforcementHook,
  resolveTopOfStack,
  type RequiredTargetKind,
} from './effects';
import {
  combineF2ModeCosts,
  findFoilDiscardPair,
  findPitchEvokeExileCard,
  fireF2CrimeTriggers,
  fireF2ScryTriggers,
  getAdventureFace,
  getAftermathBackFace,
  getF2CastTimingError,
  getF2SpreeOrTieredSpec,
  getForetellCost,
  isAdventureCard,
  isStackSpellCreature,
  isStackSpellInstant,
  isStackSpellInstantOrSorcery,
  isStackSpellSorcery,
  registerF2RuntimeHooks,
} from './fdtomlinSpellsCreaturesA';
import { evaluateCardCharacteristics, evaluateContinuousEffects } from './layers';
import {
  executeManualTabletopAction,
  expireManualCharacteristicOverridesForTurn,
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
  activateTransmute,
  buildModalPendingChoice,
  canActivateCycling,
  canActivateTransmute,
  clearExpiredGoadsForPlayer,
  computeAdditionalManaCost,
  createStormCopies,
  exileIfFlashback,
  getMonarch,
  getSelectedModeClauses,
  handleMonarchEndStepDraw,
  handleMonarchPlayerLeftGame,
  countCascadeInstances,
  hasStorm,
  parseAlternateCosts,
  parseModalChoices,
  phaseInPlayerBoard,
  resolveCascade,
  resolveEvokeSacrifice,
  resolveGiftPromise,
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
  addPlayerRestrictedMana,
  clearPlayerRestrictedMana,
  collectPlayerManaSources,
  computeAutoTapPlan,
  createEmptyManaPool,
  getActiveHighTideCount,
  getManaSourceInfo,
  parseManaCost,
  payManaFromPoolForContext,
  reconcilePlayerRestrictedManaAfterRetention,
} from './mana';
import { hashStringToSeed, shuffleArray } from './rng';
import {
  getExtendedSpellCostReduction,
  isFreeWithCommander,
} from './runtimeHandlers';
import {
  appendLog,
  canPayLifeWithAshiok,
  canTargetPermanent,
  canTargetPlayer,
  checkWinCondition,
  clearCreatureDamagedByTags,
  createEmptyTurnStats,
  eliminatePlayer,
  flushTriggerQueueAPNAP,
  getInternalTagValue,
  hasInternalTag,
  hasPlayerAttackedThisTurn,
  getStablePlayerTagAnchor,
  isLegalAuraHost,
  moveCardToZone,
  payLifeWithAshiokReplacement,
  recordInstantSorceryCastThisTurn,
  recordTurnLandPlayed,
  recordTurnLifeChange,
  recordTurnSpellCast,
  removeInternalTag,
  removeInternalTagsByPrefix,
  removePermanentFromCombat,
  resetTurnStats,
  runStateBasedActions,
  setInternalTag,
  shufflePlayerLibrary,
  tryApplyUmbraArmor,
} from './sba';

// Wire CR 613 Layer pipeline & dynamic static evaluators into `cardUtils`, and mechanics hooks into `effects` at module load
registerLayerCharacteristicsResolver(evaluateCardCharacteristics);
registerLayerBatchResolver((state) => evaluateContinuousEffects(state, { battlefieldOnly: true }));
registerDynamicStaticResolvers({
  evaluatePTBonus: evaluateDynamicStaticPTBonus,
  evaluateKeywords: evaluateDynamicStaticKeywords,
});
registerMechanicsEffectHooks({ resolveEvokeSacrifice, exileIfFlashback, resolveGiftPromise });

// ============================================================================
// Extended Activated Cost Engine (`ext_act:<tag>[:<tag>...]:<n>`) & Special Mana Abilities
// ============================================================================

type ParsedExtActCost =
  | { kind: 'sac'; other: boolean; filter: string; count: number | 'x'; allowMore?: boolean; exactMvX?: boolean }
  | {
      kind: 'remove_counter';
      count: number | 'x';
      counterType: string;
      fromSelf: boolean;
      targetFilter: 'creature' | 'permanent';
      singlePermanent: boolean;
      exileSelfAfter?: boolean;
    }
  | { kind: 'tap'; count: number | 'x'; filter: string; other?: boolean }
  | { kind: 'tap_total_power'; minPower: number; other: boolean }
  | { kind: 'exile_gy'; filter: string; count: number }
  | { kind: 'exile_self' }
  | { kind: 'exile_perm'; other: boolean; filter: string; count: number | 'x'; plusOneMvX?: boolean; sumMvX?: boolean }
  | { kind: 'mill'; count: number }
  | { kind: 'forage' }
  | { kind: 'discard_filter'; filter: string; count: number }
  | { kind: 'discard_hand' }
  | { kind: 'energy'; amount: number }
  | { kind: 'untap_self' }
  | { kind: 'bounce'; filter: string };

const EXT_WORD_COUNT: Record<string, number> = {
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

function parseExtWordCount(token: string): number | null {
  const clean = token.trim().toLowerCase();
  if (/^\d+$/.test(clean)) return parseInt(clean, 10);
  return EXT_WORD_COUNT[clean] ?? null;
}

function parseScriptedDescriptionCosts(
  eff: CompiledCardEffect | undefined,
  description: string,
  cardName?: string
): ParsedExtActCost[] {
  if (!description) return [];
  if (eff?.activationCost?.sacrificeSelf) return [];
  if (eff && getStationSacrificeRequirement(eff.id)) return [];
  if (
    eff?.actions.some(
      (a) =>
        a.type === 'scripted_handler' &&
        (a.scriptId.startsWith('altar_sac_mana:') ||
          a.scriptId.startsWith('sac_') ||
          a.scriptId === 'v4:jitte_activate' ||
          a.scriptId === 'v4:koma_sac_serpent' ||
          a.scriptId === 'koma_sac_serpent' ||
          a.scriptId === 'v4:sivriss_activate')
    )
  ) {
    return [];
  }
  const firstLine = description.split(/\r?\n/)[0] ?? '';
  const colonIdx = firstLine.indexOf(':');
  if (colonIdx <= 0) return [];
  const rawCost = firstLine
    .slice(0, colonIdx)
    .replace(/^[A-Za-z0-9'\s-]{2,36}\s+[—–-]\s+/, '')
    .trim();
  if (!rawCost) return [];

  const cardLow = (cardName ?? '').trim().toLowerCase();
  const shortCardLow = cardLow.includes(',') ? cardLow.slice(0, cardLow.indexOf(',')).trim() : cardLow;
  const parsed: ParsedExtActCost[] = [];
  const parts = rawCost.split(',').map((p) => p.trim()).filter(Boolean);

  for (const part of parts) {
    // Sacrifice permanent cost ("Sacrifice another creature", "Sacrifice a Food", "Sacrifice two Saprolings", "Sacrifice another creature or artifact")
    const sacMatch = part.match(/^sacrifice\s+(.+)$/i);
    if (sacMatch) {
      const rest = sacMatch[1].trim();
      const restLow = rest.toLowerCase();
      if (
        restLow === '~' ||
        restLow === 'it' ||
        /^this\s+(?:creature|artifact|enchantment|land|permanent|planeswalker)\b/.test(restLow) ||
        (cardLow && restLow === cardLow) ||
        (shortCardLow && restLow === shortCardLow)
      ) {
        continue;
      }
      const m = rest.match(/^(another|a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(.+)$/i);
      if (m) {
        const cntToken = m[1].toLowerCase();
        const isAnother = cntToken === 'another';
        const count = isAnother ? 1 : (parseExtWordCount(cntToken) ?? 1);
        const objRaw = m[2].trim().toLowerCase();
        const other = isAnother || /^other\s+/.test(objRaw);
        const filter = objRaw
          .replace(/^other\s+/, '')
          .replace(/\s+you\s+control$/, '')
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_|_$/g, '');
        if (filter && filter !== 'x') {
          parsed.push({ kind: 'sac', other, filter, count });
        }
      }
      continue;
    }

    // Remove counter cost ("Remove a counter from a creature you control", "Remove six +1/+1 counters from Karlov")
    const remMatch = part.match(
      /^remove\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:([+-]\d+\/[+-]\d+|[a-z]+)\s+)?counters?\s+from\s+(.+)$/i
    );
    if (remMatch) {
      const cnt = parseExtWordCount(remMatch[1]) ?? 1;
      const counterType = remMatch[2] ? remMatch[2].toLowerCase() : 'any';
      const tgt = remMatch[3].trim().toLowerCase();
      const fromSelf = Boolean(
        tgt === '~' ||
        tgt === 'it' ||
        /^this\s+(?:creature|artifact|enchantment|land|permanent|planeswalker)\b/.test(tgt) ||
        (cardLow && tgt === cardLow) ||
        (shortCardLow && tgt === shortCardLow)
      );
      const targetFilter: 'creature' | 'permanent' =
        tgt.includes('permanent') && !tgt.includes('creature') ? 'permanent' : 'creature';
      parsed.push({
        kind: 'remove_counter',
        count: cnt,
        counterType,
        fromSelf,
        targetFilter,
        singlePermanent: !tgt.includes('among'),
      });
      continue;
    }

    // Tap untapped permanent(s) cost ("Tap two untapped Foods you control", "Tap an untapped artifact you control")
    const tapMatch = part.match(/^tap\s+(another|a|an|one|two|three|four|five|\d+)\s+untapped\s+(.+)$/i);
    if (tapMatch) {
      const cntTok = tapMatch[1].toLowerCase();
      const other = cntTok === 'another';
      const count = other ? 1 : (parseExtWordCount(cntTok) ?? 1);
      const filter = tapMatch[2]
        .trim()
        .toLowerCase()
        .replace(/^other\s+/, '')
        .replace(/\s+you\s+control$/, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '');
      if (filter && filter !== 'x') {
        parsed.push({ kind: 'tap', count, filter, other });
      }
    }
  }

  return parsed;
}

/**
 * Parse all extended activation cost tags inside `ext_act:<tag1>[:<tag2>...]:<idx>`,
 * as well as sacrifice/remove-counter costs declared in scripted (`c1k_*`, `t2k_*`) or `ext_modal:` descriptions.
 * Returns `null` if ANY `ext_act:` tag is unsupported (preserving fail-closed #63 guardrail!).
 */
function parseExtendedActCostTags(
  effectId: string,
  description = '',
  eff?: CompiledCardEffect,
  cardName?: string
): ParsedExtActCost[] | null {
  if (!effectId.startsWith('ext_act:')) {
    if (effectId.startsWith('ext_loyalty:')) return [];
    return parseScriptedDescriptionCosts(eff, description, cardName);
  }
  const parts = effectId.split(':');
  if (parts.length < 3 || !parts[1]) return [];
  const rawTags = parts.slice(1, -1);
  const parsed: ParsedExtActCost[] = [];
  const descLow = description.toLowerCase();
  const costPortion = descLow.includes(':') ? descLow.slice(0, descLow.indexOf(':')) : descLow;

  for (const rawTag of rawTags) {
    const tag = rawTag.trim().toLowerCase();
    if (!tag) continue;

    // 1. Untap self ({Q})
    if (tag === 'untap') {
      parsed.push({ kind: 'untap_self' });
      continue;
    }

    // 2. Energy payment (`energy_<N>` or `pay_e[_e]*`)
    const enNum = tag.match(/^energy_(\d+)$/);
    if (enNum) {
      parsed.push({ kind: 'energy', amount: parseInt(enNum[1], 10) });
      continue;
    }
    const enSym = tag.match(/^pay_(e(?:_e)*)$/);
    if (enSym) {
      parsed.push({ kind: 'energy', amount: enSym[1].split('_').length });
      continue;
    }

    // 3. Sacrifice permanent (`sac_(other_)?<filter>_<N|x>`, `sac_or_more_<filter>_1`, `sac_<filter>_with_mana_value_x...`)
    if (tag.startsWith('sac_')) {
      const sacXMatch = tag.match(/^sac_(other_)?(.+?)_x$/);
      if (sacXMatch) {
        parsed.push({
          kind: 'sac',
          other: Boolean(sacXMatch[1]),
          filter: sacXMatch[2].replace(/_you_control$/, ''),
          count: 'x',
        });
        continue;
      }
      const sacOrMoreMatch = tag.match(/^sac_or_more_(other_)?(.+?)_\d+$/);
      if (sacOrMoreMatch) {
        parsed.push({
          kind: 'sac',
          other: Boolean(sacOrMoreMatch[1]),
          filter: sacOrMoreMatch[2].replace(/_you_control$/, ''),
          count: 'x',
          allowMore: true,
        });
        continue;
      }
      const sacMvXMatch = tag.match(/^sac_([a-z_]+?)_(?:you_control_)?with_mana_value_x(?:_(other)_than_[a-z0-9_]+)?_\d+$/);
      if (sacMvXMatch) {
        parsed.push({
          kind: 'sac',
          other: Boolean(sacMvXMatch[2]) || tag.includes('other_than'),
          filter: sacMvXMatch[1].replace(/^an?_/, '').replace(/_you_control$/, ''),
          count: 1,
          exactMvX: true,
        });
        continue;
      }
      if (/(?:^|_)x(?:_|$)|or_more/.test(tag)) return null;
      const fmtA = tag.match(/^sac_(other_)?(.+?)_(\d+)$/);
      if (fmtA) {
        parsed.push({
          kind: 'sac',
          other: Boolean(fmtA[1]),
          filter: fmtA[2],
          count: Math.max(1, parseInt(fmtA[3], 10)),
        });
        continue;
      }
      const rest = tag.slice(4);
      const other = rest.startsWith('another_') || rest.startsWith('other_');
      const noOther = rest.replace(/^(?:another_|other_)/, '');
      const leadCntMatch = noOther.match(/^(a|an|one|two|three|four|five|six|\d+)_(.+)$/);
      const count = leadCntMatch ? (parseExtWordCount(leadCntMatch[1]) ?? 1) : 1;
      const rawFilter = (leadCntMatch ? leadCntMatch[2] : noOther).replace(/_you_control$/, '');
      if (!rawFilter || rawFilter === 'x') return null;
      parsed.push({ kind: 'sac', other, filter: rawFilter, count });
      continue;
    }

    // 4. Remove counter(s) (`rem_<N|x>_<counterType>(_self)?`, `rem_remove_<cnt|x|any_number_of>_<counter?>_counters?_from_<target>`)
    if (tag.startsWith('rem_')) {
      const exileSelfAfter = /\band\s+exile\s+(?:it|this\s+\w+)/.test(costPortion);
      const fmtX = tag.match(/^rem_x_(.+?)(_self)?$/);
      if (fmtX) {
        const fromSelf = Boolean(fmtX[2]) || /\bfrom\s+(?:this\s+\w+|it)\b/.test(costPortion);
        const targetFilter: 'creature' | 'permanent' =
          !fromSelf && /\b(?:permanent|artifact|enchantment|planeswalker)s?\b/.test(costPortion) && !/\bcreatures?\b/.test(costPortion)
            ? 'permanent'
            : 'creature';
        const singlePermanent = fromSelf || !/\bamong\b/.test(costPortion);
        parsed.push({
          kind: 'remove_counter',
          count: 'x',
          counterType: fmtX[1].replace(/_/g, ' '),
          fromSelf,
          targetFilter,
          singlePermanent,
          exileSelfAfter,
        });
        continue;
      }
      const fmtXLong = tag.match(/^rem_remove_(?:x|any_number_of)_(?:(.+?)_)?counters?_from_(.+)$/);
      if (fmtXLong) {
        let cType = fmtXLong[1] ? fmtXLong[1].replace(/_/g, ' ') : 'any';
        if (cType === '1 1') cType = costPortion.includes('-1/-1') ? '-1/-1' : '+1/+1';
        const tgtSlug = fmtXLong[2];
        const fromSelf =
          tgtSlug.startsWith('this_') ||
          tgtSlug === 'it' ||
          (!tgtSlug.includes('creature') && !tgtSlug.includes('permanent') && !tgtSlug.includes('among'));
        const targetFilter: 'creature' | 'permanent' =
          tgtSlug.includes('permanent') && !tgtSlug.includes('creature') ? 'permanent' : 'creature';
        parsed.push({
          kind: 'remove_counter',
          count: 'x',
          counterType: cType,
          fromSelf,
          targetFilter,
          singlePermanent: fromSelf || !tgtSlug.includes('among'),
          exileSelfAfter,
        });
        continue;
      }
      const fmtA = tag.match(/^rem_(\d+)_(.+?)(_self)?$/);
      if (fmtA) {
        const fromSelf = Boolean(fmtA[3]);
        const targetFilter: 'creature' | 'permanent' =
          !fromSelf && /\b(?:permanent|artifact|enchantment|planeswalker)s?\b/.test(costPortion) && !/\bcreatures?\b/.test(costPortion)
            ? 'permanent'
            : 'creature';
        const singlePermanent = !/\bamong\b/.test(costPortion);
        parsed.push({
          kind: 'remove_counter',
          count: Math.max(1, parseInt(fmtA[1], 10)),
          counterType: fmtA[2].replace(/_/g, ' '),
          fromSelf,
          targetFilter,
          singlePermanent,
          exileSelfAfter,
        });
        continue;
      }
      const fmtB = tag.match(/^rem_remove_(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)_(?:(.+?)_)?counters?_from_(.+)$/);
      if (fmtB) {
        const cnt = parseExtWordCount(fmtB[1]);
        if (!cnt) return null;
        let cType = fmtB[2] ? fmtB[2].replace(/_/g, ' ') : 'any';
        if (cType === '1 1') {
          cType = costPortion.includes('-1/-1') ? '-1/-1' : '+1/+1';
        }
        const tgtSlug = fmtB[3];
        const fromSelf =
          tgtSlug === 'this_creature' ||
          tgtSlug === 'this_permanent' ||
          tgtSlug === 'this_artifact' ||
          tgtSlug === 'this_land' ||
          tgtSlug === 'it' ||
          (!tgtSlug.includes('a_creature') &&
            !tgtSlug.includes('a_permanent') &&
            !tgtSlug.includes('creatures') &&
            !tgtSlug.includes('permanents') &&
            !tgtSlug.includes('among_'));
        const targetFilter: 'creature' | 'permanent' =
          tgtSlug.includes('permanent') && !tgtSlug.includes('creature') ? 'permanent' : 'creature';
        const singlePermanent = !tgtSlug.includes('among_') && !/\bamong\b/.test(costPortion);
        parsed.push({ kind: 'remove_counter', count: cnt, counterType: cType, fromSelf, targetFilter, singlePermanent, exileSelfAfter });
        continue;
      }
      return null;
    }

    // 5. Tap untapped permanents (`tap_<N|x>_<filter>`, `tap_another_untapped_<filter>`, `tap_any_number_..._total_power_<N>_or_greater`)
    if (tag.startsWith('tap_')) {
      const tapTotalPow = tag.match(/total_power_(\d+)_or_greater/);
      if (tapTotalPow) {
        parsed.push({
          kind: 'tap_total_power',
          minPower: Math.max(1, parseInt(tapTotalPow[1], 10)),
          other: tag.includes('other_than'),
        });
        continue;
      }
      const tapXMatch = tag.match(/^tap_x_(?:untapped_)?(.+)$/);
      if (tapXMatch) {
        parsed.push({
          kind: 'tap',
          count: 'x',
          filter: tapXMatch[1].replace(/_you_control$/, ''),
          other: tag.includes('other_'),
        });
        continue;
      }
      const tapAnother = tag.match(/^tap_another_untapped_(.+)$/);
      if (tapAnother) {
        parsed.push({
          kind: 'tap',
          count: 1,
          filter: tapAnother[1].replace(/_you_control$/, ''),
          other: true,
        });
        continue;
      }
      if (/^tap_x_|_x_untapped/.test(tag)) return null;
      const fmtA = tag.match(/^tap_(\d+)_(.+)$/);
      if (fmtA) {
        parsed.push({
          kind: 'tap',
          count: Math.max(1, parseInt(fmtA[1], 10)),
          filter: fmtA[2].replace(/_you_control$/, ''),
        });
        continue;
      }
      const fmtB = tag.match(/^tap_(a|an|one|two|three|four|five|\d+)_untapped_(.+)$/);
      if (fmtB) {
        const cnt = parseExtWordCount(fmtB[1]);
        if (!cnt) return null;
        parsed.push({
          kind: 'tap',
          count: cnt,
          filter: fmtB[2].replace(/_you_control$/, ''),
        });
        continue;
      }
      return null;
    }

    // 6. Exile card(s) from graveyard, exile self, or exile permanent(s) you control
    if (tag === 'exile_this_creature' || tag === 'exile_this_permanent' || tag === 'exile_this_artifact' || tag === 'exile_this_enchantment' || tag === 'exile_it') {
      parsed.push({ kind: 'exile_self' });
      continue;
    }
    if (tag === 'exile_the_top_creature_card_of_your_graveyard') {
      parsed.push({ kind: 'exile_gy', filter: 'creature', count: 1 });
      continue;
    }
    if (tag === 'exile_a_creature_you_control') {
      parsed.push({
        kind: 'exile_perm',
        other: false,
        filter: 'creature',
        count: 1,
        plusOneMvX: /\b1\s+plus\s+the\s+exiled\s+creature's\s+mana\s+value\b/.test(descLow),
      });
      continue;
    }
    if (tag === 'exile_one_or_more_other_artifacts_you_control_with_total_mana_value_x') {
      parsed.push({
        kind: 'exile_perm',
        other: true,
        filter: 'artifact',
        count: 'x',
        sumMvX: true,
      });
      continue;
    }
    if (tag.startsWith('exile_gy_') && tag !== 'exile_gy_self') {
      if (/(?:^|_)x(?:_|$)/.test(tag)) return null;
      const fmtA = tag.match(/^exile_gy_(.+?)_(\d+)$/);
      if (fmtA) {
        parsed.push({
          kind: 'exile_gy',
          filter: fmtA[1],
          count: Math.max(1, parseInt(fmtA[2], 10)),
        });
        continue;
      }
      const rest = tag.slice('exile_gy_'.length);
      const lead = rest.match(/^(a|an|one|two|three|four|five|\d+)_(.+)$/);
      const cnt = lead ? (parseExtWordCount(lead[1]) ?? 1) : 1;
      const filt = (lead ? lead[2] : rest).replace(/_cards?$/, '') || 'card';
      parsed.push({ kind: 'exile_gy', filter: filt, count: cnt });
      continue;
    }

    // 6b. Mill / Forage activation costs (Deranged Assistant, Thornvault Forager)
    if (tag === 'mill_a_card' || tag === 'mill_1') {
      parsed.push({ kind: 'mill', count: 1 });
      continue;
    }
    const millNum = tag.match(/^mill_(a|an|one|two|three|four|five|\d+)(?:_cards?)?$/);
    if (millNum) {
      const cnt = parseExtWordCount(millNum[1]);
      if (cnt && cnt > 0) {
        parsed.push({ kind: 'mill', count: cnt });
        continue;
      }
    }
    if (tag === 'forage') {
      parsed.push({ kind: 'forage' });
      continue;
    }

    // 7. Discard filtered card(s) / hand (`discard_hand`, `discard_<filter>_<N>`, v4 `discard_<cnt>_<filter>`)
    if (tag === 'discard_hand') {
      parsed.push({ kind: 'discard_hand' });
      continue;
    }
    if (tag.startsWith('discard_') && tag !== 'discard_self') {
      if (/(?:^|_)x(?:_|$)/.test(tag)) return null;
      const fmtA = tag.match(/^discard_(.+?)_(\d+)$/);
      if (fmtA) {
        parsed.push({
          kind: 'discard_filter',
          filter: fmtA[1],
          count: Math.max(1, parseInt(fmtA[2], 10)),
        });
        continue;
      }
      const rest = tag.slice('discard_'.length);
      const lead = rest.match(/^(a|an|one|two|three|four|\d+)_(.+)$/);
      const cnt = lead ? (parseExtWordCount(lead[1]) ?? 1) : 1;
      const filt = (lead ? lead[2] : rest).replace(/_cards?$/, '') || 'card';
      parsed.push({ kind: 'discard_filter', filter: filt, count: cnt });
      continue;
    }

    // 8. Bounce own permanent (`bounce_<filter>`)
    if (tag.startsWith('bounce_')) {
      parsed.push({ kind: 'bounce', filter: tag.slice('bounce_'.length).replace(/_you_control$/, '') });
      continue;
    }

    // Unrecognized extended cost tag (e.g. `pay_x_life`, `forage`, `exert`, non-GY `exile_*`, `mill_*`) -> fail closed!
    return null;
  }

  return parsed;
}

// CR 702.73a: Changeling grants ONLY creature types — never artifact, enchantment, land, or spell subtypes!
const EXT_NON_CREATURE_SUBTYPES = new Set<string>([
  'food', 'clue', 'treasure', 'blood', 'map', 'shard', 'powerstone', 'junk', 'gold', 'incubator',
  'vehicle', 'equipment', 'fortification', 'aura', 'saga', 'shrine', 'curse', 'class', 'case',
  'room', 'background', 'forest', 'plains', 'island', 'swamp', 'mountain', 'desert', 'gate',
  'cave', 'locus', 'lair', 'sphere', 'town', 'mine', 'tower', 'power-plant', 'urza', 'siege',
  'adventure', 'arcane', 'lesson', 'trap', 'omen', 'attraction', 'contraption', 'role', 'bobblehead',
]);

/**
 * CR 602.2: When ACTIVATE_ABILITY already paid a sacrifice cost parsed from the ability description,
 * strip ONLY redundant `v4:sac:self:*` sub-actions on the cloned stack effect so resolution runs the
 * remaining effects once without double-sacrificing (preserving `v4:sac:each_opponent:*` etc.!).
 */
function stripPaidSelfSacrificeActions(eff: CompiledCardEffect): CompiledCardEffect {
  const descLow = (eff.description ?? '').toLowerCase();
  const usesSacPower = /(?:sacrificed\s+creature's|its)\s+power/.test(descLow);
  const nextActions: CompiledEffectAction[] = [];
  for (const act of eff.actions) {
    if (act.type === 'scripted_handler') {
      if (act.scriptId.startsWith('v4:sac:self:')) {
        continue;
      }
      if (act.scriptId.startsWith('v4:multi:')) {
        const rawSegs = act.scriptId
          .slice('v4:multi:'.length)
          .split(';;')
          .map((s) => s.trim())
          .filter(Boolean);
        let strippedCreatureSac = false;
        const kept: string[] = [];
        for (const seg of rawSegs) {
          if (seg.startsWith('v4:sac:self:')) {
            if (seg.startsWith('v4:sac:self:creature')) strippedCreatureSac = true;
            continue;
          }
          kept.push(seg);
        }
        if (kept.length === 0) continue;
        const rewritten =
          strippedCreatureSac && usesSacPower
            ? kept.map((seg) => seg.replace(/:greatest_power\b/g, ':sac_power'))
            : kept;
        nextActions.push({
          type: 'scripted_handler',
          scriptId: rewritten.length === 1 ? rewritten[0] : `v4:multi:${rewritten.join(';;')}`,
        });
        continue;
      }
    }
    nextActions.push(act);
  }
  return { ...eff, actions: nextActions };
}

/** Check if an `ext_act:` effect ID carries an unsupported extended cost tag (cannot be activated for free!). */
function hasUnsupportedExtendedActCost(effectId: string, description = ''): boolean {
  if (!effectId.startsWith('ext_act:')) return false;
  return parseExtendedActCostTags(effectId, description) === null;
}

function cardMatchesExtFilter(
  state: GameState,
  inst: CardInstance,
  rawFilter: string,
  checkBattlefieldActive: boolean,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  let f = rawFilter
    .trim()
    .toLowerCase()
    .replace(/^an?_/, '')
    .replace(/_cards?$/, '')
    .replace(/_and_or_/g, '_or_');
  if (f.includes('_or_')) {
    return f.split('_or_').some((part) => cardMatchesExtFilter(state, inst, part, checkBattlefieldActive, layerMap));
  }
  const card = inst.card;
  const chars = checkBattlefieldActive ? layerMap?.[inst.instanceId] : undefined;
  const tl = checkBattlefieldActive
    ? (chars ? chars.typeLine : (inst.faceDown ? '' : getActiveFaceTypeLine(inst))).toLowerCase()
    : card.typeLine.toLowerCase();
  const isCreaEff = checkBattlefieldActive ? (chars ? chars.isCreature : isActiveCreature(inst, state.turnNumber)) : isCreature(card);
  const isArtEff = checkBattlefieldActive ? (chars ? chars.isArtifact : (!inst.faceDown && isArtifact(card))) : isArtifact(card);
  const isEnchEff = checkBattlefieldActive ? (chars ? chars.isEnchantment : (!inst.faceDown && isEnchantment(card))) : isEnchantment(card);
  const isLandEff = checkBattlefieldActive ? (chars ? chars.isLand : isActiveLand(inst)) : isLand(card);
  const isPwEff = checkBattlefieldActive ? (chars ? chars.isPlaneswalker : isActivePlaneswalker(inst)) : isPlaneswalker(card);
  if (!f || f === 'card' || f === 'permanent' || f === 'permanents' || f === 'any') return true;
  if (f.startsWith('nontoken_')) {
    if (inst.isToken) return false;
    f = f.slice('nontoken_'.length);
  }
  if (f.endsWith('_token') || f.endsWith('_tokens')) {
    if (!inst.isToken) return false;
    f = f.replace(/_tokens?$/, '');
  }
  if (f.startsWith('nonland_')) {
    if (isLandEff) return false;
    f = f.slice('nonland_'.length);
  }
  if (f.startsWith('noncreature_')) {
    if (isCreaEff) return false;
    f = f.slice('noncreature_'.length);
  }
  const colPrefix = f.match(/^(white|blue|black|red|green)_(.+)$/);
  if (colPrefix) {
    const colMap: Record<string, ManaColor> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
    const cols = chars ? chars.colors : (inst.faceDown ? [] : card.colors);
    if (!cols.includes(colMap[colPrefix[1]])) return false;
    f = colPrefix[2];
  }
  // Singularize common plurals (`tokens` -> `token`, `artifacts` -> `artifact`, `foods` -> `food`, `spirits` -> `spirit`)
  const sing = f.endsWith('ies') ? `${f.slice(0, -3)}y` : f.endsWith('s') && f.length > 3 ? f.slice(0, -1) : f;
  if (sing === 'token') return inst.isToken;
  if (sing === 'creature') return isCreaEff;
  if (sing === 'artifact_creature') return isArtEff && isCreaEff;
  if (sing === 'artifact') return isArtEff;
  if (sing === 'enchantment') return isEnchEff;
  if (sing === 'land') return isLandEff;
  if (sing === 'planeswalker') return isPwEff;
  if (sing === 'equipment') return isEquipment(card);
  if (sing === 'aura') return isAura(card);
  if (sing === 'instant') return isInstant(card);
  if (sing === 'sorcery') return isSorcery(card);
  if (sing === 'instant_or_sorcery') return isInstant(card) || isSorcery(card);
  if (sing === 'historic') return isArtEff || (chars ? chars.supertypes.includes('Legendary') : isLegendary(card)) || tl.includes('saga');
  if (sing === 'legendary') return chars ? chars.supertypes.includes('Legendary') : isLegendary(card);
  if (sing === 'permanent' || sing === 'card') return true;
  if (checkBattlefieldActive) {
    if (chars && chars.subtypes.some((s) => s.toLowerCase() === sing)) return true;
    if (hasInstanceSubtype(state, inst, sing)) return true;
    if (
      !EXT_NON_CREATURE_SUBTYPES.has(sing) &&
      isCreaEff &&
      chars &&
      hasKeyword(chars.keywords, 'changeling')
    ) {
      return true;
    }
    return false;
  }
  if (tl.includes(sing)) return true;
  // CR 702.73a: Changeling applies in ALL zones (including Kindred cards) for creature subtypes only!
  if (
    !EXT_NON_CREATURE_SUBTYPES.has(sing) &&
    (hasPrintedChangeling(card) || hasKeyword(card.keywords, 'changeling'))
  ) {
    return true;
  }
  return false;
}

function selectExtendedActCostResources(
  state: GameState,
  player: PlayerState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  costs: ParsedExtActCost[],
  excludedTapIds?: ReadonlySet<string>,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  requestedX?: number,
  protectedTargetIds?: ReadonlySet<string>
): {
  ok: boolean;
  error?: string;
  sacIds: string[];
  tapIds: string[];
  exileGyIds: string[];
  exilePermIds: string[];
  exileSelf: boolean;
  millCount: number;
  discardIds: string[];
  bounceIds: string[];
  counterRemovals: Array<{ instanceId: string; counterType: string; count: number }>;
  energyCost: number;
  untapSelf: boolean;
  paidExtX?: number;
} {
  const empty = {
    ok: false,
    sacIds: [] as string[],
    tapIds: [] as string[],
    exileGyIds: [] as string[],
    exilePermIds: [] as string[],
    exileSelf: false,
    millCount: 0,
    discardIds: [] as string[],
    bounceIds: [] as string[],
    counterRemovals: [] as Array<{ instanceId: string; counterType: string; count: number }>,
    energyCost: 0,
    untapSelf: false,
    paidExtX: undefined as number | undefined,
  };
  const reservedSac = new Set<string>();
  const reservedTap = new Set<string>(excludedTapIds ?? []);
  if (eff.activationCost?.tap) reservedTap.add(perm.instanceId);
  const reservedGy = new Set<string>();
  const reservedHand = new Set<string>();
  const reservedBounce = new Set<string>();
  const counterDeductions = new Map<string, number>();

  for (const c of costs) {
    switch (c.kind) {
      case 'untap_self':
        if (!perm.tapped) return { ...empty, error: `${perm.card.name} must be tapped to pay {Q}.` };
        if (
          isActiveCreature(perm, state.turnNumber) &&
          perm.summoningSick &&
          !hasKeyword(getEffectiveKeywords(state, perm.instanceId), 'haste')
        ) {
          return { ...empty, error: `${perm.card.name} has summoning sickness.` };
        }
        empty.untapSelf = true;
        break;
      case 'energy': {
        empty.energyCost += c.amount;
        if (getPlayerEnergy(state, player.id) < empty.energyCost) {
          return { ...empty, error: `Requires ${empty.energyCost} energy counters.` };
        }
        break;
      }
      case 'mill': {
        const lib = state.zones.libraries[player.id] ?? [];
        if (lib.length < empty.millCount + c.count) {
          return { ...empty, error: `Requires milling ${c.count} card(s) from library.` };
        }
        empty.millCount += c.count;
        break;
      }
      case 'forage': {
        // CR 701.61a Forage: exile three cards from your graveyard OR sacrifice a Food.
        const foodCand = state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (inst): inst is CardInstance =>
              Boolean(
                inst &&
                  !isPhasedOut(inst) &&
                  inst.controllerId === player.id &&
                  !reservedSac.has(inst.instanceId) &&
                  cardMatchesExtFilter(state, inst, 'food', true, layerMap)
              )
          );
        if (foodCand) {
          reservedSac.add(foodCand.instanceId);
          empty.sacIds.push(foodCand.instanceId);
        } else {
          const gy = (state.zones.graveyards[player.id] ?? []).filter((id) => !reservedGy.has(id));
          if (gy.length < 3) {
            return { ...empty, error: 'Forage requires sacrificing a Food or exiling three cards from your graveyard.' };
          }
          for (let i = 0; i < 3; i++) {
            reservedGy.add(gy[i]);
            empty.exileGyIds.push(gy[i]);
          }
        }
        break;
      }
      case 'exile_self': {
        if (perm.zone !== 'battlefield') return { ...empty, error: `${perm.card.name} must be on the battlefield.` };
        empty.exileSelf = true;
        break;
      }
      case 'exile_perm': {
        const exLayerMap =
          layerMap !== undefined
            ? layerMap
            : hasActiveLayerEffects(state)
              ? evaluateContinuousEffects(state, { battlefieldOnly: true })
              : null;
        const instMv = (x: CardInstance): number => (x.faceDown ? 0 : Math.max(0, x.card.cmc ?? 0));
        const candidates = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((inst): inst is CardInstance => {
            if (!inst || isPhasedOut(inst) || inst.controllerId !== player.id) return false;
            if (reservedSac.has(inst.instanceId)) return false;
            if (c.other && inst.instanceId === perm.instanceId) return false;
            return cardMatchesExtFilter(state, inst, c.filter, true, exLayerMap);
          })
          .sort((a, b) => {
            const rank = (x: CardInstance) =>
              protectedTargetIds?.has(x.instanceId)
                ? 5
                : x.isCommander
                  ? 4
                  : x.instanceId === perm.instanceId
                    ? 3
                    : x.isToken
                      ? 0
                      : 1;
            const rDiff = rank(a) - rank(b);
            if (rDiff !== 0) return rDiff;
            return c.plusOneMvX || c.sumMvX ? instMv(b) - instMv(a) : instMv(a) - instMv(b);
          });
        if (c.sumMvX) {
          if (candidates.length === 0) {
            return { ...empty, error: `Requires exiling one or more ${c.filter.replace(/_/g, ' ')}(s).` };
          }
          let picked: CardInstance[] = [];
          if (requestedX !== undefined) {
            const totalAvailMv = candidates.reduce((s, x) => s + instMv(x), 0);
            if (requestedX < 0 || totalAvailMv < requestedX) {
              return {
                ...empty,
                error: `Requires exiling ${c.filter.replace(/_/g, ' ')}(s) with total mana value ${requestedX}.`,
              };
            }
            // Exact subset-sum search (bounded to first 16 candidates) so "total mana value X" is enforced strictly!
            const pool16 = candidates.slice(0, 16);
            const found: CardInstance[] = [];
            const dfs = (idx: number, rem: number): boolean => {
              if (rem === 0 && found.length > 0) return true;
              if (idx >= pool16.length || rem < 0) return false;
              const mv = instMv(pool16[idx]);
              if (mv <= rem) {
                found.push(pool16[idx]);
                if (dfs(idx + 1, rem - mv)) return true;
                found.pop();
              }
              return dfs(idx + 1, rem);
            };
            if (!dfs(0, requestedX)) {
              return {
                ...empty,
                error: `No subset of ${c.filter.replace(/_/g, ' ')}(s) has total mana value ${requestedX}.`,
              };
            }
            picked = found;
          } else {
            picked = [candidates[0]];
          }
          let mvSum = 0;
          for (const p of picked) {
            reservedSac.add(p.instanceId);
            empty.exilePermIds.push(p.instanceId);
            mvSum += instMv(p);
          }
          empty.paidExtX = mvSum;
          break;
        }
        const needCount = c.count === 'x'
          ? (requestedX !== undefined && requestedX > 0 ? Math.min(requestedX, candidates.length) : Math.min(1, candidates.length))
          : c.count;
        if (candidates.length < Math.max(1, needCount)) {
          return { ...empty, error: `Requires exiling ${c.count} ${c.filter.replace(/_/g, ' ')}(s).` };
        }
        let mvSum = 0;
        for (let i = 0; i < needCount; i++) {
          reservedSac.add(candidates[i].instanceId);
          empty.exilePermIds.push(candidates[i].instanceId);
          mvSum += instMv(candidates[i]);
        }
        if (c.plusOneMvX) {
          empty.paidExtX = 1 + mvSum;
        }
        break;
      }
      case 'sac': {
        // Hoist continuous-layer evaluation ONCE for both filter checks and O(N log N) sorting on large token boards!
        const sacLayerMap =
          layerMap !== undefined
            ? layerMap
            : hasActiveLayerEffects(state)
              ? evaluateContinuousEffects(state, { battlefieldOnly: true })
              : null;
        const sacInstMv = (x: CardInstance): number => (x.faceDown ? 0 : Math.max(0, x.card.cmc ?? 0));
        const candidates = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((inst): inst is CardInstance => {
            if (!inst || isPhasedOut(inst) || inst.controllerId !== player.id) return false;
            if (reservedSac.has(inst.instanceId)) return false;
            // Hithlain Rope: "Hithlain Rope can't be sacrificed."
            if (
              !inst.faceDown &&
              !sacLayerMap?.[inst.instanceId]?.abilitiesRemoved &&
              (sacLayerMap?.[inst.instanceId]?.activeName ?? inst.card.name).trim().toLowerCase() === 'hithlain rope'
            ) {
              return false;
            }
            if (c.other && inst.instanceId === perm.instanceId) return false;
            if (!cardMatchesExtFilter(state, inst, c.filter, true, sacLayerMap)) return false;
            if (c.exactMvX && requestedX !== undefined && sacInstMv(inst) !== requestedX) return false;
            return true;
          });
        const wantCount =
          c.count === 'x'
            ? requestedX !== undefined && requestedX > 0
              ? requestedX
              : Math.min(candidates.length, c.allowMore ? candidates.length : Math.max(1, Math.min(candidates.length, 3)))
            : c.count;
        if (wantCount <= 0 || candidates.length < wantCount) {
          return {
            ...empty,
            error: c.exactMvX && requestedX !== undefined
              ? `Requires sacrificing a ${c.filter.replace(/_/g, ' ')} with mana value ${requestedX}.`
              : `Requires sacrificing ${wantCount || 1} ${c.filter.replace(/_/g, ' ')}(s).`,
          };
        }
        const sacPowerById = new Map<string, number>();
        for (const inst of candidates) {
          const isCrea = sacLayerMap?.[inst.instanceId]
            ? sacLayerMap[inst.instanceId].isCreature
            : isActiveCreature(inst, state.turnNumber);
          sacPowerById.set(
            inst.instanceId,
            isCrea ? (getEffectivePowerToughness(state, inst.instanceId, sacLayerMap)?.power ?? 0) : 0
          );
        }
        const preferHighestPower =
          eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:wick_sac_snail') ||
          perm.card.name.trim().toLowerCase() === 'wick, the whorled mind';
        // Wick, the Whorled Mind wants to sacrifice its HIGHEST-power Snail (matching dynamicRuntime.ts);
        // otherwise prefer sacrificing tokens first, then lowest-CMC / lowest-power non-commander non-source, then source, then commander,
        // and explicitly chosen ability targets DEAD LAST (so Jason Bright never sacrifices its own chosen target if fodder exists!).
        candidates.sort((a, b) => {
          if (preferHighestPower) {
            const pDiff = (sacPowerById.get(b.instanceId) ?? 0) - (sacPowerById.get(a.instanceId) ?? 0);
            if (pDiff !== 0) return pDiff;
            const tokDiff = (b.isToken ? 1 : 0) - (a.isToken ? 1 : 0);
            if (tokDiff !== 0) return tokDiff;
            const selfCmdRank = (x: CardInstance) =>
              x.instanceId === perm.instanceId ? 2 : x.isCommander ? 1 : 0;
            return selfCmdRank(a) - selfCmdRank(b);
          }
          const rank = (x: CardInstance) =>
            protectedTargetIds?.has(x.instanceId)
              ? 5
              : x.isCommander
                ? 4
                : x.instanceId === perm.instanceId
                  ? 3
                  : x.isToken
                    ? 0
                    : 1;
          const rDiff = rank(a) - rank(b);
          if (rDiff !== 0) return rDiff;
          const cmcDiff = sacInstMv(a) - sacInstMv(b);
          if (cmcDiff !== 0) return cmcDiff;
          return (sacPowerById.get(a.instanceId) ?? 0) - (sacPowerById.get(b.instanceId) ?? 0);
        });
        for (let i = 0; i < wantCount; i++) {
          reservedSac.add(candidates[i].instanceId);
          empty.sacIds.push(candidates[i].instanceId);
        }
        if (c.count === 'x') {
          empty.paidExtX = wantCount;
        } else if (c.exactMvX) {
          empty.paidExtX = sacInstMv(candidates[0]);
        }
        break;
      }
      case 'remove_counter': {
        const getCounterEntries = (
          inst: CardInstance,
          ct: string
        ): Array<{ type: string; avail: number }> => {
          if (ct !== 'any') {
            const key = `${inst.instanceId}::${ct}`;
            const avail = Math.max(0, (inst.counters[ct] ?? 0) - (counterDeductions.get(key) ?? 0));
            return avail > 0 ? [{ type: ct, avail }] : [];
          }
          const entries: Array<{ type: string; avail: number }> = [];
          for (const [k, v] of Object.entries(inst.counters)) {
            if (k.startsWith('__') || k === 'loyalty_activated_turn' || v <= 0) continue;
            const key = `${inst.instanceId}::${k}`;
            const avail = Math.max(0, v - (counterDeductions.get(key) ?? 0));
            if (avail > 0) entries.push({ type: k, avail });
          }
          entries.sort((a, b) => b.avail - a.avail);
          return entries;
        };
        const getTotalAvailForInst = (inst: CardInstance, ct: string): number =>
          getCounterEntries(inst, ct).reduce((sum, e) => sum + e.avail, 0);
        const pool = c.fromSelf
          ? [perm]
          : state.zones.battlefield
              .map((id) => state.cards[id])
              .filter((inst): inst is CardInstance => {
                if (!inst || isPhasedOut(inst) || inst.controllerId !== player.id) return false;
                if (c.targetFilter === 'creature' && !isActiveCreature(inst, state.turnNumber)) return false;
                return true;
              })
              .sort((a, b) => {
                const rA = a.isCommander ? 1 : 0;
                const rB = b.isCommander ? 1 : 0;
                const availA = getTotalAvailForInst(a, c.counterType);
                const availB = getTotalAvailForInst(b, c.counterType);
                if (c.singlePermanent && typeof c.count === 'number') {
                  const okA = availA >= c.count ? 0 : 1;
                  const okB = availB >= c.count ? 0 : 1;
                  if (okA !== okB) return okA - okB;
                }
                if (rA !== rB) return rA - rB;
                return availB - availA;
              });
        const totalAvailInPool = pool.reduce((s, inst) => s + getTotalAvailForInst(inst, c.counterType), 0);
        const wantRemove =
          c.count === 'x'
            ? requestedX !== undefined && requestedX > 0
              ? requestedX
              : totalAvailInPool
            : c.count;
        if (wantRemove <= 0) {
          return { ...empty, error: `Requires removing at least 1 ${c.counterType} counter.` };
        }
        if (c.singlePermanent) {
          const singleHolder = pool.find((inst) => getTotalAvailForInst(inst, c.counterType) >= wantRemove);
          if (!singleHolder) {
            return { ...empty, error: `Requires removing ${wantRemove} ${c.counterType} counter(s).` };
          }
          let rem = wantRemove;
          for (const entry of getCounterEntries(singleHolder, c.counterType)) {
            if (rem <= 0) break;
            const take = Math.min(entry.avail, rem);
            const key = `${singleHolder.instanceId}::${entry.type}`;
            counterDeductions.set(key, (counterDeductions.get(key) ?? 0) + take);
            empty.counterRemovals.push({ instanceId: singleHolder.instanceId, counterType: entry.type, count: take });
            rem -= take;
          }
        } else {
          let remaining = wantRemove;
          for (const inst of pool) {
            if (remaining <= 0) break;
            for (const entry of getCounterEntries(inst, c.counterType)) {
              if (remaining <= 0) break;
              const key = `${inst.instanceId}::${entry.type}`;
              const already = counterDeductions.get(key) ?? 0;
              const take = Math.min(entry.avail, remaining);
              counterDeductions.set(key, already + take);
              empty.counterRemovals.push({ instanceId: inst.instanceId, counterType: entry.type, count: take });
              remaining -= take;
            }
          }
          if (remaining > 0) {
            return { ...empty, error: `Requires removing ${wantRemove} ${c.counterType} counter(s).` };
          }
        }
        if (c.count === 'x') {
          empty.paidExtX = wantRemove;
        }
        if (c.exileSelfAfter) {
          empty.exileSelf = true;
        }
        break;
      }
      case 'tap_total_power': {
        const tapLayerMap =
          layerMap !== undefined
            ? layerMap
            : hasActiveLayerEffects(state)
              ? evaluateContinuousEffects(state, { battlefieldOnly: true })
              : null;
        const candidates = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((inst): inst is CardInstance => {
            if (!inst || isPhasedOut(inst) || inst.controllerId !== player.id || inst.tapped) return false;
            if (reservedTap.has(inst.instanceId) || reservedSac.has(inst.instanceId)) return false;
            if (c.other && inst.instanceId === perm.instanceId) return false;
            const isCrea = tapLayerMap?.[inst.instanceId]
              ? tapLayerMap[inst.instanceId].isCreature
              : isActiveCreature(inst, state.turnNumber);
            return isCrea;
          })
          .map((inst) => ({
            inst,
            power: Math.max(0, getEffectivePowerToughness(state, inst.instanceId, tapLayerMap)?.power ?? 0),
          }))
          .filter((entry) => entry.power > 0)
          .sort((a, b) => b.power - a.power);
        let powerSum = 0;
        const picked: string[] = [];
        for (const entry of candidates) {
          if (powerSum >= c.minPower) break;
          picked.push(entry.inst.instanceId);
          powerSum += entry.power;
        }
        if (powerSum < c.minPower) {
          return { ...empty, error: `Requires tapping creatures with total power ${c.minPower} or greater.` };
        }
        for (const tid of picked) {
          reservedTap.add(tid);
          empty.tapIds.push(tid);
        }
        break;
      }
      case 'tap': {
        // CR 302.6: Tapping untapped permanents as an activation cost does NOT require haste (no {T} symbol!).
        const candidates = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((inst): inst is CardInstance => {
            if (!inst || isPhasedOut(inst) || inst.controllerId !== player.id || inst.tapped) return false;
            if (reservedTap.has(inst.instanceId) || reservedSac.has(inst.instanceId)) return false;
            if (c.other && inst.instanceId === perm.instanceId) return false;
            return cardMatchesExtFilter(state, inst, c.filter, true, layerMap);
          })
          .sort((a, b) => {
            const rank = (x: CardInstance) =>
              x.instanceId === perm.instanceId ? 3 : x.isCommander ? 2 : x.isToken ? 0 : 1;
            const rDiff = rank(a) - rank(b);
            if (rDiff !== 0) return rDiff;
            return (a.card.cmc ?? 0) - (b.card.cmc ?? 0);
          });
        const wantTap =
          c.count === 'x'
            ? requestedX !== undefined && requestedX > 0
              ? requestedX
              : Math.min(candidates.length, 3)
            : c.count;
        if (wantTap <= 0 || candidates.length < wantTap) {
          return { ...empty, error: `Requires tapping ${wantTap || 1} untapped ${c.filter.replace(/_/g, ' ')}(s).` };
        }
        for (let i = 0; i < wantTap; i++) {
          reservedTap.add(candidates[i].instanceId);
          empty.tapIds.push(candidates[i].instanceId);
        }
        if (c.count === 'x') {
          empty.paidExtX = wantTap;
        }
        break;
      }
      case 'exile_gy': {
        // Iterate top (newest) graveyard cards first (CR 404.2 — e.g. Necratog "Exile the top creature card of your graveyard")!
        const gy = [...(state.zones.graveyards[player.id] ?? [])].reverse();
        const candidates = gy
          .map((id) => state.cards[id])
          .filter(
            (inst): inst is CardInstance =>
              Boolean(inst && !reservedGy.has(inst.instanceId) && cardMatchesExtFilter(state, inst, c.filter, false))
          );
        if (candidates.length < c.count) {
          return { ...empty, error: `Requires exiling ${c.count} ${c.filter.replace(/_/g, ' ')} card(s) from graveyard.` };
        }
        for (let i = 0; i < c.count; i++) {
          reservedGy.add(candidates[i].instanceId);
          empty.exileGyIds.push(candidates[i].instanceId);
        }
        break;
      }
      case 'discard_hand': {
        const hand = state.zones.hands[player.id] ?? [];
        for (const id of hand) {
          if (!reservedHand.has(id)) {
            reservedHand.add(id);
            empty.discardIds.push(id);
          }
        }
        break;
      }
      case 'discard_filter': {
        const hand = state.zones.hands[player.id] ?? [];
        const candidates = hand
          .map((id) => state.cards[id])
          .filter(
            (inst): inst is CardInstance =>
              Boolean(inst && !reservedHand.has(inst.instanceId) && cardMatchesExtFilter(state, inst, c.filter, false))
          );
        if (candidates.length < c.count) {
          return { ...empty, error: `Requires discarding ${c.count} ${c.filter.replace(/_/g, ' ')} card(s).` };
        }
        for (let i = 0; i < c.count; i++) {
          reservedHand.add(candidates[i].instanceId);
          empty.discardIds.push(candidates[i].instanceId);
        }
        break;
      }
      case 'bounce': {
        const bounceCandidates = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (inst): inst is CardInstance =>
              Boolean(
                inst &&
                  !isPhasedOut(inst) &&
                  inst.controllerId === player.id &&
                  !reservedBounce.has(inst.instanceId) &&
                  !reservedSac.has(inst.instanceId) &&
                  cardMatchesExtFilter(state, inst, c.filter, true)
              )
          )
          .sort((a, b) => {
            const rank = (x: CardInstance) =>
              x.isCommander ? 3 : x.instanceId === perm.instanceId ? 2 : x.isToken ? 0 : 1;
            const rDiff = rank(a) - rank(b);
            if (rDiff !== 0) return rDiff;
            return (a.card.cmc ?? 0) - (b.card.cmc ?? 0);
          });
        const cand = bounceCandidates[0];
        if (!cand) {
          return { ...empty, error: `Requires returning a ${c.filter.replace(/_/g, ' ')} to hand.` };
        }
        reservedBounce.add(cand.instanceId);
        empty.bounceIds.push(cand.instanceId);
        break;
      }
    }
  }

  return { ...empty, ok: true };
}

/** Check sorcery-speed, turn-phase, and once-each-turn activation restrictions from effect descriptions. */
export function checkActivationRestrictions(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  isActive: boolean,
  isMainPhase: boolean
): string | null {
  const desc = (eff.description ?? '').toLowerCase();
  if (/activate\s+only\s+as\s+a\s+sorcery/.test(desc) && (!isActive || !isMainPhase || state.stack.length > 0)) {
    return `${perm.card.name}'s ability can only be activated as a sorcery.`;
  }
  if (/activate\s+only\s+(?:during|on)\s+your\s+turn/.test(desc) && !isActive) {
    return `${perm.card.name}'s ability can only be activated during your turn.`;
  }
  if (/activate\s+only\s+during\s+your\s+upkeep/.test(desc) && (!isActive || state.step !== 'upkeep')) {
    return `${perm.card.name}'s ability can only be activated during your upkeep.`;
  }
  if (/activate\s+only\s+during\s+combat/.test(desc) && state.phase !== 'combat') {
    return `${perm.card.name}'s ability can only be activated during combat.`;
  }
  // CR 702.142a Boast: activate only if this creature attacked this turn and only once each turn
  if (
    /^boast\b|\bboast\s*[—-]|activate\s+only\s+if\s+this\s+creature\s+attacked\s+this\s+turn/.test(desc)
  ) {
    if (getInternalTagValue(perm, 'attacked_this_turn') !== String(state.turnNumber)) {
      return `${perm.card.name}'s Boast ability can only be activated if it attacked this turn.`;
    }
    const onceKey = `act_once_${eff.id.replace(/[^a-z0-9_]/gi, '')}`;
    if (getInternalTagValue(perm, onceKey) === String(state.turnNumber)) {
      return `${perm.card.name}'s Boast ability can only be activated once each turn.`;
    }
  }
  if (/(?:activate\s+(?:only\s+)?once\s+each\s+turn|only\s+once\s+each\s+turn|\bonce\s+each\s+turn\.)/.test(desc)) {
    const onceKey = `act_once_${eff.id.replace(/[^a-z0-9_]/gi, '')}`;
    if (getInternalTagValue(perm, onceKey) === String(state.turnNumber)) {
      return `${perm.card.name}'s ability can only be activated once each turn.`;
    }
  }
  // Delirium activation restriction (e.g. Shifting Woodland)
  if (
    /\bdelirium\b/.test(desc) ||
    /activate\s+only\s+if\s+there\s+are\s+four\s+or\s+more\s+card\s+types\s+among\s+cards\s+in\s+your\s+graveyard/.test(desc)
  ) {
    const gyTypes = new Set<string>();
    const CHECK_TYPES = ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'land', 'planeswalker', 'sorcery', 'tribal'];
    for (const gid of state.zones.graveyards[perm.controllerId] ?? []) {
      const gc = state.cards[gid];
      if (!gc) continue;
      const tl = (gc.card.cardFaces?.[0]?.typeLine ?? gc.card.typeLine).toLowerCase();
      for (const ct of CHECK_TYPES) {
        if (tl.includes(ct)) gyTypes.add(ct === 'tribal' ? 'kindred' : ct);
      }
    }
    if (gyTypes.size < 4) {
      return `${perm.card.name} requires Delirium (4+ card types in graveyard; currently ${gyTypes.size}).`;
    }
  }
  // Saddled activation restriction (CR 702.171)
  if (/activate\s+only\s+if\s+(?:this\s+(?:creature|mount)|it)\s+is\s+saddled/.test(desc)) {
    if (getInternalTagValue(perm, 'saddled_turn') !== String(state.turnNumber)) {
      return `${perm.card.name} must be saddled to activate this ability.`;
    }
  }
  // Self power threshold (e.g. Kitsa, Otterball Elite: "Activate only if Kitsa's power is 3 or greater")
  const selfPowMatch = desc.match(/activate\s+only\s+if\s+[^.\n]*?'s\s+power\s+is\s+(\d+)\s+or\s+greater/);
  if (selfPowMatch) {
    const reqPow = parseInt(selfPowMatch[1], 10) || 0;
    const curPow = getEffectivePowerToughness(state, perm.instanceId)?.power ?? 0;
    if (curPow < reqPow) {
      return `${perm.card.name}'s power must be ${reqPow} or greater to activate this ability (currently ${curPow}).`;
    }
  }
  if (/activate\s+only\s+if\s+a\s+creature\s+died\s+this\s+turn/.test(desc)) {
    if ((state.turnStats?.creaturesDiedThisTurn ?? 0) <= 0 && (state.creaturesDiedThisTurn ?? 0) <= 0) {
      return `${perm.card.name}'s ability can only be activated if a creature died this turn.`;
    }
  }
  if (/activate\s+only\s+if\s+you\s+attacked\s+this\s+turn/.test(desc)) {
    if (!hasPlayerAttackedThisTurn(state, perm.controllerId)) {
      return `${perm.card.name}'s ability can only be activated if you attacked this turn.`;
    }
  }
  if (/activate\s+only\s+if\s+you\s+control\s+an\s+attacking\s+modified\s+creature\b/.test(desc)) {
    const hasAtkMod = state.combat.attackers.some((atk) => {
      const b = state.cards[atk.attackerId];
      if (!b || isPhasedOut(b) || b.controllerId !== perm.controllerId) return false;
      const hasCounter = Object.entries(b.counters).some(([k, v]) => !k.startsWith('__') && v > 0);
      if (hasCounter) return true;
      return state.zones.battlefield.some((aid) => {
        const att = state.cards[aid];
        if (!att || isPhasedOut(att) || att.attachedTo !== b.instanceId) return false;
        const tl = att.card.typeLine.toLowerCase();
        return tl.includes('equipment') || (tl.includes('aura') && att.controllerId === b.controllerId);
      });
    });
    if (!hasAtkMod) {
      return `${perm.card.name} requires controlling an attacking modified creature to activate.`;
    }
  } else {
    const ctrlClauseMatch = desc.match(/activate\s+only\s+if\s+you\s+control\s+([^.\n]+)/);
    const NON_TYPE_MODIFIERS = new Set([
      'attacking', 'blocking', 'blocked', 'unblocked', 'tapped', 'untapped', 'modified', 'legendary',
      'enchanted', 'equipped', 'nonland', 'nontoken', 'other', 'another', 'face', 'white', 'blue',
      'black', 'red', 'green', 'colorless', 'multicolored', 'monocolored', 'basic', 'snow',
      'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'more', 'fewer',
    ]);
    if (ctrlClauseMatch && !/\band\b/.test(ctrlClauseMatch[1])) {
      const clauseParts = ctrlClauseMatch[1]
        .split(/(?:,\s*or\s+|\s+or\s+|,\s*)/)
        .map((s) => s.trim())
        .filter(Boolean);
      const reqWords: string[] = [];
      let allSimpleTypes = clauseParts.length > 0;
      for (const part of clauseParts) {
        const m = part.match(/^(?:a|an)\s+([a-z]+)$/);
        if (!m || NON_TYPE_MODIFIERS.has(m[1].toLowerCase())) {
          allSimpleTypes = false;
          break;
        }
        reqWords.push(m[1].toLowerCase());
      }
      if (allSimpleTypes && reqWords.length > 0) {
        const hasMatch = state.zones.battlefield.some((bid) => {
          const b = state.cards[bid];
          if (!b || isPhasedOut(b) || b.faceDown || b.controllerId !== perm.controllerId) return false;
          return reqWords.some((reqWord) => {
            if (reqWord === 'creature') return isActiveCreature(b, state.turnNumber);
            if (reqWord === 'artifact') return isArtifact(b.card);
            if (reqWord === 'enchantment') return isEnchantment(b.card);
            if (reqWord === 'land') return isLand(b.card);
            if (reqWord === 'planeswalker') return isPlaneswalker(b.card);
            if (reqWord === 'commander') return b.isCommander;
            return hasInstanceSubtype(state, b, reqWord);
          });
        });
        if (!hasMatch) {
          return `${perm.card.name} requires controlling a ${reqWords.join(' or ')} to activate.`;
        }
      }
    }
  }
  if (/activate\s+only\s+if\s+it\s+has\s+no\s+time\s+counters\s+on\s+it/.test(desc) && (perm.counters['time'] ?? 0) > 0) {
    return `${perm.card.name}'s ability can only be activated when it has no time counters on it.`;
  }
  const lifeMoreMatch = desc.match(
    /activate\s+only\s+if\s+you\s+have\s+at\s+least\s+(\d+)\s+life\s+more\s+than\s+your\s+starting\s+life\s+total/
  );
  if (lifeMoreMatch) {
    const reqLife = state.settings.startingLife + (parseInt(lifeMoreMatch[1], 10) || 0);
    const ctrl = state.players.find((p) => p.id === perm.controllerId);
    if (ctrl && ctrl.life < reqLife) {
      return `${perm.card.name}'s ability can only be activated with at least ${reqLife} life.`;
    }
  }
  return null;
}

/** Detect pure mana abilities on extended-cost `ext_act:` or scripted `mana_ability` effects (CR 605.3b — resolve immediately without using the stack!). */
function isPureExtendedManaAbility(eff: CompiledCardEffect, hasExtCosts: boolean): boolean {
  if (!hasExtCosts || eff.actions.length === 0) return false;
  if (!eff.id.startsWith('ext_act:') && eff.timing !== 'mana_ability') return false;
  const hasManaAction = eff.actions.some(
    (a) =>
      a.type === 'add_mana' ||
      (a.type === 'scripted_handler' &&
        (a.scriptId.startsWith('v4:mana_add:') ||
          a.scriptId.startsWith('v4:mana_scaled:') ||
          a.scriptId.startsWith('dynamic:add_mana:')))
  );
  if (!hasManaAction) return false;
  return eff.actions.every(
    (a) =>
      a.type === 'add_mana' ||
      (a.type === 'scripted_handler' &&
        (a.scriptId.startsWith('v4:mana_add:') ||
          a.scriptId.startsWith('v4:mana_scaled:') ||
          a.scriptId.startsWith('dynamic:add_mana:') ||
          a.scriptId === 'v4:static:ability:mana_spend_restriction' ||
          a.scriptId === 'v4:static:ability:keep_unspent_mana'))
  );
}

/**
 * Extract concrete CR 702.21a Ward costs active on `tgt`:
 * 1. Standalone keyword lines ONLY on `tgt`'s active face (NEVER matching ability-granting prose like
 *    "Legendary creatures you control have ward {1}." on Flowering of the White Tree, Coppercoat Vanguard,
 *    or Level-1 Innkeeper's Talent!)
 * 2. Layer-6 granted Ward keywords on `tgt` (from attachments like Chains of Custody, animated lands like Hall of
 *    Storm Giants, or active board grantors like Flowering of the White Tree / Coppercoat Vanguard / L3 Innkeeper's Talent).
 */
function getEffectiveWardCostsForPermanent(
  state: GameState,
  tgt: CardInstance,
  layerMap: ReturnType<typeof evaluateContinuousEffects> | null
): Array<{ raw: string; dynamicX?: number }> {
  const results: Array<{ raw: string; dynamicX?: number }> = [];
  if (tgt.faceDown || isPhasedOut(tgt) || layerMap?.[tgt.instanceId]?.abilitiesRemoved) {
    return results;
  }

  const faceOracle = getActiveFaceOracleText(tgt).replace(/\([^)]*\)/g, '');
  const lines = faceOracle.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // Evaluate dynamic Ward {X} clause on the card itself (e.g. Vren, the Relentless: "Ward {X}, where X is the number of Rats you control")
  const evalDynamicWardX = (lineText: string): number | undefined => {
    const whereCtrl = lineText.match(/where\s+x\s+is\s+the\s+number\s+of\s+([a-z\s]+?)\s+you\s+control/i);
    if (whereCtrl) {
      const nounRaw = whereCtrl[1].trim().toLowerCase();
      const sing = nounRaw.endsWith('ies') ? `${nounRaw.slice(0, -3)}y` : nounRaw.endsWith('s') ? nounRaw.slice(0, -1) : nounRaw;
      let cnt = 0;
      for (const bid of state.zones.battlefield) {
        const b = state.cards[bid];
        if (!b || isPhasedOut(b) || b.controllerId !== tgt.controllerId) continue;
        if (sing === 'creature') {
          if (layerMap?.[bid] ? layerMap[bid].isCreature : isActiveCreature(b, state.turnNumber)) cnt++;
        } else if (sing === 'artifact') {
          if (layerMap?.[bid] ? layerMap[bid].isArtifact : (!b.faceDown && isArtifact(b.card))) cnt++;
        } else if (sing === 'enchantment') {
          if (layerMap?.[bid] ? layerMap[bid].isEnchantment : (!b.faceDown && isEnchantment(b.card))) cnt++;
        } else if (sing === 'land') {
          if (layerMap?.[bid] ? layerMap[bid].isLand : isActiveLand(b)) cnt++;
        } else if (!b.faceDown && hasInstanceSubtype(state, b, sing)) {
          cnt++;
        }
      }
      return cnt;
    }
    if (/where\s+x\s+is\s+(?:this\s+creature's|its)\s+power/i.test(lineText)) {
      return Math.max(0, getEffectivePowerToughness(state, tgt.instanceId, layerMap)?.power ?? 0);
    }
    return undefined;
  };

  const isStandaloneWardLine = (line: string): boolean => {
    // Reject sentences that grant Ward to other permanents, quoted text, or triggered/activated prose
    if (line.includes('"') || line.includes(':')) return false;
    const wardPos = line.toLowerCase().search(/\bward\b/);
    if (wardPos < 0) return false;
    const beforeWard = line.slice(0, wardPos).toLowerCase();
    if (
      /\b(?:have|has|gain|gains|get|gets|when|whenever|if|unless|at\s+the\s+beginning|creatures?|permanents?|artifacts?|enchantments?|lands?|players?|other|each|control)\b/.test(
        beforeWard
      )
    ) {
      return false;
    }
    return true;
  };

  for (const line of lines) {
    if (!isStandaloneWardLine(line)) continue;
    const m = line.match(
      /\bward(?:\s*—\s*|\s+)(\{[^.,\n]+\}|pay\s+\d+\s+life|discard\s+(?:a|an|one|two|three|\d+)\s+cards?|sacrifice\s+(?:a|an|one|two|three|\d+)\s+creatures?)/i
    );
    if (m) {
      const raw = m[1].trim();
      const dynamicX = raw.toLowerCase().includes('{x}') ? evalDynamicWardX(line) : undefined;
      results.push({ raw, dynamicX });
    }
  }

  // Layer-6 granted Ward keywords (e.g. Hall of Storm Giants animated `Ward {3}`, Chains of Custody, Flowering of the White Tree, Coppercoat Vanguard, Level-3 Innkeeper's Talent)
  const effKws = getEffectiveKeywords(state, tgt.instanceId, layerMap);
  for (const kw of effKws) {
    const km = kw.match(
      /^ward(?:\s*—\s*|\s+)(\{[^.,\n]+\}|\d+|pay\s+\d+\s+life|discard\s+(?:a|an|one|two|three|\d+)\s+cards?|sacrifice\s+(?:a|an|one|two|three|\d+)\s+creatures?)$/i
    );
    if (km) {
      const normalized = /^\d+$/.test(km[1].trim()) ? `{${km[1].trim()}}` : km[1].trim();
      if (!results.some((r) => r.raw.toLowerCase() === normalized.toLowerCase())) {
        results.push({ raw: normalized });
      }
    }
  }

  // Active board / attachment Ward grantors whose static_anthem grants generic `'Ward'` or oracle `"have ward {N}"`
  const tgtIsCrea = layerMap?.[tgt.instanceId]
    ? layerMap[tgt.instanceId].isCreature
    : isActiveCreature(tgt, state.turnNumber);
  const tgtIsLeg = layerMap?.[tgt.instanceId]
    ? layerMap[tgt.instanceId].supertypes.includes('Legendary')
    : !tgt.faceDown && isLegendary(tgt.card);
  const tgtHasCounter = Object.entries(tgt.counters ?? {}).some(
    ([k, v]) => !k.startsWith('__') && k !== 'loyalty_activated_turn' && v > 0
  );

  for (const bid of state.zones.battlefield) {
    const src = state.cards[bid];
    if (!src || isPhasedOut(src) || src.faceDown) continue;
    if (layerMap?.[bid]?.abilitiesRemoved) continue;
    const sName = src.card.name.trim().toLowerCase();
    if (src.attachedTo === tgt.instanceId) {
      // Combat Research grants Ward {1} in Layer 6 (layers.ts) iff enchanted creature is legendary
      if (sName === 'combat research') continue;
      const sOr = getActiveFaceOracleText(src).replace(/\([^)]*\)/g, '');
      const attM = sOr.match(/(?:equipped|enchanted)\s+(?:creature|permanent)[^.\n]*\bhas\s+ward\s+(\{[^.,\n]+\})/i);
      if (attM) {
        const condLegWard = /\bas\s+long\s+as\s+(?:equipped|enchanted)\s+(?:creature|permanent)\s+is\s+legendary\b/i.test(
          sOr
        );
        if ((!condLegWard || tgtIsLeg) && !results.some((r) => r.raw.toLowerCase() === attM[1].toLowerCase())) {
          results.push({ raw: attM[1].trim() });
        }
      }
    }
    if (src.controllerId !== tgt.controllerId) continue;
    if (sName === 'flowering of the white tree' && tgtIsCrea && tgtIsLeg) {
      if (!results.some((r) => r.raw === '{1}')) results.push({ raw: '{1}' });
    } else if (
      sName === 'coppercoat vanguard' &&
      bid !== tgt.instanceId &&
      tgtIsCrea &&
      hasInstanceSubtype(state, tgt, 'human')
    ) {
      if (!results.some((r) => r.raw === '{1}')) results.push({ raw: '{1}' });
    } else if (sName === "innkeeper's talent" && tgtHasCounter) {
      const lvl = parseInt(getInternalTagValue(src, 'class_level') ?? '1', 10) || 1;
      if (lvl >= 2 && !results.some((r) => r.raw === '{1}')) results.push({ raw: '{1}' });
    } else if (sName === 'codsworth, handy helper' && tgt.isCommander) {
      if (!results.some((r) => r.raw === '{2}')) results.push({ raw: '{2}' });
    }
  }

  return results;
}

/** CR 702.21a Ward enforcement when an opponent targets a permanent with Ward.
 * Attempts to pay each Ward cost (mana, life, discard, or creature sacrifice); if unpaid and the spell/ability
 * can be countered, counters the targeting stack item and returns `true`! */
function enforceWardOnTargets(
  state: GameState,
  actorPlayer: PlayerState,
  targets: TargetRef[],
  stackItem: StackItem | null,
  events: string[],
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  if (!stackItem) return false;
  const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
  const checkAnchor = getStablePlayerTagAnchor(state, actorPlayer.id) ?? state.cards[stackItem.sourceInstanceId];
  if (checkAnchor && getInternalTagValue(checkAnchor, `ward_checked_${safeId}`) === '1') {
    return false;
  }
  const hasCardTarget = targets.some((t) => t.type === 'card');
  if (!hasCardTarget) return false;

  const resolvedLayerMap =
    layerMap !== undefined && layerMap !== null
      ? layerMap
      : hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;

  const cantBeCountered = isSpellUncounterable(state, stackItem);

  const parseWardWordCount = (tok: string): number => {
    const low = tok.toLowerCase();
    if (low === 'a' || low === 'an' || low === 'one') return 1;
    if (low === 'two') return 2;
    if (low === 'three') return 3;
    const n = parseInt(low, 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
  };

  if (checkAnchor) {
    setInternalTag(checkAnchor, `ward_checked_${safeId}`, '1');
  }

  for (const ref of targets) {
    if (ref.type !== 'card') continue;
    const tgt = state.cards[ref.instanceId];
    if (!tgt || tgt.zone !== 'battlefield' || isPhasedOut(tgt) || tgt.faceDown) continue;
    if (tgt.controllerId === actorPlayer.id) continue; // CR 702.21a: Ward only triggers for OPPONENTS!
    if (resolvedLayerMap?.[tgt.instanceId]?.abilitiesRemoved) continue;

    // Nowhere to Run: Creatures your opponents control can be targeted as though they didn't have ward.
    const tgtIsCrea = resolvedLayerMap?.[tgt.instanceId]
      ? resolvedLayerMap[tgt.instanceId].isCreature
      : isActiveCreature(tgt, state.turnNumber);
    if (tgtIsCrea) {
      const oppHasNowhereToRun = state.zones.battlefield.some((bid) => {
        const bp = state.cards[bid];
        if (!bp || isPhasedOut(bp) || bp.faceDown || bp.controllerId === tgt.controllerId) return false;
        if (resolvedLayerMap?.[bid]?.abilitiesRemoved) return false;
        return (resolvedLayerMap?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase() === 'nowhere to run';
      });
      if (oppHasNowhereToRun) continue;
    }

    const wardCosts = getEffectiveWardCostsForPermanent(state, tgt, resolvedLayerMap);
    if (wardCosts.length === 0) continue;

    for (const wardEntry of wardCosts) {
      const wardCostRaw = wardEntry.raw;
      const wardLow = wardCostRaw.toLowerCase();

      if (cantBeCountered) {
        events.push(`Ward triggers on ${tgt.card.name}, but ${stackItem.cardName} can't be countered.`);
        continue;
      }

      let paid = false;

      if (wardCostRaw.startsWith('{')) {
        const parsedWardMana = parseManaCost(wardCostRaw);
        // Reject unresolvable Ward {X} 0-mana free-pass!
        if (parsedWardMana.xCount > 0 && wardEntry.dynamicX === undefined) {
          paid = false;
        } else {
          const effectiveX = parsedWardMana.xCount > 0 ? Math.max(0, wardEntry.dynamicX ?? 0) : 0;
          const tapPlan = computeAutoTapPlan(state, actorPlayer.id, parsedWardMana, 0, effectiveX);
          if (tapPlan) {
            executeAutoTap(state, actorPlayer, tapPlan.taps, events);
            const rem = payManaFromPoolForContext(state, actorPlayer, parsedWardMana, 0, effectiveX);
            if (rem) {
              actorPlayer.manaPool = rem;
              paid = true;
              const paidLabel = parsedWardMana.xCount > 0 ? `{${effectiveX}}` : wardCostRaw;
              events.push(`${actorPlayer.name} pays ${paidLabel} for ${tgt.card.name}'s Ward.`);
            }
          }
        }
      } else if (/^pay\s+(\d+)\s+life$/.test(wardLow)) {
        const lifeAmt = parseInt(wardLow.match(/^pay\s+(\d+)\s+life$/)![1], 10);
        if (actorPlayer.life >= lifeAmt) {
          const rep = applyLifeChangeReplacements(state, actorPlayer.id, -lifeAmt);
          // CR 119.8: Under Platinum Emperion ("Your life total can't change"), life payment is blocked -> Ward NOT paid!
          if (!rep.blocked && rep.finalDelta < 0) {
            actorPlayer.life += rep.finalDelta;
            recordTurnLifeChange(state, actorPlayer.id, rep.finalDelta);
            fireTriggers(state, 'lose_life', { actorPlayerId: actorPlayer.id, xValue: Math.abs(rep.finalDelta) }, events);
            paid = true;
            events.push(`${actorPlayer.name} pays ${lifeAmt} life for ${tgt.card.name}'s Ward.`);
          }
        }
      } else if (/^discard\s+(a|an|one|two|three|\d+)\s+cards?$/.test(wardLow)) {
        const cnt = parseWardWordCount(wardLow.match(/^discard\s+(a|an|one|two|three|\d+)\s+cards?$/)![1]);
        const hand = state.zones.hands[actorPlayer.id] ?? [];
        if (hand.length >= cnt) {
          for (let di = 0; di < cnt; di++) {
            const discId = hand[hand.length - 1];
            if (!discId) break;
            moveCardToZone(state, discId, 'graveyard', { events });
            fireTriggers(state, 'discard', { sourceInstanceId: discId, actorPlayerId: actorPlayer.id }, events);
          }
          paid = true;
          events.push(`${actorPlayer.name} discards ${cnt} card(s) for ${tgt.card.name}'s Ward.`);
        }
      } else if (/^sacrifice\s+(a|an|one|two|three|\d+)\s+creatures?$/.test(wardLow)) {
        const cnt = parseWardWordCount(wardLow.match(/^sacrifice\s+(a|an|one|two|three|\d+)\s+creatures?$/)![1]);
        const sacCands = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => {
            if (!c || isPhasedOut(c) || c.controllerId !== actorPlayer.id) return false;
            // CR 613 Layer 4: check effective isCreature so a Bear under Song of the Dryads cannot be sacrificed!
            return resolvedLayerMap?.[c.instanceId]
              ? resolvedLayerMap[c.instanceId].isCreature
              : isActiveCreature(c, state.turnNumber);
          })
          .sort((a, b) => (a.isCommander ? 2 : a.isToken ? 0 : 1) - (b.isCommander ? 2 : b.isToken ? 0 : 1));
        if (sacCands.length >= cnt) {
          for (let si = 0; si < cnt; si++) {
            const sacCrea = sacCands[si];
            moveCardToZone(state, sacCrea.instanceId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl, prevFace) =>
                fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, events),
            });
            fireTriggers(state, 'sacrifice', { sourceInstanceId: sacCrea.instanceId, actorPlayerId: actorPlayer.id }, events);
          }
          paid = true;
          events.push(`${actorPlayer.name} sacrifices ${cnt} creature(s) for ${tgt.card.name}'s Ward.`);
        }
      }

      if (!paid) {
        const counteredCard = state.cards[stackItem.sourceInstanceId];
        const curIdx = state.stack.findIndex((s) => s.id === stackItem.id);
        if (curIdx !== -1) {
          state.stack.splice(curIdx, 1);
        }
        if (stackItem.kind === 'spell' && !stackItem.isCopy && counteredCard?.zone === 'stack') {
          moveCardToZone(state, stackItem.sourceInstanceId, 'graveyard', { events });
        } else if (stackItem.kind === 'spell' && stackItem.isCopy && counteredCard?.isToken) {
          delete state.cards[stackItem.sourceInstanceId];
        }
        const msg = `${tgt.card.name}'s Ward (${wardCostRaw}) counters ${stackItem.cardName}.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: tgt.controllerId, cardName: tgt.card.name });
        if (stackItem.kind === 'spell') {
          fireTriggers(
            state,
            'cast_spell',
            {
              actorPlayerId: tgt.controllerId,
              counteredSpell: true,
              spellCard: counteredCard,
            },
            events
          );
        }
        return true;
      }
    }
  }
  return false;
}

registerWardEnforcementHook((state, actorPlayerId, targets, stackItem, events, layerMap) => {
  const actor = state.players.find((p) => p.id === actorPlayerId);
  if (!actor) return false;
  return enforceWardOnTargets(state, actor, targets, stackItem, events, layerMap);
});

registerF2RuntimeHooks({
  checkFreeCastLegality: (state, controllerId, cardInst) => {
    const lm =
      hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    if (getPlayerCastOrActivateRestriction(state, controllerId, 'cast', cardInst, lm, false)) {
      return { allowed: false, targets: [] };
    }
    if (getF2CastTimingError(state, controllerId, cardInst.card)) {
      return { allowed: false, targets: [] };
    }
    const compiled = compileCard(cardInst.card);
    const reqTarget = getRequiredTargetKindForCard(cardInst.card, compiled.effects, false, false, false);
    if (!reqTarget) {
      return { allowed: true, targets: [] };
    }
    const legal = getLegalTargetsForCardSpell(state, controllerId, cardInst, reqTarget, lm, undefined, false);
    if (legal.length === 0) {
      return { allowed: false, targets: [] };
    }
    return { allowed: true, targets: [legal[0]] };
  },
  recordSpellCast: (state, controllerId, card) => {
    const p = state.players.find((pl) => pl.id === controllerId);
    if (p) {
      p.cardsCastThisTurn = (p.cardsCastThisTurn ?? 0) + 1;
    }
    recordTurnSpellCast(state, controllerId);
    if (isInstant(card) || isSorcery(card)) {
      recordInstantSorceryCastThisTurn(state, controllerId);
    }
  },
  fireSpellCastTriggers: (state, controllerId, spellCard, events) => {
    fireTriggers(
      state,
      'cast_spell',
      { actorPlayerId: controllerId, spellCard, castFromZone: 'exile', manaSpent: 0 },
      events
    );
  },
});

/** Detect special non-tap or token/artifact/food-tapping `mana_ability` entries handled directly in ACTIVATE_ABILITY (Vivi, Baylen, Urza LHA, Hazel, Cabbage Merchant). */
function getSpecialDirectManaKind(
  perm: CardInstance,
  eff: CompiledCardEffect
): 'vivi' | 'baylen' | 'urza_lha' | 'hazel' | 'cabbage_merchant' | null {
  const pName = perm.card.name.toLowerCase();
  const desc = (eff.description ?? '').toLowerCase();
  if (
    (pName === 'the cabbage merchant' && /tap\s+two\s+untapped\s+foods/.test(desc)) ||
    /^tap\s+two\s+untapped\s+foods\s+you\s+control\s*:/.test(desc)
  ) {
    return 'cabbage_merchant';
  }
  if (eff.timing !== 'mana_ability') return null;
  if (pName === 'vivi ornitier') {
    return 'vivi';
  }
  if (pName === 'baylen, the haymaker' || /^tap\s+two\s+untapped\s+tokens\s+you\s+control\s*:/.test(desc)) {
    return 'baylen';
  }
  if (
    pName === 'urza, lord high artificer' ||
    /^tap\s+an\s+untapped\s+artifact\s+you\s+control\s*:/.test(desc)
  ) {
    return 'urza_lha';
  }
  if (pName === 'hazel of the rootbloom' || /pay\s+2\s+life,\s*tap\s+x\s+untapped\s+tokens/.test(desc)) {
    return 'hazel';
  }
  return null;
}

function canActivateSpecialDirectMana(
  state: GameState,
  player: PlayerState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  kind: 'vivi' | 'baylen' | 'urza_lha' | 'hazel' | 'cabbage_merchant',
  isActive: boolean,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  if (perm.faceDown) return false;
  if (kind === 'cabbage_merchant') {
    let untappedFoods = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (
        c &&
        !isPhasedOut(c) &&
        !c.faceDown &&
        c.controllerId === player.id &&
        !c.tapped &&
        getActiveFaceTypeLine(c).toLowerCase().includes('food')
      ) {
        untappedFoods++;
        if (untappedFoods >= 2) return true;
      }
    }
    return false;
  }
  if (kind === 'vivi') {
    if (!isActive) return false;
    const onceKey = `act_once_${eff.id.replace(/[^a-z0-9_]/gi, '')}`;
    return getInternalTagValue(perm, onceKey) !== String(state.turnNumber);
  }
  if (kind === 'baylen') {
    let untappedTokens = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === player.id && c.isToken && !c.tapped) {
        untappedTokens++;
        if (untappedTokens >= 2) return true;
      }
    }
    return false;
  }
  if (kind === 'urza_lha') {
    const resolvedLayers =
      layerMap !== undefined
        ? layerMap
        : hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
    return state.zones.battlefield.some((id) => {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== player.id || c.tapped) return false;
      const isArt = resolvedLayers?.[id] ? resolvedLayers[id].isArtifact : !c.faceDown && isArtifact(c.card);
      return isArt;
    });
  }
  if (kind === 'hazel') {
    if (perm.tapped) return false;
    if (
      isActiveCreature(perm, state.turnNumber) &&
      perm.summoningSick &&
      !hasKeyword(getEffectiveKeywords(state, perm.instanceId), 'haste')
    ) {
      return false;
    }
    if (player.life < 2 || applyLifeChangeReplacements(state, player.id, -2).blocked) return false;
    return state.zones.battlefield.some((id) => {
      const c = state.cards[id];
      return Boolean(
        c &&
          !isPhasedOut(c) &&
          c.controllerId === player.id &&
          c.isToken &&
          !c.tapped &&
          c.instanceId !== perm.instanceId
      );
    });
  }
  return false;
}

/** Return the required permanent sacrifice type for dedicated supported station activated abilities. */
function getStationSacrificeRequirement(effectId: string): 'creature' | 'artifact' | null {
  if (effectId === 't2k_blasting_station_act') return 'creature';
  if (effectId === 't2k_grinding_station_act') return 'artifact';
  return null;
}

/** Find eligible battlefield sacrifice candidates for supported station activated abilities (tokens/low-MV other permanents first, self last). */
function findStationSacrificeCandidates(
  state: GameState,
  playerId: string,
  reqType: 'creature' | 'artifact',
  sourceId: string,
  boardLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): CardInstance[] {
  const matches: CardInstance[] = [];
  for (const bid of state.zones.battlefield) {
    const c = state.cards[bid];
    if (!c || c.controllerId !== playerId || isPhasedOut(c)) continue;
    const ok =
      reqType === 'creature'
        ? (boardLayerMap?.[bid]?.isCreature ?? isActiveCreature(c, state.turnNumber))
        : (boardLayerMap?.[bid]?.isArtifact ?? (!c.faceDown && isArtifact(c.card)));
    if (ok) matches.push(c);
  }
  matches.sort((a, b) => {
    const aSelf = a.instanceId === sourceId ? 1 : 0;
    const bSelf = b.instanceId === sourceId ? 1 : 0;
    if (aSelf !== bSelf) return aSelf - bSelf;
    const aTok = a.isToken ? 0 : 1;
    const bTok = b.isToken ? 0 : 1;
    if (aTok !== bTok) return aTok - bTok;
    const aCmd = a.isCommander ? 1 : 0;
    const bCmd = b.isCommander ? 1 : 0;
    if (aCmd !== bCmd) return aCmd - bCmd;
    return (a.card.cmc ?? 0) - (b.card.cmc ?? 0);
  });
  return matches;
}

/** Extract an Overload alternate mana cost string if `card` has Overload (CR 702.96). */
export function getOverloadCostString(card: CardData): string | null {
  const parsed = parseAlternateCosts(card.oracleText ?? '').overload?.cost;
  if (parsed) return parsed;
  const lowName = card.name.trim().toLowerCase();
  if (lowName === 'vandalblast') return '{4}{R}';
  if (lowName === 'cyclonic rift') return '{6}{U}';
  if (lowName === 'mizzium mortars') return '{3}{R}{R}{R}';
  return null;
}

/**
 * CR 601.2c / CR 702.96: Verify whether an Overload spell whose `getRequiredTargetKindForCard` is null
 * (allowing targetless Overload casting) currently has at least one legal single target for its non-Overload
 * base mode (honoring Layer 4 types, CR 708.2 face-down 2/2s, phasing, and `canTargetPermanent`).
 */
function hasLegalBaseTargetForOverloadSpell(
  state: GameState,
  playerId: string,
  cardInst: CardInstance,
  boardLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  const isEffLand = (b: CardInstance) =>
    boardLayerMap?.[b.instanceId] ? boardLayerMap[b.instanceId].isLand : isActiveLand(b);
  const isEffArtifact = (b: CardInstance) =>
    boardLayerMap?.[b.instanceId] ? boardLayerMap[b.instanceId].isArtifact : !b.faceDown && isActiveArtifact(b);
  const isEffCreature = (b: CardInstance) =>
    boardLayerMap?.[b.instanceId] ? boardLayerMap[b.instanceId].isCreature : isActiveCreature(b, state.turnNumber);
  const isEffEnchantment = (b: CardInstance) =>
    boardLayerMap?.[b.instanceId]
      ? boardLayerMap[b.instanceId].isEnchantment
      : !b.faceDown && isActiveEnchantment(b);
  const isEffPlaneswalker = (b: CardInstance) =>
    boardLayerMap?.[b.instanceId]
      ? boardLayerMap[b.instanceId].isPlaneswalker
      : !b.faceDown && isActivePlaneswalker(b);

  const hasMatchingPermanent = (pred: (b: CardInstance) => boolean): boolean =>
    state.zones.battlefield.some((bid) => {
      const b = state.cards[bid];
      return Boolean(b && !isPhasedOut(b) && pred(b) && canTargetPermanent(state, bid, playerId, boardLayerMap));
    });

  const nameLower = cardInst.card.name.trim().toLowerCase();
  if (nameLower === 'cyclonic rift') {
    return hasMatchingPermanent((b) => b.controllerId !== playerId && !isEffLand(b));
  }
  if (nameLower === 'vandalblast') {
    return hasMatchingPermanent((b) => b.controllerId !== playerId && isEffArtifact(b));
  }
  if (nameLower === 'mizzium mortars') {
    return hasMatchingPermanent((b) => b.controllerId !== playerId && isEffCreature(b));
  }
  if (nameLower === "mizzix's mastery") {
    return (state.zones.graveyards[playerId] ?? []).some((gid) => {
      const g = state.cards[gid];
      return Boolean(g && (isInstant(g.card) || isSorcery(g.card)));
    });
  }
  if (nameLower === 'rise and shine') {
    return hasMatchingPermanent((b) => isEffArtifact(b) && !isEffCreature(b));
  }

  // Generic Oracle fallback: inspect only the base spell text (strip reminder text and Overload keyword line)
  const rawOracle = getActiveFaceOracleText(cardInst);
  const baseText = rawOracle
    .replace(/\([^)]*\)/g, ' ')
    .replace(/^overload\b.*$/gim, ' ')
    .toLowerCase();

  // Hypothetical Overload spell with no base target requirement
  if (!/\btarget\b/.test(baseText)) return true;

  if (/\btarget\s+(?:[^.,;]*\s+)?spell\b/.test(baseText)) {
    const oppOnly = /\byou\s+don't\s+control\b|\ban\s+opponent\s+controls\b/.test(baseText);
    return state.stack.some((s) => s.kind === 'spell' && (!oppOnly || s.controllerId !== playerId));
  }

  if (/\btarget\b[^.\n]*\b(?:from|in)\s+(?:your|a|an\s+opponent's)\s+graveyard\b/.test(baseText)) {
    const ownerIds = /\byour\s+graveyard\b/.test(baseText)
      ? [playerId]
      : /\ban\s+opponent's\s+graveyard\b/.test(baseText)
        ? state.players.filter((p) => p.id !== playerId && !p.eliminated).map((p) => p.id)
        : state.players.filter((p) => !p.eliminated).map((p) => p.id);
    const wantsInstSorc = /\binstant\s+or\s+sorcery\b/.test(baseText);
    const wantsCrea = !wantsInstSorc && /\bcreature\s+card\b/.test(baseText);
    const wantsArt = !wantsInstSorc && /\bartifact\s+card\b/.test(baseText);
    return ownerIds.some((pid) =>
      (state.zones.graveyards[pid] ?? []).some((gid) => {
        const g = state.cards[gid];
        if (!g) return false;
        if (wantsInstSorc) return isInstant(g.card) || isSorcery(g.card);
        if (wantsCrea) return isCreature(g.card);
        if (wantsArt) return isArtifact(g.card);
        return true;
      })
    );
  }

  if (/\btarget\s+(?:opponent|player)\b/.test(baseText)) {
    const oppOnly = /\btarget\s+opponent\b/.test(baseText);
    return getLegalTargetsForKind(state, playerId, 'player', boardLayerMap).some(
      (r) => r.type === 'player' && (!oppOnly || r.playerId !== playerId)
    );
  }

  const targetsOwn = /\btarget\b[^.\n]*\byou\s+control\b/.test(baseText);
  const targetsOpp = /\btarget\b[^.\n]*(?:\byou\s+don't\s+control\b|\ban\s+opponent\s+controls\b)/.test(baseText);
  const controllerOk = (b: CardInstance): boolean => {
    if (targetsOpp && b.controllerId === playerId) return false;
    if (targetsOwn && b.controllerId !== playerId) return false;
    return true;
  };

  if (/\btarget\s+noncreature\s+artifact\b/.test(baseText)) {
    return hasMatchingPermanent((b) => controllerOk(b) && isEffArtifact(b) && !isEffCreature(b));
  }
  if (/\btarget\s+artifact\s+creature\b/.test(baseText)) {
    return hasMatchingPermanent((b) => controllerOk(b) && isEffArtifact(b) && isEffCreature(b));
  }
  if (/\btarget\s+nonland\s+permanent\b/.test(baseText)) {
    return hasMatchingPermanent((b) => controllerOk(b) && !isEffLand(b));
  }
  if (/\btarget\s+(?:[^.,;]*\s+)?creature\b/.test(baseText)) {
    const withoutFlying = /\bcreature\s+without\s+flying\b/.test(baseText);
    return hasMatchingPermanent(
      (b) =>
        controllerOk(b) &&
        isEffCreature(b) &&
        (!withoutFlying || !hasKeyword(getEffectiveKeywords(state, b.instanceId, boardLayerMap), 'flying'))
    );
  }
  if (/\btarget\s+(?:[^.,;]*\s+)?artifact\b/.test(baseText)) {
    return hasMatchingPermanent((b) => controllerOk(b) && isEffArtifact(b));
  }
  if (/\btarget\s+(?:[^.,;]*\s+)?enchantment\b/.test(baseText)) {
    return hasMatchingPermanent((b) => controllerOk(b) && isEffEnchantment(b));
  }
  if (/\btarget\s+(?:[^.,;]*\s+)?planeswalker\b/.test(baseText)) {
    return hasMatchingPermanent((b) => controllerOk(b) && isEffPlaneswalker(b));
  }
  if (/\btarget\s+(?:[^.,;]*\s+)?land\b/.test(baseText)) {
    return hasMatchingPermanent((b) => controllerOk(b) && isEffLand(b));
  }
  return hasMatchingPermanent((b) => controllerOk(b));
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

/** Check if an opponent is locked out by Grand Abolisher or Drana and Linvala, or Single Combat / Aggressive Mining. */
function getPlayerCastOrActivateRestriction(
  state: GameState,
  playerId: string,
  kind: 'cast' | 'activate' | 'land',
  subjectCard?: CardInstance,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  isAdventureCast = false
): string | null {
  const activePlayer = state.players[state.activePlayerIndex];

  if (kind === 'land') {
    for (const id of state.zones.battlefield) {
      const p = state.cards[id];
      if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== playerId) continue;
      if (layerMap?.[id]?.abilitiesRemoved) continue;
      if ((layerMap?.[id]?.activeName ?? p.card.name).trim().toLowerCase() === 'aggressive mining') {
        return "You can't play lands (Aggressive Mining).";
      }
    }
    return null;
  }

  for (const id of state.zones.battlefield) {
    const p = state.cards[id];
    if (!p || isPhasedOut(p) || p.faceDown) continue;
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    const n = (layerMap?.[id]?.activeName ?? p.card.name).trim().toLowerCase();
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
    // Steel Golem: You can't cast creature spells (Adventure halves are Instant/Sorcery spells!).
    if (
      n === 'steel golem' &&
      p.controllerId === playerId &&
      kind === 'cast' &&
      subjectCard &&
      !isAdventureCast &&
      isCreature(subjectCard.card)
    ) {
      return "You can't cast creature spells (Steel Golem).";
    }
  }

  // Single Combat: players can't cast creature or planeswalker spells until caster's next turn (Adventure spells are Instant/Sorcery!)
  if (kind === 'cast' && subjectCard && !isAdventureCast && (isCreature(subjectCard.card) || isPlaneswalker(subjectCard.card))) {
    for (const id in state.cards) {
      const c = state.cards[id];
      if (!c.notes || !c.notes.includes('__cant_cast_creature_pw_until:')) continue;
      return "Players can't cast creature or planeswalker spells until next turn (Single Combat).";
    }
  }

  // Mandate of Peace: opponents can't cast spells this turn (strictly turn-scoped `${casterId}@${turn}`)
  if (kind === 'cast') {
    for (const id in state.cards) {
      const c = state.cards[id];
      if (!c.notes || !c.notes.includes('__opps_cant_cast_turn:')) continue;
      const rawVal = getInternalTagValue(c, 'opps_cant_cast_turn');
      if (!rawVal) continue;
      const [casterId, turnTag] = rawVal.includes('@') ? rawVal.split('@') : [rawVal, undefined];
      if (turnTag && turnTag !== String(state.turnNumber)) continue;
      if (casterId && casterId !== playerId) {
        return "Your opponents can't cast spells this turn (Mandate of Peace).";
      }
    }
    // Render Silent: targeted player can't cast spells this turn (`${targetId}@${turn}`)
    for (const id in state.cards) {
      const c = state.cards[id];
      if (!c.notes || !c.notes.includes('__player_cant_cast_turn:')) continue;
      const rawVal = getInternalTagValue(c, 'player_cant_cast_turn');
      if (rawVal === `${playerId}@${state.turnNumber}`) {
        return "You can't cast spells this turn (Render Silent).";
      }
    }
  }

  // Kutzil, Malamet Exemplar / Voice of Victory / Curse of Exhaustion
  if (kind === 'cast') {
    const casterPlayer = state.players.find((pl) => pl.id === playerId);
    for (const id of state.zones.battlefield) {
      const p = state.cards[id];
      if (!p || isPhasedOut(p) || p.faceDown) continue;
      if (layerMap?.[id]?.abilitiesRemoved) continue;
      const pName = (layerMap?.[id]?.activeName ?? p.card.name).trim().toLowerCase();
      if (pName === 'curse of exhaustion') {
        const enchPid = getInternalTagValue(p, 'enchanted_player') ?? p.attachedTo;
        if (enchPid === playerId && (casterPlayer?.cardsCastThisTurn ?? 0) >= 1) {
          return "Enchanted player can't cast more than one spell each turn (Curse of Exhaustion).";
        }
      }
      if (
        (pName === 'rule of law' ||
          pName === 'arcane laboratory' ||
          pName === 'eidolon of rhetoric' ||
          pName === 'archon of emeria') &&
        (casterPlayer?.cardsCastThisTurn ?? 0) >= 1
      ) {
        return `Each player can't cast more than one spell each turn (${p.card.name}).`;
      }
      if (
        pName === 'drannith magistrate' &&
        p.controllerId !== playerId &&
        subjectCard &&
        subjectCard.zone !== 'hand'
      ) {
        return "Your opponents can't cast spells from anywhere other than their hands (Drannith Magistrate).";
      }
    }
    for (const id of state.zones.battlefield) {
      const p = state.cards[id];
      if (!p || isPhasedOut(p) || p.faceDown || p.controllerId === playerId) continue;
      if (layerMap?.[id]?.abilitiesRemoved) continue;
      const effName = layerMap?.[id]?.activeName ?? p.card.name;
      const n = effName.trim().toLowerCase();
      if (
        (n === 'kutzil, malamet exemplar' || n === 'voice of victory' || n === 'tidal barracuda') &&
        activePlayer?.id === p.controllerId
      ) {
        return `Opponents can't cast spells during ${effName}'s controller's turn.`;
      }
    }
    // Rakdos, Lord of Riots: You can't cast this spell unless an opponent lost life this turn.
    if (subjectCard && subjectCard.card.name.trim().toLowerCase() === 'rakdos, lord of riots') {
      let oppLifeLost = 0;
      const lostMap = state.turnStats?.lifeLostByPlayer ?? {};
      for (const p of state.players) {
        if (p.id === playerId) continue;
        oppLifeLost += Math.max(lostMap[p.id] ?? 0, p.lifeLostThisTurn ?? 0);
      }
      if (oppLifeLost <= 0) {
        return "You can't cast Rakdos, Lord of Riots unless an opponent lost life this turn.";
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
  options?: { targetsOwnCreature?: boolean; effectId?: string }
): { cost: ReturnType<typeof parseManaCost>; usedHojoId?: string } {
  let genericRed = 0;
  let usedHojoId: string | undefined;

  // Hylda's Crown of Winter: "{1}, {T}: Tap target creature. This ability costs {1} less to activate during your turn."
  const activePlayerForCrown = state.players[state.activePlayerIndex];
  if (
    options?.effectId === 'f1_hyldas_crown_tap' &&
    activePlayerForCrown?.id === perm.controllerId &&
    rawCost.generic >= 1 &&
    !perm.faceDown &&
    !layerMap?.[perm.instanceId]?.abilitiesRemoved
  ) {
    genericRed += 1;
  }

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
  // (Decoupled from Hojo's once-per-turn card-draw trigger, which fires on ANY turn and even on {T}-only abilities!)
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
          getInternalTagValue(p, 'hojo_reduce_used_turn') !== String(state.turnNumber)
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

/** Check graveyard cast permission granted by Edgar, Master Machinist (artifact + finality), Banon, the Returners' Leader (creature), Graveyard Blitz (Tenacious Underdog), or Harmonize (Songcrafter Mage). */
export function getGraveyardCastPermission(
  state: GameState,
  player: PlayerState,
  cardInst: CardInstance,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): {
  allowed: boolean;
  edgarId?: string;
  banonId?: string;
  blitzOnly?: boolean;
  aftermathOnly?: boolean;
  flashbackCost?: string;
  flashbackLifeCost?: number;
  lockeId?: string;
  harmonize?: boolean;
} {
  if (cardInst.zone !== 'graveyard') {
    return { allowed: false };
  }
  // Locke, Treasure Hunter: until end of turn, you may cast a spell milled by Locke from ANY graveyard (once per Locke per turn)
  const lockeTag = getInternalTagValue(cardInst, 'locke_castable');
  if (lockeTag && !isLand(cardInst.card)) {
    const [lCtrl, lTurn, lId] = lockeTag.split('@');
    if (lCtrl === player.id && lTurn === String(state.turnNumber) && lId) {
      const lAnchor = getStablePlayerTagAnchor(state, player.id);
      if (!lAnchor || getInternalTagValue(lAnchor, `locke_cast_used_${lId}_t${state.turnNumber}`) !== '1') {
        return { allowed: true, lockeId: lId };
      }
    }
  }
  if (cardInst.ownerId !== player.id) {
    return { allowed: false };
  }
  // Harmonize (CR 702.180 — e.g. Songcrafter Mage)
  if (
    (isInstant(cardInst.card) || isSorcery(cardInst.card)) &&
    getInternalTagValue(cardInst, 'harmonize_eot') === `${player.id}@${state.turnNumber}`
  ) {
    return { allowed: true, harmonize: true };
  }
  const activePlayer = state.players[state.activePlayerIndex];
  if (activePlayer?.id === player.id) {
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
  }
  // Graveyard Blitz (e.g. Tenacious Underdog: "You may cast this card from your graveyard using its blitz ability.")
  const gyOracle = cardInst.card.oracleText ?? '';
  if (
    /cast\s+(?:this\s+card|[^.\n]+)\s+from\s+your\s+graveyard\s+using\s+its\s+blitz\s+ability/i.test(gyOracle) &&
    parseAlternateCosts(gyOracle).blitz
  ) {
    return { allowed: true, blitzOnly: true };
  }
  // CR 702.127 Aftermath (e.g. Dusk // Dawn — Dawn may only be cast from your graveyard, then exiles)
  if (getAftermathBackFace(cardInst.card)) {
    return { allowed: true, aftermathOnly: true };
  }
  // CR 702.34 Flashback (e.g. Snort — cast from graveyard for flashback cost, then exiles)
  const gyAlt = parseAlternateCosts(gyOracle);
  if (gyAlt.flashback && !gyAlt.flashback.isNonManaCost) {
    return {
      allowed: true,
      flashbackCost: gyAlt.flashback.cost,
      flashbackLifeCost: gyAlt.flashback.lifeCost,
    };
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
  fireF2CrimeTriggers(state, actorPlayerId, events);
}

/** Resolve the 0-based loyalty ability index on a Planeswalker for an `ext_loyalty:` effect. */
function findLoyaltyAbilityIndex(
  card: CardInstance['card'],
  eff: CompiledCardEffect,
  activeFaceIndex = 0
): number {
  const abilities = parseLoyaltyAbilities(card, activeFaceIndex);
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
    lastKnownInfo: c.lastKnownInfo
      ? {
          ...c.lastKnownInfo,
          counters: c.lastKnownInfo.counters ? cloneCounters(c.lastKnownInfo.counters) : undefined,
        }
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
      castSpellIdsThisTurn: p.castSpellIdsThisTurn ? p.castSpellIdsThisTurn.slice() : undefined,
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
      ? (() => {
          const ts = state.turnStats as typeof state.turnStats & {
            speedIncrementedByPlayer?: Record<string, boolean>;
            countersPutTriggersByPerm?: Record<string, number>;
          };
          const cloned: typeof ts = {
            spellsCastThisTurn: ts.spellsCastThisTurn,
            creaturesDiedThisTurn: ts.creaturesDiedThisTurn,
            creaturesDiedByPlayer: cloneFlatRecord(ts.creaturesDiedByPlayer),
            lifeGainedByPlayer: cloneFlatRecord(ts.lifeGainedByPlayer),
            lifeLostByPlayer: cloneFlatRecord(ts.lifeLostByPlayer),
            landsPlayedByPlayer: cloneFlatRecord(ts.landsPlayedByPlayer),
          };
          if (ts.speedIncrementedByPlayer) {
            cloned.speedIncrementedByPlayer = { ...ts.speedIncrementedByPlayer };
          }
          if (ts.countersPutTriggersByPerm) {
            cloned.countersPutTriggersByPerm = cloneFlatRecord(ts.countersPutTriggersByPerm);
          }
          return cloned;
        })()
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
    if (!inst || isPhasedOut(inst) || inst.faceDown || inst.controllerId !== playerId) continue;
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
    // Class enchantments (e.g. Druid Class Level 2): check unlocked level static extra-land-drop lines!
    if (inst.card.typeLine.toLowerCase().includes('class') && inst.card.oracleText) {
      const curLvl = parseInt(getInternalTagValue(inst, 'class_level') ?? '1', 10) || 1;
      let blockLvl = 1;
      for (const rawLine of inst.card.oracleText.split(/\r?\n/)) {
        const l = rawLine.trim();
        const lvlM = l.match(/:\s*Level\s+(\d+)\b/i);
        if (lvlM) {
          blockLvl = parseInt(lvlM[1], 10) || blockLvl;
          continue;
        }
        if (blockLvl <= curLvl && /you\s+may\s+play\s+an\s+additional\s+land\s+on\s+each\s+of\s+your\s+turns/i.test(l)) {
          cardExtra += 1;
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
  // Turn-scoped extra land drops (e.g. Explore, Growth Spiral-style effects, `extra_land_drop` action)
  const turnKey = `extra_land_drops_t${state.turnNumber}`;
  for (const id in state.cards) {
    const inst = state.cards[id];
    if (inst.ownerId !== playerId || !inst.notes?.includes(`__${turnKey}:`)) continue;
    const val = parseInt(getInternalTagValue(inst, turnKey) ?? '0', 10) || 0;
    if (val > 0) extra += val;
  }
  return extra;
}

/**
 * CR 305.2: Compute current remaining land plays strictly from live board state minus `landsPlayedThisTurn`
 * (dynamically unlocking extra drops mid-turn AND clamping immediately downward when Exploration/Druid Class L2 leaves!).
 */
function getEffectiveLandPlaysRemaining(state: GameState, player: PlayerState): {
  remaining: number;
  totalAllowed: number;
  liveExtra: number;
} {
  const played = player.landsPlayedThisTurn ?? state.turnStats?.landsPlayedByPlayer?.[player.id] ?? 0;
  const anchor = getStablePlayerTagAnchor(state, player.id);
  const tagKey = `board_extra_lands_t${state.turnNumber}`;
  const prevBoardExtra = anchor ? parseInt(getInternalTagValue(anchor, tagKey) ?? '0', 10) || 0 : 0;
  const prevTotal = Math.max(1, player.landPlaysPerTurn || 1);
  const manualBaseline = Math.max(1, prevTotal - prevBoardExtra);
  const manualConsumed = Math.max(0, prevTotal - Math.max(0, player.landPlaysRemaining) - played);
  const liveExtra = isFullManualMode(state) ? 0 : getExtraLandDropsForPlayer(state, player.id);
  const totalAllowed = manualBaseline + liveExtra;
  const remaining = Math.max(0, totalAllowed - played - manualConsumed);
  return { remaining, totalAllowed, liveExtra };
}

/** Sync the active player's `landPlaysPerTurn` & `landPlaysRemaining` with live CR 305.2 extra-land-drop permanents. */
function syncActivePlayerLandPlays(state: GameState): void {
  const active = state.players[state.activePlayerIndex];
  if (!active || active.eliminated) return;
  const budget = getEffectiveLandPlaysRemaining(state, active);
  active.landPlaysPerTurn = budget.totalAllowed;
  active.landPlaysRemaining = budget.remaining;
  const anchor = getStablePlayerTagAnchor(state, active.id);
  if (anchor) {
    setInternalTag(anchor, `board_extra_lands_t${state.turnNumber}`, String(budget.liveExtra));
  }
}

function hasUnlimitedHandSize(state: GameState, playerId: string): boolean {
  // Check persistent emblems / rest-of-game effects (e.g. Ancient Silver Dragon, Tamiyo, the Moon Sage Emblem!)
  if (getPlayerEmblems(state, playerId).includes('no_max_hand_size')) {
    return true;
  }
  const ownerPl = state.players.find((p) => p.id === playerId);
  if (ownerPl?.emblems?.some((e) => e.id === 'emblem_tamiyo_moon_sage')) {
    return true;
  }
  let layerMap: ReturnType<typeof evaluateContinuousEffects> | null | undefined;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.faceDown || inst.controllerId !== playerId) continue;
    const isReliquary = inst.card.name.trim().toLowerCase() === 'reliquary tower';
    const hasStaticNoMax =
      isReliquary ||
      (inst.card.oracleText ?? '')
        .split(/\r?\n/)
        .some((line) => {
          const low = line.trim().toLowerCase();
          if (!low.includes('no maximum hand size')) return false;
          // NEVER match triggered/temporary rest-of-game clauses (e.g. Ancient Silver Dragon before dealing damage!)
          if (/^(?:when|whenever|at\s+the\s+beginning)\b/.test(low)) return false;
          if (low.includes('for the rest of the game')) return false;
          return true;
        });
    if (!hasStaticNoMax) {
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

const MANA_WORD_TO_COLOR: Record<string, ManaColor> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
  colorless: 'C',
};

function emptyAllManaPools(
  state: GameState,
  options?: { isCleanup?: boolean; isEndOfCombat?: boolean }
): void {
  // Always prune expired temporary mana-retention tags on step/turn boundaries
  if (options?.isCleanup || options?.isEndOfCombat) {
    for (const id in state.cards) {
      const c = state.cards[id];
      if (!c?.notes) continue;
      if (options.isCleanup && c.notes?.includes('__keep_mana_eot:')) {
        removeInternalTag(c, 'keep_mana_eot');
      }
      if ((options.isCleanup || options.isEndOfCombat) && c.notes?.includes('__keep_mana_eoc:')) {
        removeInternalTag(c, 'keep_mana_eoc');
      }
    }
  }

  const playersWithMana = state.players.filter((p) => hasFloatingMana(p));
  if (playersWithMana.length === 0) return;

  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;

  // Scan battlefield ONCE for static unspent-mana keepers (Kruphix, Horizon Stone, Omnath, Leyline Tyrant, Electro, Ashling, Upwelling)
  let globalKeepAll = false;
  const keepAllAsColorlessByPlayer = new Set<string>();
  const keepColorsByPlayer = new Map<string, Set<ManaColor>>();
  const addKeepColor = (pid: string, color: ManaColor) => {
    let set = keepColorsByPlayer.get(pid);
    if (!set) {
      set = new Set<ManaColor>();
      keepColorsByPlayer.set(pid, set);
    }
    set.add(color);
  };
  const addKeepAllColors = (pid: string) => {
    for (const c of ['W', 'U', 'B', 'R', 'G', 'C'] as const) addKeepColor(pid, c);
  };

  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || perm.faceDown || isPhasedOut(perm)) continue;
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    const pName = perm.card.name.toLowerCase();
    const oracle = getActiveFaceOracleText(perm).toLowerCase();
    if (
      pName === 'upwelling' ||
      /players\s+don't\s+lose\s+unspent\s+mana\s+as\s+steps\s+and\s+phases\s+end/.test(oracle)
    ) {
      globalKeepAll = true;
      break;
    }
    if (
      pName === 'kruphix, god of horizons' ||
      pName === 'horizon stone' ||
      /if\s+you\s+would\s+lose\s+unspent\s+mana,\s*that\s+mana\s+becomes\s+colorless\s+instead/.test(oracle)
    ) {
      keepAllAsColorlessByPlayer.add(perm.controllerId);
    }
    if (pName === 'omnath, locus of mana') {
      addKeepColor(perm.controllerId, 'G');
    }
    if (
      pName === 'leyline tyrant' ||
      pName === 'electro, assaulting battery' ||
      pName === 'ashling, flame dancer'
    ) {
      addKeepColor(perm.controllerId, 'R');
    }
    const staticKeepRegex =
      /you\s+don't\s+lose\s+unspent\s+(?:(white|blue|black|red|green|colorless)\s+)?mana\s+as\s+steps\s+and\s+phases\s+end/gi;
    let m: RegExpExecArray | null;
    while ((m = staticKeepRegex.exec(oracle)) !== null) {
      const colWord = m[1]?.toLowerCase();
      if (colWord && MANA_WORD_TO_COLOR[colWord]) {
        addKeepColor(perm.controllerId, MANA_WORD_TO_COLOR[colWord]);
      } else {
        addKeepAllColors(perm.controllerId);
      }
    }
  }

  // Scan temporary turn-scoped (`keep_mana_eot`) and combat-scoped (`keep_mana_eoc`, e.g. Firebending) mana retention tags.
  // Format: `turn:colors` or `turn:colors:playerId` (explicit playerId prevents a stolen permanent from redirecting retention!).
  if (!globalKeepAll && !options?.isCleanup) {
    const inCombat = state.phase === 'combat' && !options?.isEndOfCombat;
    const turnStr = String(state.turnNumber);
    const applyRetentionTag = (c: CardInstance, raw: string, defaultCol: string) => {
      const [tPart, colPart = defaultCol, explicitPid] = raw.split(':');
      if (tPart === turnStr || tPart === '1' || tPart === 'true') {
        const ownerPid = explicitPid || c.ownerId || c.controllerId;
        if (colPart === 'ALL') addKeepAllColors(ownerPid);
        else {
          for (const tok of colPart.split(',')) {
            const up = tok.trim().toUpperCase() as ManaColor;
            if (up === 'W' || up === 'U' || up === 'B' || up === 'R' || up === 'G' || up === 'C') {
              addKeepColor(ownerPid, up);
            }
          }
        }
      }
    };
    for (const id in state.cards) {
      const c = state.cards[id];
      if (!c?.notes) continue;
      if (c.notes.includes('__keep_mana_eot:')) {
        const raw = getInternalTagValue(c, 'keep_mana_eot');
        if (raw) applyRetentionTag(c, raw, 'ALL');
      }
      if (inCombat && c.notes.includes('__keep_mana_eoc:')) {
        const raw = getInternalTagValue(c, 'keep_mana_eoc');
        if (raw) applyRetentionTag(c, raw, 'R');
      }
    }
  }

  for (const p of playersWithMana) {
    if (globalKeepAll) continue;
    const keepCols = keepColorsByPlayer.get(p.id);
    const keepColorless = keepAllAsColorlessByPlayer.has(p.id);
    if (!keepCols && !keepColorless) {
      p.manaPool = createEmptyManaPool();
      clearPlayerRestrictedMana(state, p.id);
      continue;
    }
    const nextPool = createEmptyManaPool();
    for (const c of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
      const amt = p.manaPool[c] ?? 0;
      if (amt <= 0) continue;
      if (keepCols?.has(c)) {
        nextPool[c] += amt;
      } else if (keepColorless) {
        nextPool.C += amt;
      }
    }
    p.manaPool = nextPool;
    reconcilePlayerRestrictedManaAfterRetention(state, p.id, keepCols, keepColorless);
  }
}

function countOwnElvesAndFaeries(state: GameState, playerId: string): number {
  let count = 0;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.controllerId !== playerId) continue;
    if (hasInstanceSubtype(state, inst, 'elf') || hasInstanceSubtype(state, inst, 'faerie')) {
      count += 1;
    }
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
  madness?: boolean;
  madnessCost?: string;
  madnessLifeCost?: number;
  airbendCost?: string;
  adventureCreatureOnly?: boolean;
  foretoldCost?: string;
  payLifeEqualMv?: boolean;
  nashiBatchId?: string;
  valigarmandaBatchId?: string;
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

  // 2. Generic free-cast exile tag (`free_cast_exile`: `${playerId}@${expiresTurn|forever}` — also allows lands if `impulse_playable` matches, e.g. Fallen Shinobi!)
  const freeExile = getInternalTagValue(cardInst, 'free_cast_exile');
  if (freeExile) {
    const [ctrlId, exp] = freeExile.split('@');
    if (ctrlId === player.id && (!exp || exp === 'forever' || state.turnNumber <= Number(exp))) {
      const impTag = getInternalTagValue(cardInst, 'impulse_playable');
      const allowLandFromImpulse = Boolean(
        impTag &&
          (() => {
            const [iCtrl, iExp] = impTag.split('@');
            return iCtrl === player.id && (!iExp || iExp === 'forever' || state.turnNumber <= Number(iExp));
          })()
      );
      return { allowed: true, allowLand: allowLandFromImpulse, freeCast: true, anyMana: true };
    }
  }

  // 2b. Nashi, Moon Sage's Scion: play ONE card from the exiled batch until EOT; spells pay life = MV instead of mana cost!
  const nashiTag = getInternalTagValue(cardInst, 'nashi_batch');
  if (nashiTag) {
    const [batchId, ctrlId, turnStr] = nashiTag.split('@');
    if (batchId && ctrlId === player.id && turnStr !== undefined && Number(turnStr) === state.turnNumber) {
      const anchor = getStablePlayerTagAnchor(state, player.id);
      if (!anchor || getInternalTagValue(anchor, `nashi_used_${batchId}`) !== '1') {
        return {
          allowed: true,
          allowLand: true,
          freeCast: true,
          anyMana: false,
          payLifeEqualMv: true,
          nashiBatchId: batchId,
        };
      }
    }
  }

  // 2c. Summon: Esper Valigarmanda (Chapters II-IV): cast ONE exiled instant/sorcery this turn with any mana!
  const valiTag = getInternalTagValue(cardInst, 'valigarmanda_cast_batch');
  if (valiTag && (isInstant(cardInst.card) || isSorcery(cardInst.card))) {
    const [batchId, ctrlId, turnStr] = valiTag.split('@');
    if (batchId && ctrlId === player.id && turnStr !== undefined && Number(turnStr) === state.turnNumber) {
      const anchor = getStablePlayerTagAnchor(state, player.id);
      if (!anchor || getInternalTagValue(anchor, `vali_used_${batchId}`) !== '1') {
        return {
          allowed: true,
          allowLand: false,
          freeCast: false,
          anyMana: true,
          valigarmandaBatchId: batchId,
        };
      }
    }
  }

  const anyManaTag = getInternalTagValue(cardInst, 'any_mana_exile');
  const anyMana = anyManaTag === player.id || anyManaTag === '1';

  // 2d. Cast-only exile permission (e.g. Thief of Sanity: cast exiled spell forever with any mana, NOT lands!)
  const castOnlyTag = getInternalTagValue(cardInst, 'cast_only_exile');
  if (castOnlyTag) {
    const [ctrlId, exp] = castOnlyTag.split('@');
    if (ctrlId === player.id && (!exp || exp === 'forever' || state.turnNumber <= Number(exp))) {
      return { allowed: true, allowLand: false, freeCast: false, anyMana };
    }
  }

  // 2e. Prosper, Tome-Bound (Mystic Arcanum): playable until end of controller's next turn (expired on controller cleanup)
  const prosperTag = getInternalTagValue(cardInst, 'prosper_exiled_by');
  if (prosperTag) {
    const [ctrlId] = prosperTag.split('@');
    if (ctrlId === player.id) {
      return { allowed: true, allowLand: true, freeCast: false, anyMana };
    }
  }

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

  // 5. CR 702.35a Madness: discarded card exiled via Madness is castable by its owner for its Madness cost this turn
  if (
    getInternalTagValue(cardInst, 'madness_castable_turn') === String(state.turnNumber) &&
    getInternalTagValue(cardInst, 'madness_owner') === player.id
  ) {
    const alt = parseAlternateCosts(cardInst.card.cardFaces?.[0]?.oracleText ?? cardInst.card.oracleText ?? '');
    if (alt.madness) {
      return {
        allowed: true,
        allowLand: false,
        freeCast: false,
        anyMana: false,
        madness: true,
        madnessCost: alt.madness.cost,
        madnessLifeCost: alt.madness.lifeCost,
      };
    }
  }

  // 6. Airbend (Appa, Steadfast Guardian): owner may cast exiled card for {2} rather than paying its mana cost
  const airbendTag = getInternalTagValue(cardInst, 'airbend_cast_cost');
  if (airbendTag && !isLand(cardInst.card)) {
    const [abOwner, abCostNum] = airbendTag.split('@');
    if (abOwner === player.id) {
      return {
        allowed: true,
        allowLand: false,
        freeCast: false,
        anyMana: false,
        airbendCost: `{${abCostNum || '2'}}`,
      };
    }
  }

  // 7. On an Adventure (CR 715.3d): controller may cast the creature half from exile
  if (getInternalTagValue(cardInst, 'on_adventure') === player.id) {
    return {
      allowed: true,
      allowLand: false,
      freeCast: false,
      anyMana: false,
      adventureCreatureOnly: true,
    };
  }

  // 8. Foretell (CR 702.143a): on a later turn, owner may cast a foretold card from exile for its foretell cost
  const foretoldTag = getInternalTagValue(cardInst, 'foretold_by');
  if (foretoldTag) {
    const [ftOwner, ftTurnStr] = foretoldTag.split('@');
    if (ftOwner === player.id && state.turnNumber > Number(ftTurnStr)) {
      const ftCost = getForetellCost(cardInst.card);
      if (ftCost) {
        return {
          allowed: true,
          allowLand: false,
          freeCast: false,
          anyMana: false,
          foretoldCost: ftCost,
        };
      }
    }
  }

  return { allowed: false, allowLand: false, freeCast: false, anyMana: false };
}

function clearExilePlayTags(cardInst: CardInstance): void {
  removeInternalTag(cardInst, 'impulse_playable');
  removeInternalTag(cardInst, 'impulse_playable_by');
  removeInternalTag(cardInst, 'madness_castable_turn');
  removeInternalTag(cardInst, 'madness_owner');
  removeInternalTag(cardInst, 'impulse_expires_turn');
  removeInternalTag(cardInst, 'maralen_exiled');
  removeInternalTag(cardInst, 'maralen_free_cast');
  removeInternalTag(cardInst, 'free_cast_exile');
  removeInternalTag(cardInst, 'any_mana_exile');
  removeInternalTag(cardInst, 'evelyn_exiled_by');
  removeInternalTag(cardInst, 'airbend_cast_cost');
  removeInternalTag(cardInst, 'on_adventure');
  removeInternalTag(cardInst, 'foretold_by');
  removeInternalTag(cardInst, 'nashi_batch');
  removeInternalTag(cardInst, 'cast_only_exile');
  removeInternalTag(cardInst, 'valigarmanda_cast_batch');
  removeInternalTag(cardInst, 'valigarmanda_exiled_by');
  removeInternalTag(cardInst, 'prosper_exiled_by');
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
  "fortune teller's talent",
  'ranger class',
]);

function getClassLevelUpTarget(eff: CompiledCardEffect): number | null {
  for (const act of eff.actions) {
    if (act.type !== 'scripted_handler') continue;
    const sid = act.scriptId;
    if (sid === 'v4:caretakers_talent_l2') return 2;
    if (sid === 'v4:caretakers_talent_l3') return 3;
    const m1 = sid.match(/^v4:class_level_up:(\d+)$/);
    if (m1) return parseInt(m1[1], 10);
    const m2 = sid.match(/^v4:static:ability:class_level_(\d+)$/);
    if (m2) return parseInt(m2[1], 10);
  }
  return null;
}

function spellRequiresSacrificeCreatureCost(
  card: CardData,
  effects: readonly CompiledCardEffect[]
): boolean {
  for (const eff of effects) {
    if (eff.timing !== 'spell_resolution') continue;
    for (const act of eff.actions) {
      if (
        act.type === 'scripted_handler' &&
        (act.scriptId.startsWith('additional_cost:sacrifice_a_creature') ||
          act.scriptId.startsWith('additional_cost:sacrifice_creature'))
      ) {
        return true;
      }
    }
  }
  return /^as\s+an\s+additional\s+cost\s+to\s+cast\s+this\s+spell,\s*sacrifice\s+a\s+creature\b/im.test(
    card.oracleText ?? ''
  );
}

/** Collect borrowed non-mana activated abilities from opposing creatures for Drana and Linvala. */
function getDranaBorrowedActivatedEffects(
  state: GameState,
  dranaPerm: CardInstance,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): CompiledCardEffect[] {
  if (
    dranaPerm.faceDown ||
    layerMap?.[dranaPerm.instanceId]?.abilitiesRemoved ||
    (layerMap?.[dranaPerm.instanceId]?.activeName ?? dranaPerm.card.name).trim().toLowerCase() !== 'drana and linvala'
  ) {
    return [];
  }
  const out: CompiledCardEffect[] = [];
  for (const bid of state.zones.battlefield) {
    const opp = state.cards[bid];
    if (!opp || isPhasedOut(opp) || opp.faceDown || opp.controllerId === dranaPerm.controllerId) continue;
    if (layerMap?.[bid]?.abilitiesRemoved) continue;
    const oppIsCrea = layerMap?.[bid] ? layerMap[bid].isCreature : isActiveCreature(opp, state.turnNumber);
    if (!oppIsCrea) continue;
    const oppCompiled = compileCard(opp.card);
    for (const eff of oppCompiled.effects) {
      if (eff.timing !== 'activated') continue;
      if (!effectBelongsToActiveFace(opp, eff, oppCompiled.effects)) continue;
      if (eff.id.startsWith('ext_loyalty:')) continue;
      out.push({
        ...eff,
        id: `drana_borrow:${bid}:${eff.id}`,
        description: `${eff.description} (borrowed from ${opp.card.name})`,
      });
    }
  }
  return out;
}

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

    if (pName === 'ranger class') {
      const curLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      if (curLvl >= 3 && mode === 'spell' && isCreature(cardInst.card)) {
        return true;
      }
      continue;
    }

    const compiled = compileCard(perm.card);
    // Fortune Teller's Talent (Level 2): "As long as you've cast a spell this turn, you may play cards from the top of your library."
    if (pName === "fortune teller's talent") {
      const curLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      if (curLvl >= 2 && (player.cardsCastThisTurn ?? 0) >= 1) {
        return true;
      }
      continue;
    }

    // For Class enchantments (e.g. Ranger Class L3), restrict oracle text & static play_from_top strictly to unlocked levels!
    let unlockedOracle = oracle;
    let classUnlocksTopPlay = true;
    if (perm.card.typeLine.toLowerCase().includes('class')) {
      const curClassLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      const unlockedLines: string[] = [];
      let sectionLvl = 1;
      for (const rawLine of oracle.split(/\r?\n/)) {
        const lvlHdr = rawLine.trim().match(/^(?:(?:\{[^}]+\})+\s*:\s*)?level\s+(\d+)\b/i);
        if (lvlHdr) {
          sectionLvl = parseInt(lvlHdr[1], 10) || sectionLvl;
          continue;
        }
        if (sectionLvl <= curClassLvl) {
          unlockedLines.push(rawLine);
        }
      }
      unlockedOracle = unlockedLines.join('\n');
      classUnlocksTopPlay = unlockedOracle.includes('top of your library');
      if (!classUnlocksTopPlay) continue;
    }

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
      (classUnlocksTopPlay &&
        !perm.card.typeLine.toLowerCase().includes('class') &&
        staticScripts.includes('v4:static:ability:play_from_top')) ||
      /play\s+lands\s+and\s+cast\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(unlockedOracle);

    if (mode === 'land') {
      if (
        hasGenericTopPlay ||
        pName === 'oracle of mul daya' ||
        pName === 'courser of kruphix' ||
        pName === 'augur of autumn' ||
        pName === 'radha, heart of keld' ||
        pName === 'case of the locked hothouse' ||
        staticScripts.includes('static_engine:play_lands_top') ||
        /play\s+lands\s+from\s+the\s+top\s+of\s+your\s+library/.test(unlockedOracle)
      ) {
        return true;
      }
    } else {
      if (
        hasGenericTopPlay ||
        /you\s+may\s+cast\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(unlockedOracle)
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
          const isChangeling = hasPrintedChangeling(cardInst.card);
          if (isChangeling || new RegExp(`\\b${escaped}\\b`, 'i').test(tl)) return true;
        }
      }
      if (
        (pName === 'vizier of the menagerie' ||
          pName === 'augur of autumn' ||
          pName === "garruk's horde" ||
          pName === 'case of the locked hothouse' ||
          /cast\s+creature\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(unlockedOracle)) &&
        isCreature(cardInst.card)
      ) {
        return true;
      }
      if (
        (pName === 'elsha of the infinite' ||
          /cast\s+noncreature\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(unlockedOracle)) &&
        !isCreature(cardInst.card)
      ) {
        return true;
      }
      if (
        (pName === 'mystic forge' ||
          /cast\s+artifact\s+spells?\s+and\s+colorless\s+spells?\s+from\s+the\s+top\s+of\s+your\s+library/.test(unlockedOracle)) &&
        (isArtifact(cardInst.card) || cardInst.card.colors.length === 0)
      ) {
        return true;
      }
      if (
        (pName === 'melek, izzet paragon' ||
          /cast\s+instant\s+and\s+sorcery\s+spells\s+from\s+the\s+top\s+of\s+your\s+library/.test(unlockedOracle)) &&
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
      resolvedLayers =
        hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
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
  'radagast of rhosgobel',
  'vivien, champion of the wilds',
]);

interface FlashGrantorEntry {
  pName: string;
  oracle: string;
  grantsAll: boolean;
  /** If set, grants flash ONLY to the first matching spell the player casts each turn (e.g. Radagast of Rhosgobel). */
  firstSpellFilter?: string;
}

/** Collect all active flash-granting permanents & turn-scoped flash effects for `playerId` ONCE per `getLegalActions` call! */
function collectGlobalFlashGrantors(
  state: GameState,
  playerId: string,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): FlashGrantorEntry[] {
  const grantors: FlashGrantorEntry[] = [];
  let resolvedLayers = layerMap;

  // Check turn-scoped flash markers (e.g. Alchemist's Refuge "{G}{U}, {T}: You may cast spells this turn as though they had flash.")
  const flashTurnTag = `${state.turnNumber}:${playerId}`;
  for (const inst of Object.values(state.cards)) {
    if (inst.notes && getInternalTagValue(inst, 'flash_until_eot') === flashTurnTag) {
      return [{ pName: inst.card.name.toLowerCase(), oracle: '', grantsAll: true }];
    }
  }

  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || perm.faceDown) continue;
    if (resolvedLayers === undefined && (perm.counters['__sakashima_clone_active'] ?? 0) > 0) {
      resolvedLayers = evaluateContinuousEffects(state, { battlefieldOnly: true });
    }
    const pName = (resolvedLayers?.[id]?.activeName ?? perm.card.name).trim().toLowerCase();
    if (pName !== 'tidal barracuda' && perm.controllerId !== playerId) continue;

    // Gate DFC flash grantors strictly to the active face (e.g. Heliod, the Radiant Dawn front face must NOT grant Flash!)
    const oracle = getActiveFaceOracleText(perm).toLowerCase();
    const firstFlashMatch = oracle.match(
      /the\s+first\s+([a-z\s]*?)spell\s+you\s+cast\s+each\s+turn\b[^.\n]*\bas\s+though\s+it\s+had\s+flash/i
    );
    const isRadagast = pName === 'radagast of rhosgobel';
    if (
      !GLOBAL_FLASH_GRANTOR_NAMES.has(pName) &&
      !oracle.includes('as though they had flash') &&
      !oracle.includes('as though it had flash') &&
      !firstFlashMatch &&
      !isRadagast
    ) {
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
      /you\s+may\s+cast\s+(?:(?:nonland|any)\s+)?spells\s+as\s+though\s+they\s+had\s+flash/.test(oracle);

    const hasRestrictedFlashOracle =
      /you\s+may\s+cast\s+(?!spells\b|nonland\s+spells\b|any\s+spells\b)[^.\n]+?\s+as\s+though\s+they\s+had\s+flash/i.test(
        oracle
      );

    let firstSpellFilter: string | undefined;
    if (isRadagast) {
      firstSpellFilter = 'creature';
    } else if (firstFlashMatch) {
      const raw = firstFlashMatch[1].trim();
      firstSpellFilter = raw === '' ? 'any' : raw === 'instant or sorcery' ? 'instant_sorcery' : raw;
    }

    if (
      !grantsAll &&
      !hasRestrictedFlashOracle &&
      !firstSpellFilter &&
      !GLOBAL_FLASH_GRANTOR_NAMES.has(pName)
    ) {
      const compiled = compileCard(perm.card);
      grantsAll = compiled.effects.some(
        (e) =>
          e.timing === 'static' &&
          effectBelongsToActiveFace(perm, e, compiled.effects) &&
          e.actions.some(
            (a) =>
              a.type === 'scripted_handler' &&
              (a.scriptId === 'v4:static:ability:spells_flash' ||
                a.scriptId === 'v4:static:ability:grant_flash' ||
                a.scriptId === 'static_engine:grant_flash')
          )
      );
      if (
        !grantsAll &&
        compiled.effects.some(
          (e) =>
            e.timing === 'static' &&
            effectBelongsToActiveFace(perm, e, compiled.effects) &&
            e.actions.some(
              (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:static:ability:first_creature_flash'
            )
        )
      ) {
        firstSpellFilter = 'creature';
      }
    }

    grantors.push({ pName, oracle, grantsAll, firstSpellFilter });
    if (grantsAll) return grantors; // Short-circuit: unrestricted flash applies to all spells!
  }
  return grantors;
}

function cardMatchesFlashClause(cardInst: CardInstance, rawClause: string): boolean {
  let c = rawClause
    .trim()
    .toLowerCase()
    .replace(/^(?:your|other|any)\s+/, '')
    .replace(/\s+(?:spells?|cards?)$/, '')
    .trim();
  if (!c) return false;
  if (c === 'nonland') return !isLand(cardInst.card);
  if (c === 'noncreature') return !isCreature(cardInst.card);
  if (c === 'historic') {
    return (
      isArtifact(cardInst.card) ||
      isLegendary(cardInst.card) ||
      cardInst.card.typeLine.toLowerCase().includes('saga')
    );
  }
  if (c === 'multicolored') return cardInst.card.colors.length >= 2;
  if (c === 'colorless') return cardInst.card.colors.length === 0;

  // Handle optional leading color word (e.g. "green creature", "blue instant", "black")
  const colorMap: Record<string, ManaColor> = {
    white: 'W',
    blue: 'U',
    black: 'B',
    red: 'R',
    green: 'G',
  };
  const colPrefix = c.match(/^(white|blue|black|red|green)(?:\s+(.+))?$/);
  if (colPrefix) {
    if (!cardInst.card.colors.includes(colorMap[colPrefix[1]])) return false;
    if (!colPrefix[2]) return true;
    c = colPrefix[2].trim();
  }

  if (c === 'creature') return isCreature(cardInst.card);
  if (c === 'artifact') return isArtifact(cardInst.card);
  if (c === 'enchantment') return isEnchantment(cardInst.card);
  if (c === 'planeswalker') return isPlaneswalker(cardInst.card);
  if (c === 'instant') return isInstant(cardInst.card);
  if (c === 'sorcery') return isSorcery(cardInst.card);
  if (c === 'legendary') return isLegendary(cardInst.card);
  if (c === 'aura') return isAura(cardInst.card);
  if (c === 'equipment') return isEquipment(cardInst.card);
  if (c === 'permanent') return !isInstant(cardInst.card) && !isSorcery(cardInst.card);

  // Subtype match (e.g. "ally", "spirit", "wizard", "dragon", "saga", "vehicle", "ninja", "rogue", "goblin", "elf")
  const tl = cardInst.card.typeLine.toLowerCase();
  const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`\\b${escaped}\\b`).test(tl)) return true;
  if (
    !EXT_NON_CREATURE_SUBTYPES.has(c) &&
    isCreature(cardInst.card) &&
    hasKeyword(cardInst.card.keywords ?? [], 'changeling')
  ) {
    return true;
  }
  return false;
}

function matchesGlobalFlashGrantors(
  state: GameState,
  playerId: string,
  cardInst: CardInstance,
  grantors: FlashGrantorEntry[]
): boolean {
  if (grantors.length === 0) return false;
  const player = state.players.find((p) => p.id === playerId);
  const isFromTop = (state.zones.libraries[playerId]?.[0] ?? null) === cardInst.instanceId;
  for (const { pName, oracle, grantsAll, firstSpellFilter } of grantors) {
    if (grantsAll) return true;
    if (firstSpellFilter && player) {
      if (
        matchesSpellCostFilter(cardInst, firstSpellFilter) &&
        !hasCastMatchingSpellThisTurn(state, player, firstSpellFilter)
      ) {
        return true;
      }
      continue;
    }
    // Generic CR restricted flash-grant parser ("You may cast Ally spells and artifact spells as though they had flash.",
    // "You may cast creature spells as though they had flash.", "You may cast Spirit spells as though they had flash.", etc.)
    const restrictedRegex =
      /you\s+may\s+cast\s+([^.\n]+?)\s+as\s+though\s+they\s+had\s+flash/gi;
    let rm: RegExpExecArray | null;
    while ((rm = restrictedRegex.exec(oracle)) !== null) {
      const clauseList = rm[1]
        .split(/\s+and\/or\s+|\s+and\s+|\s+or\s+|,\s*/i)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const cl of clauseList) {
        if (cardMatchesFlashClause(cardInst, cl)) {
          return true;
        }
      }
    }
    if (
      (pName === 'teferi, mage of zhalfir' ||
        pName === 'vivien, champion of the wilds' ||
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
  cardInst: CardInstance,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  const grantors = collectGlobalFlashGrantors(state, playerId, precomputedLayerMap);
  return matchesGlobalFlashGrantors(state, playerId, cardInst, grantors);
}

/** Public pure helper: returns true if `playerId` may currently cast `cardInst` at instant speed (Instant, Flash, or active flash grantor like Radagast/Alchemist's Refuge). */
export function canCastSpellAtInstantSpeed(
  state: GameState,
  playerId: string,
  cardInst: CardInstance,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  return (
    isInstant(cardInst.card) ||
    hasFlash(cardInst.card, getEffectiveKeywords(state, cardInst.instanceId, precomputedLayerMap)) ||
    playerHasGlobalFlash(state, playerId, cardInst, precomputedLayerMap)
  );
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

export function hasConvoke(card: CardData): boolean {
  const faceText = card.cardFaces?.[0]?.oracleText ?? card.oracleText ?? '';
  return (
    hasKeyword(card.keywords ?? [], 'convoke') ||
    /(?:^|\n)\s*convoke(?:\s*\(|\s*,|\s*$)/im.test(faceText)
  );
}

function getCardNinjutsuInfo(card: CardData): { costStr: string; fromCommandZone: boolean } | null {
  const compiled = compileCard(card);
  for (const eff of compiled.effects) {
    if (eff.timing !== 'static') continue;
    for (const act of eff.actions) {
      if (act.type !== 'scripted_handler') continue;
      if (act.scriptId.startsWith('static_engine:commander_ninjutsu:')) {
        return { costStr: act.scriptId.slice('static_engine:commander_ninjutsu:'.length), fromCommandZone: true };
      }
      if (act.scriptId.startsWith('static_engine:ninjutsu:')) {
        return { costStr: act.scriptId.slice('static_engine:ninjutsu:'.length), fromCommandZone: false };
      }
    }
  }
  const m = (card.oracleText ?? '').match(/\b(commander\s+)?ninjutsu\s+(\{[^}\s]+\}(?:\{[^}\s]+\})*)/i);
  if (m) {
    return { costStr: m[2], fromCommandZone: Boolean(m[1]) };
  }
  return null;
}

/** CR 702.51a Convoke: Tap untapped creatures you control (even summoning-sick!) to pay matching colored pips or {1} generic. */
export function computeConvokeAssist(
  state: GameState,
  playerId: string,
  rawCost: ReturnType<typeof parseManaCost>,
  additionalGeneric: number,
  xValue: number,
  boardLayerMap: ReturnType<typeof evaluateContinuousEffects> | null,
  highTideCount: number | undefined,
  sortedManaSources: ReturnType<typeof collectPlayerManaSources>['sortedSources'] | undefined,
  cardInst: CardInstance,
  originalZone: ZoneType
): {
  tapPlan: NonNullable<ReturnType<typeof computeAutoTapPlan>>;
  convokeCreatureIds: string[];
  remainingCost: ReturnType<typeof parseManaCost>;
  remainingAdditionalGeneric: number;
} | null {
  const baseSources = sortedManaSources ?? collectPlayerManaSources(state, playerId, boardLayerMap, highTideCount).sortedSources;
  const manaSourceIds = new Set(baseSources.map((s) => s.instanceId));
  const untappedCreatures = state.zones.battlefield
    .map((bid) => state.cards[bid])
    .filter((cr): cr is CardInstance => {
      if (!cr || isPhasedOut(cr) || cr.controllerId !== playerId || cr.tapped) return false;
      return boardLayerMap?.[cr.instanceId]
        ? boardLayerMap[cr.instanceId].isCreature
        : isActiveCreature(cr, state.turnNumber);
    })
    .sort((a, b) => {
      // Tap non-mana-producing creatures first, then summoning-sick creatures, then lowest power!
      const am = manaSourceIds.has(a.instanceId) ? 1 : 0;
      const bm = manaSourceIds.has(b.instanceId) ? 1 : 0;
      if (am !== bm) return am - bm;
      const as = a.summoningSick ? 0 : 1;
      const bs = b.summoningSick ? 0 : 1;
      if (as !== bs) return as - bs;
      return (
        (getEffectivePowerToughness(state, a.instanceId, boardLayerMap)?.power ?? 0) -
        (getEffectivePowerToughness(state, b.instanceId, boardLayerMap)?.power ?? 0)
      );
    });
  if (untappedCreatures.length === 0) return null;

  const remCost = { ...rawCost };
  let remAdd = additionalGeneric;
  const convoked: string[] = [];
  const convokedSet = new Set<string>();
  const used = new Set<string>();

  const tryFinish = (): NonNullable<ReturnType<typeof computeAutoTapPlan>> | null => {
    const availSources = baseSources.filter((s) => !convokedSet.has(s.instanceId));
    return computeAutoTapPlan(
      state,
      playerId,
      remCost,
      remAdd,
      xValue,
      boardLayerMap,
      highTideCount,
      availSources,
      cardInst.card,
      originalZone
    );
  };

  // Pass 1: Use creatures whose effective colors match a needed colored pip
  const coloredKeys: Array<'W' | 'U' | 'B' | 'R' | 'G'> = ['W', 'U', 'B', 'R', 'G'];
  for (const cr of untappedCreatures) {
    const crColors = boardLayerMap?.[cr.instanceId]?.colors ?? (cr.faceDown ? [] : cr.card.colors);
    const matchCol = coloredKeys.find((col) => remCost[col] > 0 && crColors.includes(col));
    if (!matchCol) continue;
    remCost[matchCol] -= 1;
    remCost.cmc = Math.max(0, remCost.cmc - 1);
    used.add(cr.instanceId);
    convoked.push(cr.instanceId);
    convokedSet.add(cr.instanceId);
    const plan = tryFinish();
    if (plan) {
      return { tapPlan: plan, convokeCreatureIds: convoked, remainingCost: remCost, remainingAdditionalGeneric: remAdd };
    }
  }

  // Pass 2: Use remaining untapped creatures to pay generic mana (base generic + additionalGeneric)
  for (const cr of untappedCreatures) {
    if (used.has(cr.instanceId)) continue;
    if (remCost.generic > 0) {
      remCost.generic -= 1;
      remCost.cmc = Math.max(0, remCost.cmc - 1);
    } else if (remAdd > 0) {
      remAdd -= 1;
    } else {
      break;
    }
    used.add(cr.instanceId);
    convoked.push(cr.instanceId);
    convokedSet.add(cr.instanceId);
    const plan = tryFinish();
    if (plan) {
      return { tapPlan: plan, convokeCreatureIds: convoked, remainingCost: remCost, remainingAdditionalGeneric: remAdd };
    }
  }

  return null;
}

/** CR 702.180 Harmonize (Songcrafter Mage): Tap at most 1 untapped creature you control to reduce generic cost (including X!) by its power. */
export function computeHarmonizeAssist(
  state: GameState,
  playerId: string,
  rawCost: ReturnType<typeof parseManaCost>,
  additionalGeneric: number,
  xValue: number,
  boardLayerMap: ReturnType<typeof evaluateContinuousEffects> | null,
  highTideCount: number | undefined,
  sortedManaSources: ReturnType<typeof collectPlayerManaSources>['sortedSources'] | undefined,
  cardInst: CardInstance,
  originalZone: ZoneType
): {
  tapPlan: NonNullable<ReturnType<typeof computeAutoTapPlan>>;
  harmonizeCreatureId: string;
  remainingCost: ReturnType<typeof parseManaCost>;
  remainingAdditionalGeneric: number;
  remainingX: number;
} | null {
  const xGeneric = Math.max(0, xValue) * Math.max(0, rawCost.xCount);
  if (rawCost.generic + additionalGeneric + xGeneric <= 0) return null;
  const baseSources = sortedManaSources ?? collectPlayerManaSources(state, playerId, boardLayerMap, highTideCount).sortedSources;
  const manaSourceIds = new Set(baseSources.map((s) => s.instanceId));
  const candidates = state.zones.battlefield
    .map((bid) => state.cards[bid])
    .filter((cr): cr is CardInstance => {
      if (!cr || isPhasedOut(cr) || cr.controllerId !== playerId || cr.tapped) return false;
      const isCrea = boardLayerMap?.[cr.instanceId]
        ? boardLayerMap[cr.instanceId].isCreature
        : isActiveCreature(cr, state.turnNumber);
      if (!isCrea) return false;
      return (getEffectivePowerToughness(state, cr.instanceId, boardLayerMap)?.power ?? 0) > 0;
    })
    .sort((a, b) => {
      const am = manaSourceIds.has(a.instanceId) ? 1 : 0;
      const bm = manaSourceIds.has(b.instanceId) ? 1 : 0;
      if (am !== bm) return am - bm;
      return (
        (getEffectivePowerToughness(state, b.instanceId, boardLayerMap)?.power ?? 0) -
        (getEffectivePowerToughness(state, a.instanceId, boardLayerMap)?.power ?? 0)
      );
    });

  for (const cr of candidates) {
    const pow = Math.max(0, getEffectivePowerToughness(state, cr.instanceId, boardLayerMap)?.power ?? 0);
    if (pow <= 0) continue;
    // CR 702.180a: Generic mana from both base cost AND X * xCount is eligible for Harmonize reduction!
    const totalBaseAndXGeneric = rawCost.generic + xGeneric;
    const usedOnBaseAndX = Math.min(totalBaseAndXGeneric, pow);
    const remGeneric = totalBaseAndXGeneric - usedOnBaseAndX;
    const remCost = {
      ...rawCost,
      generic: remGeneric,
      xCount: xGeneric > 0 ? 0 : rawCost.xCount,
      cmc: Math.max(0, rawCost.cmc + xGeneric - usedOnBaseAndX),
    };
    const remainingX = xGeneric > 0 ? 0 : xValue;
    let remAdd = additionalGeneric;
    const left = pow - usedOnBaseAndX;
    if (left > 0 && remAdd > 0) {
      remAdd = Math.max(0, remAdd - left);
    }
    const availSources = baseSources.filter((s) => s.instanceId !== cr.instanceId);
    const plan = computeAutoTapPlan(
      state,
      playerId,
      remCost,
      remAdd,
      remainingX,
      boardLayerMap,
      highTideCount,
      availSources,
      cardInst.card,
      originalZone
    );
    if (plan) {
      return {
        tapPlan: plan,
        harmonizeCreatureId: cr.instanceId,
        remainingCost: remCost,
        remainingAdditionalGeneric: remAdd,
        remainingX,
      };
    }
  }
  return null;
}

/** CR 509.1h: Senu, Keen-Eyed Protector exile trigger when an attacking legendary creature you control isn't blocked. */
function fireSenuExileUnblockedTriggers(state: GameState, events: string[]): number {
  if (isFullManualMode(state) || !state.combat.active || state.combat.attackers.length === 0) return 0;
  const active = state.players[state.activePlayerIndex];
  if (!active || active.eliminated) return 0;
  const anchor = getStablePlayerTagAnchor(state, active.id);
  if (anchor && getInternalTagValue(anchor, 'senu_checked_combat') === '1') return 0;
  if (anchor) setInternalTag(anchor, 'senu_checked_combat', '1');

  const lm = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  const unblockedLeg = state.combat.attackers.find((a) => {
    if (a.blocked || a.blockerIds.length > 0) return false;
    const ac = state.cards[a.attackerId];
    if (!ac || ac.zone !== 'battlefield' || isPhasedOut(ac) || ac.controllerId !== active.id) return false;
    const isCrea = lm?.[ac.instanceId] ? lm[ac.instanceId].isCreature : isActiveCreature(ac, state.turnNumber);
    const isLeg = lm?.[ac.instanceId] ? lm[ac.instanceId].typeLine.toLowerCase().includes('legendary') : isActiveLegendary(ac);
    return isCrea && isLeg;
  });
  if (!unblockedLeg) return 0;

  let pushed = 0;
  for (const exId of state.zones.exile) {
    const senu = state.cards[exId];
    if (!senu || senu.faceDown || senu.ownerId !== active.id) continue;
    if (senu.card.name.trim().toLowerCase() !== 'senu, keen-eyed protector') continue;
    if (state.stack.length > 40) break;
    state.stack.push({
      id: `stk_senu_${state.actionSequence}_${state.stack.length + 1}_${exId}`,
      kind: 'triggered_ability',
      sourceInstanceId: exId,
      controllerId: active.id,
      cardName: senu.card.name,
      card: senu.card,
      abilityText: "When a legendary creature you control attacks and isn't blocked, if Senu, Keen-Eyed Protector is exiled, put it onto the battlefield attacking.",
      targets: [
        { type: 'card', instanceId: unblockedLeg.attackerId },
        { type: 'player', playerId: unblockedLeg.defendingPlayerId },
      ],
      automationTier: 'scripted',
      compiledEffects: [
        {
          id: 'f3_senu_return_trig',
          timing: 'triggered',
          actions: [{ type: 'scripted_handler', scriptId: 'v4:f3_senu_return' }],
          description: 'Put Senu, Keen-Eyed Protector from exile onto the battlefield attacking.',
          tier: 'scripted',
        },
      ],
      createdAtTurn: state.turnNumber,
    });
    const sMsg = `Senu, Keen-Eyed Protector triggers from exile (unblocked legendary attacker).`;
    events.push(sMsg);
    appendLog(state, 'ability', sMsg, { actorPlayerId: active.id, cardName: senu.card.name });
    pushed++;
  }
  return pushed;
}

export function computeEffectiveSpellCost(
  state: GameState,
  player: PlayerState,
  cardInst: CardInstance,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  options?: {
    overload?: boolean;
    altCostStr?: string;
    additionalManaStr?: string;
    additionalTimes?: number;
    targets?: readonly TargetRef[];
  }
): { cost: ReturnType<typeof parseManaCost>; additionalGeneric: number } {
  const tax =
    cardInst.zone === 'command' && cardInst.isCommander
      ? (player.commanderTax[cardInst.instanceId] ?? 0)
      : 0;

  // Opponent spell taxes (CR 601.2f: add taxes BEFORE subtracting cost reductions — applies EVEN on `freeCast` / alternative `{0}` casts!)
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
    const pName = (resolvedLayers?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase();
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
    } else if (
      pName === 'paladin class' &&
      state.players[state.activePlayerIndex]?.id === p.controllerId
    ) {
      spellTax += 1;
    }
  }

  const reduction =
    getExtendedSpellCostReduction(state, player, cardInst, resolvedLayers, options?.targets) +
    evaluateDynamicCostReduction(state, player, cardInst, {
      skipExtendedHandled: true,
      precomputedLayerMap: resolvedLayers,
    });

  const exilePerm = getExilePlayPermission(state, player, cardInst);
  if (
    !options?.overload &&
    ((exilePerm.allowed && exilePerm.freeCast) || isFreeWithCommander(state, player, cardInst, resolvedLayers))
  ) {
    // CR 601.2f: Alternative cost {0} replaces ONLY base mana cost — additional costs (Entwine, Offspring, Squad × N)
    // plus commander tax / opponent taxes STILL apply, with cost reductions reducing generic additional costs & taxes!
    const extraAddCost =
      options?.additionalManaStr && (options.additionalTimes ?? 1) > 0
        ? computeAdditionalManaCost('', options.additionalManaStr, options.additionalTimes ?? 1)
        : parseManaCost('');
    let remTax = tax + spellTax;
    if (reduction > 0) {
      const usedOnAdd = Math.min(extraAddCost.generic, reduction);
      extraAddCost.generic -= usedOnAdd;
      extraAddCost.cmc = Math.max(0, extraAddCost.cmc - usedOnAdd);
      const leftRed = reduction - usedOnAdd;
      if (leftRed > 0 && remTax > 0) {
        remTax = Math.max(0, remTax - leftRed);
      }
    }
    return { cost: extraAddCost, additionalGeneric: remTax };
  }

  const overloadCostStr = options?.overload ? getOverloadCostString(cardInst.card) : null;
  const altCostsForEffective =
    !overloadCostStr && !options?.altCostStr
      ? parseAlternateCosts(cardInst.card.cardFaces?.[0]?.oracleText ?? cardInst.card.oracleText ?? '')
      : null;
  const madnessCostStr =
    !overloadCostStr && !options?.altCostStr && exilePerm.allowed && exilePerm.madness && exilePerm.madnessCost
      ? exilePerm.madnessCost
      : null;
  const exileAltCostStr =
    !overloadCostStr && !options?.altCostStr && !madnessCostStr && exilePerm.allowed
      ? (exilePerm.airbendCost ?? exilePerm.foretoldCost ?? null)
      : null;
  const miracleCostStr =
    !overloadCostStr &&
    !options?.altCostStr &&
    !madnessCostStr &&
    !exileAltCostStr &&
    cardInst.zone === 'hand' &&
    getInternalTagValue(cardInst, 'miracle_eligible_turn') === String(state.turnNumber) &&
    altCostsForEffective?.miracle
      ? altCostsForEffective.miracle.cost
      : null;
  const activeFaceMana =
    cardInst.activeFaceIndex !== undefined
      ? cardInst.card.cardFaces?.[cardInst.activeFaceIndex]?.manaCost
      : undefined;
  const chosenBaseManaStr =
    overloadCostStr ??
    options?.altCostStr ??
    madnessCostStr ??
    exileAltCostStr ??
    miracleCostStr ??
    activeFaceMana ??
    cardInst.card.manaCost ??
    '';
  const baseCost =
    options?.additionalManaStr && (options.additionalTimes ?? 1) > 0
      ? computeAdditionalManaCost(chosenBaseManaStr, options.additionalManaStr, options.additionalTimes ?? 1)
      : parseManaCost(chosenBaseManaStr);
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
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  batchCacheKey?: object | null
): number[] {
  const activeBatchKey = batchCacheKey ?? {};
  const legalIndices: number[] = [];
  for (const mode of modalSpec.modes) {
    const modeEffects = compileModalModeClauses(card, [mode.text]);
    const reqKind = getRequiredTargetKind(modeEffects);
    if (!reqKind || getLegalTargetsForKind(state, playerId, reqKind, precomputedLayerMap, undefined, activeBatchKey).length > 0) {
      legalIndices.push(mode.index);
    }
  }
  return legalIndices;
}

/**
 * CR 702.18a: Returns true if `playerId` currently has Shroud (e.g. Solitary Confinement, Ivory Mask, True Believer),
 * respecting Layer 6 ability removal, face-down, and phasing!
 */
export function playerHasShroud(
  state: GameState,
  playerId: string,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  let hasCandidate = false;
  for (const bfId of state.zones.battlefield) {
    const p = state.cards[bfId];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== playerId) continue;
    const n = p.card.name.trim().toLowerCase();
    if (n === 'solitary confinement' || n === 'ivory mask' || n === 'true believer') {
      hasCandidate = true;
      break;
    }
  }
  if (!hasCandidate) return false;
  const lm =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : boardMayHaveAbilityRemoval(state) || hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  for (const bfId of state.zones.battlefield) {
    const p = state.cards[bfId];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== playerId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    const n = (lm?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase();
    if (n === 'solitary confinement' || n === 'ivory mask' || n === 'true believer') {
      return true;
    }
  }
  return false;
}

export function getLegalTargetsForKind(
  state: GameState,
  controllerId: string,
  kind: RequiredTargetKind,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  excludeStackItemId?: string,
  batchCacheKey?: object | null
): TargetRef[] {
  const refs: TargetRef[] = [];
  if (kind === 'player' || kind === 'opponent') {
    for (const p of state.players) {
      if (kind === 'opponent' && p.id === controllerId) continue;
      if (canTargetPlayer(state, p.id, controllerId, precomputedLayerMap)) {
        refs.push({ type: 'player', playerId: p.id });
      }
    }
    return refs;
  }

  if (
    kind === 'spell' ||
    kind === 'spell_or_ability' ||
    kind === 'noncreature_spell' ||
    kind === 'instant_spell' ||
    kind === 'sorcery_spell'
  ) {
    for (let i = state.stack.length - 1; i >= 0; i--) {
      const item = state.stack[i];
      if (excludeStackItemId && item.id === excludeStackItemId) continue;
      if (kind !== 'spell_or_ability' && item.kind !== 'spell') continue;
      if (kind === 'noncreature_spell' && isStackSpellCreature(state, item)) continue;
      if (kind === 'sorcery_spell' && !isStackSpellSorcery(state, item)) continue;
      if (kind === 'instant_spell' && !isStackSpellInstant(state, item)) continue;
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
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const activeBatchKey = batchCacheKey ?? {};

  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst) continue;
    const chars = resolvedLayerMap?.[id];
    const isCrea = chars ? chars.isCreature : isActiveCreature(inst, state.turnNumber);
    const isArt = chars ? chars.isArtifact : isArtifact(inst.card);
    const isEnch = chars ? chars.isEnchantment : isEnchantment(inst.card);
    const isLnd = chars ? chars.isLand : isLand(inst.card);
    const isPw = chars ? chars.isPlaneswalker : isActivePlaneswalker(inst);
    const isVeh = chars
      ? chars.subtypes.some((s) => s.toLowerCase() === 'vehicle')
      : getActiveFaceTypeLine(inst).toLowerCase().includes('vehicle');
    // Check O(1) type/controller filters BEFORE `canTargetPermanent` (avoids keyword/layer checks on mismatched types!)
    if (kind === 'creature' && !isCrea) continue;
    if (kind === 'artifact' && !isArt) continue;
    if (kind === 'enchantment' && !isEnch) continue;
    if (kind === 'artifact_or_enchantment' && !isArt && !isEnch) continue;
    if (kind === 'own_creature' && (inst.controllerId !== controllerId || !isCrea)) continue;
    if (kind === 'own_planeswalker' && (inst.controllerId !== controllerId || !isPw)) continue;
    if (kind === 'opponent_creature' && (inst.controllerId === controllerId || !isCrea)) continue;
    if (kind === 'land' && !isLnd) continue;
    if (kind === 'own_land' && (inst.controllerId !== controllerId || !isLnd)) continue;
    if (kind === 'forest') {
      const isForest = chars
        ? chars.subtypes.some((s) => s.toLowerCase() === 'forest')
        : inst.card.typeLine.toLowerCase().includes('forest');
      if (!isForest) continue;
    }
    if (kind === 'own_permanent' && inst.controllerId !== controllerId) continue;
    if (kind === 'nonland_permanent' && isLnd) continue;
    if (kind === 'vehicle' && !isVeh) continue;
    if (kind === 'creature_or_vehicle' && !isCrea && !isVeh) continue;
    if (kind === 'creature_or_planeswalker' && !isCrea && !isPw) continue;
    if (kind === 'creature_land_or_planeswalker' && !isCrea && !isLnd && !isPw) continue;
    if (kind === 'any' && !isCrea && !isPw) continue;
    if (!canTargetPermanent(state, id, controllerId, resolvedLayerMap, activeBatchKey)) continue;
    refs.push({ type: 'card', instanceId: id });
  }

  if (kind === 'any') {
    for (const p of state.players) {
      if (canTargetPlayer(state, p.id, controllerId, resolvedLayerMap)) {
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
/** Wave F2 target narrowing for spells with specialized target restrictions (Judge Unworthy, Muddle, Fury Storm, Bubble Up, Surge to Victory). */
function matchesF2SpellTargetRestriction(
  state: GameState,
  controllerId: string,
  cardInst: CardInstance,
  ref: TargetRef,
  isAdventureCast = false
): boolean {
  const nameLow = cardInst.card.name.trim().toLowerCase();
  if (nameLow === 'judge unworthy') {
    if (ref.type !== 'card') return false;
    const isAtk = state.combat.attackers.some((a) => a.attackerId === ref.instanceId);
    const isBlk = state.combat.blockers.some((b) => b.blockerId === ref.instanceId);
    return isAtk || isBlk;
  }
  if (nameLow === 'muddle the mixture' || nameLow === 'fury storm') {
    if (ref.type !== 'stack') return false;
    const sItem = state.stack.find((s) => s.id === ref.stackItemId);
    if (!sItem || sItem.kind !== 'spell' || !sItem.card) return false;
    return isStackSpellInstantOrSorcery(state, sItem);
  }
  if (
    nameLow === 'surge to victory' ||
    (isAdventureCast && (nameLow === 'aquatic alchemist // bubble up' || nameLow === 'aquatic alchemist'))
  ) {
    if (ref.type !== 'card') return false;
    const c = state.cards[ref.instanceId];
    return Boolean(c && c.zone === 'graveyard' && c.ownerId === controllerId && (isInstant(c.card) || isSorcery(c.card)));
  }
  if (isAdventureCast && (nameLow === 'brazen borrower // petty theft' || nameLow === 'brazen borrower')) {
    if (ref.type !== 'card') return false;
    const c = state.cards[ref.instanceId];
    return Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c) && c.controllerId !== controllerId && !isActiveLand(c));
  }
  return true;
}

function hasF2CustomTargetRestriction(cardInst: CardInstance, isAdventureCast = false): boolean {
  const nameLow = cardInst.card.name.trim().toLowerCase();
  return (
    nameLow === 'judge unworthy' ||
    nameLow === 'muddle the mixture' ||
    nameLow === 'fury storm' ||
    nameLow === 'surge to victory' ||
    (isAdventureCast &&
      (nameLow === 'aquatic alchemist // bubble up' ||
        nameLow === 'aquatic alchemist' ||
        nameLow === 'brazen borrower // petty theft' ||
        nameLow === 'brazen borrower'))
  );
}

/** Extract a creature card's printed Ninjutsu mana cost string (e.g. Fallen Shinobi -> "{2}{U}{B}"), excluding Commander ninjutsu. */
function getNativeNinjutsuCostString(card: CardData): string | null {
  const compiled = compileCard(card);
  for (const eff of compiled.effects) {
    for (const act of eff.actions) {
      if (act.type === 'scripted_handler' && act.scriptId.startsWith('ninjutsu:')) {
        const c = act.scriptId.slice('ninjutsu:'.length).trim();
        if (c) return c;
      }
    }
  }
  const oracle = card.oracleText ?? '';
  const m = oracle.match(/^ninjutsu\s+((?:\{[^}]+\})+)/im);
  return m?.[1] ?? null;
}

export function getLegalTargetsForCardSpell(
  state: GameState,
  controllerId: string,
  cardInst: CardInstance,
  kind: RequiredTargetKind,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  batchCacheKey?: object | null,
  isAdventureCast = false
): TargetRef[] {
  const activeBatchKey = batchCacheKey ?? {};
  const rawBaseTargets = getLegalTargetsForKind(state, controllerId, kind, precomputedLayerMap, undefined, activeBatchKey);
  const baseTargets = hasF2CustomTargetRestriction(cardInst, isAdventureCast)
    ? rawBaseTargets.filter((ref) => matchesF2SpellTargetRestriction(state, controllerId, cardInst, ref, isAdventureCast))
    : rawBaseTargets;
  const layerMapForProt =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const advFaceProt = isAdventureCast ? getAdventureFace(cardInst.card) : null;
  const isInstSpell = advFaceProt ? advFaceProt.isInstant : isInstant(cardInst.card);
  const isSorcSpell = advFaceProt ? !advFaceProt.isInstant : isSorcery(cardInst.card);
  const isCreaSpell = !advFaceProt && isCreature(cardInst.card);
  const isMultiSpell = cardInst.card.colors.filter((col) => col !== 'C').length >= 2;
  const filteredProtTargets =
    isInstSpell || isSorcSpell || isCreaSpell || isMultiSpell
      ? baseTargets.filter((ref) => {
          if (ref.type !== 'card') return true;
          if (advFaceProt) {
            const tgtKws = getEffectiveKeywords(state, ref.instanceId, layerMapForProt, activeBatchKey);
            if (isInstSpell && hasKeyword(tgtKws, 'protection from instants')) return false;
            if (isSorcSpell && hasKeyword(tgtKws, 'protection from sorceries')) return false;
          }
          return !sourceBlockedByTargetProtection(state, cardInst, ref.instanceId, layerMapForProt, activeBatchKey);
        })
      : baseTargets;
  if (
    !isAura(cardInst.card) ||
    kind === 'player' ||
    kind === 'opponent' ||
    kind === 'any_graveyard_creature' ||
    kind === 'own_graveyard_creature' ||
    kind === 'graveyard_card'
  ) {
    return filteredProtTargets;
  }
  const layerMap = layerMapForProt;
  const auraWithCaster: CardInstance =
    cardInst.controllerId === controllerId ? cardInst : { ...cardInst, controllerId };
  return filteredProtTargets.filter((ref) => {
    if (ref.type !== 'card') return false;
    const host = state.cards[ref.instanceId];
    return Boolean(
      host &&
        isLegalAuraHost(
          auraWithCaster,
          host,
          layerMap,
          state.turnNumber,
          getEffectiveKeywords(state, host.instanceId, layerMap, activeBatchKey),
          state
        )
    );
  });
}

/** Validate an explicit `TargetRef` against a spell's required target kind (CR 601.2c). */
function isValidExplicitTarget(
  state: GameState,
  controllerId: string,
  ref: TargetRef,
  reqKind: RequiredTargetKind | null,
  sourceCardInst?: CardInstance,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  effectiveEffects?: CompiledCardEffect[],
  isAdventureCast = false
): boolean {
  if (ref.type === 'player') {
    if (reqKind && reqKind !== 'any' && reqKind !== 'player' && reqKind !== 'opponent') return false;
    if (reqKind === 'opponent' && ref.playerId === controllerId) return false;
    return canTargetPlayer(state, ref.playerId, controllerId, precomputedLayerMap);
  }
  if (ref.type === 'stack') {
    if (sourceCardInst && hasF2CustomTargetRestriction(sourceCardInst) && !matchesF2SpellTargetRestriction(state, controllerId, sourceCardInst, ref)) {
      return false;
    }
    const sItem = state.stack.find((s) => s.id === ref.stackItemId);
    if (!sItem) return false;
    if (sItem.kind === 'activated_ability' || sItem.kind === 'triggered_ability') {
      if (effectiveEffects) {
        const effTargetsLoyalty = effectiveEffects.some((e) =>
          e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:counter:loyalty_ability')
        );
        if (effTargetsLoyalty) {
          const sCard = sItem.card ?? state.cards[sItem.sourceInstanceId]?.card;
          return sItem.kind === 'activated_ability' && Boolean(sCard && isPlaneswalker(sCard));
        }
        if (reqKind === 'spell_or_ability') return true;
        return effectiveEffects.some((e) =>
          e.actions.some(
            (a) =>
              a.type === 'scripted_handler' &&
              (a.scriptId === 'v4:counter:ability' || a.scriptId.startsWith('counter_ability:'))
          )
        );
      }
      const srcOracle = (sourceCardInst?.card.oracleText ?? '').toLowerCase();
      const targetsLoyalty = /\bloyalty\s+ability\b/.test(srcOracle);
      if (targetsLoyalty) {
        return sItem.kind === 'activated_ability' && Boolean(sItem.card && isPlaneswalker(sItem.card));
      }
      if (reqKind === 'spell_or_ability') return true;
      const targetsAbility = /\b(?:activated|triggered)\s+ability\b|\bability\b/.test(srcOracle);
      return targetsAbility;
    }
    if (reqKind === 'spell_or_ability') return true;
    if (sItem.kind !== 'spell') return false;
    if (reqKind === 'noncreature_spell' && isStackSpellCreature(state, sItem)) return false;
    if (reqKind === 'sorcery_spell' && !isStackSpellSorcery(state, sItem)) return false;
    if (reqKind === 'instant_spell' && !isStackSpellInstant(state, sItem)) return false;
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

  const effectiveIsAdv =
    isAdventureCast ||
    Boolean(
      sourceCardInst &&
        (getInternalTagValue(sourceCardInst, 'casting_adventure') === '1' ||
          (sourceCardInst.activeFaceIndex === 1 && isAdventureCard(sourceCardInst.card)))
    );

  if (
    reqKind === 'graveyard_card' ||
    reqKind === 'own_graveyard_creature' ||
    reqKind === 'any_graveyard_creature'
  ) {
    if (card.zone !== 'graveyard') return false;
    if (
      sourceCardInst &&
      hasF2CustomTargetRestriction(sourceCardInst, effectiveIsAdv) &&
      !matchesF2SpellTargetRestriction(state, controllerId, sourceCardInst, ref, effectiveIsAdv)
    ) {
      return false;
    }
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
  if (
    sourceCardInst &&
    hasF2CustomTargetRestriction(sourceCardInst, effectiveIsAdv) &&
    !matchesF2SpellTargetRestriction(state, controllerId, sourceCardInst, ref, effectiveIsAdv)
  ) {
    return false;
  }

  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;

  // CR 702.16b: Protection from instants / sorceries (including Adventures) / multicolored / creatures / colors blocks targeting!
  if (sourceCardInst) {
    if (effectiveIsAdv) {
      const advFaceForProt = getAdventureFace(sourceCardInst.card);
      if (advFaceForProt) {
        const tgtKws = getEffectiveKeywords(state, card.instanceId, layerMap);
        if (advFaceForProt.isInstant && hasKeyword(tgtKws, 'protection from instants')) return false;
        if (!advFaceForProt.isInstant && hasKeyword(tgtKws, 'protection from sorceries')) return false;
      }
    }
    if (sourceBlockedByTargetProtection(state, sourceCardInst, card.instanceId, layerMap)) {
      return false;
    }
  }

  // Enforce exact `isLegalAuraHost` parity for battlefield Aura spells (Chained to the Rocks, Utopia Sprawl + Yavimaya, etc.)
  if (sourceCardInst && isAura(sourceCardInst.card)) {
    const auraWithCaster: CardInstance =
      sourceCardInst.controllerId === controllerId
        ? sourceCardInst
        : { ...sourceCardInst, controllerId };
    if (
      !isLegalAuraHost(
        auraWithCaster,
        card,
        layerMap,
        state.turnNumber,
        getEffectiveKeywords(state, card.instanceId, layerMap),
        state
      )
    ) {
      return false;
    }
  }

  if (!reqKind) return true;

  const chars = layerMap?.[card.instanceId];
  const isCrea = chars ? chars.isCreature : isActiveCreature(card, state.turnNumber);
  const isArt = chars ? chars.isArtifact : isArtifact(card.card);
  const isEnch = chars ? chars.isEnchantment : isEnchantment(card.card);
  const isLnd = chars ? chars.isLand : isLand(card.card);
  const isPw = chars ? chars.isPlaneswalker : isActivePlaneswalker(card);
  const isVeh = chars
    ? chars.subtypes.some((s) => s.toLowerCase() === 'vehicle')
    : getActiveFaceTypeLine(card).toLowerCase().includes('vehicle');

  switch (reqKind) {
    case 'creature':
      return isCrea;
    case 'artifact':
      return isArt;
    case 'enchantment':
      return isEnch;
    case 'artifact_or_enchantment':
      return isArt || isEnch;
    case 'nonland_permanent':
      return !isLnd;
    case 'own_creature':
      return isCrea && card.controllerId === controllerId;
    case 'own_planeswalker':
      return isPw && card.controllerId === controllerId;
    case 'opponent_creature':
      return isCrea && card.controllerId !== controllerId;
    case 'land':
      return isLnd;
    case 'own_land':
      return isLnd && card.controllerId === controllerId;
    case 'forest': {
      return chars
        ? chars.subtypes.some((s) => s.toLowerCase() === 'forest')
        : card.card.typeLine.toLowerCase().includes('forest');
    }
    case 'own_permanent':
      return card.controllerId === controllerId;
    case 'vehicle':
      return isVeh;
    case 'creature_or_vehicle':
      return isCrea || isVeh;
    case 'creature_or_planeswalker':
      return isCrea || isPw;
    case 'creature_land_or_planeswalker':
      return isCrea || isLnd || isPw;
    case 'permanent':
      return true;
    case 'any':
      return isCrea || isPw;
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
      castSpellIdsThisTurn: [],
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
    getEffectiveLandPlaysRemaining(state, player).remaining > 0 &&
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
    // Locke, Treasure Hunter: check opponent graveyards for Locke-castable milled spells
    for (const pl of state.players) {
      if (pl.id === playerId) continue;
      for (const id of state.zones.graveyards[pl.id] ?? []) {
        const c = state.cards[id];
        if (c && getGraveyardCastPermission(state, player, c, boardLayerMap).allowed) {
          candidateIds.push(id);
        }
      }
    }

    // Hoist global flash grantor scan, cast-restriction flags, and per-kind target cache ONCE outside candidate loop!
    const legalBatchKey = {};
    const flashGrantors = sorceryTiming
      ? []
      : collectGlobalFlashGrantors(state, playerId, boardLayerMap);
    const kindHasLegalTargetCache = new Map<RequiredTargetKind, boolean>();
    const hasLegalTargetForKindCached = (kind: RequiredTargetKind): boolean => {
      const hit = kindHasLegalTargetCache.get(kind);
      if (hit !== undefined) return hit;
      const ok = getLegalTargetsForKind(state, playerId, kind, boardLayerMap, undefined, legalBatchKey).length > 0;
      kindHasLegalTargetCache.set(kind, ok);
      return ok;
    };

    // Hoist battlefield & note-tag cast restrictions ONCE instead of O(|cards| * |hand|) per candidate!
    let allCastsBlocked = false;
    let creaturePwCastsBlocked = false;
    let nonHandCastsBlocked = false;
    let steelGolemBlocked = false;
    for (let bi = 0; bi < state.zones.battlefield.length; bi++) {
      const bid = state.zones.battlefield[bi];
      const bp = state.cards[bid];
      if (!bp || isPhasedOut(bp) || bp.faceDown) continue;
      if (boardLayerMap?.[bid]?.abilitiesRemoved) continue;
      const bn = (boardLayerMap?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase();
      if (bp.controllerId === playerId && bn === 'steel golem') {
        steelGolemBlocked = true;
      }
      if (
        bp.controllerId !== playerId &&
        (bn === 'grand abolisher' || bn === 'kutzil, malamet exemplar' || bn === 'voice of victory' || bn === 'tidal barracuda') &&
        activePlayer?.id === bp.controllerId
      ) {
        allCastsBlocked = true;
        break;
      }
      // Curse of Exhaustion / Rule of Law / Arcane Laboratory / Eidolon of Rhetoric / Archon of Emeria
      if (bn === 'curse of exhaustion' && (player.cardsCastThisTurn ?? 0) >= 1) {
        const curseEnchPid =
          getInternalTagValue(bp, 'enchanted_player') ??
          (bp.attachedTo && state.players.some((p) => p.id === bp.attachedTo) ? bp.attachedTo : null);
        if (curseEnchPid === playerId) {
          allCastsBlocked = true;
          break;
        }
      }
      if (
        (bn === 'rule of law' ||
          bn === 'arcane laboratory' ||
          bn === 'eidolon of rhetoric' ||
          bn === 'archon of emeria') &&
        (player.cardsCastThisTurn ?? 0) >= 1
      ) {
        allCastsBlocked = true;
        break;
      }
      if (bn === 'drannith magistrate' && bp.controllerId !== playerId) {
        nonHandCastsBlocked = true;
      }
    }
    if (!allCastsBlocked) {
      for (const cid in state.cards) {
        const sc = state.cards[cid];
        const notes = sc.notes;
        if (!notes) continue;
        if (!creaturePwCastsBlocked && notes.includes('__cant_cast_creature_pw_until:')) {
          creaturePwCastsBlocked = true;
        }
        if (notes.includes('__opps_cant_cast_turn:')) {
          const rawVal = getInternalTagValue(sc, 'opps_cant_cast_turn');
          if (rawVal) {
            const [casterId, turnTag] = rawVal.includes('@') ? rawVal.split('@') : [rawVal, undefined];
            if ((!turnTag || turnTag === String(state.turnNumber)) && casterId && casterId !== playerId) {
              allCastsBlocked = true;
              break;
            }
          }
        }
        if (notes.includes('__player_cant_cast_turn:')) {
          if (getInternalTagValue(sc, 'player_cant_cast_turn') === `${playerId}@${state.turnNumber}`) {
            allCastsBlocked = true;
            break;
          }
        }
      }
    }

    let oppLifeLostThisTurnCached: number | undefined;
    const getOppLifeLostThisTurn = (): number => {
      if (oppLifeLostThisTurnCached === undefined) {
        let total = 0;
        const lostMap = state.turnStats?.lifeLostByPlayer ?? {};
        for (const p of state.players) {
          if (p.id === playerId) continue;
          total += Math.max(lostMap[p.id] ?? 0, p.lifeLostThisTurn ?? 0);
        }
        oppLifeLostThisTurnCached = total;
      }
      return oppLifeLostThisTurnCached;
    };

    for (const id of candidateIds) {
      if (allCastsBlocked) break;
      const c = state.cards[id];
      if (!c || isLand(c.card)) continue;
      if (nonHandCastsBlocked && c.zone !== 'hand') continue;
      if (getF2CastTimingError(state, playerId, c.card)) continue;
      const exilePermPre = c.zone === 'exile' ? getExilePlayPermission(state, player, c) : null;
      const gyPermPre = c.zone === 'graveyard' ? getGraveyardCastPermission(state, player, c, boardLayerMap) : null;
      const advFacePre = !exilePermPre?.adventureCreatureOnly && isAdventureCard(c.card) ? getAdventureFace(c.card) : null;
      const aftermathFacePre = gyPermPre?.aftermathOnly ? getAftermathBackFace(c.card) : null;
      const cNameLow = c.card.name.trim().toLowerCase();
      const canCastCreatureFaceTiming = (() => {
        if (aftermathFacePre) return sorceryTiming;
        if (steelGolemBlocked && isCreature(c.card)) return false;
        if (creaturePwCastsBlocked && (isCreature(c.card) || isPlaneswalker(c.card))) return false;
        if (cNameLow === 'rakdos, lord of riots' && getOppLifeLostThisTurn() <= 0) return false;
        if (sorceryTiming) return true;
        const isTimelyWardWithCmd =
          cNameLow === 'timely ward' &&
          state.zones.battlefield.some((bid) => {
            const b = state.cards[bid];
            return Boolean(b && !isPhasedOut(b) && b.isCommander && isCreature(b.card) && canTargetPermanent(state, bid, playerId, boardLayerMap, legalBatchKey));
          });
        const isMiracleReady =
          c.zone === 'hand' && getInternalTagValue(c, 'miracle_eligible_turn') === String(state.turnNumber);
        const isMadnessReady =
          c.zone === 'exile' &&
          getInternalTagValue(c, 'madness_castable_turn') === String(state.turnNumber) &&
          getInternalTagValue(c, 'madness_owner') === playerId;
        return (
          isInstant(c.card) ||
          hasFlash(c.card, getEffectiveKeywords(state, id, boardLayerMap, legalBatchKey)) ||
          matchesGlobalFlashGrantors(state, playerId, c, flashGrantors) ||
          isTimelyWardWithCmd ||
          isMiracleReady ||
          isMadnessReady
        );
      })();
      const canCastAdvFaceTiming = Boolean(advFacePre && (sorceryTiming || advFacePre.isInstant));
      if (!canCastCreatureFaceTiming && !canCastAdvFaceTiming) continue;

      const compiled = compileCard(c.card);
      // CR 601.2h: Enforce cast-time "As an additional cost to cast this spell, sacrifice a creature." (Fling, Kazuul's Fury)
      if (spellRequiresSacrificeCreatureCost(c.card, compiled.effects)) {
        const hasSacCreature = state.zones.battlefield.some((bid) => {
          const b = state.cards[bid];
          if (!b || isPhasedOut(b) || b.controllerId !== playerId) return false;
          return boardLayerMap?.[bid] ? boardLayerMap[bid].isCreature : isActiveCreature(b, state.turnNumber);
        });
        if (!hasSacCreature) continue;
      }
      const modalSpec = parseModalChoices(c.card.oracleText ?? '', c.card.typeLine);
      let reqTargetForOverload: ReturnType<typeof getRequiredTargetKindForCard> = null;
      const advHasLegalTarget = (() => {
        if (!canCastAdvFaceTiming || !advFacePre) return false;
        const advEffs = compiled.effects.filter((e) => e.timing === 'spell_resolution');
        const advReq = getRequiredTargetKind(advEffs);
        if (!advReq) return true;
        return getLegalTargetsForCardSpell(state, playerId, c, advReq, boardLayerMap, legalBatchKey, true).length > 0;
      })();
      let mainFaceTargetsOk = canCastCreatureFaceTiming;
      if (mainFaceTargetsOk) {
        if (modalSpec) {
          const legalModes = getLegalModalModeIndices(state, playerId, c.card, modalSpec, boardLayerMap, legalBatchKey);
          const minUnique = modalSpec.allowDuplicates
            ? modalSpec.minSelections > 0
              ? 1
              : 0
            : modalSpec.minSelections;
          if (legalModes.length < minUnique) {
            mainFaceTargetsOk = false;
          }
        } else {
          // For Adventure creatures (including creature face cast from exile via on_adventure!),
          // exclude Adventure spell_resolution effects when checking creature face target requirements
          const mainEffsForReq = isAdventureCard(c.card)
            ? compiled.effects.filter((e) => e.timing !== 'spell_resolution')
            : compiled.effects;
          reqTargetForOverload = getRequiredTargetKindForCard(c.card, mainEffsForReq);
          if (reqTargetForOverload) {
            const hasLegalTgt =
              isAura(c.card) ||
              isInstant(c.card) ||
              isSorcery(c.card) ||
              isCreature(c.card) ||
              c.card.colors.filter((col) => col !== 'C').length >= 2 ||
              hasF2CustomTargetRestriction(c, false)
                ? getLegalTargetsForCardSpell(state, playerId, c, reqTargetForOverload, boardLayerMap, legalBatchKey, false).length > 0
                : hasLegalTargetForKindCached(reqTargetForOverload);
            if (!hasLegalTgt) {
              mainFaceTargetsOk = false;
            }
          }
        }
      }
      if (!mainFaceTargetsOk && !advHasLegalTarget) {
        continue;
      }

      const overloadCostStr = getOverloadCostString(c.card);
      const exilePerm = exilePermPre;
      const gyPerm = gyPermPre;
      const isNashiOrFreeExile = Boolean(exilePerm?.payLifeEqualMv || exilePerm?.freeCast);
      const isTargetlessOverloadSpell = Boolean(overloadCostStr && !modalSpec && !reqTargetForOverload);
      // CR 118.9a: Cannot combine Overload alternative cost with Nashi's pay-life or free-cast alternative cost!
      const allowOverloadMode = Boolean(isTargetlessOverloadSpell && !isNashiOrFreeExile);
      const canPayEffective = (effCost: ReturnType<typeof computeEffectiveSpellCost>): boolean =>
        computeAutoTapPlan(
          state,
          playerId,
          effCost.cost,
          effCost.additionalGeneric,
          0,
          boardLayerMap,
          highTideCount,
          sortedManaSources,
          c.card,
          c.zone
        ) !== null ||
        (Boolean(exilePerm?.anyMana) &&
          computeAutoTapPlan(
            state,
            playerId,
            { ...parseManaCost(''), generic: getReducedTotalManaCost(effCost.cost) },
            effCost.additionalGeneric,
            0,
            boardLayerMap,
            highTideCount,
            sortedManaSources,
            c.card,
            c.zone
          ) !== null) ||
        (Boolean(gyPerm?.harmonize) &&
          computeHarmonizeAssist(
            state,
            playerId,
            effCost.cost,
            effCost.additionalGeneric,
            0,
            boardLayerMap,
            highTideCount,
            sortedManaSources,
            c,
            c.zone
          ) !== null) ||
        (hasConvoke(c.card) &&
          computeConvokeAssist(
            state,
            playerId,
            effCost.cost,
            effCost.additionalGeneric,
            0,
            boardLayerMap,
            highTideCount,
            sortedManaSources,
            c,
            c.zone
          ) !== null);
      const spreeOrTiered = getF2SpreeOrTieredSpec(c.card);
      const splicedBlessedBreathPre =
        c.card.typeLine.toLowerCase().includes('arcane') &&
        (state.zones.hands[playerId] ?? []).some((hid) => {
          const hc = state.cards[hid];
          return Boolean(
            hc &&
              hc.instanceId !== c.instanceId &&
              hc.card.name.trim().toLowerCase() === 'blessed breath' &&
              getInternalTagValue(hc, 'splice_active') === '1'
          );
        });
      const spliceExtraMana = splicedBlessedBreathPre ? '{W}' : undefined;
      const spliceTargetOk =
        !splicedBlessedBreathPre || hasLegalTargetForKindCached('own_creature');
      const nashiLifeCost = exilePerm?.payLifeEqualMv ? Math.max(0, c.card.cmc ?? 0) : 0;
      const nashiLifeOk =
        nashiLifeCost <= 0 ||
        canPayLifeWithAshiok(state, playerId, nashiLifeCost, boardLayerMap);
      let canPay = false;
      if (mainFaceTargetsOk && spliceTargetOk && nashiLifeOk) {
        if (gyPerm?.blitzOnly) {
          const altC = parseAlternateCosts(c.card.oracleText ?? '');
          canPay = Boolean(
            altC.blitz &&
              (!altC.blitz.lifeCost ||
                (player.life >= altC.blitz.lifeCost &&
                  !applyLifeChangeReplacements(state, playerId, -altC.blitz.lifeCost).blocked)) &&
              canPayEffective(computeEffectiveSpellCost(state, player, c, boardLayerMap, { altCostStr: altC.blitz.cost, additionalManaStr: spliceExtraMana }))
          );
        } else if (aftermathFacePre) {
          canPay = canPayEffective(
            computeEffectiveSpellCost(state, player, c, boardLayerMap, { altCostStr: aftermathFacePre.manaCost, additionalManaStr: spliceExtraMana })
          );
        } else if (gyPerm?.flashbackCost) {
          const fbLifeOk =
            !gyPerm.flashbackLifeCost ||
            (player.life >= gyPerm.flashbackLifeCost &&
              !applyLifeChangeReplacements(state, playerId, -gyPerm.flashbackLifeCost).blocked);
          canPay =
            fbLifeOk &&
            canPayEffective(
              computeEffectiveSpellCost(state, player, c, boardLayerMap, { altCostStr: gyPerm.flashbackCost, additionalManaStr: spliceExtraMana })
            );
        } else if (spreeOrTiered) {
          canPay = spreeOrTiered.modeCosts.some((mc) =>
            canPayEffective(
              computeEffectiveSpellCost(state, player, c, boardLayerMap, {
                additionalManaStr: mc === '{0}' ? spliceExtraMana : `${mc}${spliceExtraMana ?? ''}`,
              })
            )
          );
        } else if (allowOverloadMode) {
          const canPayOverload = canPayEffective(
            computeEffectiveSpellCost(state, player, c, boardLayerMap, { overload: true, additionalManaStr: spliceExtraMana })
          );
          canPay =
            canPayOverload ||
            (canPayEffective(computeEffectiveSpellCost(state, player, c, boardLayerMap, { additionalManaStr: spliceExtraMana })) &&
              hasLegalBaseTargetForOverloadSpell(state, playerId, c, boardLayerMap));
        } else if (isTargetlessOverloadSpell && isNashiOrFreeExile) {
          // CR 118.9a: Overload cannot be combined with free-cast/Nashi alt cost -> only castable if a legal single target exists!
          canPay =
            canPayEffective(computeEffectiveSpellCost(state, player, c, boardLayerMap, { additionalManaStr: spliceExtraMana })) &&
            hasLegalBaseTargetForOverloadSpell(state, playerId, c, boardLayerMap);
        } else {
          const madnessLifeOk =
            !exilePerm?.madnessLifeCost ||
            (player.life >= exilePerm.madnessLifeCost &&
              !applyLifeChangeReplacements(state, playerId, -exilePerm.madnessLifeCost).blocked);
          canPay =
            madnessLifeOk &&
            canPayEffective(computeEffectiveSpellCost(state, player, c, boardLayerMap, { additionalManaStr: spliceExtraMana }));
          // Spellwild Ouphe: spells that target Spellwild Ouphe cost {2} less to cast!
          if (!canPay && madnessLifeOk && reqTargetForOverload) {
            const legalTgts = getLegalTargetsForCardSpell(state, playerId, c, reqTargetForOverload, boardLayerMap, legalBatchKey, false);
            const oupheTarget = legalTgts.find((ref) => {
              if (ref.type !== 'card') return false;
              const tc = state.cards[ref.instanceId];
              if (!tc || tc.faceDown || isPhasedOut(tc) || boardLayerMap?.[tc.instanceId]?.abilitiesRemoved) return false;
              return (boardLayerMap?.[tc.instanceId]?.activeName ?? tc.card.name).trim().toLowerCase() === 'spellwild ouphe';
            });
            if (oupheTarget) {
              canPay = canPayEffective(
                computeEffectiveSpellCost(state, player, c, boardLayerMap, {
                  targets: [oupheTarget],
                  additionalManaStr: spliceExtraMana,
                })
              );
            }
          }
          // CR 118.9a & CR 702.109a: Never combine Dash/Blitz with Madness/Nashi/free-cast alt costs; Dash is hand-only!
          if (!canPay && !exilePerm?.madness && !isNashiOrFreeExile) {
            const altC = parseAlternateCosts(c.card.oracleText ?? '');
            if (
              c.zone === 'hand' &&
              altC.dash &&
              canPayEffective(computeEffectiveSpellCost(state, player, c, boardLayerMap, { altCostStr: altC.dash.cost }))
            ) {
              canPay = true;
            } else if (
              altC.blitz &&
              (!altC.blitz.lifeCost ||
                (player.life >= altC.blitz.lifeCost &&
                  !applyLifeChangeReplacements(state, playerId, -altC.blitz.lifeCost).blocked)) &&
              canPayEffective(computeEffectiveSpellCost(state, player, c, boardLayerMap, { altCostStr: altC.blitz.cost }))
            ) {
              canPay = true;
            } else if (
              c.zone === 'hand' &&
              cNameLow === 'foil' &&
              findFoilDiscardPair(state, playerId, c.instanceId) !== null &&
              canPayEffective(computeEffectiveSpellCost(state, player, c, boardLayerMap, { altCostStr: '{0}' }))
            ) {
              canPay = true;
            } else if (
              c.zone === 'hand' &&
              cNameLow === 'fury' &&
              findPitchEvokeExileCard(state, playerId, c.instanceId, 'R') !== null &&
              canPayEffective(computeEffectiveSpellCost(state, player, c, boardLayerMap, { altCostStr: '{0}' }))
            ) {
              canPay = true;
            }
          }
        }
      }
      if (!canPay && nashiLifeOk && advHasLegalTarget && advFacePre) {
        canPay = canPayEffective(
          computeEffectiveSpellCost(state, player, c, boardLayerMap, { altCostStr: advFacePre.manaCost })
        );
      }
      if (canPay) {
        castableSpellIds.push(id);
      }
    }
  }

  // 4. Activatable permanents (non-mana activated abilities + Planeswalker loyalty abilities)
  const activatablePermanentIds: string[] = [];
  if (hasPriority) {
    // Hoist all battlefield-wide activation restriction/grantor flags ONCE in O(B) instead of O(B^2) per permanent!
    const activeTurnPlayerId = state.players[state.activePlayerIndex]?.id;
    let hasOwnCreatureCached = false;
    let hasOwnArtifactCached = false;
    let hasActiveOppGrandAbolisher = false;
    let hasOppDranaAndLinvala = false;
    let hasOwnRagost = false;
    let hasOwnClanCrafter = false;
    let hasAnyQuilledSliver = false;
    for (let bi = 0; bi < state.zones.battlefield.length; bi++) {
      const bid = state.zones.battlefield[bi];
      const bp = state.cards[bid];
      if (!bp || isPhasedOut(bp)) continue;
      if (!bp.faceDown && !boardLayerMap?.[bid]?.abilitiesRemoved) {
        if ((boardLayerMap?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase() === 'quilled sliver') {
          hasAnyQuilledSliver = true;
        }
      }
      if (bp.controllerId === playerId) {
        if (!hasOwnCreatureCached && isCreature(bp.card)) hasOwnCreatureCached = true;
        if (!hasOwnArtifactCached && isArtifact(bp.card)) hasOwnArtifactCached = true;
        if (!bp.faceDown && !boardLayerMap?.[bid]?.abilitiesRemoved) {
          const bn = bp.card.name.trim().toLowerCase();
          if (bn === 'ragost, deft gastronaut') hasOwnRagost = true;
          else if (bn === 'clan crafter') hasOwnClanCrafter = true;
        }
      } else if (!bp.faceDown && !boardLayerMap?.[bid]?.abilitiesRemoved) {
        const bn = bp.card.name.trim().toLowerCase();
        if (bn === 'grand abolisher' && activeTurnPlayerId === bp.controllerId) {
          hasActiveOppGrandAbolisher = true;
        } else if (bn === 'drana and linvala') {
          hasOppDranaAndLinvala = true;
        }
      }
    }
    const checkHasOwnCreature = () => hasOwnCreatureCached;
    let canPayTwoGenericArtCached: boolean | undefined;
    let canPayTwoGenericNonArtCached: boolean | undefined;
    const checkCanPayTwoGeneric = (permForAct: CardInstance, isArtifactSrc: boolean) => {
      if (isArtifactSrc) {
        if (canPayTwoGenericArtCached === undefined) {
          canPayTwoGenericArtCached =
            computeAutoTapPlan(
              state,
              playerId,
              parseManaCost('{2}'),
              0,
              0,
              boardLayerMap,
              highTideCount,
              sortedManaSources,
              null,
              null,
              { sourceCard: permForAct.card, isEquip: false, isArtifactSource: true }
            ) !== null;
        }
        return canPayTwoGenericArtCached;
      }
      if (canPayTwoGenericNonArtCached === undefined) {
        canPayTwoGenericNonArtCached =
          computeAutoTapPlan(
            state,
            playerId,
            parseManaCost('{2}'),
            0,
            0,
            boardLayerMap,
            highTideCount,
            sortedManaSources,
            null,
            null,
            { sourceCard: permForAct.card, isEquip: false, isArtifactSource: false }
          ) !== null;
      }
      return canPayTwoGenericNonArtCached;
    };

    const actBatchKey = {};
    const actKindTargetCache = new Map<RequiredTargetKind, boolean>();
    const hasLegalActTargetCached = (kind: RequiredTargetKind): boolean => {
      const hit = actKindTargetCache.get(kind);
      if (hit !== undefined) return hit;
      const ok = getLegalTargetsForKind(state, playerId, kind, boardLayerMap, undefined, actBatchKey).length > 0;
      actKindTargetCache.set(kind, ok);
      return ok;
    };

    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || c.controllerId !== playerId || isPhasedOut(c)) continue;
      // CR 613 Layer 6: Permanents with abilities removed cannot activate abilities
      if (boardLayerMap?.[id]?.abilitiesRemoved) continue;

      // Planeswalker loyalty abilities (CR 306.5d) — check ACTIVE face so Creature//PW DFCs don't fire back-face loyalty on front face!
      if (isActivePlaneswalker(c)) {
        const loyaltyAbilities = parseLoyaltyAbilities(c.card, c.activeFaceIndex ?? 0);
        if (loyaltyAbilities.some((a) => canActivateLoyaltyAbility(state, playerId, id, a.index))) {
          activatablePermanentIds.push(id);
          continue;
        }
      }

      if (
        hasActiveOppGrandAbolisher &&
        (isArtifact(c.card) || isCreature(c.card) || isEnchantment(c.card))
      ) {
        continue;
      }
      if (
        hasOppDranaAndLinvala &&
        (boardLayerMap?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))
      ) {
        continue;
      }

      // Quilled Sliver: All Slivers (including face-down permanents made Slivers via Maskwood Nexus!) gain "{T}: Deal 1 damage to target attacking or blocking creature."
      if (
        hasAnyQuilledSliver &&
        state.combat.active &&
        !c.tapped &&
        !activatablePermanentIds.includes(id) &&
        hasInstanceSubtype(state, c, 'sliver')
      ) {
        const sliverIsCrea = boardLayerMap?.[id] ? boardLayerMap[id].isCreature : isActiveCreature(c, state.turnNumber);
        const sliverTapSickness =
          sliverIsCrea && c.summoningSick && !hasKeyword(getEffectiveKeywords(state, id, boardLayerMap, actBatchKey), 'haste');
        if (!sliverTapSickness) {
          const combatIds = new Set<string>([
            ...state.combat.attackers.map((a) => a.attackerId),
            ...state.combat.blockers.map((b) => b.blockerId),
          ]);
          const hasCombatTgt = Array.from(combatIds).some((cid) => {
            const ct = state.cards[cid];
            return Boolean(
              ct &&
                ct.zone === 'battlefield' &&
                !isPhasedOut(ct) &&
                canTargetPermanent(state, cid, playerId, boardLayerMap, actBatchKey) &&
                !sourceBlockedByTargetProtection(state, c, cid, boardLayerMap, actBatchKey)
            );
          });
          if (hasCombatTgt) {
            activatablePermanentIds.push(id);
            continue;
          }
        }
      }

      // CR 708.2: Face-down permanents have NO printed activated abilities!
      if (c.faceDown) continue;

      const compiled = compileCard(c.card);
      const dranaBorrowed = getDranaBorrowedActivatedEffects(state, c, boardLayerMap);
      const candidateEffects =
        dranaBorrowed.length > 0 ? [...compiled.effects, ...dranaBorrowed] : compiled.effects;
      const canActivate = candidateEffects.some((eff) => {
        const isDranaBorrow = eff.id.startsWith('drana_borrow:');
        if (!isDranaBorrow && !effectBelongsToActiveFace(c, eff, compiled.effects)) return false;
        const specialManaKind = getSpecialDirectManaKind(c, eff);
        if (specialManaKind) {
          return canActivateSpecialDirectMana(state, player, c, eff, specialManaKind, isActive, boardLayerMap);
        }
        if (eff.timing !== 'activated' && eff.timing !== 'mana_ability') return false;
        // CR 716.2a: Class level-up abilities are STRICTLY sorcery speed and sequential (`curLvl === targetLvl - 1`)!
        const classTargetLvl = getClassLevelUpTarget(eff);
        if (classTargetLvl !== null) {
          if (!sorceryTiming) return false;
          const curClassLvl = parseInt(getInternalTagValue(c, 'class_level') ?? '1', 10) || 1;
          if (curClassLvl !== classTargetLvl - 1) return false;
        }
        // Spiked Corridor // Torture Pit: Room door unlock is sorcery speed and only while door is locked
        const roomDoorAct = eff.actions.find(
          (a): a is { type: 'scripted_handler'; scriptId: string } =>
            a.type === 'scripted_handler' && a.scriptId.startsWith('v4:f1_unlock_room_door:')
        );
        if (roomDoorAct) {
          if (!sorceryTiming) return false;
          const doorIdx = roomDoorAct.scriptId.endsWith(':1') ? '1' : '0';
          if (getInternalTagValue(c, `room_door_${doorIdx}`) === '1') return false;
        }
        // Isochron Scepter: requires an imprinted card in exile
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f1_isochron_copy_cast')) {
          const impId = getInternalTagValue(c, 'imprinted_card_id');
          if (!impId || state.cards[impId]?.zone !== 'exile') return false;
        }
        // Rhys the Exiled: requires another phased-in Elf to sacrifice
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f1_rhys_regen')) {
          const hasOtherElf = state.zones.battlefield.some((bid) => {
            if (bid === id) return false;
            const e = state.cards[bid];
            return Boolean(e && !isPhasedOut(e) && e.controllerId === playerId && hasInstanceSubtype(state, e, 'elf'));
          });
          if (!hasOtherElf) return false;
        }
        // Wave F3 activated ability gates: Sage of Hours, Sorceress Queen, Tough Cookie, Selfless Samurai
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_sage_of_hours_act')) {
          if ((c.counters['+1/+1'] ?? 0) < 1) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_sorceress_queen')) {
          const hasOtherCrea = state.zones.battlefield.some((bid) => {
            if (bid === id) return false;
            const t = state.cards[bid];
            if (!t || isPhasedOut(t)) return false;
            const isCrea = boardLayerMap?.[bid] ? boardLayerMap[bid].isCreature : isActiveCreature(t, state.turnNumber);
            return isCrea && canTargetPermanent(state, bid, playerId, boardLayerMap, actBatchKey) && !sourceBlockedByTargetProtection(state, c, bid, boardLayerMap, actBatchKey);
          });
          if (!hasOtherCrea) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_tough_cookie_anim')) {
          const hasNoncreaArt = state.zones.battlefield.some((bid) => {
            const t = state.cards[bid];
            if (!t || isPhasedOut(t) || t.controllerId !== playerId) return false;
            const isArt = boardLayerMap?.[bid] ? boardLayerMap[bid].isArtifact : (!t.faceDown && isArtifact(t.card));
            const isCrea = boardLayerMap?.[bid] ? boardLayerMap[bid].isCreature : isActiveCreature(t, state.turnNumber);
            return isArt && !isCrea && canTargetPermanent(state, bid, playerId, boardLayerMap, actBatchKey) && !sourceBlockedByTargetProtection(state, c, bid, boardLayerMap, actBatchKey);
          });
          if (!hasNoncreaArt) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_selfless_samurai_indestructible')) {
          const hasOtherOwnCrea = state.zones.battlefield.some((bid) => {
            if (bid === id) return false;
            const t = state.cards[bid];
            if (!t || isPhasedOut(t) || t.controllerId !== playerId) return false;
            const isCrea = boardLayerMap?.[bid] ? boardLayerMap[bid].isCreature : isActiveCreature(t, state.turnNumber);
            return isCrea && canTargetPermanent(state, bid, playerId, boardLayerMap, actBatchKey) && !sourceBlockedByTargetProtection(state, c, bid, boardLayerMap, actBatchKey);
          });
          if (!hasOtherOwnCrea) return false;
        }
        // #63 rule: NEVER expose truly unsupported extended-cost abilities (`ext_act:<tag>:...`) as free battlefield activations!
        const parsedExtCosts = parseExtendedActCostTags(eff.id, eff.description, eff, c.card.name);
        if (parsedExtCosts === null) return false;
        // Pure tap mana abilities without extended costs are exposed in `canTapForManaIds`, not `activatablePermanentIds` —
        // while extended-cost mana abilities (Runaway Steam-Kin, Illuminor Szeras, Crucible of the Spirit Dragon, Food Chain, etc.) ARE exposed here!
        if (eff.timing === 'mana_ability' && parsedExtCosts.length === 0) return false;
        if (eff.id.startsWith('ext_loyalty:')) {
          if (!isActivePlaneswalker(c)) return false;
          const lIdx = findLoyaltyAbilityIndex(c.card, eff, c.activeFaceIndex ?? 0);
          return lIdx !== -1 && canActivateLoyaltyAbility(state, playerId, id, lIdx);
        }
        const stationSacReq = getStationSacrificeRequirement(eff.id);
        if (stationSacReq) {
          if (findStationSacrificeCandidates(state, playerId, stationSacReq, id, boardLayerMap).length === 0) {
            return false;
          }
        }
        if (checkActivationRestrictions(state, c, eff, isActive, isMainPhase)) return false;
        const isEquipPlaneswalker = eff.actions.some(
          (a) => a.type === 'scripted_handler' && a.scriptId.startsWith('equip:planeswalker:')
        );
        const isEquip = isEquipPlaneswalker || eff.actions.some((a) => a.type === 'equip');
        const isSorceryOnly = isEquip || /\bactivate\s+only\s+as\s+a\s+sorcery\b/i.test(eff.description ?? '');
        if (isSorceryOnly && !sorceryTiming) return false;
        if (
          /\bactivate\s+only\s+once\s+each\s+turn\b/i.test(eff.description ?? '') &&
          getInternalTagValue(c, `act_used_turn_${eff.id}`) === String(state.turnNumber)
        ) {
          return false;
        }
        if (isEquip && !isEquipPlaneswalker && !checkHasOwnCreature()) return false;
        // CR 702.171a Saddle N: sorcery timing + total effective power >= N of other untapped active creatures (Layer-4 aware!)
        const saddleActLegal = eff.actions.find(
          (a): a is { type: 'scripted_handler'; scriptId: string } =>
            a.type === 'scripted_handler' &&
            (a.scriptId.startsWith('saddle_mount:') || a.scriptId.startsWith('v4:saddle_mount:'))
        );
        if (saddleActLegal) {
          if (!sorceryTiming) return false;
          const saddleParts = saddleActLegal.scriptId.split(':');
          const saddleReq = Math.max(1, parseInt(saddleParts[saddleParts.length - 1] ?? '1', 10) || 1);
          let availPower = 0;
          for (const bid of state.zones.battlefield) {
            if (bid === id) continue;
            const cr = state.cards[bid];
            if (!cr || isPhasedOut(cr) || cr.controllerId !== playerId || cr.tapped) continue;
            if (!(boardLayerMap?.[bid]?.isCreature ?? isActiveCreature(cr, state.turnNumber))) continue;
            availPower += Math.max(0, getEffectivePowerToughness(state, bid, boardLayerMap)?.power ?? 0);
          }
          if (availPower < saddleReq) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'commander_effect:lathril_drain_10')) {
          const otherUntappedElves = state.zones.battlefield.filter((bid) => {
            if (bid === id) return false;
            const e = state.cards[bid];
            if (!e || isPhasedOut(e) || e.controllerId !== playerId || e.tapped) return false;
            return hasInstanceSubtype(state, e, 'elf');
          }).length;
          if (otherUntappedElves < 10) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:morcant_proliferate')) {
          const untappedElves = state.zones.battlefield.filter((bid) => {
            const e = state.cards[bid];
            if (!e || isPhasedOut(e) || e.controllerId !== playerId || e.tapped) return false;
            return hasInstanceSubtype(state, e, 'elf');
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
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:gogo_copy_ability')) {
          const hasCopyableAbility = state.stack.some(
            (s) =>
              s.kind !== 'spell' &&
              s.controllerId === playerId &&
              !s.compiledEffects?.some((ce) =>
                ce.actions.some((ca) => ca.type === 'scripted_handler' && ca.scriptId === 'v4:gogo_copy_ability')
              )
          );
          if (!hasCopyableAbility) return false;
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:kirol_copy_trigger')) {
          const untappedCreas = state.zones.battlefield.filter((bid) => {
            if (eff.activationCost?.tap && bid === id) return false;
            const cr = state.cards[bid];
            return Boolean(
              cr &&
                !isPhasedOut(cr) &&
                cr.controllerId === playerId &&
                !cr.tapped &&
                (boardLayerMap?.[bid]?.isCreature ?? isActiveCreature(cr, state.turnNumber))
            );
          }).length;
          const hasOwnTrig = state.stack.some((s) => s.kind === 'triggered_ability' && s.controllerId === playerId);
          if (untappedCreas < 2 || !hasOwnTrig) return false;
        }
        // Class level-up abilities (CR 716.2a): sorcery speed & strictly sequential (Level N requires current Level N-1!)
        const classLvlAct = eff.actions.find(
          (a): a is { type: 'scripted_handler'; scriptId: string } =>
            a.type === 'scripted_handler' && a.scriptId.startsWith('v4:class_level_up:')
        );
        if (classLvlAct) {
          if (!sorceryTiming) return false;
          const targetLvl = parseInt(classLvlAct.scriptId.split(':')[2] ?? '2', 10) || 2;
          const curLvl = parseInt(getInternalTagValue(c, 'class_level') ?? '1', 10) || 1;
          if (curLvl !== targetLvl - 1) return false;
        }
        // Wick, the Whorled Mind: "{U}{B}{R}, Sacrifice a Snail" requires controlling at least one Snail
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:wick_sac_snail')) {
          const hasOwnSnail = state.zones.battlefield.some((bid) => {
            const b = state.cards[bid];
            if (!b || isPhasedOut(b) || b.controllerId !== playerId) return false;
            const bIsCrea = boardLayerMap?.[bid] ? boardLayerMap[bid].isCreature : isActiveCreature(b, state.turnNumber);
            return bIsCrea && hasInstanceSubtype(state, b, 'snail');
          });
          if (!hasOwnSnail) return false;
        }
        // Kogla, the Titan Ape: {1}{G} bounce requires controlling a targetable Human (Layer 1/4 & face-down aware)
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:kogla_bounce_human')) {
          const hasOwnHuman = state.zones.battlefield.some((bid) => {
            const b = state.cards[bid];
            if (!b || isPhasedOut(b) || b.faceDown || b.controllerId !== playerId || bid === id) return false;
            return hasInstanceSubtype(state, b, 'human') && canTargetPermanent(state, bid, playerId, boardLayerMap);
          });
          if (!hasOwnHuman) return false;
        }
        // Camellia, the Seedmiser: Forage requires a Food you control OR 3+ cards in graveyard
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:camellia_forage')) {
          const hasFood = state.zones.battlefield.some((bid) => {
            const b = state.cards[bid];
            return Boolean(
              b &&
                !isPhasedOut(b) &&
                b.controllerId === playerId &&
                (boardLayerMap?.[bid]?.subtypes.includes('Food') || getActiveFaceTypeLine(b).toLowerCase().includes('food'))
            );
          });
          const has3Gy = (state.zones.graveyards[playerId]?.length ?? 0) >= 3;
          if (!hasFood && !has3Gy) return false;
        }
        // Squirrel Nest: requires attached untapped land on battlefield
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:squirrel_nest_token')) {
          const attachedLand = c.attachedTo ? state.cards[c.attachedTo] : undefined;
          if (!attachedLand || attachedLand.zone !== 'battlefield' || attachedLand.tapped) return false;
        }
        // The Odd Acorn Gang: sorcery-speed & requires an untapped Squirrel (Layer 1/4 & face-down aware)
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:odd_acorn_gang_pump')) {
          if (!sorceryTiming) return false;
          const hasUntappedSq = state.zones.battlefield.some((bid) => {
            const b = state.cards[bid];
            return Boolean(
              b &&
                !isPhasedOut(b) &&
                !b.faceDown &&
                b.controllerId === playerId &&
                !b.tapped &&
                hasInstanceSubtype(state, b, 'squirrel') &&
                (!b.summoningSick || hasKeyword(getEffectiveKeywords(state, bid, boardLayerMap), 'haste'))
            );
          });
          if (!hasUntappedSq) return false;
        }
        const reqActTarget = isEquipPlaneswalker
          ? 'own_planeswalker'
          : isEquip
            ? 'own_creature'
            : getRequiredTargetKind([eff], false, true);
        if (reqActTarget) {
          const srcNeedsProtCheck =
            (boardLayerMap?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber)) ||
            (boardLayerMap?.[id]?.colors ?? c.card.colors).filter((col) => col !== 'C').length >= 2;
          const hasActTarget = srcNeedsProtCheck
            ? getLegalTargetsForKind(state, playerId, reqActTarget, boardLayerMap, undefined, actBatchKey).some(
                (ref) => ref.type !== 'card' || !sourceBlockedByTargetProtection(state, c, ref.instanceId, boardLayerMap, actBatchKey)
              )
            : hasLegalActTargetCached(reqActTarget);
          if (!hasActTarget) {
            return false;
          }
        }
        if (eff.activationCost?.tap) {
          if (c.tapped) return false;
          if (
            (boardLayerMap?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
            c.summoningSick &&
            !hasKeyword(getEffectiveKeywords(state, id, boardLayerMap, actBatchKey), 'haste')
          ) {
            return false;
          }
        }
        let autoTapExcluded: Set<string> | undefined;
        if (eff.activationCost?.mana) {
          const isGogo = eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:gogo_copy_ability');
          const rawParsedAct = parseManaCost(eff.activationCost.mana);
          const isAnimLandX =
            rawParsedAct.xCount > 0 &&
            eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.startsWith('v4:animate_land:'));
          const minActX = isGogo || isAnimLandX ? 1 : 0;
          const effectiveRawAct = isDranaBorrow
            ? { ...parseManaCost(''), generic: getReducedTotalManaCost(rawParsedAct), xCount: rawParsedAct.xCount, cmc: getReducedTotalManaCost(rawParsedAct) }
            : rawParsedAct;
          const actCost = applyActivatedAbilityCostReduction(
            state,
            c,
            effectiveRawAct,
            boardLayerMap,
            { targetsOwnCreature: isEquip || reqActTarget === 'own_creature', effectId: eff.id }
          ).cost;
          const availSources = eff.activationCost.tap
            ? sortedManaSources.filter((s) => s.instanceId !== id)
            : sortedManaSources;
          const plan = computeAutoTapPlan(
            state,
            playerId,
            actCost,
            0,
            minActX,
            boardLayerMap,
            highTideCount,
            availSources,
            null,
            null,
            {
              sourceCard: c.card,
              isEquip,
              isArtifactSource: Boolean(boardLayerMap?.[id]?.isArtifact ?? isActiveArtifact(c)),
            }
          );
          if (plan === null) {
            return false;
          }
          if (plan.taps.length > 0) {
            autoTapExcluded = new Set(plan.taps.map((t) => t.instanceId));
          }
        }
        if (eff.activationCost?.life && eff.activationCost.life > 0) {
          // CR 119.4: A player whose life total can't change (Platinum Emperion / Teferi's Protection) cannot pay life > 0
          // (so there is no life-payment event for Ashiok, Wicked Manipulator to replace!).
          if (applyLifeChangeReplacements(state, playerId, -eff.activationCost.life).blocked) {
            return false;
          }
          const hasOwnAshiok = state.zones.battlefield.some((bid) => {
            const bp = state.cards[bid];
            return Boolean(
              bp &&
                !isPhasedOut(bp) &&
                !bp.faceDown &&
                !boardLayerMap?.[bid]?.abilitiesRemoved &&
                bp.controllerId === playerId &&
                (boardLayerMap?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase() === 'ashiok, wicked manipulator'
            );
          });
          const canPayViaAshiok = hasOwnAshiok && (state.zones.libraries[playerId]?.length ?? 0) >= eff.activationCost.life;
          if (!canPayViaAshiok && player.life < eff.activationCost.life) {
            return false;
          }
        }
        if (
          eff.activationCost?.sacrificeSelf &&
          !c.faceDown &&
          !boardLayerMap?.[id]?.abilitiesRemoved &&
          (boardLayerMap?.[id]?.activeName ?? c.card.name).trim().toLowerCase() === 'hithlain rope'
        ) {
          return false;
        }
        if (
          eff.activationCost?.discard &&
          (state.zones.hands[playerId]?.length ?? 0) < eff.activationCost.discard
        ) {
          return false;
        }
        if (parsedExtCosts.length > 0) {
          const extCheck = selectExtendedActCostResources(state, player, c, eff, parsedExtCosts, autoTapExcluded, boardLayerMap);
          if (!extCheck.ok) return false;
        }
        return true;
      });
      if (canActivate) {
        activatablePermanentIds.push(id);
        continue;
      }
      // Ragost, Deft Gastronaut grants every artifact you control "{2}, {T}, Sacrifice: Gain 3 life"
      const isCantBeSacrificedRope =
        !c.faceDown &&
        !boardLayerMap?.[id]?.abilitiesRemoved &&
        (boardLayerMap?.[id]?.activeName ?? c.card.name).trim().toLowerCase() === 'hithlain rope';
      if (
        hasOwnRagost &&
        !isCantBeSacrificedRope &&
        !c.tapped &&
        (boardLayerMap?.[id]?.isArtifact ?? isArtifact(c.card)) &&
        checkCanPayTwoGeneric(c, true)
      ) {
        activatablePermanentIds.push(id);
        continue;
      }
      // Clan Crafter grants commander creatures you own "{2}, Sacrifice an artifact: +1/+1 counter and draw a card"
      if (
        hasOwnClanCrafter &&
        c.isCommander &&
        c.ownerId === playerId &&
        (boardLayerMap?.[id]?.isCreature ?? isCreature(c.card)) &&
        hasOwnArtifactCached &&
        checkCanPayTwoGeneric(c, Boolean(boardLayerMap?.[id]?.isArtifact ?? isActiveArtifact(c)))
      ) {
        activatablePermanentIds.push(id);
        continue;
      }
      // Animal Boneyard & Underworld Connections granted land abilities
      if (!c.tapped && (boardLayerMap?.[id]?.isLand ?? isActiveLand(c))) {
        const landIsCrea = boardLayerMap?.[id] ? boardLayerMap[id].isCreature : isActiveCreature(c, state.turnNumber);
        const landHasTapSickness =
          landIsCrea && c.summoningSick && !hasKeyword(getEffectiveKeywords(state, id, boardLayerMap), 'haste');
        if (!landHasTapSickness) {
          let hasAnimalBoneyard = false;
          let hasUnderworldConn = false;
          for (const bid of state.zones.battlefield) {
            const att = state.cards[bid];
            if (!att || isPhasedOut(att) || att.faceDown || att.attachedTo !== id) continue;
            if (boardLayerMap?.[bid]?.abilitiesRemoved) continue;
            const an = (boardLayerMap?.[bid]?.activeName ?? att.card.name).trim().toLowerCase();
            if (an === 'animal boneyard') hasAnimalBoneyard = true;
            else if (an === 'underworld connections') hasUnderworldConn = true;
          }
          if (hasAnimalBoneyard && hasOwnCreatureCached) {
            activatablePermanentIds.push(id);
            continue;
          }
          if (hasUnderworldConn && !applyLifeChangeReplacements(state, playerId, -1).blocked) {
            const hasOwnAshiokForUc = state.zones.battlefield.some((bid) => {
              const bp = state.cards[bid];
              return Boolean(
                bp &&
                  !isPhasedOut(bp) &&
                  !bp.faceDown &&
                  !boardLayerMap?.[bid]?.abilitiesRemoved &&
                  bp.controllerId === playerId &&
                  (boardLayerMap?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase() === 'ashiok, wicked manipulator'
              );
            });
            if (player.life >= 1 || (hasOwnAshiokForUc && (state.zones.libraries[playerId]?.length ?? 0) >= 1)) {
              activatablePermanentIds.push(id);
            }
          }
        }
      }
    }

    // Graveyard activated self-return abilities (e.g. The Falcon, Airship Restored, Feasting Troll King)
    const ownFoodCountForGy = isActive
      ? state.zones.battlefield.reduce((acc, bid) => {
          const fc = state.cards[bid];
          if (!fc || isPhasedOut(fc) || fc.controllerId !== playerId) return acc;
          const isFood = boardLayerMap?.[bid]
            ? boardLayerMap[bid].subtypes.includes('Food')
            : !fc.faceDown && getActiveFaceTypeLine(fc).toLowerCase().includes('food');
          return acc + (isFood ? 1 : 0);
        }, 0)
      : 0;
    for (const gyId of state.zones.graveyards[playerId] ?? []) {
      const gyCard = state.cards[gyId];
      if (!gyCard) continue;
      if (
        isActive &&
        gyCard.card.name.trim().toLowerCase() === 'feasting troll king' &&
        ownFoodCountForGy >= 3
      ) {
        if (!activatablePermanentIds.includes(gyId)) activatablePermanentIds.push(gyId);
        continue;
      }
      const gyCompiled = compileCard(gyCard.card);
      const gyAct = gyCompiled.effects.find(
        (e) =>
          e.timing === 'activated' &&
          e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.startsWith('return_self_from_gy:'))
      );
      if (!gyAct) continue;
      if (/\bactivate\s+only\s+as\s+a\s+sorcery\b/i.test(gyAct.description ?? '') && !sorceryTiming) continue;
      if (gyAct.activationCost?.discard && (state.zones.hands[playerId]?.length ?? 0) < gyAct.activationCost.discard) {
        continue;
      }
      if (gyAct.activationCost?.mana) {
        const plan = computeAutoTapPlan(
          state,
          playerId,
          parseManaCost(gyAct.activationCost.mana),
          0,
          0,
          boardLayerMap,
          highTideCount,
          sortedManaSources
        );
        if (!plan) continue;
      }
      activatablePermanentIds.push(gyId);
    }

    // Hand special/activated abilities: Transmute (CR 702.53a) & Foretell (CR 702.143a)
    const foretellTwoCost = isActive ? parseManaCost('{2}') : null;
    const canPayForetellTwo = Boolean(
      foretellTwoCost &&
        computeAutoTapPlan(state, playerId, foretellTwoCost, 0, 0, boardLayerMap, highTideCount, sortedManaSources)
    );
    for (const hId of state.zones.hands[playerId] ?? []) {
      const hc = state.cards[hId];
      if (!hc || activatablePermanentIds.includes(hId)) continue;
      if (canActivateTransmute(state, playerId, hId)) {
        activatablePermanentIds.push(hId);
        continue;
      }
      if (isActive && canPayForetellTwo && getForetellCost(hc.card)) {
        activatablePermanentIds.push(hId);
      }
    }

    // Ninjutsu & Commander Ninjutsu (CR 702.49a/d): Yuriko, Nashi, Fallen Shinobi, Satoru Umezawa, and any printed Ninjutsu card!
    const isNinjutsuCombatStep =
      state.step === 'declare_blockers' ||
      state.step === 'first_strike_damage' ||
      state.step === 'combat_damage' ||
      state.step === 'end_of_combat';
    if (
      state.combat.active &&
      isNinjutsuCombatStep &&
      state.combat.attackers.some((a) => {
        const ac = state.cards[a.attackerId];
        return Boolean(
          ac &&
            ac.zone === 'battlefield' &&
            ac.controllerId === playerId &&
            !a.blocked &&
            a.blockerIds.length === 0 &&
            (state.step !== 'declare_blockers' || hasDefenderDeclaredBlockers(state, a.defendingPlayerId))
        );
      })
    ) {
      const hasSatoru = state.zones.battlefield.some((bid) => {
        const bp = state.cards[bid];
        return Boolean(
          bp &&
            !isPhasedOut(bp) &&
            !bp.faceDown &&
            !boardLayerMap?.[bid]?.abilitiesRemoved &&
            bp.controllerId === playerId &&
            (boardLayerMap?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase() === 'satoru umezawa'
        );
      });
      const canPaySatoru =
        hasSatoru &&
        computeAutoTapPlan(state, playerId, parseManaCost('{2}{U}{B}'), 0, 0, boardLayerMap, highTideCount, sortedManaSources) !== null;
      // Hand cards: native Ninjutsu (Fallen Shinobi, Nashi, Yuriko, etc.) OR Satoru Umezawa {2}{U}{B}
      for (const hId of state.zones.hands[playerId] ?? []) {
        const hc = state.cards[hId];
        if (!hc || activatablePermanentIds.includes(hId)) continue;
        const nativeNinja = getCardNinjutsuInfo(hc.card);
        const nativeCostStr = nativeNinja?.costStr ?? getNativeNinjutsuCostString(hc.card);
        const canNative =
          nativeCostStr !== null &&
          computeAutoTapPlan(state, playerId, parseManaCost(nativeCostStr), 0, 0, boardLayerMap, highTideCount, sortedManaSources) !== null;
        if (canNative || (canPaySatoru && isCreature(hc.card))) {
          activatablePermanentIds.push(hId);
        }
      }
      // Command zone cards: Commander Ninjutsu (Yuriko, the Tiger's Shadow — ZERO commander tax!)
      for (const cmdId of state.zones.command[playerId] ?? []) {
        const cc = state.cards[cmdId];
        if (!cc || activatablePermanentIds.includes(cmdId)) continue;
        const nativeNinja = getCardNinjutsuInfo(cc.card);
        if (
          nativeNinja?.fromCommandZone &&
          computeAutoTapPlan(state, playerId, parseManaCost(nativeNinja.costStr), 0, 0, boardLayerMap, highTideCount, sortedManaSources) !== null
        ) {
          activatablePermanentIds.push(cmdId);
        }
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
    emptyAllManaPools(state, { isCleanup: true });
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
      if (!inst?.notes) continue;
      if (inst.ownerId === active.id || inst.controllerId === active.id) {
        if (inst.notes?.includes('teferis_protection:')) {
          removeInternalTag(inst, '__teferis_protection');
          removeInternalTag(inst, 'teferis_protection');
        }
      }
      if (
        inst.notes?.includes('__protection_from_everything_until_next_turn:') &&
        getInternalTagValue(inst, 'protection_from_everything_until_next_turn') === active.id
      ) {
        removeInternalTag(inst, 'protection_from_everything_until_next_turn');
      }
      // Expire Lightning, Army of One Stagger entries cast by `active` at the start of caster's next turn
      if (inst.notes?.includes(`__stagger_double_dmg:`)) {
        const stagVal = getInternalTagValue(inst, 'stagger_double_dmg') ?? '';
        const remainingEntries = stagVal
          .split(',')
          .map((e) => e.trim())
          .filter((e) => e.length > 0 && !e.endsWith(`@${active.id}`) && e !== active.id);
        if (remainingEntries.length === 0) {
          removeInternalTag(inst, 'stagger_double_dmg');
        } else if (remainingEntries.join(',') !== stagVal) {
          setInternalTag(inst, 'stagger_double_dmg', remainingEntries.join(','));
        }
      }
      // Expire Cone of Cold roll-20 "until your next turn, creatures your opponents control enter tapped"
      if (inst.notes?.includes('__cone_of_cold_tapped_until:')) {
        if (getInternalTagValue(inst, 'cone_of_cold_tapped_until') === active.id) {
          removeInternalTag(inst, 'cone_of_cold_tapped_until');
        }
      }
      // Expire Jeska, Thrice Reborn 0: "until your next turn" combat damage tripling
      if (inst.notes?.includes('__jeska_triple_combat:')) {
        const jVal = getInternalTagValue(inst, 'jeska_triple_combat');
        if (jVal && jVal.split(':')[0] === active.id) {
          removeInternalTag(inst, 'jeska_triple_combat');
        }
      }
      // Expire Wave F2 "until your next turn" effects (Emeria's Call, Lupari Shield, Azure Beastbinder)
      if (inst.notes?.includes('__indestructible_until_next_turn:')) {
        const indVal = getInternalTagValue(inst, 'indestructible_until_next_turn');
        if (indVal && indVal.split('@')[0] === active.id) {
          removeInternalTag(inst, 'indestructible_until_next_turn');
        }
      }
      if (inst.notes?.includes('__kws_until_next_turn:')) {
        const kwVal = getInternalTagValue(inst, 'kws_until_next_turn');
        if (kwVal) {
          const kept = kwVal
            .split('/')
            .map((e) => e.trim())
            .filter((e) => e.length > 0 && e.split('@')[0] !== active.id);
          if (kept.length === 0) {
            removeInternalTag(inst, 'kws_until_next_turn');
          } else if (kept.join('/') !== kwVal) {
            setInternalTag(inst, 'kws_until_next_turn', kept.join('/'));
          }
        }
      }
      if (inst.notes?.includes('__abilities_removed_until_next_turn:')) {
        const abVal = getInternalTagValue(inst, 'abilities_removed_until_next_turn');
        if (abVal && abVal.split('@')[0] === active.id) {
          removeInternalTag(inst, 'abilities_removed_until_next_turn');
        }
      }
      if (inst.notes?.includes('__base_pt_until_next_turn:')) {
        const ptVal = getInternalTagValue(inst, 'base_pt_until_next_turn');
        const ptParts = ptVal ? ptVal.split('@') : [];
        if (ptParts[1] === active.id || ptParts[0] === active.id) {
          removeInternalTag(inst, 'base_pt_until_next_turn');
        }
      }
    }
    // CR 701.38b: Goad effects created by `active` expire as `active`'s next turn begins
    clearExpiredGoadsForPlayer(state, active.id);
  }

  // Untap step (no priority in MTG): honor doesNotUntapNormally, Crackdown, Meekstone, Smoke, dont_untap_next_turn, and Bender's Waterskin
  const untapLayerMap = !fullManual && (hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state))
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;

  const doesNotUntapNormally = (inst: CardInstance): boolean => {
    if (inst.faceDown || untapLayerMap?.[inst.instanceId]?.abilitiesRemoved) {
      return false;
    }
    const lowName = inst.card.name.trim().toLowerCase();
    if (lowName === 'mana vault' || lowName === 'basalt monolith' || lowName === 'grim monolith') {
      return true;
    }
    const oracle = (inst.card.oracleText ?? '').replace(/\([^()]*\)/g, ' ');
    const fullEsc = lowName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const shortName = lowName.includes(',') ? lowName.split(',')[0].trim() : '';
    const shortEsc = shortName.length >= 3 ? `|${shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` : '';
    const selfSubjRe = new RegExp(
      `(?:^|\\n|\\.\\s+)(?:this\\s+(?:artifact|creature|land|enchantment|permanent)|~|${fullEsc}${shortEsc})\\s+(?:doesn't|does\\s+not)\\s+untap\\s+during\\s+(?:your|its\\s+controller's)\\s+untap\\s+step\\b`,
      'i'
    );
    return selfSubjRe.test(oracle);
  };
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

  // Smoke allows active player to untap at most ONE creature during their untap step (pick highest-power creature that can actually untap!)
  let smokeChosenCreatureId: string | null = null;
  if (hasSmoke) {
    let bestPow = -999;
    for (const id of state.zones.battlefield) {
      const inst = state.cards[id];
      if (!inst || inst.controllerId !== active.id || isPhasedOut(inst) || !inst.tapped) continue;
      if (!(untapLayerMap?.[id]?.isCreature ?? isActiveCreature(inst, state.turnNumber))) continue;
      if (inst.cantUntapNextUntap || hasInternalTag(inst, 'dont_untap_next_turn') || doesNotUntapNormally(inst)) continue;
      const pt = getEffectivePowerToughness(state, id, untapLayerMap);
      const pow = pt?.power ?? 0;
      const colors = untapLayerMap?.[id]?.colors ?? inst.card.colors;
      if (hasMeekstone && pow >= 3) continue;
      if (hasCrackdown && pow >= 3 && !colors.includes('W')) continue;
      if (pow > bestPow) {
        bestPow = pow;
        smokeChosenCreatureId = id;
      }
    }
  }

  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst)) continue;

    // Bender's Waterskin & other "Untap this artifact during each other player's untap step."
    const isOwnPerm = inst.controllerId === active.id;
    const untapsOnOtherTurn =
      !isOwnPerm &&
      !fullManual &&
      !inst.faceDown &&
      !untapLayerMap?.[id]?.abilitiesRemoved &&
      (inst.card.name.trim().toLowerCase() === "bender's waterskin" ||
        /untap\s+(?:this\s+artifact|~)\s+during\s+each\s+other\s+player's\s+untap\s+step/i.test(
          inst.card.oracleText ?? ''
        ));
    if (untapsOnOtherTurn) {
      if (inst.cantUntapNextUntap || hasInternalTag(inst, 'dont_untap_next_turn')) {
        inst.cantUntapNextUntap = false;
        removeInternalTag(inst, 'dont_untap_next_turn');
      } else if (!doesNotUntapNormally(inst)) {
        inst.tapped = false;
      }
      continue;
    }

    if (!isOwnPerm) continue;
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
    if (!fullManual && doesNotUntapNormally(inst)) continue;
    const wasTapped = inst.tapped;
    inst.tapped = false;
    if (!fullManual && wasTapped) {
      pushKeyToTheCityUntapTrigger(state, inst);
    }
  }

  // Static untap-on-other-players'-untap-step effects (Drumbellower, Seedborn Muse, Quest for Renewal, Prophet of Kruphix, Murkfiend Liege, Awakening)
  // Per CR 502.3 / Gatherer rulings, "doesn't untap during YOUR untap step" & "during its controller's next untap step"
  // do NOT prevent untapping during OTHER players' untap steps!
  if (!fullManual) {
    const untapAllForPlayers = new Set<string>();
    const untapCreaturesForPlayers = new Set<string>();
    const untapLandsForPlayers = new Set<string>();
    const untapGreenBlueCreaturesForPlayers = new Set<string>();

    for (const id of state.zones.battlefield) {
      const perm = state.cards[id];
      if (!perm || perm.faceDown || isPhasedOut(perm)) continue;
      if (untapLayerMap?.[id]?.abilitiesRemoved) continue;
      const lowName = perm.card.name.trim().toLowerCase();
      if (lowName === 'awakening') {
        for (const p of state.players) {
          if (!p.eliminated && p.id !== active.id) {
            untapCreaturesForPlayers.add(p.id);
            untapLandsForPlayers.add(p.id);
          }
        }
        continue;
      }
      if (perm.controllerId === active.id) continue;
      if (lowName === 'seedborn muse') {
        untapAllForPlayers.add(perm.controllerId);
      } else if (lowName === 'quest for renewal') {
        if ((perm.counters['quest'] ?? 0) >= 4) {
          untapCreaturesForPlayers.add(perm.controllerId);
        }
      } else if (lowName === 'prophet of kruphix') {
        untapCreaturesForPlayers.add(perm.controllerId);
        untapLandsForPlayers.add(perm.controllerId);
      } else if (lowName === 'murkfiend liege') {
        untapGreenBlueCreaturesForPlayers.add(perm.controllerId);
      } else if (
        lowName === 'drumbellower' ||
        /\buntap\s+all\s+creatures\s+you\s+control\s+during\s+each\s+other\s+player's\s+untap\s+step\b/i.test(
          perm.card.oracleText ?? ''
        )
      ) {
        untapCreaturesForPlayers.add(perm.controllerId);
      } else if (
        /\buntap\s+all\s+permanents\s+you\s+control\s+during\s+each\s+other\s+player's\s+untap\s+step\b/i.test(
          perm.card.oracleText ?? ''
        )
      ) {
        untapAllForPlayers.add(perm.controllerId);
      }
    }

    if (
      untapAllForPlayers.size > 0 ||
      untapCreaturesForPlayers.size > 0 ||
      untapLandsForPlayers.size > 0 ||
      untapGreenBlueCreaturesForPlayers.size > 0
    ) {
      for (const otherPlayer of state.players) {
        if (otherPlayer.eliminated || otherPlayer.id === active.id) continue;
        const allPerm = untapAllForPlayers.has(otherPlayer.id);
        const allCrea = untapCreaturesForPlayers.has(otherPlayer.id);
        const allLands = untapLandsForPlayers.has(otherPlayer.id);
        const gbCrea = untapGreenBlueCreaturesForPlayers.has(otherPlayer.id);
        if (!allPerm && !allCrea && !allLands && !gbCrea) continue;
        let untappedCount = 0;
        for (const id of state.zones.battlefield) {
          const inst = state.cards[id];
          if (!inst || inst.controllerId !== otherPlayer.id || isPhasedOut(inst) || !inst.tapped) continue;
          const isCrea = isCreature(inst.card) || isActiveCreature(inst, state.turnNumber);
          const isLandCard = !inst.faceDown && isLand(inst.card);
          const isGreenOrBlueCrea =
            isCrea && !inst.faceDown && (inst.card.colors.includes('G') || inst.card.colors.includes('U'));
          const eligible =
            allPerm ||
            (allCrea && isCrea) ||
            (allLands && isLandCard) ||
            (gbCrea && isGreenOrBlueCrea);
          if (!eligible) continue;
          inst.tapped = false;
          pushKeyToTheCityUntapTrigger(state, inst);
          untappedCount++;
        }
        if (untappedCount > 0) {
          const msg = `${otherPlayer.name} untaps ${untappedCount} ${allPerm ? 'permanent(s)' : allLands ? 'creature(s)/land(s)' : 'creature(s)'} during ${active.name}'s untap step.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: otherPlayer.id });
        }
      }
    }
  }

  const extraLands = fullManual ? 0 : getExtraLandDropsForPlayer(state, active.id);
  active.landPlaysPerTurn = 1 + extraLands;
  active.landPlaysRemaining = active.landPlaysPerTurn;
  // CR 702.40 (Storm), First-Spell-Each-Turn (Radagast), & per-turn telemetry: Reset all turn counters cleanly!
  resetTurnStats(state);
  const turnLandAnchor = getStablePlayerTagAnchor(state, active.id);
  if (turnLandAnchor) {
    setInternalTag(turnLandAnchor, `upkeep_index_t${state.turnNumber}`, '1');
  }
  if (turnLandAnchor) {
    setInternalTag(turnLandAnchor, `board_extra_lands_t${state.turnNumber}`, String(extraLands));
  }

  // Immediately advance from Untap -> Upkeep
  setStep(state, 'upkeep');
  state.priorityPlayerIndex = state.activePlayerIndex;
  if (!fullManual) {
    pushVanishingUpkeepTriggers(state, active.id, events);
    fireTriggers(state, 'upkeep', { actorPlayerId: active.id }, events);
    runStateBasedActions(state, events, (deadId, deadCtrl) =>
      fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
    );
  }
}

/** CR 702.63a Vanishing: At the beginning of your upkeep, if a Vanishing permanent has a time counter, remove one (sac when last removed). */
function pushVanishingUpkeepTriggers(state: GameState, activePlayerId: string, events: string[]): void {
  const vanLayerMap =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
  for (const bfId of [...state.zones.battlefield]) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== activePlayerId) continue;
    if (vanLayerMap?.[bfId]?.abilitiesRemoved) continue;
    if ((perm.counters['time'] ?? 0) <= 0) continue;
    const rawOracle = getActiveFaceOracleText(perm).replace(/\([^)]*\)/g, '');
    const hasVanishingKw = rawOracle
      .split(/\r?\n/)
      .map((l) => l.trim())
      .some(
        (l) =>
          !/\b(?:have|has|gain|gains|get|gets|lose|loses|with)\b/i.test(l) &&
          /(?:^|,)\s*vanishing(?:\s+\d+)?(?:\s*$|\s*,|\s*\.)/i.test(l)
      );
    if (!hasVanishingKw) continue;
    // Avoid duplicating cards that already have an explicit compiled `v4:vanishing_upkeep` trigger (e.g. Deep Forest Hermit)
    const alreadyHasScripted = compileCard(perm.card).effects.some(
      (e) =>
        e.timing === 'triggered' &&
        e.trigger === 'upkeep' &&
        e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:vanishing_upkeep')
    );
    if (alreadyHasScripted) continue;
    if (state.stack.length <= 40) {
      state.stack.push({
        id: `stk_vanish_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
        kind: 'triggered_ability',
        sourceInstanceId: bfId,
        controllerId: activePlayerId,
        cardName: perm.card.name,
        card: perm.card,
        abilityText: `Vanishing — Remove a time counter from ${perm.card.name}. If the last one is removed, sacrifice it.`,
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [
          {
            id: `vanishing_upkeep_${bfId}`,
            timing: 'triggered',
            trigger: 'upkeep',
            actions: [{ type: 'scripted_handler', scriptId: 'v4:vanishing_upkeep' }],
            description: `Vanishing — Remove a time counter from ${perm.card.name}.`,
            tier: 'scripted',
          },
        ],
        createdAtTurn: state.turnNumber,
      });
      events.push(`Vanishing upkeep trigger for ${perm.card.name} goes on the stack.`);
    }
  }
}

/** Finish cleanup step (after any required discard down to 7) and advance to the next player's turn. */
function completeCleanupAndStartNextTurn(state: GameState, events: string[]): void {
  const fullManual = isFullManualMode(state);

  // Clear marked damage (except Ancient Adamantoise!), until-end-of-turn buffs/keywords, and (in auto mode) temporary control steals
  const cleanupLayerMap = !fullManual && hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst) continue;
    const keepsDamageThroughCleanup =
      !fullManual &&
      !inst.faceDown &&
      !cleanupLayerMap?.[id]?.abilitiesRemoved &&
      inst.card.name.trim().toLowerCase() === 'ancient adamantoise';
    if (!keepsDamageThroughCleanup) {
      inst.damageMarked = 0;
    }
    inst.tempPowerMod = 0;
    inst.tempToughnessMod = 0;
    inst.tempGrantedKeywords = [];
    expireManualCharacteristicOverridesForTurn(inst, state.turnNumber);
    removeInternalTag(inst, 'deathtouch_damaged');
    clearCreatureDamagedByTags(inst);
    const clearSubEot = getInternalTagValue(inst, 'clear_granted_subtypes_eot');
    if (clearSubEot !== null) {
      const existingSubs = getInternalTagValue(inst, 'granted_subtypes');
      if (existingSubs) {
        const toRemove = new Set(clearSubEot.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
        const kept = existingSubs
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s && !toRemove.has(s.toLowerCase()));
        if (kept.length > 0) setInternalTag(inst, 'granted_subtypes', kept.join(','));
        else removeInternalTag(inst, 'granted_subtypes');
      }
      removeInternalTag(inst, 'clear_granted_subtypes_eot');
    }
    removeInternalTag(inst, 'unblockable_eot');
    removeInternalTag(inst, 'cant_block_eot');
    removeInternalTag(inst, 'dealt_first_strike_damage');
    removeInternalTag(inst, 'liquimetal_artifact_turn');
    removeInternalTag(inst, 'polymorphists_jest_turn');
    removeInternalTag(inst, 'color_override_eot');
    removeInternalTag(inst, 'distorting_lens_color');
    removeInternalTag(inst, 'touch_of_darkness_turn');
    removeInternalTag(inst, 'berserk_destroy_turn');
    removeInternalTag(inst, 'attacked_this_turn');
    removeInternalTag(inst, 'nonflying_cant_block_turn');
    removeInternalTag(inst, 'obscuring_haze_turn');
    removeInternalTag(inst, 'galadhrim_ambush_turn');
    removeInternalTag(inst, 'comeuppance_turn');
    removeInternalTag(inst, 'judgment_of_alexander_turn');
    removeInternalTag(inst, 'opps_cant_cast_turn');
    removeInternalTag(inst, 'mirror_strike_turn');
    removeInternalTag(inst, 'strength_of_will_turn');
    removeInternalTag(inst, 'persist_eot');
    removeInternalTag(inst, 'animated_land_eot');
    removeInternalTag(inst, 'animated_creature_turn');
    removeInternalTag(inst, 'saddled_turn');
    removeInternalTag(inst, 'mirri_single_blocker_turn');
    removeInternalTag(inst, 'abilities_removed_eot');
    removeInternalTag(inst, 'mana_once_used_turn');
    removeInternalTag(inst, 'sorceress_queen_eot');
    removeInternalTag(inst, 'pupu_base_pow_eot');
    removeInternalTag(inst, 'shadow_dragon_eot');
    removeInternalTag(inst, 'weeping_angel_not_creature_eot');
    removeInternalTag(inst, 'selfless_squire_fog_turn');
    removeInternalTagsByPrefix(inst, 'rose_room_res_t');
    removeInternalTagsByPrefix(inst, 'teething_wurmlet_res_t');
    removeInternalTagsByPrefix(inst, 'act_once_');
    // Revert temporary Shifting Woodland / Cursed Mirror copy at cleanup
    if (
      getInternalTagValue(inst, 'shifting_woodland_eot_turn') !== null ||
      getInternalTagValue(inst, 'cursed_mirror_copy_turn') !== null
    ) {
      delete inst.counters['__sakashima_clone_active'];
      removeInternalTag(inst, 'shifting_woodland_eot_turn');
      removeInternalTag(inst, 'cursed_mirror_copy_turn');
      removeInternalTag(inst, 'nonlegendary_copy');
      removeInternalTag(inst, 'clone_card_types');
      removeInternalTag(inst, 'clone_subtypes');
      removeInternalTag(inst, 'clone_is_legendary');
      removeInternalTag(inst, 'sakashima_copy_type');
      removeInternalTag(inst, 'sakashima_copy_legendary');
      removeInternalTag(inst, 'sakashima_copy_colors');
      removeInternalTag(inst, 'sakashima_copy_name');
      removeInternalTag(inst, 'sakashima_copy_source_id');
      removeInternalTag(inst, 'sakashima_copy_pow');
      removeInternalTag(inst, 'sakashima_copy_tgh');
      removeInternalTag(inst, 'sakashima_copy_kws');
    }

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

  // Also clean up turn-scoped tags that may reside on off-battlefield stable player anchors
  // AND expire Single Combat ("until the end of your next turn") at the END of caster's NEXT turn!
  const endingActivePlayer = state.players[state.activePlayerIndex];
  for (const cid in state.cards) {
    const cInst = state.cards[cid];
    if (!cInst?.notes) continue;
    if (cInst.notes?.includes('__galadhrim_ambush_turn:')) removeInternalTag(cInst, 'galadhrim_ambush_turn');
    if (cInst.notes?.includes('__comeuppance_turn:')) removeInternalTag(cInst, 'comeuppance_turn');
    if (cInst.notes?.includes('__judgment_of_alexander_turn:')) removeInternalTag(cInst, 'judgment_of_alexander_turn');
    if (cInst.notes?.includes('__obscuring_haze_turn:')) removeInternalTag(cInst, 'obscuring_haze_turn');
    if (cInst.notes?.includes('__opps_cant_cast_turn:')) removeInternalTag(cInst, 'opps_cant_cast_turn');
    if (cInst.notes?.includes('__mirror_strike_turn:')) removeInternalTag(cInst, 'mirror_strike_turn');
    if (cInst.notes?.includes('__next_spell_uncounterable_turn:')) removeInternalTag(cInst, 'next_spell_uncounterable_turn');
    if (cInst.notes?.includes('__miracle_eligible_turn:')) removeInternalTag(cInst, 'miracle_eligible_turn');
    if (cInst.notes?.includes('__mirri_single_blocker_turn:')) removeInternalTag(cInst, 'mirri_single_blocker_turn');
    if (cInst.notes?.includes('__player_cant_cast_turn:')) removeInternalTag(cInst, 'player_cant_cast_turn');
    if (cInst.notes?.includes('__opps_must_block_turn:')) removeInternalTag(cInst, 'opps_must_block_turn');
    if (cInst.notes?.includes('__surge_to_victory:')) removeInternalTag(cInst, 'surge_to_victory');
    if (cInst.notes?.includes('__prevent_all_dmg_player_turn:')) removeInternalTag(cInst, 'prevent_all_dmg_player_turn');
    if (cInst.notes?.includes('__prevent_combat_dmg_player_pws_turn:')) removeInternalTag(cInst, 'prevent_combat_dmg_player_pws_turn');
    if (cInst.notes?.includes('__locke_castable:')) removeInternalTag(cInst, 'locke_castable');
    if (cInst.notes?.includes('__abilities_removed_eot:')) removeInternalTag(cInst, 'abilities_removed_eot');
    if (cInst.notes?.includes('__indestructible_eot:')) removeInternalTag(cInst, 'indestructible_eot');
    if (cInst.notes?.includes('__end_blaze_watch:')) removeInternalTag(cInst, 'end_blaze_watch');
    if (cInst.notes?.includes('__fomo_triggered_turn:')) removeInternalTag(cInst, 'fomo_triggered_turn');
    if (cInst.notes?.includes('__fomo_atk_t')) removeInternalTagsByPrefix(cInst, 'fomo_atk_t');
    if (cInst.notes?.includes('__crime_used_t')) removeInternalTagsByPrefix(cInst, 'crime_used_t');
    if (cInst.notes?.includes('__deep_gnome_t')) removeInternalTagsByPrefix(cInst, 'deep_gnome_t');
    if (cInst.notes?.includes('__harvestrite_res_t')) removeInternalTagsByPrefix(cInst, 'harvestrite_res_t');
    if (cInst.notes?.includes('__noncombat_dmg_t')) removeInternalTagsByPrefix(cInst, 'noncombat_dmg_t');
    if (cInst.notes?.includes('__locke_cast_used_')) removeInternalTagsByPrefix(cInst, 'locke_cast_used_');
    if (cInst.counters?.['__temp_kw_turn'] !== undefined) delete cInst.counters['__temp_kw_turn'];
    if (cInst.counters?.['__temp_kw_seq'] !== undefined) delete cInst.counters['__temp_kw_seq'];
    if (cInst.notes?.includes('__selfless_squire_fog_turn:')) removeInternalTag(cInst, 'selfless_squire_fog_turn');
    if (cInst.notes?.includes('__sorceress_queen_eot:')) removeInternalTag(cInst, 'sorceress_queen_eot');
    if (cInst.notes?.includes('__pupu_base_pow_eot:')) removeInternalTag(cInst, 'pupu_base_pow_eot');
    if (cInst.notes?.includes('__shadow_dragon_eot:')) removeInternalTag(cInst, 'shadow_dragon_eot');
    if (cInst.notes?.includes('__weeping_angel_not_creature_eot:')) removeInternalTag(cInst, 'weeping_angel_not_creature_eot');
    if (cInst.notes?.includes('__color_override_eot:')) removeInternalTag(cInst, 'color_override_eot');
    if (cInst.notes?.includes('__harmonize_eot:')) removeInternalTag(cInst, 'harmonize_eot');
    if (cInst.notes?.includes('__rose_room_res_t')) removeInternalTagsByPrefix(cInst, 'rose_room_res_t');
    if (cInst.notes?.includes('__teething_wurmlet_res_t')) removeInternalTagsByPrefix(cInst, 'teething_wurmlet_res_t');
    if (endingActivePlayer && cInst.notes?.includes('__prosper_exiled_by:')) {
      const prVal = getInternalTagValue(cInst, 'prosper_exiled_by') ?? '';
      const [prCtrl, prTurnStr] = prVal.includes('@') ? prVal.split('@') : [prVal, '0'];
      const prExiledTurn = parseInt(prTurnStr ?? '0', 10) || 0;
      if (prCtrl === endingActivePlayer.id && state.turnNumber > prExiledTurn) {
        removeInternalTag(cInst, 'prosper_exiled_by');
      }
    }
    if (endingActivePlayer && cInst.notes?.includes('__cant_cast_creature_pw_until:')) {
      const scVal = getInternalTagValue(cInst, 'cant_cast_creature_pw_until') ?? '';
      const [scCaster, scTurnStr] = scVal.includes('@') ? scVal.split('@') : [scVal, '0'];
      const scCastTurn = parseInt(scTurnStr ?? '0', 10) || 0;
      if (scCaster === endingActivePlayer.id && state.turnNumber > scCastTurn) {
        removeInternalTag(cInst, 'cant_cast_creature_pw_until');
      }
    }
  }

  if (!fullManual) {
    // CR 702.35a Madness: any exiled Madness card that wasn't cast this turn moves to its owner's graveyard during cleanup
    for (const exId of [...state.zones.exile]) {
      const exCard = state.cards[exId];
      if (!exCard || exCard.zone !== 'exile') continue;
      if (getInternalTagValue(exCard, 'madness_castable_turn') !== null) {
        removeInternalTag(exCard, 'madness_castable_turn');
        removeInternalTag(exCard, 'madness_owner');
        moveCardToZone(state, exId, 'graveyard', { events });
        events.push(`${exCard.card.name} was not cast via Madness and moves from exile to its owner's graveyard.`);
      }
    }
    emptyAllManaPools(state, { isCleanup: true });
  }
  state.combat = { active: false, attackers: [], blockers: [], damageAssigned: false };

  if (!fullManual) {
    runStateBasedActions(state, events, (deadId, deadCtrl) =>
      fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
    );
    if (state.status === 'finished') return;
  }

  // Trouble in Pairs: "If an opponent would begin an extra turn, that player skips that turn instead."
  const isExtraTurnSkippedByTroubleInPairs = (candidatePlayerId: string): boolean => {
    if (fullManual) return false;
    const lm = boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    return state.zones.battlefield.some((bid) => {
      const bp = state.cards[bid];
      if (!bp || isPhasedOut(bp) || bp.faceDown || bp.controllerId === candidatePlayerId) return false;
      if (lm?.[bid]?.abilitiesRemoved) return false;
      return (lm?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase() === 'trouble in pairs';
    });
  };

  // Check manual extraTurnQueue first (FIFO), then granted auto extra turns
  let extraTurnPlayerIdx = -1;
  if (state.extraTurnQueue && state.extraTurnQueue.length > 0) {
    while (state.extraTurnQueue.length > 0) {
      const queuedId = state.extraTurnQueue.shift()!;
      const idx = state.players.findIndex((pl) => pl.id === queuedId && !pl.eliminated);
      if (idx !== -1) {
        const p = state.players[idx];
        if (isExtraTurnSkippedByTroubleInPairs(p.id)) {
          const skipMsg = `Trouble in Pairs causes ${p.name} to skip their extra turn!`;
          events.push(skipMsg);
          appendLog(state, 'ability', skipMsg, { actorPlayerId: p.id, cardName: 'Trouble in Pairs' });
          continue;
        }
        extraTurnPlayerIdx = idx;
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
          if (isExtraTurnSkippedByTroubleInPairs(p.id)) {
            const skipMsg = `Trouble in Pairs causes ${p.name} to skip their extra turn!`;
            events.push(skipMsg);
            appendLog(state, 'ability', skipMsg, { actorPlayerId: p.id, cardName: 'Trouble in Pairs' });
            continue;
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
    emptyAllManaPools(state, {
      isEndOfCombat: state.step === 'end_of_combat',
      isCleanup: state.step === 'cleanup',
    });
  }
  const active = state.players[state.activePlayerIndex];

  switch (state.step) {
    case 'untap': {
      setStep(state, 'upkeep');
      state.priorityPlayerIndex = state.activePlayerIndex;
      if (!fullManual && active) {
        pushVanishingUpkeepTriggers(state, active.id, events);
        // CR 725.2: At the beginning of the upkeep of the player who has the initiative, that player ventures into Undercity!
        if (!active.eliminated && getInitiativePlayerId(state) === active.id) {
          takeInitiativeForPlayer(state, active.id, events, {
            drawCards: drawCardsForPlayer,
            fireTrigger: fireTriggers,
          });
        }
        fireTriggers(state, 'upkeep', { actorPlayerId: active.id }, events);
      }
      break;
    }

    case 'upkeep': {
      // Paradox Haze: additional upkeep step(s) before advancing to draw step!
      if (!fullManual && active && !active.eliminated) {
        const upkAnchor = getStablePlayerTagAnchor(state, active.id);
        const extraUpkKey = `extra_upkeeps_t${state.turnNumber}`;
        const extraUpk = upkAnchor ? parseInt(getInternalTagValue(upkAnchor, extraUpkKey) ?? '0', 10) || 0 : 0;
        if (upkAnchor && extraUpk > 0) {
          setInternalTag(upkAnchor, extraUpkKey, String(extraUpk - 1));
          const upkIdxKey = `upkeep_index_t${state.turnNumber}`;
          const curUpkIdx = parseInt(getInternalTagValue(upkAnchor, upkIdxKey) ?? '1', 10) || 1;
          setInternalTag(upkAnchor, upkIdxKey, String(curUpkIdx + 1));
          setStep(state, 'upkeep');
          state.priorityPlayerIndex = state.activePlayerIndex;
          const msg = `${active.name} begins an additional upkeep step (Paradox Haze).`;
          events.push(msg);
          appendLog(state, 'turn', msg, { actorPlayerId: active.id, cardName: 'Paradox Haze' });
          pushVanishingUpkeepTriggers(state, active.id, events);
          if (getInitiativePlayerId(state) === active.id) {
            takeInitiativeForPlayer(state, active.id, events, {
              drawCards: drawCardsForPlayer,
              fireTrigger: fireTriggers,
            });
          }
          fireTriggers(state, 'upkeep', { actorPlayerId: active.id }, events);
          break;
        }
      }
      setStep(state, 'draw');
      state.priorityPlayerIndex = state.activePlayerIndex;
      if (!fullManual) {
        // Commander Rule 103.8c: In 1v1 (2 players), starting player skips Turn 1 draw;
        // in 3+ player Commander pods and Solo Goldfish (1 player), starting player draws on Turn 1.
        const skipFirstTurnDraw = state.turnNumber === 1 && state.players.length === 2;
        const drawStepLayerMap = boardMayHaveAbilityRemoval(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const hasSolitaryConfinement = Boolean(
          active &&
            state.zones.battlefield.some((bfId) => {
              const p = state.cards[bfId];
              if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== active.id) return false;
              if (drawStepLayerMap?.[bfId]?.abilitiesRemoved) return false;
              return (drawStepLayerMap?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase() === 'solitary confinement';
            })
        );
        if (active && !active.eliminated && !skipFirstTurnDraw && !hasSolitaryConfinement) {
          drawCardsForPlayer(state, active.id, 1, events, false, true);
        } else if (hasSolitaryConfinement && active) {
          events.push(`${active.name} skips their draw step (Solitary Confinement).`);
        }
        // CR 614.10: When the draw step itself is skipped (Solitary Confinement), draw_step triggers NEVER fire!
        if (active && !active.eliminated && !hasSolitaryConfinement) {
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
        const sagaLayerMap =
          hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
        for (const bfId of [...state.zones.battlefield]) {
          const saga = state.cards[bfId];
          if (!saga || isPhasedOut(saga) || saga.faceDown || saga.controllerId !== active.id) continue;
          if (sagaLayerMap?.[bfId]?.abilitiesRemoved) continue;
          // Skip transformed back faces (e.g. Reflection of Kiki-Jiki is no longer a Saga!)
          if (saga.activeFaceIndex === 1) continue;
          const activeFaceType =
            saga.activeFaceIndex !== undefined && saga.card.cardFaces?.[saga.activeFaceIndex]?.typeLine
              ? saga.card.cardFaces[saga.activeFaceIndex].typeLine
              : saga.card.typeLine;
          if (!activeFaceType.toLowerCase().includes('saga')) continue;
          const nextLore = (saga.counters['lore'] ?? 0) + 1;
          saga.counters['lore'] = nextLore;
          const sagaEpoch = getInternalTagValue(saga, 'valigarmanda_epoch') ?? '0';
          const compiled = compileCard(saga.card);
          const chapterEffs = compiled.effects.filter(
            (e) =>
              e.id.startsWith(`saga_ch_${nextLore}`) ||
              e.id.includes(`_ch${nextLore}_`) ||
              (nextLore === 1 && (e.id.includes('_ch1_2_') || e.id.includes('_ch_1_2_'))) ||
              (nextLore === 2 && (e.id.includes('_ch1_2_') || e.id.includes('_ch_1_2_'))) ||
              (nextLore === 2 && (e.id.includes('_ch2_3_') || e.id.includes('_ch_2_3_'))) ||
              (nextLore === 3 && (e.id.includes('_ch2_3_') || e.id.includes('_ch_2_3_'))) ||
              (nextLore === 3 && (e.id.includes('_ch3_4_') || e.id.includes('_ch_3_4_'))) ||
              (nextLore === 4 && (e.id.includes('_ch3_4_') || e.id.includes('_ch_3_4_')))
          );
          for (const eff of chapterEffs) {
            const boundEff: CompiledCardEffect = {
              ...eff,
              actions: eff.actions.map((act) =>
                act.type === 'scripted_handler' &&
                (act.scriptId === 'v4:f3_valigarmanda_ch1' || act.scriptId === 'v4:f3_valigarmanda_ch234')
                  ? { ...act, scriptId: `${act.scriptId}:${sagaEpoch}` }
                  : act
              ),
            };
            state.stack.push({
              id: `stk_saga_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
              kind: 'triggered_ability',
              sourceInstanceId: bfId,
              controllerId: active.id,
              cardName: saga.card.name,
              card: saga.card,
              abilityText: boundEff.description,
              targets: [],
              xValue: nextLore,
              automationTier: boundEff.tier,
              compiledEffects: [boundEff],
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
            moveCardToZone(state, bfId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl, prevFace) =>
                fireTriggers(
                  state,
                  'dies',
                  { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                  events
                ),
            });
            fireTriggers(state, 'sacrifice', { sourceInstanceId: bfId, actorPlayerId: active.id }, events);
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
        // Legion's Initiative delayed return: return creatures exiled by Legion's Initiative at the beginning of the next combat!
        for (const exId of [...state.zones.exile]) {
          const exCard = state.cards[exId];
          if (!exCard) continue;
          const retOwner = getInternalTagValue(exCard, 'legions_return_next_combat');
          if (!retOwner) continue;
          removeInternalTag(exCard, 'legions_return_next_combat');
          exCard.controllerId = retOwner;
          const enterTapped = evaluateEnteredTapped(state, exId).entersTapped;
          moveCardToZone(state, exId, 'battlefield', {
            toOwnerId: retOwner,
            tapped: enterTapped,
            events,
            onEnteredBattlefield: (enteredId) =>
              fireTriggers(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: retOwner }, events),
          });
          exCard.tempGrantedKeywords = Array.from(new Set([...(exCard.tempGrantedKeywords ?? []), 'Haste']));
          const retMsg = `Legion's Initiative returns ${exCard.card.name} to the battlefield with haste.`;
          events.push(retMsg);
          appendLog(state, 'zone', retMsg, { actorPlayerId: retOwner, cardName: exCard.card.name });
        }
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
        if (active) {
          const senuAnchor = getStablePlayerTagAnchor(state, active.id);
          if (senuAnchor) removeInternalTag(senuAnchor, 'senu_checked_combat');
        }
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
      // CR 702.147a Decayed: "When it attacks, sacrifice it at end of combat."
      if (!fullManual && state.combat.attackers.length > 0) {
        const decayedLm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        for (const atk of [...state.combat.attackers]) {
          const atkInst = state.cards[atk.attackerId];
          if (!atkInst || atkInst.zone !== 'battlefield' || isPhasedOut(atkInst)) continue;
          const kws = getEffectiveKeywords(state, atkInst.instanceId, decayedLm);
          if (hasKeyword(kws, 'decayed')) {
            const sacCtrl = atkInst.controllerId;
            moveCardToZone(state, atkInst.instanceId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl, prevFace) =>
                fireTriggers(
                  state,
                  'dies',
                  { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                  events
                ),
            });
            fireTriggers(state, 'sacrifice', { sourceInstanceId: atkInst.instanceId, actorPlayerId: sacCtrl }, events);
            events.push(`${atkInst.card.name} is sacrificed at end of combat (Decayed).`);
          }
        }
      }
      for (const id of state.zones.battlefield) {
        const inst = state.cards[id];
        if (inst) removeInternalTag(inst, 'dealt_first_strike_damage');
      }
      for (const cid in state.cards) {
        const inst = state.cards[cid];
        if (inst.notes?.includes('__mirri_single_blocker_turn:')) {
          removeInternalTag(inst, 'mirri_single_blocker_turn');
        }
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
        // Exile or sacrifice any tokens/permanents tagged `exile_at_end_step` or `sac_at_end_step` (e.g. Valduk, Mobilize, delayed_sac_eot!)
        const isTagDueThisEndStep = (rawTurn: string | null): boolean => {
          if (rawTurn === null) return false;
          if (rawTurn === '1' || rawTurn === 'true') return true;
          const tNum = parseInt(rawTurn, 10);
          return !Number.isNaN(tNum) && tNum <= state.turnNumber;
        };
        for (const bfId of [...state.zones.battlefield]) {
          const perm = state.cards[bfId];
          if (!perm || isPhasedOut(perm)) continue;
          const eotTag = getInternalTagValue(perm, 'exile_at_end_step');
          if (isTagDueThisEndStep(eotTag)) {
            moveCardToZone(state, bfId, 'exile', { events });
            const exMsg = `${perm.card.name} is exiled at the beginning of the end step.`;
            events.push(exMsg);
            appendLog(state, 'zone', exMsg, { actorPlayerId: perm.controllerId, cardName: perm.card.name });
            continue;
          }
          // CR 702.109a Dash: return to owner's hand at the beginning of the next end step
          const dashReturnTag = getInternalTagValue(perm, 'return_to_hand_at_end_step');
          if (isTagDueThisEndStep(dashReturnTag)) {
            removeInternalTag(perm, 'return_to_hand_at_end_step');
            moveCardToZone(state, bfId, 'hand', { events });
            const dashMsg = `${perm.card.name} returns to its owner's hand at the beginning of the end step (Dash).`;
            events.push(dashMsg);
            appendLog(state, 'zone', dashMsg, { actorPlayerId: perm.controllerId, cardName: perm.card.name });
            continue;
          }
          const sacTag = getInternalTagValue(perm, 'sac_at_end_step');
          if (isTagDueThisEndStep(sacTag)) {
            const sacCtrl = perm.controllerId;
            moveCardToZone(state, bfId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl, prevFace) =>
                fireTriggers(
                  state,
                  'dies',
                  { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                  events
                ),
            });
            fireTriggers(state, 'sacrifice', { sourceInstanceId: bfId, actorPlayerId: sacCtrl }, events);
            const sacMsg = `${perm.card.name} is sacrificed at the beginning of the end step.`;
            events.push(sacMsg);
            appendLog(state, 'zone', sacMsg, { actorPlayerId: sacCtrl, cardName: perm.card.name });
          }
          // Berserk: "At the beginning of the next end step, destroy that creature if it attacked this turn."
          if (
            perm.zone === 'battlefield' &&
            getInternalTagValue(perm, 'berserk_destroy_turn') === String(state.turnNumber) &&
            getInternalTagValue(perm, 'attacked_this_turn') === String(state.turnNumber)
          ) {
            removeInternalTag(perm, 'berserk_destroy_turn');
            const kws = getEffectiveKeywords(state, bfId);
            if (
              !hasKeyword(kws, 'indestructible') &&
              !tryApplyUmbraArmor(state, bfId, events, (deadId, deadCtrl, prevFace) =>
                fireTriggers(
                  state,
                  'dies',
                  { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                  events
                )
              )
            ) {
              moveCardToZone(state, bfId, 'graveyard', {
                events,
                onDied: (deadId, deadCtrl, prevFace) =>
                  fireTriggers(
                    state,
                    'dies',
                    { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                    events
                  ),
              });
              events.push(`${perm.card.name} is destroyed at the beginning of the end step (Berserk).`);
            }
          }
        }
        // Return any exiled cards tagged `return_at_end_step` (e.g. Eerie Interlude, Waterbender's Restoration delayed blink!)
        for (const exId of [...state.zones.exile]) {
          const exCard = state.cards[exId];
          if (!exCard || exCard.zone !== 'exile') continue;
          const retTag = getInternalTagValue(exCard, 'return_at_end_step');
          if (!retTag) continue;
          const [retTurn, retCtrlRaw, retTapRaw] = retTag.split(':');
          if (isTagDueThisEndStep(retTurn)) {
            removeInternalTag(exCard, 'return_at_end_step');
            const targetCtrl = retCtrlRaw && state.players.some((p) => p.id === retCtrlRaw && !p.eliminated)
              ? retCtrlRaw
              : exCard.ownerId;
            exCard.controllerId = targetCtrl;
            const forceTapped = retTapRaw === 'tapped';
            const enterTapped = forceTapped || evaluateEnteredTapped(state, exId).entersTapped;
            exCard.tapped = enterTapped;
            exCard.summoningSick = isCreature(exCard.card);
            exCard.enteredBattlefieldTurn = state.turnNumber;
            moveCardToZone(state, exId, 'battlefield', { tapped: enterTapped, events });
            const retMsg = `${exCard.card.name} returns from exile to the battlefield${enterTapped ? ' tapped' : ''} at the beginning of the end step.`;
            events.push(retMsg);
            appendLog(state, 'zone', retMsg, { actorPlayerId: targetCtrl, cardName: exCard.card.name, instanceId: exId });
            fireTriggers(state, 'etb', { sourceInstanceId: exId, actorPlayerId: targetCtrl }, events);
          }
        }
        // Delayed Grave Betrayal returns: return exact marked creature cards still in ANY graveyard under controller's control!
        for (const pl of state.players) {
          for (const gid of [...(state.zones.graveyards[pl.id] ?? [])]) {
            const gCard = state.cards[gid];
            if (!gCard || gCard.zone !== 'graveyard' || gCard.isToken) continue;
            const gbVal = getInternalTagValue(gCard, 'grave_betrayal_pending');
            if (!gbVal) continue;
            removeInternalTag(gCard, 'grave_betrayal_pending');
            const gbCtrlId = gbVal.split('@')[0];
            const gbCtrl = state.players.find((p) => p.id === gbCtrlId && !p.eliminated);
            if (!gbCtrl) continue;
            moveCardToZone(state, gid, 'battlefield', {
              toOwnerId: gbCtrl.id,
              events,
              onEnteredBattlefield: (entId) =>
                fireTriggers(state, 'etb', { sourceInstanceId: entId, actorPlayerId: gbCtrl.id }, events),
            });
            if (state.cards[gid]?.zone === 'battlefield') {
              const cRep = applyCounterReplacements(state, gid, '+1/+1', 1, 'etb', { actingPlayerId: gbCtrl.id });
              if (cRep.finalAmount > 0) {
                gCard.counters['+1/+1'] = (gCard.counters['+1/+1'] ?? 0) + cRep.finalAmount;
              }
              setInternalTag(gCard, 'grave_betrayal_zombie', '1');
              events.push(`Grave Betrayal returns ${gCard.card.name} under ${gbCtrl.name}'s control as a black Zombie with a +1/+1 counter.`);
            }
          }
        }
        // Delayed Liesa, Forgotten Archangel end-step returns: return marked nontoken creature cards to owners' hands!
        for (const pl of state.players) {
          for (const gid of [...(state.zones.graveyards[pl.id] ?? [])]) {
            const gCard = state.cards[gid];
            if (!gCard || gCard.zone !== 'graveyard' || gCard.isToken) continue;
            if (getInternalTagValue(gCard, 'liesa_return_end_step') !== '1') continue;
            removeInternalTag(gCard, 'liesa_return_end_step');
            moveCardToZone(state, gid, 'hand', { toOwnerId: gCard.ownerId, events });
            events.push(`Liesa, Forgotten Archangel returns ${gCard.card.name} to its owner's hand.`);
          }
        }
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
  return handIds.some((id) => canActivateCycling(state, playerId, id) || canActivateTransmute(state, playerId, id));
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
    // CR 509.1h: Once all living attacked defenders have finished declaring blockers, fire Senu unblocked-legendary triggers!
    const attackedIds = new Set(state.combat.attackers.map((a) => a.defendingPlayerId));
    const allDefendersDone = state.players.every(
      (p) => p.eliminated || !attackedIds.has(p.id) || hasDefenderDeclaredBlockers(state, p.id)
    );
    if (allDefendersDone && fireSenuExileUnblockedTriggers(state, events) > 0) {
      state.passedPriorityPlayerIds = [];
      state.priorityPlayerIndex = state.activePlayerIndex;
      return { manualAssistNeeded };
    }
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
      let defenderAutoPassedBlockers = false;
      if (
        state.step === 'declare_blockers' &&
        state.stack.length === 0 &&
        state.combat.attackers.some((a) => a.defendingPlayerId === nextPlayer.id) &&
        !hasDefenderDeclaredBlockers(state, nextPlayer.id)
      ) {
        const msg = `${nextPlayer.name} declares no blockers.`;
        events.push(msg);
        appendLog(state, 'combat', msg, { actorPlayerId: nextPlayer.id });
        defenderAutoPassedBlockers = true;
      }
      state.passedPriorityPlayerIds.push(nextPlayer.id);
      if (
        defenderAutoPassedBlockers &&
        state.combat.attackers.every((a) => hasDefenderDeclaredBlockers(state, a.defendingPlayerId)) &&
        fireSenuExileUnblockedTriggers(state, events) > 0
      ) {
        state.passedPriorityPlayerIds = [];
        state.priorityPlayerIndex = state.activePlayerIndex;
        break;
      }
      continue;
    }

    break;
  }

  return { manualAssistNeeded };
}

function applyReducerPlayerDamage(
  state: GameState,
  sourceInst: CardInstance,
  player: PlayerState,
  amount: number,
  events: string[]
): void {
  const dmgRep = applyDamageReplacements(
    state,
    sourceInst.instanceId,
    { kind: 'player', id: player.id },
    amount,
    false
  );
  if (dmgRep.vigorTargetId && dmgRep.vigorCounterCount && dmgRep.vigorCounterCount > 0) {
    const vt = state.cards[dmgRep.vigorTargetId];
    if (vt && vt.zone === 'battlefield') {
      const cRep = applyCounterReplacements(state, vt.instanceId, '+1/+1', dmgRep.vigorCounterCount, 'effect');
      if (cRep.finalAmount > 0) {
        vt.counters['+1/+1'] = (vt.counters['+1/+1'] ?? 0) + cRep.finalAmount;
        fireTriggers(state, 'counters_put', { sourceInstanceId: vt.instanceId, actorPlayerId: vt.controllerId, counterType: '+1/+1' }, events);
      }
    }
    return;
  }
  if (dmgRep.prevented || dmgRep.finalAmount <= 0) {
    if (dmgRep.nineLivesId) {
      applyNineLivesPreventCounter(state, dmgRep.nineLivesId, events);
    }
    if (dmgRep.prevented && amount > 0) {
      firePreventedPlayerDamageTriggers(state, player.id, amount, events);
    }
    return;
  }
  if (dmgRep.redirectToCreatureId && state.cards[dmgRep.redirectToCreatureId]?.zone === 'battlefield') {
    const redir = state.cards[dmgRep.redirectToCreatureId];
    redir.damageMarked += dmgRep.finalAmount;
    if (hasKeyword(getEffectiveKeywords(state, sourceInst.instanceId), 'deathtouch')) {
      setInternalTag(redir, 'deathtouch_damaged', '1');
    }
    events.push(`${sourceInst.card.name}'s ${dmgRep.finalAmount} damage to ${player.name} is redirected to ${redir.card.name}.`);
    return;
  }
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
  fireSunDropletDamageTriggers(state, player.id, dmgRep.finalAmount, events);
  events.push(`${sourceInst.card.name} deals ${dmgRep.finalAmount} damage to ${player.name}.`);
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
    const wasUntapped = !src.tapped;
    src.tapped = true;
    if (wasUntapped && !isFullManualMode(state) && isActiveCreature(src, state.turnNumber)) {
      fireTapOpponentCreatureTriggers(state, player.id, src.instanceId, events);
    }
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
      applyReducerPlayerDamage(state, src, player, tap.painDamage, events);
    }
    const srcNameLow = src.card.name.trim().toLowerCase();
    if (!src.faceDown) {
      const srcCompiled = compileCard(src.card);
      for (const me of srcCompiled.effects) {
        if (
          me.timing === 'mana_ability' &&
          effectBelongsToActiveFace(src, me, srcCompiled.effects) &&
          /(?:activate\s+(?:only\s+)?once\s+each\s+turn|only\s+once\s+each\s+turn|\bonce\s+each\s+turn\.)/i.test(
            me.description ?? ''
          )
        ) {
          const onceKey = `act_once_${me.id.replace(/[^a-z0-9_]/gi, '')}`;
          setInternalTag(src, onceKey, String(state.turnNumber));
          setInternalTag(src, 'mana_once_used_turn', String(state.turnNumber));
        }
      }
      const srcOracleLines = getActiveFaceOracleText(src).split(/\r?\n/);
      if (
        srcOracleLines.some(
          (l) =>
            /\{T\}[^:]*:\s*Add\s+/i.test(l) &&
            /(?:activate\s+(?:only\s+)?once\s+each\s+turn|only\s+once\s+each\s+turn|\bonce\s+each\s+turn\.)/i.test(l)
        )
      ) {
        setInternalTag(src, 'mana_once_used_turn', String(state.turnNumber));
      }
    }
    if (srcNameLow === 'loot, the pathfinder') {
      setInternalTag(src, 'exhaust_mana_used', '1');
    } else if (srcNameLow.startsWith('ojer pakpatiq') && src.activeFaceIndex === 1 && (src.counters['time'] ?? 0) > 0) {
      src.counters['time'] = Math.max(0, (src.counters['time'] ?? 0) - 1);
      if (src.counters['time'] === 0) delete src.counters['time'];
    } else if (srcNameLow === 'cavern of souls' && tap.color !== 'C') {
      const chosenTribe = getInternalTagValue(src, 'chosen_type');
      const anchor = getStablePlayerTagAnchor(state, player.id);
      if (chosenTribe && anchor) {
        setInternalTag(anchor, `cavern_mana_t${state.turnNumber}`, chosenTribe.toLowerCase());
      }
    }
    fireTriggers(
      state,
      'tap_for_mana',
      { sourceInstanceId: src.instanceId, actorPlayerId: player.id, producedColor: tap.color },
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

  const reconcileEliminatedActorPointers = (): void => {
    if (next.status !== 'playing') return;

    // Clear any pendingChoice belonging to an eliminated player (e.g. Vampiric Tutor life loss killing caster before tutor choice resolves)
    if (next.pendingChoice) {
      const choiceOwner = next.players.find((p) => p.id === next.pendingChoice!.playerId);
      if (!choiceOwner || choiceOwner.eliminated) {
        next.pendingChoice = null;
      }
    }

    // If the active player was eliminated mid-turn (e.g. lethal painland/life-cost during CAST_SPELL / ACTIVATE_ABILITY / TAP_FOR_MANA),
    // advance cleanly to the next living player's turn (bounded loop in case consecutive upkeep SBAs eliminate another player).
    for (let guard = 0; guard < next.players.length + 1 && next.status === 'playing'; guard++) {
      if (!next.players[next.activePlayerIndex]?.eliminated) break;
      flushAllPendingTriggerOrders(next, events);
      for (const existing of next.stack) {
        preActionStackIds.add(existing.id);
      }
      next.pendingDamageAssignment = undefined;
      next.activePlayerIndex = getNextAlivePlayerIndex(next, next.activePlayerIndex);
      beginNewTurn(next, events);
    }

    // If a non-active priority holder was eliminated mid-action, advance priority to the next living player in APNAP order.
    if (next.status === 'playing' && next.players[next.priorityPlayerIndex]?.eliminated) {
      next.priorityPlayerIndex = getNextAlivePlayerIndex(next, next.priorityPlayerIndex);
    }

    // Re-check pendingChoice in case beginNewTurn's upkeep SBA eliminated someone
    if (next.status === 'playing' && next.pendingChoice) {
      const choiceOwner = next.players.find((p) => p.id === next.pendingChoice!.playerId);
      if (!choiceOwner || choiceOwner.eliminated) {
        next.pendingChoice = null;
      }
    }
  };

  const finish = (manualAssistNeeded?: EngineStepResult['manualAssistNeeded']): EngineStepResult => {
    reconcileEliminatedActorPointers();
    finalizePendingTriggerOrder(next, preActionStackIds, events);
    if (next.status === 'playing') {
      syncActivePlayerLandPlays(next);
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
    }
    if (changes.length > 0) {
      events.push(`${p.name} updated preferences (${changes.join(', ')}).`);
    }
    return finish();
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
        let chainedModalTargetChoice: GameState['pendingChoice'] = null;
        if (stackItem) {
          const targets: TargetRef[] = [];
          for (const selId of selected) {
            const opt = choice.options.find((o) => o.id === selId);
            if (opt?.target) targets.push(opt.target);
          }
          const isChainedModalTarget = choice.id.startsWith('choice_target_m');
          if (isChainedModalTarget) {
            stackItem.targets = [...stackItem.targets, ...targets];
          } else {
            stackItem.targets = targets;
          }
          // Propagate chosen targets onto any Unbound Flourishing copies created without explicit targets
          for (const s of next.stack) {
            if (s.id.startsWith(`${stackItem.id}_unbound_copy_`)) {
              if (isChainedModalTarget) {
                s.targets = [...s.targets, ...targets.map((t) => ({ ...t }))];
              } else if (s.targets.length === 0) {
                s.targets = targets.map((t) => ({ ...t }));
              }
            }
          }
          for (const ref of targets) {
            if (ref.type === 'card' && next.cards[ref.instanceId]?.zone === 'battlefield') {
              fireTriggers(
                next,
                'becomes_target',
                {
                  sourceInstanceId: ref.instanceId,
                  actorPlayerId: choice.playerId,
                  targetingStackItemId: stackItem.id,
                },
                events
              );
            } else if (ref.type === 'player') {
              fireTriggers(
                next,
                'becomes_target',
                {
                  targetPlayerId: ref.playerId,
                  actorPlayerId: choice.playerId,
                  targetingStackItemId: stackItem.id,
                },
                events
              );
            }
          }
          const choiceActor = next.players.find((p) => p.id === choice.playerId);
          if (choiceActor) {
            enforceWardOnTargets(next, choiceActor, targets, stackItem, events, null);
          }
          fireVadmirCrimeTriggers(next, choice.playerId, targets, events);

          // Check for queued subsequent modal target prompts (e.g. Grab the Reins interactive Entwine!)
          if (isChainedModalTarget) {
            const srcCard = next.cards[stackItem.sourceInstanceId];
            const queueKey = `pending_modal_target_kinds_${stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_')}`;
            const rawQueue = srcCard ? getInternalTagValue(srcCard, queueKey) : null;
            if (srcCard && rawQueue) {
              const queue = rawQueue.split(',').map((s) => s.trim()).filter(Boolean) as RequiredTargetKind[];
              const nextReqKind = queue.shift();
              if (queue.length > 0) {
                setInternalTag(srcCard, queueKey, queue.join(','));
              } else {
                removeInternalTag(srcCard, queueKey);
              }
              if (nextReqKind) {
                const nextLegal = getLegalTargetsForKind(
                  next,
                  choice.playerId,
                  nextReqKind,
                  undefined,
                  stackItem.id
                );
                if (nextLegal.length > 0) {
                  chainedModalTargetChoice = {
                    id: `choice_target_m${stackItem.targets.length}_${next.actionSequence}_${next.stack.length}`,
                    kind: 'targeting',
                    playerId: choice.playerId,
                    prompt: `Choose next target for ${stackItem.cardName}`,
                    sourceInstanceId: stackItem.sourceInstanceId,
                    stackItemId: stackItem.id,
                    cardName: stackItem.cardName,
                    minSelections: 1,
                    maxSelections: 1,
                    options: nextLegal.map((t, idx) => ({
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
              }
            }
          }
        }
        next.pendingChoice = chainedModalTargetChoice;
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
        // Guard against stale candidate IDs that left the library before RESOLVE_CHOICE ran:
        // ONLY reorder cards that are STILL present in `lib` with `zone === 'library'` (prevents ZONE_DUPLICATE_CARD / ZONE_PROPERTY_MISMATCH!).
        const liveInLib = new Set<string>();
        for (const id of candidates) {
          const idx = lib.indexOf(id);
          const c = next.cards[id];
          if (idx !== -1 && c && c.zone === 'library') {
            lib.splice(idx, 1);
            liveInLib.add(id);
            c.revealedTo = undefined;
            c.revealedToAll = false;
            c.visibleToPlayerIds = undefined;
            removeInternalTag(c, 'static_top_reveal');
          }
        }
        const liveTopIds = topIds.filter((id) => liveInLib.has(id));
        const liveBottomIds = bottomIds.filter((id) => liveInLib.has(id));
        for (let i = liveTopIds.length - 1; i >= 0; i--) {
          lib.unshift(liveTopIds[i]);
        }
        if (isSurveil) {
          // CR 701.42: Surveil puts rejected cards into graveyard (NOT bottom of library!)
          for (const id of liveBottomIds) {
            moveCardToZone(next, id, 'graveyard', { events });
          }
          events.push(`Surveil complete (${liveTopIds.length} top, ${liveBottomIds.length} graveyard).`);
        } else {
          for (const id of liveBottomIds) {
            lib.push(id);
          }
          events.push(`Scry complete (${liveTopIds.length} top, ${liveBottomIds.length} bottom).`);
          if (liveInLib.size > 0) {
            fireF2ScryTriggers(next, choice.playerId, liveInLib.size, events);
          }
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

        // Execute deferred post-scry/post-surveil impulse exile (e.g. Cait Sith, Fortune Teller: Scry 1, THEN exile top card!)
        const impulseMatch = choice.id.match(/_impulse(\d+)_/);
        if (impulseMatch) {
          const impAmt = parseInt(impulseMatch[1], 10);
          if (impAmt > 0) {
            let exiled = 0;
            for (let i = 0; i < impAmt; i++) {
              const topId = next.zones.libraries[choice.playerId]?.[0];
              if (!topId) break;
              const inst = next.cards[topId];
              moveCardToZone(next, topId, 'exile', { events });
              if (inst && inst.zone === 'exile') {
                setInternalTag(inst, 'impulse_playable', `${choice.playerId}@${next.turnNumber + 1}`);
              }
              exiled++;
            }
            const msg = `${choice.cardName ?? 'Card'} impulse-exiles ${exiled} card(s) (playable until end of turn).`;
            events.push(msg);
            appendLog(next, 'zone', msg, {
              actorPlayerId: choice.playerId,
              cardName: choice.cardName,
            });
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
              if (tappedEval.entersTapped) {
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

        // Pip-Boy 3000 attack triggered modal choice
        if (choice.id.startsWith('choice_pipboy_')) {
          const picked = selected[0];
          const modeIdx = picked === 'mode_0' ? 0 : picked === 'mode_1' ? 1 : 2;
          const srcPip = choice.sourceInstanceId ? next.cards[choice.sourceInstanceId] : undefined;
          next.pendingChoice = null;
          executePipBoyMode(next, choice.playerId, srcPip, modeIdx, events, {
            drawCards: drawCardsForPlayer,
            fireTrigger: (st, cond, ctx, evs) => fireTriggers(st, cond, ctx, evs),
            onTapOpponentCreature: fireTapOpponentCreatureTriggers,
            onNineLivesPrevent: applyNineLivesPreventCounter,
            onSpiritLinkDamage: fireSpiritLinkDamageTriggers,
            onSunDropletDamage: fireSunDropletDamageTriggers,
          });
          break;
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
          const rem = payManaFromPoolForContext(next, pHylda, oneMana, 0, 0);
          if (rem) pHylda.manaPool = rem;
          if (pickedMode === 'mode_0') {
            let hyldaSalt = 0;
            let tokId = `tok_hylda_${next.actionSequence}_${Object.keys(next.cards).length}`;
            while (next.cards[tokId]) {
              hyldaSalt += 1;
              tokId = `tok_hylda_${next.actionSequence}_${Object.keys(next.cards).length}_${hyldaSalt}`;
            }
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
        const queuedModalTargetKinds: RequiredTargetKind[] = [];
        let interactiveEntwinePlan: ReturnType<typeof computeAutoTapPlan> = null;
        let interactiveEntwineCost: ReturnType<typeof parseManaCost> | null = null;
        if (
          stackItem &&
          stackItem.card &&
          modalSpecForChoice &&
          chosenIndices.length === modalSpecForChoice.modes.length &&
          chosenIndices.length > modalSpecForChoice.maxSelections
        ) {
          const altForModal = parseAlternateCosts(stackItem.card.oracleText ?? '');
          if (!altForModal.entwine) {
            return fail(`${stackItem.cardName} allows at most ${modalSpecForChoice.maxSelections} mode(s).`);
          }
          const entwineCost = parseManaCost(altForModal.entwine.cost);
          const srcInstForZone = stackItem.sourceInstanceId ? next.cards[stackItem.sourceInstanceId] : undefined;
          const origZone = (srcInstForZone ? getInternalTagValue(srcInstForZone, 'cast_from_zone') : null) ?? 'hand';
          const entwinePlan = computeAutoTapPlan(
            next,
            choice.playerId,
            entwineCost,
            0,
            0,
            undefined,
            undefined,
            undefined,
            stackItem.card,
            origZone
          );
          if (!entwinePlan) {
            return fail(`Not enough mana to pay Entwine ${altForModal.entwine.cost} for ${stackItem.cardName}.`);
          }
          interactiveEntwinePlan = entwinePlan;
          interactiveEntwineCost = entwineCost;
        }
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
                } else {
                  queuedModalTargetKinds.push(reqSingle);
                }
              }
            }
            const modalCardNameLow = stackItem.card.name.trim().toLowerCase();
            const usesDedicatedScriptedModalForChoice =
              modalCardNameLow === 'pyroblast' ||
              modalCardNameLow === 'grab the reins' ||
              modalCardNameLow === "heliod's intervention" ||
              modalCardNameLow === 'you see a guard approach' ||
              modalCardNameLow === 'your temple is under attack';
            const compiledModeEffs = compileModalModeClauses(stackItem.card, modeClauses);
            const hasManualFallback = compiledModeEffs.some((e) => e.actions.some((a) => a.type === 'manual_fallback'));
            const origIsScripted =
              stackItem.automationTier === 'scripted' &&
              Boolean(stackItem.compiledEffects?.some((e) => e.timing === 'spell_resolution'));
            if (!usesDedicatedScriptedModalForChoice && (!hasManualFallback || !origIsScripted)) {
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

        if (interactiveEntwinePlan && interactiveEntwineCost) {
          const entwinePlayer = next.players.find((p) => p.id === choice.playerId);
          if (!entwinePlayer) return fail('Player not found for Entwine payment.');
          executeAutoTap(next, entwinePlayer, interactiveEntwinePlan.taps, events);
          const afterEntwine = payManaFromPoolForContext(
            next,
            entwinePlayer,
            interactiveEntwineCost,
            0,
            0,
            stackItem?.card ?? null,
            null,
            null
          );
          if (!afterEntwine) {
            return fail(`Failed to pay Entwine cost for ${stackItem?.cardName ?? 'spell'}.`);
          }
          entwinePlayer.manaPool = afterEntwine;
          events.push(`${entwinePlayer.name} pays Entwine for ${stackItem?.cardName ?? 'spell'}.`);
        }

        if (stackItem) {
          stackItem.chosenModes = chosenIndices;
          if (nextCompiledEffects) {
            stackItem.compiledEffects = nextCompiledEffects;
            const hasAutomated =
              nextCompiledEffects.length > 0 &&
              !nextCompiledEffects.every((e) => e.actions.every((a) => a.type === 'manual_fallback'));
            if (hasAutomated) {
              stackItem.requiresManualResolution = false;
              if (stackItem.automationTier === 'manual' || stackItem.automationTier === 'partial') {
                stackItem.automationTier = 'compiled';
              }
            }
          }
          // Propagate chosen modes & compiled effects to any Unbound Flourishing copies pushed alongside this spell!
          const copyPrefix = `${stackItem.id}_unbound_copy_`;
          const copyResEffects = nextCompiledEffects
            ? nextCompiledEffects.filter((e) => e.timing === 'spell_resolution')
            : undefined;
          const copyHasAutomated = Boolean(
            copyResEffects &&
              copyResEffects.length > 0 &&
              !copyResEffects.every((e) => e.actions.every((a) => a.type === 'manual_fallback'))
          );
          for (const s of next.stack) {
            if (s.id.startsWith(copyPrefix)) {
              s.chosenModes = [...chosenIndices];
              if (copyResEffects && copyResEffects.length > 0) {
                s.compiledEffects = copyResEffects;
                if (copyHasAutomated) {
                  s.requiresManualResolution = false;
                  if (s.automationTier === 'manual' || s.automationTier === 'partial') {
                    s.automationTier = 'compiled';
                  }
                }
              }
            }
          }
        }
        next.pendingChoice = null;
        events.push(`Chosen mode(s) for ${choice.cardName ?? 'modal spell'}.`);

        // CR 601.2c: If chosen mode(s) require a target and none was supplied yet, open a targeting PendingChoice!
        if (stackItem && needsModalTarget && modalLegalTargets.length > 0) {
          if (queuedModalTargetKinds.length > 0) {
            const srcCard = next.cards[stackItem.sourceInstanceId];
            if (srcCard) {
              const queueKey = `pending_modal_target_kinds_${stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_')}`;
              setInternalTag(srcCard, queueKey, queuedModalTargetKinds.join(','));
            }
          }
          next.pendingChoice = {
            id:
              queuedModalTargetKinds.length > 0
                ? `choice_target_m0_${next.actionSequence}_${next.stack.length}`
                : `choice_target_${next.actionSequence}_${next.stack.length}`,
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
      // CR 704.5m / 800.4a: Run SBAs immediately after a player concedes so Curses enchanting the conceded player
      // go to their owners' graveyards cleanly!
      runStateBasedActions(next, events, (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );
    }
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
          clearPlayerRestrictedMana(next, target.id);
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
          const sbAnchor = getStablePlayerTagAnchor(next, activeP.id);
          if (sbAnchor) {
            setInternalTag(sbAnchor, `board_extra_lands_t${next.turnNumber}`, String(extra));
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
          p.castSpellIdsThisTurn = [];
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

      // If all players have kept, apply CR 103.6 opening-hand Leylines & begin Turn 1!
      if (next.players.every((p) => p.hasKeptHand || p.eliminated)) {
        for (const p of next.players) {
          if (p.eliminated) continue;
          const handCopy = [...(next.zones.hands[p.id] ?? [])];
          for (const hid of handCopy) {
            const hc = next.cards[hid];
            if (!hc || !isPermanentCard(hc.card)) continue;
            const oLow = (hc.card.oracleText ?? '').toLowerCase();
            if (
              /if\s+[^.\n]+\bis\s+in\s+your\s+opening\s+hand,\s*you\s+may\s+begin\s+the\s+game\s+with\s+it\s+on\s+the\s+battlefield/.test(
                oLow
              ) &&
              !/not\s+the\s+starting\s+player/.test(oLow)
            ) {
              moveCardToZone(next, hid, 'battlefield', { toOwnerId: p.id, events });
              const leyMsg = `${p.name} begins the game with ${hc.card.name} on the battlefield.`;
              events.push(leyMsg);
              appendLog(next, 'zone', leyMsg, { actorPlayerId: p.id, cardName: hc.card.name, instanceId: hid });
            }
          }
        }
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
      const landBudget = getEffectiveLandPlaysRemaining(next, player);
      if (landBudget.remaining <= 0) {
        return fail('You have no land plays remaining this turn.');
      }
      player.landPlaysPerTurn = landBudget.totalAllowed;
      player.landPlaysRemaining = landBudget.remaining;
      const playLandAnchor = getStablePlayerTagAnchor(next, player.id);
      if (playLandAnchor) {
        setInternalTag(playLandAnchor, `board_extra_lands_t${next.turnNumber}`, String(landBudget.liveExtra));
      }
      const landBoardLayerMap =
        hasActiveLayerEffects(next) || boardMayHaveAbilityRemoval(next)
          ? evaluateContinuousEffects(next, { battlefieldOnly: true })
          : null;
      const landRestriction = getPlayerCastOrActivateRestriction(next, player.id, 'land', undefined, landBoardLayerMap);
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
      const fromTop = getTopOfLibraryPlayPermission(next, player, land, 'land', landBoardLayerMap);
      const fromGy =
        (next.zones.graveyards[player.id] ?? []).includes(action.instanceId) &&
        canPlayLandFromGraveyard(next, player.id, landBoardLayerMap);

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
        if (exileLandPerm?.nashiBatchId) {
          const nashiAnchor = getStablePlayerTagAnchor(next, player.id);
          if (nashiAnchor) setInternalTag(nashiAnchor, `nashi_used_${exileLandPerm.nashiBatchId}`, '1');
        }
        clearExilePlayTags(land);
        fireProsperPactBoonTriggers(next, player.id, events);
      }
      if (playingBackFace) {
        land.activeFaceIndex = 1;
      }

      land.controllerId = player.id;
      const tappedEval = evaluateEnteredTapped(next, land.instanceId);
      const entersTapped = tappedEval.entersTapped;
      moveCardToZone(next, land.instanceId, 'battlefield', {
        toOwnerId: player.id,
        tapped: entersTapped,
        events,
        onEnteredBattlefield: (enteredId) => {
          // Three Tree City: Choose a creature type as it enters the battlefield
          if (land.card.name.trim().toLowerCase() === 'three tree city' && !getInternalTagValue(land, 'chosen_type')) {
            const counts = new Map<string, number>();
            const countCardSubs = (c: CardInstance, weight: number) => {
              if (!isCreature(c.card)) return;
              const tl = getActiveFaceTypeLine(c).split('//')[0];
              const dash = tl.indexOf('—');
              if (dash === -1) return;
              for (const raw of tl.slice(dash + 1).split(/\s+/)) {
                const sub = raw.trim();
                if (sub) counts.set(sub, (counts.get(sub) ?? 0) + weight);
              }
            };
            for (const bid of next.zones.battlefield) {
              const b = next.cards[bid];
              if (b && !isPhasedOut(b) && b.controllerId === player.id) countCardSubs(b, 3);
            }
            for (const hid of next.zones.hands[player.id] ?? []) {
              const h = next.cards[hid];
              if (h) countCardSubs(h, 2);
            }
            for (const lid of next.zones.libraries[player.id] ?? []) {
              const l = next.cards[lid];
              if (l) countCardSubs(l, 1);
            }
            let bestType = 'Squirrel';
            let bestScore = 0;
            for (const [sub, sc] of counts) {
              if (sc > bestScore) {
                bestScore = sc;
                bestType = sub;
              }
            }
            setInternalTag(land, 'chosen_type', bestType);
          }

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
          fireTriggers(
            next,
            'landfall',
            { sourceInstanceId: enteredId, actorPlayerId: player.id, fromLandPlay: true },
            events
          );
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
      const tapLayerMap =
        hasActiveLayerEffects(next) || boardMayHaveAbilityRemoval(next)
          ? evaluateContinuousEffects(next, { battlefieldOnly: true })
          : null;
      const tapRestriction = getPlayerCastOrActivateRestriction(next, player.id, 'activate', perm, tapLayerMap);
      if (tapRestriction) return fail(tapRestriction);
      let info = getManaSourceInfo(next, perm, player.id, tapLayerMap);
      if (!info) {
        return fail(`${perm.card.name} cannot be tapped for mana right now.`);
      }
      // Dual-mode sources with an unrestricted fallback (e.g. Katilda + Emperor, Plaza of Heroes, Sol Ring under Mm'menon/Galazeth):
      // prefer the unrestricted fallback whenever no color was requested or the requested color is covered by it;
      // otherwise produce the restricted mode and tag its CR 106.6 `spendRestriction` so it can NEVER be laundered!
      if (
        info.spendRestriction &&
        info.unrestrictedFallback &&
        (!action.color ||
          info.unrestrictedFallback.anyColor ||
          info.unrestrictedFallback.colors.includes(action.color))
      ) {
        info = info.unrestrictedFallback;
      }

      // Enforce activation restrictions (sorcery-only, once-per-turn, turn timing, control checks) on printed pure mana abilities!
      const requestedTapColorPre: ManaColor =
        action.color && (info.anyColor || info.colors.includes(action.color))
          ? action.color
          : (info.colors[0] ?? 'C');
      const usingGrantedTapModePre = Boolean(info.baseColors && !info.baseColors.includes(requestedTapColorPre));
      const permManaCompiled = compileCard(perm.card);
      const activePureManaEffs = !perm.faceDown
        ? permManaCompiled.effects.filter(
            (e) =>
              e.timing === 'mana_ability' &&
              effectBelongsToActiveFace(perm, e, permManaCompiled.effects) &&
              (parseExtendedActCostTags(e.id, e.description, e, perm.card.name)?.length ?? 1) === 0
          )
        : [];
      let usedOnceManaEffId: string | null = null;
      if (!usingGrantedTapModePre && activePureManaEffs.length > 0) {
        let firstManaErr: string | null = null;
        let anyAllowedManaEff: CompiledCardEffect | null = null;
        for (const me of activePureManaEffs) {
          const err = checkActivationRestrictions(next, perm, me, isActive, isMainPhase);
          if (!err) {
            anyAllowedManaEff = me;
            break;
          }
          if (!firstManaErr) firstManaErr = err;
        }
        if (!anyAllowedManaEff && firstManaErr) {
          return fail(firstManaErr);
        }
        if (
          anyAllowedManaEff &&
          /(?:activate\s+(?:only\s+)?once\s+each\s+turn|only\s+once\s+each\s+turn|\bonce\s+each\s+turn\.)/i.test(
            anyAllowedManaEff.description ?? ''
          )
        ) {
          usedOnceManaEffId = anyAllowedManaEff.id;
        }
      }

      // Validate colored & generic activation inputs (e.g. Selvala requires {G}; Signets require {1}; Three Tree City requires {2} or falls back to {C})
      // When tapping for a color granted by Citanul Hierophants / Mm'menon / Galazeth / Chromatic Lantern (outside native baseColors),
      // the granted `{T}: Add {color}` mode costs NO generic/colored input and adds 1 mana of that color!
      const requestedTapColor: ManaColor =
        action.color && (info.anyColor || info.colors.includes(action.color))
          ? action.color
          : (info.colors[0] ?? 'C');
      const usingGrantedTapMode = Boolean(info.baseColors && !info.baseColors.includes(requestedTapColor));
      let poolAfterSignetInput = player.manaPool;
      let inputAutoTapPlan: ReturnType<typeof computeAutoTapPlan> | null = null;
      let inputAutoTapCost: ReturnType<typeof parseManaCost> | null = null;
      const reqColors = usingGrantedTapMode ? [] : (info.requiresColoredInput ?? []);
      const needsInput = !usingGrantedTapMode && (info.requiresGenericInput > 0 || reqColors.length > 0);
      if (needsInput) {
        const inputStr = `${info.requiresGenericInput > 0 ? `{${info.requiresGenericInput}}` : ''}${reqColors.map((c) => `{${c}}`).join('')}`;
        const inputCost = parseManaCost(inputStr);
        const wantsThreeTreeColorless =
          perm.card.name.trim().toLowerCase() === 'three tree city' && action.color === 'C';
        const tapActCtx = {
          sourceCard: perm.card,
          isEquip: false,
          isArtifactSource: Boolean(tapLayerMap?.[perm.instanceId]?.isArtifact ?? isActiveArtifact(perm)),
        };
        const afterPay = wantsThreeTreeColorless
          ? null
          : payManaFromPoolForContext(next, player, inputCost, 0, 0, null, null, tapActCtx);
        if (afterPay) {
          poolAfterSignetInput = afterPay;
        } else {
          // Try auto-tapping other mana sources (excluding `perm` itself) to pay the activation fuel (e.g. {G} for Selvala or {2} for Three Tree City)
          let autoPlan: ReturnType<typeof computeAutoTapPlan> | null = null;
          if (!wantsThreeTreeColorless) {
            const prevTapped = perm.tapped;
            perm.tapped = true;
            autoPlan = computeAutoTapPlan(next, player.id, inputCost, 0, 0, tapLayerMap, undefined, undefined, null, null, tapActCtx);
            perm.tapped = prevTapped;
          }
          if (autoPlan) {
            inputAutoTapPlan = autoPlan;
            inputAutoTapCost = inputCost;
          } else if (perm.card.name.trim().toLowerCase() === 'three tree city') {
            // Fall back cleanly to Three Tree City's free `{T}: Add {C}.` mode!
            info = {
              instanceId: perm.instanceId,
              colors: ['C'],
              amount: 1,
              anyColor: false,
              requiresGenericInput: 0,
              priority: 12,
            };
          } else {
            return fail(`${perm.card.name} requires ${inputStr} to activate.`);
          }
        }
      }

      recordUndoSnapshot(next, `${player.name} taps ${perm.card.name}`);
      next.actionSequence += 1;
      if (inputAutoTapPlan && inputAutoTapCost) {
        executeAutoTap(next, player, inputAutoTapPlan.taps, events);
        const afterFuel = payManaFromPoolForContext(next, player, inputAutoTapCost, 0, 0, null, null, {
          sourceCard: perm.card,
          isEquip: false,
          isArtifactSource: Boolean(tapLayerMap?.[perm.instanceId]?.isArtifact ?? isActiveArtifact(perm)),
        });
        if (!afterFuel) {
          return fail(`${perm.card.name} could not pay activation mana cost.`);
        }
        player.manaPool = afterFuel;
      } else {
        player.manaPool = poolAfterSignetInput;
      }
      perm.tapped = true;
      if (
        !isFullManualMode(next) &&
        (tapLayerMap?.[perm.instanceId]?.isCreature ?? isActiveCreature(perm, next.turnNumber))
      ) {
        fireTapOpponentCreatureTriggers(next, player.id, perm.instanceId, events);
      }
      if (usedOnceManaEffId) {
        const onceKey = `act_once_${usedOnceManaEffId.replace(/[^a-z0-9_]/gi, '')}`;
        setInternalTag(perm, onceKey, String(next.turnNumber));
        setInternalTag(perm, 'mana_once_used_turn', String(next.turnNumber));
      }
      const tapPermNameLow = perm.card.name.trim().toLowerCase();
      if (tapPermNameLow === 'loot, the pathfinder') {
        setInternalTag(perm, 'exhaust_mana_used', '1');
      } else if (tapPermNameLow.startsWith('ojer pakpatiq') && perm.activeFaceIndex === 1 && (perm.counters['time'] ?? 0) > 0) {
        perm.counters['time'] = Math.max(0, (perm.counters['time'] ?? 0) - 1);
        if (perm.counters['time'] === 0) delete perm.counters['time'];
      } else if (tapPermNameLow === 'cavern of souls' && (action.color ?? info.colors[0]) !== 'C') {
        const chosenTribe = getInternalTagValue(perm, 'chosen_type');
        const anchor = getStablePlayerTagAnchor(next, player.id);
        if (chosenTribe && anchor) {
          setInternalTag(anchor, `cavern_mana_t${next.turnNumber}`, chosenTribe.toLowerCase());
        }
      }

      let tappedProducedColor: ManaColor | undefined;
      if (info.producesMultiBundle && !usingGrantedTapMode) {
        tappedProducedColor = info.producesMultiBundle[0];
        const restrictedBundleDelta: Partial<Record<ManaColor, number>> = {};
        for (const c of info.producesMultiBundle) {
          player.manaPool[c] += 1;
          restrictedBundleDelta[c] = (restrictedBundleDelta[c] ?? 0) + 1;
        }
        if (info.spendRestriction) {
          addPlayerRestrictedMana(next, player.id, info.spendRestriction, restrictedBundleDelta);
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
        tappedProducedColor = chosenColor;
        // When tapping for a color granted solely by Chromatic Lantern / Urborg / Yavimaya (outside native baseColors),
        // produce 1 painless mana instead of native multi-mana/pain (e.g. Ancient Tomb tapped for {U} adds 1 {U}, 0 pain)!
        const usingGrantedColor = Boolean(info.baseColors && !info.baseColors.includes(chosenColor));
        const producedAmount = usingGrantedColor ? 1 : info.amount;
        player.manaPool[chosenColor] += producedAmount;
        if (info.spendRestriction) {
          addPlayerRestrictedMana(next, player.id, info.spendRestriction, { [chosenColor]: producedAmount });
        }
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
          applyReducerPlayerDamage(next, perm, player, info.painDamage, events);
        }

        const msg = `${player.name} taps ${perm.card.name} for ${producedAmount} {${chosenColor}}.`;
        events.push(msg);
        appendLog(next, 'ability', msg, {
          actorPlayerId: player.id,
          cardName: perm.card.name,
          instanceId: perm.instanceId,
        });
      }

      // Honor "Until end of turn, you don't lose this mana as steps and phases end." on tapped mana abilities!
      const tappedOracle = getActiveFaceOracleText(perm).replace(/\([^)]*\)/g, '');
      if (/until\s+end\s+of\s+turn,\s*you\s+don't\s+lose\s+this\s+mana\s+as\s+steps\s+and\s+phases\s+end/i.test(tappedOracle)) {
        const anchor = getStablePlayerTagAnchor(next, player.id) ?? perm;
        if (anchor) {
          const retainedCols = info.producesMultiBundle
            ? Array.from(new Set(info.producesMultiBundle)).join(',')
            : (tappedProducedColor ?? 'ALL');
          setInternalTag(anchor, 'keep_mana_eot', `${next.turnNumber}:${retainedCols}:${player.id}`);
        }
      }

      fireTriggers(
        next,
        'tap_for_mana',
        { sourceInstanceId: perm.instanceId, actorPlayerId: player.id, producedColor: tappedProducedColor },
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
      const castBoardLayerMap =
        hasActiveLayerEffects(next) || boardMayHaveAbilityRemoval(next)
          ? evaluateContinuousEffects(next, { battlefieldOnly: true })
          : null;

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

      const f2TimingErr = getF2CastTimingError(next, player.id, cardInst.card);
      if (f2TimingErr) {
        return fail(f2TimingErr);
      }

      // Resolve Adventure / Aftermath / Flashback face & timing BEFORE standard spell validation
      const compiled = compileCard(cardInst.card);
      const advFace =
        !(fromExile && exilePerm.adventureCreatureOnly) && isAdventureCard(cardInst.card)
          ? getAdventureFace(cardInst.card)
          : null;
      const aftermathFace = fromGy && gyPerm.aftermathOnly ? getAftermathBackFace(cardInst.card) : null;
      const isFlashbackCast = Boolean(fromGy && gyPerm.flashbackCost);
      const explicitAdvRequested = Boolean(
        advFace &&
          (action.chosenModes?.[0] === 1 ||
            cardInst.activeFaceIndex === 1 ||
            getInternalTagValue(cardInst, 'cast_adventure') === '1')
      );

      const timelyWardFlash =
        cardInst.card.name.trim().toLowerCase() === 'timely ward' &&
        (action.targets && action.targets.length > 0
          ? action.targets.some(
              (t) =>
                t.type === 'card' &&
                Boolean(next.cards[t.instanceId]?.isCommander) &&
                canTargetPermanent(next, t.instanceId, player.id, castBoardLayerMap)
            )
          : next.zones.battlefield.some((bid) => {
              const b = next.cards[bid];
              return Boolean(
                b &&
                  !isPhasedOut(b) &&
                  b.isCommander &&
                  (castBoardLayerMap?.[bid]?.isCreature ?? isActiveCreature(b, next.turnNumber)) &&
                  canTargetPermanent(next, bid, player.id, castBoardLayerMap)
              );
            }));
      const isTimelyWardInstantOnly =
        timelyWardFlash && (!isActive || !isMainPhase || next.stack.length > 0);
      const isMiracleCast =
        fromHand && getInternalTagValue(cardInst, 'miracle_eligible_turn') === String(next.turnNumber);
      const isMadnessCast = Boolean(fromExile && exilePerm.madness);
      const sorceryWindowOpen = isActive && isMainPhase && next.stack.length === 0;
      const creatureFaceInstantSpeed =
        !aftermathFace &&
        (isInstant(cardInst.card) ||
          hasFlash(cardInst.card, getEffectiveKeywords(next, cardInst.instanceId, castBoardLayerMap)) ||
          playerHasGlobalFlash(next, player.id, cardInst) ||
          timelyWardFlash ||
          isMiracleCast ||
          isMadnessCast);
      const advFaceLegalNow = Boolean(advFace && (sorceryWindowOpen || advFace.isInstant));
      let isAdventureCast = explicitAdvRequested;
      const creatureBlockedBySingleCombat = Boolean(
        advFace &&
          getPlayerCastOrActivateRestriction(next, player.id, 'cast', cardInst, castBoardLayerMap, false) &&
          !getPlayerCastOrActivateRestriction(next, player.id, 'cast', cardInst, castBoardLayerMap, true)
      );
      if (!isAdventureCast && advFace && advFaceLegalNow && creatureBlockedBySingleCombat) {
        isAdventureCast = true;
      }
      if (!isAdventureCast && advFace && !creatureFaceInstantSpeed && !sorceryWindowOpen && advFaceLegalNow) {
        isAdventureCast = true;
      }
      if (!isAdventureCast && advFace && advFaceLegalNow && !explicitAdvRequested && !action.chosenModes?.length) {
        // If creature face mana isn't payable right now but Adventure face IS payable & has legal targets, cast Adventure!
        const creatureCostCheck = computeEffectiveSpellCost(next, player, cardInst, castBoardLayerMap);
        const canPayCreature =
          computeAutoTapPlan(
            next,
            player.id,
            creatureCostCheck.cost,
            creatureCostCheck.additionalGeneric,
            0,
            castBoardLayerMap,
            undefined,
            undefined,
            cardInst.card,
            originalZone
          ) !== null;
        if (!canPayCreature) {
          const advCostCheck = computeEffectiveSpellCost(next, player, cardInst, castBoardLayerMap, {
            altCostStr: advFace.manaCost,
          });
          const canPayAdv =
            computeAutoTapPlan(
              next,
              player.id,
              advCostCheck.cost,
              advCostCheck.additionalGeneric,
              Math.max(0, action.xValue ?? 0),
              castBoardLayerMap,
              undefined,
              undefined,
              cardInst.card,
              originalZone
            ) !== null;
          if (canPayAdv) {
            isAdventureCast = true;
          }
        }
      }
      const castRestriction = getPlayerCastOrActivateRestriction(
        next,
        player.id,
        'cast',
        cardInst,
        castBoardLayerMap,
        isAdventureCast
      );
      if (castRestriction) return fail(castRestriction);
      const instantSpeed = isAdventureCast ? Boolean(advFace?.isInstant) : creatureFaceInstantSpeed;
      if (!instantSpeed && !sorceryWindowOpen) {
        return fail('Sorcery-speed spells can only be cast during your main phase with an empty stack.');
      }

      // Check modal pre-selection & targeting validity (CR 700.2 / 601.2c)
      const cardNameLowForModal = cardInst.card.name.trim().toLowerCase();
      const spreeOrTieredSpec = !isAdventureCast ? getF2SpreeOrTieredSpec(cardInst.card) : null;
      let resolvedF2ChosenModes: number[] | undefined =
        !isAdventureCast && action.chosenModes ? [...action.chosenModes] : undefined;
      if (spreeOrTieredSpec) {
        if (resolvedF2ChosenModes && resolvedF2ChosenModes.length > 0) {
          const validBounds = resolvedF2ChosenModes.every(
            (m) => m >= 0 && m < spreeOrTieredSpec.modeCosts.length
          );
          const uniqueCheck = new Set(resolvedF2ChosenModes).size === resolvedF2ChosenModes.length;
          if (!validBounds || !uniqueCheck) {
            return fail(`Invalid mode selection for ${cardInst.card.name}.`);
          }
          if (spreeOrTieredSpec.kind === 'tiered' && resolvedF2ChosenModes.length !== 1) {
            return fail(`${cardInst.card.name} requires choosing exactly 1 Tiered mode.`);
          }
        } else {
          // Pick first affordable mode when caller didn't pre-select modes (bot / quick cast)
          let pickedMode = 0;
          for (let mi = 0; mi < spreeOrTieredSpec.modeCosts.length; mi++) {
            const mc = spreeOrTieredSpec.modeCosts[mi];
            const modeEff = computeEffectiveSpellCost(next, player, cardInst, castBoardLayerMap, {
              additionalManaStr: mc === '{0}' ? undefined : mc,
            });
            if (
              computeAutoTapPlan(
                next,
                player.id,
                modeEff.cost,
                modeEff.additionalGeneric,
                0,
                castBoardLayerMap,
                undefined,
                undefined,
                cardInst.card,
                originalZone
              ) !== null
            ) {
              pickedMode = mi;
              break;
            }
          }
          resolvedF2ChosenModes = [pickedMode];
        }
      }
      const usesDedicatedScriptedModal =
        cardNameLowForModal === 'pyroblast' ||
        cardNameLowForModal === 'grab the reins' ||
        cardNameLowForModal === "heliod's intervention" ||
        cardNameLowForModal === 'you see a guard approach' ||
        cardNameLowForModal === 'your temple is under attack';
      const modalSpec =
        isAdventureCast || spreeOrTieredSpec
          ? null
          : parseModalChoices(cardInst.card.oracleText ?? '', cardInst.card.typeLine);
      const castAltCosts = parseAlternateCosts(
        cardInst.card.cardFaces?.[0]?.oracleText ?? cardInst.card.oracleText ?? ''
      );
      const isEntwineCast = Boolean(
        modalSpec &&
          castAltCosts.entwine &&
          action.chosenModes &&
          action.chosenModes.length === modalSpec.modes.length &&
          action.chosenModes.length > modalSpec.maxSelections
      );
      let effectiveEffects = isAdventureCast
        ? compiled.effects.filter((e) => e.timing === 'spell_resolution')
        : isAdventureCard(cardInst.card)
          ? compiled.effects.filter((e) => e.timing !== 'spell_resolution')
          : compiled.effects;
      let legalModalModeIndices: number[] | undefined;
      const chosenModalSpecs: Array<{
        clause: string;
        effects: CompiledCardEffect[];
        reqKind: RequiredTargetKind | null;
      }> = [];
      if (modalSpec) {
        if (action.chosenModes && action.chosenModes.length > 0) {
          const maxAllowedModes = isEntwineCast ? modalSpec.modes.length : modalSpec.maxSelections;
          if (
            action.chosenModes.length < modalSpec.minSelections ||
            action.chosenModes.length > maxAllowedModes
          ) {
            return fail(
              `${cardInst.card.name} requires selecting between ${modalSpec.minSelections} and ${maxAllowedModes} mode(s).`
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
              if (reqSingle && getLegalTargetsForKind(next, player.id, reqSingle, castBoardLayerMap).length === 0) {
                return fail(`Selected mode for ${cardInst.card.name} has no legal targets.`);
              }
              chosenModalSpecs.push({ clause, effects: singleEffs, reqKind: reqSingle });
            }
            if (!usesDedicatedScriptedModal) {
              const compiledModeEffs = compileModalModeClauses(cardInst.card, modeClauses);
              const hasManualFallback = compiledModeEffs.some((e) => e.actions.some((a) => a.type === 'manual_fallback'));
              const origIsScripted =
                compiled.tier === 'scripted' &&
                compiled.effects.some((e) => e.timing === 'spell_resolution');
              if (!hasManualFallback || !origIsScripted) {
                effectiveEffects = compiledModeEffs;
              }
            }
          }
        } else {
          // Block casting modal spells unless at least `minSelections` modes currently have legal targets (prevents human Abrade deadlock!)
          legalModalModeIndices = getLegalModalModeIndices(next, player.id, cardInst.card, modalSpec, castBoardLayerMap);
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
        : usesDedicatedScriptedModal && action.chosenModes && action.chosenModes.length > 0
          ? getRequiredTargetKind(
              compileModalModeClauses(
                cardInst.card,
                getSelectedModeClauses(cardInst.card.oracleText ?? '', action.chosenModes)
              )
            )
          : getRequiredTargetKindForCard(cardInst.card, effectiveEffects, false, false, isAdventureCast);
      const targets: TargetRef[] = action.targets ? [...action.targets] : [];

      if (targets.length > 0) {
        if (chosenModalSpecs.length > 0) {
          for (const ref of targets) {
            const matchesAnyMode = chosenModalSpecs.some((ms) => {
              if (ref.type === 'stack') {
                const modeTargetsStack =
                  ms.reqKind === 'spell' ||
                  ms.reqKind === 'spell_or_ability' ||
                  ms.reqKind === 'noncreature_spell' ||
                  ms.reqKind === 'sorcery_spell' ||
                  ms.reqKind === 'instant_spell' ||
                  ms.effects.some((e) =>
                    e.actions.some(
                      (a) =>
                        a.type === 'scripted_handler' &&
                        (a.scriptId === 'v4:counter:loyalty_ability' ||
                          a.scriptId === 'v4:counter:ability' ||
                          a.scriptId.startsWith('counter_ability:'))
                    )
                  );
                if (!modeTargetsStack) return false;
                return isValidExplicitTarget(next, player.id, ref, ms.reqKind, cardInst, castBoardLayerMap, ms.effects);
              }
              if (ref.type === 'player') {
                const modeTargetsPlayer =
                  ms.reqKind === 'player' ||
                  ms.reqKind === 'opponent' ||
                  ms.reqKind === 'any' ||
                  (ms.reqKind === null && /\btarget\s+(?:player|opponent)\b/i.test(ms.clause));
                if (!modeTargetsPlayer) return false;
                return isValidExplicitTarget(next, player.id, ref, ms.reqKind, cardInst, castBoardLayerMap, ms.effects);
              }
              const modeTargetsCard =
                (ms.reqKind !== null &&
                  ms.reqKind !== 'player' &&
                  ms.reqKind !== 'opponent' &&
                  ms.reqKind !== 'spell' &&
                  ms.reqKind !== 'spell_or_ability' &&
                  ms.reqKind !== 'noncreature_spell' &&
                  ms.reqKind !== 'sorcery_spell' &&
                  ms.reqKind !== 'instant_spell') ||
                (ms.reqKind === null && /\btarget\b/i.test(ms.clause) && !/\btarget\s+(?:player|opponent|spell|loyalty|activated|triggered)\b/i.test(ms.clause));
              if (!modeTargetsCard) return false;
              return isValidExplicitTarget(next, player.id, ref, ms.reqKind, cardInst, castBoardLayerMap, ms.effects);
            });
            if (!matchesAnyMode) {
              return fail(
                `Invalid target for ${cardInst.card.name} (wrong type, wrong zone, or protected by Hexproof/Shroud).`
              );
            }
          }
        } else {
          for (const ref of targets) {
            if (!isValidExplicitTarget(next, player.id, ref, reqTarget, cardInst, castBoardLayerMap, effectiveEffects, isAdventureCast)) {
              return fail(
                `Invalid target for ${cardInst.card.name} (wrong type, wrong zone, or protected by Hexproof/Shroud).`
              );
            }
            if (isTimelyWardInstantOnly && (ref.type !== 'card' || !next.cards[ref.instanceId]?.isCommander)) {
              return fail('Timely Ward can only be cast at instant speed if it targets a commander.');
            }
          }
        }
      } else if (reqTarget) {
        const legalTargets = getLegalTargetsForCardSpell(
          next,
          player.id,
          cardInst,
          reqTarget,
          castBoardLayerMap,
          undefined,
          isAdventureCast
        );
        if (legalTargets.length === 0) {
          return fail(`No legal targets available for ${cardInst.card.name}.`);
        }
        if (
          reqTarget === 'spell' ||
          reqTarget === 'spell_or_ability' ||
          reqTarget === 'noncreature_spell' ||
          reqTarget === 'sorcery_spell' ||
          reqTarget === 'instant_spell'
        ) {
          targets.push(legalTargets[0]);
        }
      }

      // Phyrexian Purge: costs 3 life more per target (CR 115.3: unique targetable battlefield creatures; auto-select 1 opp creature if none supplied)
      let phyrexianPurgeLifeCost = 0;
      if (cardNameLowForModal === 'phyrexian purge') {
        if (targets.length > 0) {
          const seenPurgeIds = new Set<string>();
          for (const ref of targets) {
            if (ref.type !== 'card' || seenPurgeIds.has(ref.instanceId)) {
              return fail('Phyrexian Purge requires distinct creature targets on the battlefield.');
            }
            seenPurgeIds.add(ref.instanceId);
            const tc = next.cards[ref.instanceId];
            if (
              !tc ||
              tc.zone !== 'battlefield' ||
              isPhasedOut(tc) ||
              !(castBoardLayerMap?.[tc.instanceId]?.isCreature ?? isActiveCreature(tc, next.turnNumber)) ||
              !canTargetPermanent(next, tc.instanceId, player.id, castBoardLayerMap) ||
              hasKeyword(getEffectiveKeywords(next, tc.instanceId, castBoardLayerMap), 'protection from sorceries')
            ) {
              return fail(`Invalid target for Phyrexian Purge.`);
            }
          }
        } else if (player.life >= 3 && !applyLifeChangeReplacements(next, player.id, -3).blocked) {
          const oppCrea = next.zones.battlefield
            .map((bid) => next.cards[bid])
            .find(
              (c) =>
                c &&
                !isPhasedOut(c) &&
                c.controllerId !== player.id &&
                (castBoardLayerMap?.[c.instanceId]?.isCreature ?? isActiveCreature(c, next.turnNumber)) &&
                canTargetPermanent(next, c.instanceId, player.id, castBoardLayerMap) &&
                !hasKeyword(getEffectiveKeywords(next, c.instanceId, castBoardLayerMap), 'protection from sorceries')
            );
          if (oppCrea) targets.push({ type: 'card', instanceId: oppCrea.instanceId });
        }
        phyrexianPurgeLifeCost = targets.length * 3;
      }

      // CR 601.2h: Validate cast-time "As an additional cost to cast this spell, sacrifice a creature." (Fling, Kazuul's Fury)
      const needsSacCreatureCost = spellRequiresSacrificeCreatureCost(cardInst.card, effectiveEffects);
      let castSacCreature: CardInstance | null = null;
      if (needsSacCreatureCost) {
        const targetCardIds = new Set(
          targets.filter((t): t is Extract<TargetRef, { type: 'card' }> => t.type === 'card').map((t) => t.instanceId)
        );
        const ownCreas = next.zones.battlefield
          .map((bid) => next.cards[bid])
          .filter((b): b is CardInstance =>
            Boolean(
              b &&
                !isPhasedOut(b) &&
                b.controllerId === player.id &&
                (castBoardLayerMap?.[b.instanceId]?.isCreature ?? isActiveCreature(b, next.turnNumber))
            )
          )
          .sort((a, b) => {
            const aTgt = targetCardIds.has(a.instanceId) ? 1 : 0;
            const bTgt = targetCardIds.has(b.instanceId) ? 1 : 0;
            if (aTgt !== bTgt) return aTgt - bTgt;
            const pa = getEffectivePowerToughness(next, a.instanceId, castBoardLayerMap)?.power ?? 0;
            const pb = getEffectivePowerToughness(next, b.instanceId, castBoardLayerMap)?.power ?? 0;
            return pb - pa;
          });
        if (ownCreas.length === 0) {
          return fail(`${cardInst.card.name} requires sacrificing a creature as an additional cost.`);
        }
        castSacCreature = ownCreas[0];
      }

      // CR 601.2h: Validate cast-time "As an additional cost to cast this spell, blight X." (Soul Immolation)
      const needsBlightXCost =
        effectiveEffects.some(
          (e) =>
            e.timing === 'spell_resolution' &&
            e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.startsWith('additional_cost:blight'))
        ) || /^as\s+an\s+additional\s+cost\s+to\s+cast\s+this\s+spell,\s*blight\s+x\b/im.test(cardInst.card.oracleText ?? '');
      let castBlightCreature: CardInstance | null = null;
      let castBlightX = 0;
      if (needsBlightXCost) {
        const ownCreas = next.zones.battlefield
          .map((bid) => next.cards[bid])
          .filter((b): b is CardInstance =>
            Boolean(
              b &&
                !isPhasedOut(b) &&
                b.controllerId === player.id &&
                (castBoardLayerMap?.[b.instanceId]?.isCreature ?? isActiveCreature(b, next.turnNumber))
            )
          )
          .sort(
            (a, b) =>
              (getEffectivePowerToughness(next, b.instanceId, castBoardLayerMap)?.toughness ?? 0) -
              (getEffectivePowerToughness(next, a.instanceId, castBoardLayerMap)?.toughness ?? 0)
          );
        const maxTgh = ownCreas.length > 0
          ? Math.max(0, getEffectivePowerToughness(next, ownCreas[0].instanceId, castBoardLayerMap)?.toughness ?? 0)
          : 0;
        const reqBlightX = action.xValue !== undefined ? Math.max(0, action.xValue) : maxTgh;
        if (reqBlightX > maxTgh) {
          return fail(`Blight X (${reqBlightX}) exceeds greatest toughness among creatures you control (${maxTgh}).`);
        }
        if (reqBlightX > 0 && ownCreas.length === 0) {
          return fail(`${cardInst.card.name} requires a creature you control to blight ${reqBlightX}.`);
        }
        castBlightCreature = ownCreas[0] ?? null;
        castBlightX = reqBlightX;
      }

      const overloadCostStr = getOverloadCostString(cardInst.card);
      const isNashiOrFreeExile = fromExile && Boolean(exilePerm.payLifeEqualMv || exilePerm.freeCast);
      // CR 702.96: Casting an Overload spell (Vandalblast, Cyclonic Rift, Mizzium Mortars) with no targets casts it for its Overload cost!
      const isOverloadCast = Boolean(overloadCostStr && !reqTarget && targets.length === 0);
      // CR 118.9a: Cannot combine Overload alternative cost with Nashi's pay-life or free-cast-without-paying-mana-cost alternative cost!
      if (isOverloadCast && isNashiOrFreeExile) {
        return fail(`${cardInst.card.name} cannot be cast using Overload while casting via another alternative cost (CR 118.9a).`);
      }

      const baseSpellXCount = parseManaCost(
        isAdventureCast && advFace ? advFace.manaCost : aftermathFace ? aftermathFace.manaCost : cardInst.card.manaCost
      ).xCount;
      const explicitAltMode = getInternalTagValue(cardInst, 'cast_alt_mode');
      let castAltMode: 'dash' | 'blitz' | 'foil_alt' | 'pitch_evoke' | null =
        fromGy && gyPerm.blitzOnly
          ? castAltCosts.blitz
            ? 'blitz'
            : null
          : !isNashiOrFreeExile && explicitAltMode === 'dash' && originalZone === 'hand' && castAltCosts.dash
            ? 'dash'
            : !isNashiOrFreeExile && explicitAltMode === 'blitz' && castAltCosts.blitz
              ? 'blitz'
              : explicitAltMode === 'foil_alt' && fromHand && cardNameLowForModal === 'foil'
                ? 'foil_alt'
                : explicitAltMode === 'evoke' && fromHand && cardNameLowForModal === 'fury'
                  ? 'pitch_evoke'
                  : null;
      if (fromGy && gyPerm.blitzOnly && castAltMode !== 'blitz') {
        return fail(`${cardInst.card.name} can only be cast from your graveyard using its blitz ability.`);
      }
      let foilDiscardIds: [string, string] | null = null;
      let pitchEvokeExileId: string | null = null;
      if (castAltMode === 'foil_alt') {
        foilDiscardIds = findFoilDiscardPair(next, player.id, cardInst.instanceId);
        if (!foilDiscardIds) return fail('Foil requires discarding an Island card and another card from your hand.');
      }
      if (castAltMode === 'pitch_evoke') {
        pitchEvokeExileId = findPitchEvokeExileCard(next, player.id, cardInst.instanceId, 'R');
        if (!pitchEvokeExileId) return fail('Fury Evoke requires exiling another red card from your hand.');
      }
      const wantsOffspring = Boolean(
        !isOverloadCast &&
          !isAdventureCast &&
          castAltCosts.offspring &&
          baseSpellXCount === 0 &&
          (getInternalTagValue(cardInst, 'pay_offspring') === '1' || (action.xValue !== undefined && action.xValue >= 1))
      );
      const squadTimes =
        !isOverloadCast &&
        !isAdventureCast &&
        castAltCosts.squad &&
        baseSpellXCount === 0 &&
        (getInternalTagValue(cardInst, 'pay_squad') !== null || (action.xValue !== undefined && action.xValue >= 1))
          ? Math.max(1, action.xValue ?? (parseInt(getInternalTagValue(cardInst, 'pay_squad') ?? '1', 10) || 1))
          : 0;
      const wantsGift = Boolean(
        castAltCosts.gift &&
          (getInternalTagValue(cardInst, 'gift_promise') === '1' ||
            (baseSpellXCount === 0 && !wantsOffspring && squadTimes === 0 && action.xValue === 1))
      );

      // Splice onto Arcane (Blessed Breath: {W}) when casting an Arcane spell while Blessed Breath in hand is flagged for splice
      let splicedBlessedBreath = false;
      if (cardInst.card.typeLine.toLowerCase().includes('arcane')) {
        const handIds = next.zones.hands[player.id] ?? [];
        const bbInHand = handIds
          .map((hid) => next.cards[hid])
          .find(
            (hc) =>
              hc &&
              hc.instanceId !== cardInst.instanceId &&
              hc.card.name.trim().toLowerCase() === 'blessed breath' &&
              getInternalTagValue(hc, 'splice_active') === '1'
          );
        if (bbInHand) {
          const legalSpliceTargets = getLegalTargetsForKind(next, player.id, 'own_creature', castBoardLayerMap);
          if (legalSpliceTargets.length === 0) {
            return fail('No legal creature you control to target with spliced Blessed Breath.');
          }
          splicedBlessedBreath = true;
        }
      }

      let additionalManaStr: string | undefined;
      let additionalTimes = 1;
      if (isEntwineCast && castAltCosts.entwine) {
        additionalManaStr = castAltCosts.entwine.cost;
      } else if (wantsOffspring && castAltCosts.offspring) {
        additionalManaStr = castAltCosts.offspring.cost;
      } else if (squadTimes > 0 && castAltCosts.squad) {
        additionalManaStr = castAltCosts.squad.cost;
        additionalTimes = squadTimes;
      } else if (spreeOrTieredSpec && resolvedF2ChosenModes && resolvedF2ChosenModes.length > 0) {
        const combined = combineF2ModeCosts(spreeOrTieredSpec, resolvedF2ChosenModes);
        if (combined) additionalManaStr = combined;
      }
      if (splicedBlessedBreath) {
        additionalManaStr = `${additionalManaStr ?? ''}{W}`;
      }

      // CR 107.3b: When casting a spell without paying its mana cost (including Nashi's pay-life alternative cost), X MUST be 0!
      const xValue = isNashiOrFreeExile
        ? 0
        : needsBlightXCost
          ? castBlightX
          : Math.max(0, action.xValue ?? 0);
      let payXValue = xValue;
      const resolvedAltCostStr =
        castAltMode === 'dash'
          ? castAltCosts.dash?.cost
          : castAltMode === 'blitz'
            ? castAltCosts.blitz?.cost
            : castAltMode === 'foil_alt' || castAltMode === 'pitch_evoke'
              ? '{0}'
              : isAdventureCast && advFace
                ? advFace.manaCost
                : aftermathFace
                  ? aftermathFace.manaCost
                  : isFlashbackCast
                    ? gyPerm.flashbackCost
                    : undefined;
      let { cost: rawCost, additionalGeneric } = computeEffectiveSpellCost(next, player, cardInst, castBoardLayerMap, {
        overload: isOverloadCast,
        altCostStr: resolvedAltCostStr,
        additionalManaStr,
        additionalTimes,
        targets,
      });
      let costToPay = rawCost;
      let tapPlan = computeAutoTapPlan(
        next,
        player.id,
        costToPay,
        additionalGeneric,
        xValue,
        castBoardLayerMap,
        undefined,
        undefined,
        cardInst.card,
        originalZone
      );
      // Spellwild Ouphe implicit fallback: if caller omitted targets and base cost isn't payable without Ouphe's -2, target Ouphe!
      if (!tapPlan && reqTarget && targets.length === 0) {
        const oupheCandidate = getLegalTargetsForCardSpell(next, player.id, cardInst, reqTarget, castBoardLayerMap).find(
          (ref) => {
            if (ref.type !== 'card') return false;
            const tc = next.cards[ref.instanceId];
            if (!tc || tc.faceDown || isPhasedOut(tc) || castBoardLayerMap?.[tc.instanceId]?.abilitiesRemoved) return false;
            return (castBoardLayerMap?.[tc.instanceId]?.activeName ?? tc.card.name).trim().toLowerCase() === 'spellwild ouphe';
          }
        );
        if (oupheCandidate) {
          const oupheEff = computeEffectiveSpellCost(next, player, cardInst, castBoardLayerMap, {
            overload: isOverloadCast,
            altCostStr:
              castAltMode === 'dash'
                ? castAltCosts.dash?.cost
                : castAltMode === 'blitz'
                  ? castAltCosts.blitz?.cost
                  : undefined,
            additionalManaStr,
            additionalTimes,
            targets: [oupheCandidate],
          });
          const ouphePlan = computeAutoTapPlan(
            next,
            player.id,
            oupheEff.cost,
            oupheEff.additionalGeneric,
            xValue,
            castBoardLayerMap,
            undefined,
            undefined,
            cardInst.card,
            originalZone
          );
          if (ouphePlan) {
            targets.push(oupheCandidate);
            rawCost = oupheEff.cost;
            additionalGeneric = oupheEff.additionalGeneric;
            costToPay = oupheEff.cost;
            tapPlan = ouphePlan;
          }
        }
      }
      if (!tapPlan && exilePerm.anyMana) {
        const reducedGeneric = getReducedTotalManaCost(rawCost);
        costToPay = { ...parseManaCost(''), generic: reducedGeneric, xCount: rawCost.xCount, cmc: reducedGeneric };
        tapPlan = computeAutoTapPlan(
          next,
          player.id,
          costToPay,
          additionalGeneric,
          xValue,
          castBoardLayerMap,
          undefined,
          undefined,
          cardInst.card,
          originalZone
        );
      }
      // CR 702.180 Harmonize (Songcrafter Mage): tap at most 1 creature you control to reduce generic cost by its power
      let harmonizeTapId: string | null = null;
      if (!tapPlan && fromGy && gyPerm.harmonize) {
        const harm = computeHarmonizeAssist(
          next,
          player.id,
          rawCost,
          additionalGeneric,
          xValue,
          castBoardLayerMap,
          undefined,
          undefined,
          cardInst,
          originalZone
        );
        if (harm) {
          harmonizeTapId = harm.harmonizeCreatureId;
          costToPay = harm.remainingCost;
          additionalGeneric = harm.remainingAdditionalGeneric;
          payXValue = harm.remainingX;
          tapPlan = harm.tapPlan;
        }
      }
      // CR 702.51a Convoke (Selfless Safewright): tap untapped creatures you control to pay colored pips or {1} generic
      let convokeCreatureIds: string[] = [];
      if (!tapPlan && hasConvoke(cardInst.card)) {
        const conv = computeConvokeAssist(
          next,
          player.id,
          rawCost,
          additionalGeneric,
          xValue,
          castBoardLayerMap,
          undefined,
          undefined,
          cardInst,
          originalZone
        );
        if (conv) {
          convokeCreatureIds = conv.convokeCreatureIds;
          costToPay = conv.remainingCost;
          additionalGeneric = conv.remainingAdditionalGeneric;
          tapPlan = conv.tapPlan;
        }
      }
      // Auto-fallback to Dash (hand-only, CR 702.109a) or Blitz alternative cost if base mana isn't payable and not combining with another alt cost (CR 118.9a)
      if (!tapPlan && !castAltMode && !isMadnessCast && !isNashiOrFreeExile && !isOverloadCast && !isEntwineCast && !wantsOffspring && squadTimes === 0) {
        if (originalZone === 'hand' && castAltCosts.dash) {
          const dashEff = computeEffectiveSpellCost(next, player, cardInst, castBoardLayerMap, {
            altCostStr: castAltCosts.dash.cost,
          });
          const dashPlan = computeAutoTapPlan(
            next,
            player.id,
            dashEff.cost,
            dashEff.additionalGeneric,
            0,
            castBoardLayerMap,
            undefined,
            undefined,
            cardInst.card,
            originalZone
          );
          if (dashPlan) {
            castAltMode = 'dash';
            rawCost = dashEff.cost;
            additionalGeneric = dashEff.additionalGeneric;
            costToPay = dashEff.cost;
            tapPlan = dashPlan;
          }
        }
        if (!tapPlan && castAltCosts.blitz) {
          const blitzEff = computeEffectiveSpellCost(next, player, cardInst, castBoardLayerMap, {
            altCostStr: castAltCosts.blitz.cost,
          });
          const blitzPlan = computeAutoTapPlan(
            next,
            player.id,
            blitzEff.cost,
            blitzEff.additionalGeneric,
            0,
            castBoardLayerMap,
            undefined,
            undefined,
            cardInst.card,
            originalZone
          );
          if (
            blitzPlan &&
            (!castAltCosts.blitz.lifeCost ||
              (player.life >= castAltCosts.blitz.lifeCost &&
                !applyLifeChangeReplacements(next, player.id, -castAltCosts.blitz.lifeCost).blocked))
          ) {
            castAltMode = 'blitz';
            rawCost = blitzEff.cost;
            additionalGeneric = blitzEff.additionalGeneric;
            costToPay = blitzEff.cost;
            tapPlan = blitzPlan;
          }
        }
        // Auto-fallback to Foil discard-2 or Fury pitch-Evoke alternate cost when base mana isn't payable
        if (!tapPlan && fromHand && cardNameLowForModal === 'foil') {
          const pair = findFoilDiscardPair(next, player.id, cardInst.instanceId);
          if (pair) {
            const foilEff = computeEffectiveSpellCost(next, player, cardInst, castBoardLayerMap, { altCostStr: '{0}' });
            const foilPlan = computeAutoTapPlan(
              next,
              player.id,
              foilEff.cost,
              foilEff.additionalGeneric,
              0,
              castBoardLayerMap,
              undefined,
              undefined,
              cardInst.card,
              originalZone
            );
            if (foilPlan) {
              castAltMode = 'foil_alt';
              foilDiscardIds = pair;
              rawCost = foilEff.cost;
              additionalGeneric = foilEff.additionalGeneric;
              costToPay = foilEff.cost;
              tapPlan = foilPlan;
            }
          }
        }
        if (!tapPlan && fromHand && cardNameLowForModal === 'fury') {
          const pitchId = findPitchEvokeExileCard(next, player.id, cardInst.instanceId, 'R');
          if (pitchId) {
            const evokeEff = computeEffectiveSpellCost(next, player, cardInst, castBoardLayerMap, { altCostStr: '{0}' });
            const evokePlan = computeAutoTapPlan(
              next,
              player.id,
              evokeEff.cost,
              evokeEff.additionalGeneric,
              0,
              castBoardLayerMap,
              undefined,
              undefined,
              cardInst.card,
              originalZone
            );
            if (evokePlan) {
              castAltMode = 'pitch_evoke';
              pitchEvokeExileId = pitchId;
              rawCost = evokeEff.cost;
              additionalGeneric = evokeEff.additionalGeneric;
              costToPay = evokeEff.cost;
              tapPlan = evokePlan;
            }
          }
        }
      }
      const nashiLifeCost = fromExile && exilePerm.payLifeEqualMv ? Math.max(0, cardInst.card.cmc ?? 0) : 0;
      const nonNashiAltLifeCost =
        (castAltMode === 'blitz' ? castAltCosts.blitz?.lifeCost ?? 0 : 0) +
        (isMadnessCast ? exilePerm.madnessLifeCost ?? 0 : 0) +
        (isFlashbackCast ? gyPerm.flashbackLifeCost ?? 0 : 0) +
        phyrexianPurgeLifeCost;
      if (nashiLifeCost > 0 && !canPayLifeWithAshiok(next, player.id, nashiLifeCost, castBoardLayerMap)) {
        return fail(`Cannot pay ${nashiLifeCost} life for ${cardInst.card.name}.`);
      }
      if (nonNashiAltLifeCost > 0) {
        if (player.life < nonNashiAltLifeCost) {
          return fail(`Not enough life to pay ${nonNashiAltLifeCost} life for ${cardInst.card.name}.`);
        }
        if (applyLifeChangeReplacements(next, player.id, -nonNashiAltLifeCost).blocked) {
          return fail(`Cannot pay ${nonNashiAltLifeCost} life for ${cardInst.card.name} (life total can't change).`);
        }
      }
      if (!tapPlan) {
        return fail(
          `Not enough mana to cast ${cardInst.card.name}${isOverloadCast ? ` (Overload ${overloadCostStr})` : isEntwineCast ? ` (Entwine ${castAltCosts.entwine?.cost})` : ''}${additionalGeneric > 0 ? ` (includes +${additionalGeneric} commander tax)` : ''}.`
        );
      }

      recordUndoSnapshot(next, `${player.name} casts ${cardInst.card.name}`);
      next.actionSequence += 1;

      // Consume explicit mode request tags cleanly
      removeInternalTag(cardInst, 'cast_alt_mode');
      removeInternalTag(cardInst, 'cast_adventure');
      removeInternalTag(cardInst, 'pay_offspring');
      removeInternalTag(cardInst, 'pay_squad');
      removeInternalTag(cardInst, 'gift_promise');
      removeInternalTag(cardInst, 'miracle_eligible_turn');

      // Pay Foil discard-2 or Fury pitch-Evoke exile-red-card alternate costs
      if (foilDiscardIds) {
        for (const did of foilDiscardIds) {
          if (next.cards[did]?.zone === 'hand') {
            moveCardToZone(next, did, 'graveyard', { events });
            fireTriggers(next, 'discard', { sourceInstanceId: did, actorPlayerId: player.id }, events);
          }
        }
        events.push(`${player.name} discards an Island and another card to cast Foil without paying its mana cost.`);
      }
      if (pitchEvokeExileId && next.cards[pitchEvokeExileId]?.zone === 'hand') {
        const pitchedName = next.cards[pitchEvokeExileId].card.name;
        moveCardToZone(next, pitchEvokeExileId, 'exile', { events });
        setInternalTag(cardInst, 'evoke_cast', '1');
        events.push(`${player.name} exiles ${pitchedName} from hand to cast ${cardInst.card.name} via Evoke.`);
      }
      if (splicedBlessedBreath) {
        for (const hid of next.zones.hands[player.id] ?? []) {
          const hc = next.cards[hid];
          if (hc && hc.card.name.trim().toLowerCase() === 'blessed breath') {
            removeInternalTag(hc, 'splice_active');
          }
        }
        effectiveEffects = [
          ...effectiveEffects,
          {
            id: 'f2_blessed_breath_spliced',
            timing: 'spell_resolution',
            actions: [{ type: 'scripted_handler', scriptId: 'f2:blessed_breath' }],
            description: 'Spliced Blessed Breath — Target creature you control gains protection from chosen color until end of turn.',
            tier: 'scripted',
          },
        ];
        events.push(`${player.name} splices Blessed Breath onto ${cardInst.card.name} ({W}).`);
      }

      // Auto-tap required mana sources & deduct exact mana cost
      executeAutoTap(next, player, tapPlan.taps, events);
      if (harmonizeTapId && next.cards[harmonizeTapId] && !next.cards[harmonizeTapId].tapped) {
        next.cards[harmonizeTapId].tapped = true;
        fireTapOpponentCreatureTriggers(next, player.id, harmonizeTapId, events);
        events.push(`${player.name} taps ${next.cards[harmonizeTapId].card.name} for Harmonize.`);
      }
      if (convokeCreatureIds.length > 0) {
        for (const cid of convokeCreatureIds) {
          const cr = next.cards[cid];
          if (cr && !cr.tapped) {
            cr.tapped = true;
            fireTapOpponentCreatureTriggers(next, player.id, cid, events);
          }
        }
        events.push(`${player.name} taps ${convokeCreatureIds.length} creature(s) for Convoke.`);
      }
      if (nashiLifeCost > 0) {
        const lifeBeforeNashi = player.life;
        payLifeWithAshiokReplacement(next, player.id, nashiLifeCost, events);
        if (player.life < lifeBeforeNashi) {
          fireTriggers(
            next,
            'lose_life',
            { actorPlayerId: player.id, xValue: lifeBeforeNashi - player.life },
            events
          );
        }
      }
      if (nonNashiAltLifeCost > 0) {
        const lifeRep = applyLifeChangeReplacements(next, player.id, -nonNashiAltLifeCost);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          player.life += lifeRep.finalDelta;
          recordTurnLifeChange(next, player.id, lifeRep.finalDelta);
          if (lifeRep.finalDelta < 0) {
            fireTriggers(next, 'lose_life', { actorPlayerId: player.id, xValue: Math.abs(lifeRep.finalDelta) }, events);
          }
        }
      }
      // Mistrise Village: consume "next spell you cast this turn can't be countered"
      {
        const castAnchor = getStablePlayerTagAnchor(next, player.id);
        if (castAnchor && getInternalTagValue(castAnchor, 'next_spell_uncounterable_turn') === String(next.turnNumber)) {
          removeInternalTag(castAnchor, 'next_spell_uncounterable_turn');
          setInternalTag(cardInst, 'mistrise_uncounterable', '1');
        }
      }
      // Stamp Dash / Blitz / Offspring / Squad / Gift cast-payment tags for resolution!
      if (castAltMode === 'dash') {
        setInternalTag(cardInst, 'cast_dash_turn', String(next.turnNumber));
      } else if (castAltMode === 'blitz') {
        setInternalTag(cardInst, 'cast_blitz_turn', String(next.turnNumber));
      }
      if (wantsOffspring) {
        setInternalTag(cardInst, 'offspring_paid', '1');
      }
      if (squadTimes > 0) {
        setInternalTag(cardInst, 'squad_paid', String(squadTimes));
      }
      if (wantsGift && castAltCosts.gift) {
        // CR 702.174a/b: Promise requires a living opponent (never grant free Gift bonuses in 1-player Solo Goldfish!)
        const hasGiftOpponent = next.players.some((p) => p.id !== player.id && !p.eliminated);
        if (hasGiftOpponent) {
          setInternalTag(cardInst, 'gift_promised', '1');
          setInternalTag(cardInst, 'gift_pending_kind', castAltCosts.gift.kind);
        }
      }
      // Cavern of Souls: if Cavern mana matching this creature's chosen type was used to cast it, it can't be countered!
      if (isCreature(cardInst.card) && !isAdventureCast) {
        const castAnchor = getStablePlayerTagAnchor(next, player.id);
        const cavernTribe = castAnchor ? getInternalTagValue(castAnchor, `cavern_mana_t${next.turnNumber}`) : null;
        if (cavernTribe && hasInstanceSubtype(next, cardInst, cavernTribe)) {
          setInternalTag(cardInst, 'cavern_uncounterable', '1');
          removeInternalTag(castAnchor!, `cavern_mana_t${next.turnNumber}`);
        }
      }
      const manaBeforeW = player.manaPool.W;
      const manaBeforeU = player.manaPool.U;
      const manaBeforeB = player.manaPool.B;
      const manaBeforeR = player.manaPool.R;
      const manaBeforeG = player.manaPool.G;
      const manaBeforeTotal =
        manaBeforeW + manaBeforeU + manaBeforeB + manaBeforeR + manaBeforeG + player.manaPool.C;
      const remainingPool = payManaFromPoolForContext(
        next,
        player,
        costToPay,
        additionalGeneric,
        payXValue,
        cardInst.card,
        originalZone,
        null
      );
      if (!remainingPool) {
        return fail('Mana payment failed unexpectedly.');
      }
      const manaAfterTotal =
        remainingPool.W +
        remainingPool.U +
        remainingPool.B +
        remainingPool.R +
        remainingPool.G +
        remainingPool.C;
      const totalManaSpent = Math.max(0, manaBeforeTotal - manaAfterTotal);
      const colorsSpent =
        (manaBeforeW > remainingPool.W ? 1 : 0) +
        (manaBeforeU > remainingPool.U ? 1 : 0) +
        (manaBeforeB > remainingPool.B ? 1 : 0) +
        (manaBeforeR > remainingPool.R ? 1 : 0) +
        (manaBeforeG > remainingPool.G ? 1 : 0);
      player.manaPool = remainingPool;
      setInternalTag(cardInst, 'cast_mana_spent', String(totalManaSpent));
      setInternalTag(cardInst, 'cast_colors_spent', String(colorsSpent));

      // Record Maralen / Evelyn / Nashi / Valigarmanda / Edgar / Banon / Harmonize cast usage & clear exile play tags
      if (fromExile) {
        if (exilePerm.maralenId && next.cards[exilePerm.maralenId]) {
          setInternalTag(next.cards[exilePerm.maralenId], 'maralen_free_cast_used', String(next.turnNumber));
        }
        if (exilePerm.evelynId && next.cards[exilePerm.evelynId]) {
          setInternalTag(next.cards[exilePerm.evelynId], 'evelyn_play_used', String(next.turnNumber));
        }
        if (exilePerm.nashiBatchId) {
          const nashiAnchor = getStablePlayerTagAnchor(next, player.id);
          if (nashiAnchor) setInternalTag(nashiAnchor, `nashi_used_${exilePerm.nashiBatchId}`, '1');
        }
        if (exilePerm.valigarmandaBatchId) {
          const valiAnchor = getStablePlayerTagAnchor(next, player.id);
          if (valiAnchor) setInternalTag(valiAnchor, `vali_used_${exilePerm.valigarmandaBatchId}`, '1');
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
        if (gyPerm.lockeId) {
          const lAnchor = getStablePlayerTagAnchor(next, player.id);
          if (lAnchor) setInternalTag(lAnchor, `locke_cast_used_${gyPerm.lockeId}_t${next.turnNumber}`, '1');
          removeInternalTag(cardInst, 'locke_castable');
        }
        if (isFlashbackCast) {
          setInternalTag(cardInst, 'flashback_cast', '1');
        }
        if (aftermathFace) {
          setInternalTag(cardInst, 'aftermath_cast', '1');
          cardInst.activeFaceIndex = 1;
        }
        if (gyPerm.harmonize) {
          removeInternalTag(cardInst, 'harmonize_eot');
          setInternalTag(cardInst, 'cast_via_harmonize', '1');
        }
      }
      if (fromHand) {
        setInternalTag(cardInst, 'cast_from_hand', '1');
      }
      if (isAdventureCast) {
        setInternalTag(cardInst, 'casting_adventure', '1');
        cardInst.activeFaceIndex = 1;
      }

      // Casting an MDFC as a spell uses its front face (unless casting Adventure or Aftermath back face!)
      if (!isAdventureCast && !aftermathFace && cardInst.activeFaceIndex === 1) {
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

      const effectiveHasAutomatedModal =
        Boolean(modalSpec && action.chosenModes && action.chosenModes.length > 0) &&
        effectiveEffects.length > 0 &&
        !effectiveEffects.every((e) => e.actions.every((a) => a.type === 'manual_fallback'));
      const effectiveStackTier =
        effectiveHasAutomatedModal && (compiled.tier === 'manual' || compiled.tier === 'partial')
          ? 'compiled'
          : compiled.tier;
      const stackItem: StackItem = {
        id: `stk_${next.actionSequence}_${cardInst.instanceId}`,
        kind: 'spell',
        sourceInstanceId: cardInst.instanceId,
        controllerId: player.id,
        cardName: isAdventureCast && advFace ? advFace.name : aftermathFace ? aftermathFace.name : cardInst.card.name,
        card: cardInst.card,
        targets,
        chosenModes: resolvedF2ChosenModes ?? (isAdventureCast ? undefined : action.chosenModes),
        xValue:
          rawCost.xCount > 0 || action.xValue !== undefined || needsBlightXCost
            ? xValue
            : undefined,
        automationTier: effectiveStackTier,
        compiledEffects: effectiveEffects,
        requiresManualResolution: effectiveStackTier === 'manual',
        createdAtTurn: next.turnNumber,
      };
      next.stack.push(stackItem);

      // CR 601.2h: Pay cast-time sacrifice creature additional cost (Fling, Kazuul's Fury) & bind Layer-7 LKI to stackItem!
      if (castSacCreature && castSacCreature.zone === 'battlefield') {
        const sacPt = getEffectivePowerToughness(next, castSacCreature.instanceId, castBoardLayerMap);
        const sacPow = Math.max(0, sacPt?.power ?? parseStatNumber(castSacCreature.card.power));
        const sacTgh = Math.max(0, sacPt?.toughness ?? parseStatNumber(castSacCreature.card.toughness));
        const sacMv = Math.max(0, castSacCreature.card.cmc ?? 0);
        const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
        const lkiAnchor = getStablePlayerTagAnchor(next, player.id) ?? cardInst;
        if (lkiAnchor) {
          setInternalTag(lkiAnchor, `sac_lki_${safeId}`, `${sacPow},${sacTgh},${sacMv}`);
        }
        setInternalTag(cardInst, 'last_sac_power', String(sacPow));
        moveCardToZone(next, castSacCreature.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            fireTriggers(
              next,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
        fireTriggers(next, 'sacrifice', { sourceInstanceId: castSacCreature.instanceId, actorPlayerId: player.id }, events);
        events.push(`${player.name} sacrifices ${castSacCreature.card.name} (power ${sacPow}) to cast ${cardInst.card.name}.`);
      }

      // CR 601.2h: Pay cast-time Blight X additional cost (Soul Immolation)
      if (needsBlightXCost && castBlightX > 0 && castBlightCreature && castBlightCreature.zone === 'battlefield') {
        const rep = applyCounterReplacements(next, castBlightCreature.instanceId, '-1/-1', castBlightX, 'effect', {
          actingPlayerId: player.id,
        });
        if (rep.finalAmount > 0) {
          castBlightCreature.counters['-1/-1'] = (castBlightCreature.counters['-1/-1'] ?? 0) + rep.finalAmount;
          fireTriggers(
            next,
            'counters_put',
            {
              sourceInstanceId: castBlightCreature.instanceId,
              actorPlayerId: player.id,
              counterType: '-1/-1',
              counterAmount: rep.finalAmount,
              xValue: rep.finalAmount,
            },
            events
          );
        }
        const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
        const lkiAnchor = getStablePlayerTagAnchor(next, player.id) ?? cardInst;
        if (lkiAnchor) {
          setInternalTag(lkiAnchor, `blight_paid_${safeId}`, String(castBlightX));
        }
        events.push(`${player.name} blights ${castBlightX} on ${castBlightCreature.card.name} to cast ${cardInst.card.name}.`);
      }

      // Unbound Flourishing: Double X on permanent X spells (when X > 0); copy instant/sorcery X spells even when X = 0!
      if (rawCost.xCount > 0) {
        const isInstOrSorc = isInstant(cardInst.card) || isSorcery(cardInst.card);
        if (isInstOrSorc || xValue > 0) {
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
            if (isInstOrSorc) {
              const copyResolutionEffects = effectiveEffects.filter((e) => e.timing === 'spell_resolution');
              for (let ui = 0; ui < unboundCount; ui++) {
                next.stack.push({
                  ...stackItem,
                  id: `${stackItem.id}_unbound_copy_${ui + 1}`,
                  sourceInstanceId: '',
                  isCopy: true,
                  abilityText: `Unbound Flourishing copy of ${cardInst.card.name}`,
                  targets: targets.map((t) => ({ ...t })),
                  compiledEffects: copyResolutionEffects.length > 0 ? copyResolutionEffects : undefined,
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
      }

      // Sword of Wealth and Power delayed spell copy: copy the next instant or sorcery spell cast this turn!
      if (isInstant(cardInst.card) || isSorcery(cardInst.card)) {
        const swordAnchor = getStablePlayerTagAnchor(next, player.id);
        const swordKey = `sword_copy_inst_sorc_t${next.turnNumber}`;
        const swordCopies = swordAnchor ? parseInt(getInternalTagValue(swordAnchor, swordKey) ?? '0', 10) || 0 : 0;
        if (swordAnchor && swordCopies > 0) {
          removeInternalTag(swordAnchor, swordKey);
          const copyResolutionEffects = effectiveEffects.filter((e) => e.timing === 'spell_resolution');
          for (let si = 0; si < swordCopies; si++) {
            next.stack.push({
              ...stackItem,
              id: `${stackItem.id}_unbound_copy_sword_${si + 1}`,
              sourceInstanceId: '',
              isCopy: true,
              abilityText: `Sword of Wealth and Power copy of ${cardInst.card.name}`,
              targets: targets.map((t) => ({ ...t })),
              compiledEffects: copyResolutionEffects.length > 0 ? copyResolutionEffects : undefined,
            });
          }
          events.push(`Sword of Wealth and Power copies ${cardInst.card.name} ${swordCopies} time(s).`);
        }
      }

      // Track casts for pod stats & first-spell-each-turn rules (Radagast of Rhosgobel, etc.)
      player.cardsCastThisGame[cardInst.card.name] =
        (player.cardsCastThisGame[cardInst.card.name] ?? 0) + 1;
      recordTurnSpellCast(next, player.id);
      player.castSpellIdsThisTurn = [...(player.castSpellIdsThisTurn ?? []), cardInst.instanceId];
      if (isInstant(cardInst.card) || isSorcery(cardInst.card) || isAdventureCast) {
        recordInstantSorceryCastThisTurn(next, player.id);
      }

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
        let legalTargets = getLegalTargetsForCardSpell(next, player.id, cardInst, reqTarget, castBoardLayerMap, undefined, isAdventureCast);
        if (isTimelyWardInstantOnly) {
          legalTargets = legalTargets.filter(
            (t) =>
              t.type === 'card' &&
              Boolean(next.cards[t.instanceId]?.isCommander) &&
              canTargetPermanent(next, t.instanceId, player.id, castBoardLayerMap)
          );
        }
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
        setInternalTag(cardInst, 'cast_from_zone', originalZone);
        const allowInteractiveEntwine = Boolean(
          castAltCosts.entwine &&
            legalModalModeIndices &&
            legalModalModeIndices.length === modalSpec.modes.length &&
            computeAutoTapPlan(
              next,
              player.id,
              parseManaCost(castAltCosts.entwine.cost),
              0,
              0,
              castBoardLayerMap,
              undefined,
              undefined,
              cardInst.card,
              originalZone
            ) !== null
        );
        next.pendingChoice = buildModalPendingChoice({
          state: next,
          playerId: player.id,
          cardName: cardInst.card.name,
          oracleText: cardInst.card.oracleText ?? '',
          cardTypeLine: cardInst.card.typeLine,
          allowedModeIndices: legalModalModeIndices,
          allowEntwine: allowInteractiveEntwine,
          sourceInstanceId: cardInst.instanceId,
          stackItemId: stackItem.id,
        });
      }

      // Fire `becomes_target` triggers for any explicit battlefield permanent OR player targets + Vadmir crime trigger
      for (const ref of targets) {
        if (ref.type === 'card' && next.cards[ref.instanceId]?.zone === 'battlefield') {
          fireTriggers(
            next,
            'becomes_target',
            {
              sourceInstanceId: ref.instanceId,
              actorPlayerId: player.id,
              targetingStackItemId: stackItem.id,
            },
            events
          );
        } else if (ref.type === 'player') {
          fireTriggers(
            next,
            'becomes_target',
            {
              targetPlayerId: ref.playerId,
              actorPlayerId: player.id,
              targetingStackItemId: stackItem.id,
            },
            events
          );
        }
      }
      fireVadmirCrimeTriggers(next, player.id, targets, events);
      enforceWardOnTargets(next, player, targets, stackItem, events, castBoardLayerMap);

      // Trigger Storm (CR 702.40) and Cascade (CR 702.85 — including multiple Cascade instances like Maelstrom Wanderer!)
      if (hasStorm(cardInst.card)) {
        createStormCopies(next, stackItem, events);
      }
      const cascadeCount = countCascadeInstances(cardInst.card);
      for (let ci = 0; ci < cascadeCount; ci++) {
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
        const selfCastXValue =
          stackItem.xValue !== undefined
            ? stackItem.xValue
            : /where\s+x\s+is\s+the\s+amount\s+of\s+mana\s+spent\s+to\s+cast\s+it/i.test(selfEff.description ?? '')
              ? totalManaSpent
              : undefined;
        next.stack.push({
          id: `stk_${next.actionSequence}_${next.stack.length + 1}_${cardInst.instanceId}_cast`,
          kind: 'triggered_ability',
          sourceInstanceId: cardInst.instanceId,
          controllerId: player.id,
          cardName: cardInst.card.name,
          card: cardInst.card,
          abilityText: selfEff.description,
          targets: targets.map((t) => ({ ...t })),
          xValue: selfCastXValue,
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

      // Fire `cast_spell` triggers (including Prosper Pact Boon for ALL exile casts: normal, Cascade, Discover!)
      fireTriggers(
        next,
        'cast_spell',
        {
          actorPlayerId: player.id,
          spellCard: cardInst,
          spellStackItemId: stackItem.id,
          spellTargets: targets,
          castFromZone: originalZone,
          xValue: stackItem.xValue,
          manaSpent: totalManaSpent,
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

      // Support Transmute from hand (CR 702.53a — sorcery speed) when card is in controller's hand!
      if (perm.zone === 'hand' && perm.ownerId === player.id && canActivateTransmute(next, player.id, perm.instanceId)) {
        recordUndoSnapshot(next, `${player.name} transmutes ${perm.card.name}`);
        next.actionSequence += 1;
        const trRes = activateTransmute(next, player.id, perm.instanceId);
        if (!trRes.ok) return fail(trRes.error ?? 'Failed to transmute card.');
        events.push(...trRes.events);
        return finish();
      }

      // Support Ninjutsu & Commander Ninjutsu (CR 702.49a/d): Yuriko {U}{B} from hand/command (0 commander tax!), Fallen Shinobi, Nashi {3}{B} from hand, or Satoru Umezawa {2}{U}{B} from hand!
      const isNinjutsuStep =
        next.step === 'declare_blockers' ||
        next.step === 'first_strike_damage' ||
        next.step === 'combat_damage' ||
        next.step === 'end_of_combat';
      const nativeNinjaInfo = getCardNinjutsuInfo(perm.card) ?? (() => {
        const fallbackCost = getNativeNinjutsuCostString(perm.card);
        return fallbackCost ? { costStr: fallbackCost, fromCommandZone: false } : null;
      })();
      const isEligibleNinjutsuZone =
        perm.ownerId === player.id &&
        ((perm.zone === 'hand' && (nativeNinjaInfo !== null || isCreature(perm.card))) ||
          (perm.zone === 'command' && Boolean(nativeNinjaInfo?.fromCommandZone)));
      if (
        isEligibleNinjutsuZone &&
        next.combat.active &&
        isNinjutsuStep &&
        (!action.effectId || action.effectId.toLowerCase().includes('ninjutsu'))
      ) {
        const satoruLm =
          hasActiveLayerEffects(next) || boardMayHaveAbilityRemoval(next)
            ? evaluateContinuousEffects(next, { battlefieldOnly: true })
            : null;
        const satoruPerms = next.zones.battlefield
          .map((bid) => next.cards[bid])
          .filter((bp): bp is CardInstance =>
            Boolean(
              bp &&
                !isPhasedOut(bp) &&
                !bp.faceDown &&
                !satoruLm?.[bp.instanceId]?.abilitiesRemoved &&
                bp.controllerId === player.id &&
                (satoruLm?.[bp.instanceId]?.activeName ?? bp.card.name).trim().toLowerCase() === 'satoru umezawa'
            )
          );
        const canUseSatoruHere = perm.zone === 'hand' && isCreature(perm.card) && satoruPerms.length > 0;
        const canUseNativeHere =
          nativeNinjaInfo !== null && (perm.zone === 'hand' || (perm.zone === 'command' && nativeNinjaInfo.fromCommandZone));
        if (canUseNativeHere || canUseSatoruHere) {
          const legalUnblockedEntries = next.combat.attackers.filter((a) => {
            const ac = next.cards[a.attackerId];
            return Boolean(
              ac &&
                ac.zone === 'battlefield' &&
                ac.controllerId === player.id &&
                !a.blocked &&
                a.blockerIds.length === 0 &&
                (next.step !== 'declare_blockers' || hasDefenderDeclaredBlockers(next, a.defendingPlayerId))
            );
          });
          const explicitBounceRef = action.targets?.find((t) => t.type === 'card');
          const unblockedEntry = explicitBounceRef
            ? legalUnblockedEntries.find((a) => a.attackerId === explicitBounceRef.instanceId)
            : legalUnblockedEntries[0];
          if (explicitBounceRef && !unblockedEntry) {
            return fail('Ninjutsu target must be an unblocked attacking creature you control.');
          }
          if (unblockedEntry) {
            let chosenNinjaCostStr: string | null = null;
            let chosenNinjaCost: ReturnType<typeof parseManaCost> | null = null;
            let ninjaPlan: ReturnType<typeof computeAutoTapPlan> = null;
            let usedSatoruLabel = false;
            const candidates: Array<{ costStr: string; satoru: boolean }> = [];
            if (canUseNativeHere && nativeNinjaInfo) {
              candidates.push({ costStr: nativeNinjaInfo.costStr, satoru: false });
            }
            if (canUseSatoruHere) {
              candidates.push({ costStr: '{2}{U}{B}', satoru: true });
            }
            candidates.sort((a, b) => parseManaCost(a.costStr).cmc - parseManaCost(b.costStr).cmc);
            for (const cand of candidates) {
              const parsed = parseManaCost(cand.costStr);
              const plan = computeAutoTapPlan(next, player.id, parsed, 0, 0, satoruLm);
              if (plan) {
                chosenNinjaCostStr = cand.costStr;
                chosenNinjaCost = parsed;
                ninjaPlan = plan;
                usedSatoruLabel = cand.satoru;
                break;
              }
            }
            if (!ninjaPlan || !chosenNinjaCost || !chosenNinjaCostStr) {
              return fail(
                `Not enough mana to activate ${nativeNinjaInfo?.fromCommandZone ? 'Commander Ninjutsu' : 'Ninjutsu'} ${candidates[0]?.costStr ?? ''}.`
              );
            }
            const labelKind =
              !usedSatoruLabel && nativeNinjaInfo?.fromCommandZone
                ? 'Commander Ninjutsu'
                : usedSatoruLabel
                  ? 'Ninjutsu (Satoru Umezawa)'
                  : 'Ninjutsu';
            recordUndoSnapshot(next, `${player.name} activates ${labelKind} for ${perm.card.name}`);
            next.actionSequence += 1;
            executeAutoTap(next, player, ninjaPlan.taps, events);
            const remNinja = payManaFromPoolForContext(next, player, chosenNinjaCost, 0, 0);
            if (!remNinja) return fail('Failed to pay Ninjutsu mana cost.');
            player.manaPool = remNinja;
            const bouncedId = unblockedEntry.attackerId;
            const defPid = unblockedEntry.defendingPlayerId;
            const defPwId = unblockedEntry.defendingPlaneswalkerId;
            removePermanentFromCombat(next, bouncedId);
            moveCardToZone(next, bouncedId, 'hand', { events });
            perm.controllerId = player.id;
            // CR 702.49a/d: Put ninja onto the battlefield tapped AND attacking BEFORE firing ETB triggers (no commander tax!).
            moveCardToZone(next, perm.instanceId, 'battlefield', {
              toOwnerId: player.id,
              tapped: true,
              events,
            });
            if (next.zones.battlefield.includes(perm.instanceId)) {
              next.combat.attackers.push({
                attackerId: perm.instanceId,
                defendingPlayerId: defPid,
                defendingPlaneswalkerId: defPwId,
                blockerIds: [],
                blocked: false,
              });
              fireTriggers(next, 'etb', { sourceInstanceId: perm.instanceId, actorPlayerId: player.id }, events);
            }
            // Fire Satoru Umezawa's once-per-turn Ninjutsu trigger for any Satorus still on the battlefield!
            for (const sat of satoruPerms) {
              if (sat.zone !== 'battlefield' || sat.instanceId === bouncedId) continue;
              const satKey = `satoru_ninjutsu_used_t${next.turnNumber}`;
              if (getInternalTagValue(sat, satKey) === '1') continue;
              setInternalTag(sat, satKey, '1');
              next.stack.push({
                id: `stk_satoru_${next.actionSequence}_${next.stack.length + 1}_${sat.instanceId}`,
                kind: 'triggered_ability',
                sourceInstanceId: sat.instanceId,
                controllerId: player.id,
                cardName: sat.card.name,
                card: sat.card,
                abilityText: 'Whenever you activate a ninjutsu ability, look at the top three cards of your library. Put one into your hand and the rest on the bottom.',
                targets: [],
                automationTier: 'scripted',
                compiledEffects: [
                  {
                    id: 'satoru_ninjutsu_trig',
                    timing: 'triggered',
                    actions: [{ type: 'scripted_handler', scriptId: 'v4:satoru_ninjutsu_look' }],
                    description: 'Look at the top three cards of your library, put one into hand and the rest on bottom.',
                    tier: 'scripted',
                  },
                ],
                createdAtTurn: next.turnNumber,
              });
            }
            next.passedPriorityPlayerIds = [];
            const nMsg = `${player.name} activates ${labelKind} ${chosenNinjaCostStr}: puts ${perm.card.name} onto the battlefield tapped and attacking.`;
            events.push(nMsg);
            appendLog(next, 'ability', nMsg, { actorPlayerId: player.id, cardName: perm.card.name });
            runStateBasedActions(next, events, (deadId, deadCtrl) =>
              fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
            );
            return finish();
          }
        }
      }

      // Support Foretell special action from hand (CR 702.143a — pay {2} during your turn, exile face down)
      if (
        perm.zone === 'hand' &&
        perm.ownerId === player.id &&
        isActive &&
        getForetellCost(perm.card) &&
        (!action.effectId || action.effectId === 'foretell')
      ) {
        const foretellPayCost = parseManaCost('{2}');
        const foretellPlan = computeAutoTapPlan(next, player.id, foretellPayCost, 0, 0);
        if (!foretellPlan) {
          return fail(`Not enough mana ({2}) to foretell ${perm.card.name}.`);
        }
        recordUndoSnapshot(next, `${player.name} foretells a card`);
        next.actionSequence += 1;
        executeAutoTap(next, player, foretellPlan.taps, events);
        const remForetell = payManaFromPoolForContext(next, player, foretellPayCost, 0, 0, null, null, null);
        if (!remForetell) return fail('Failed to pay {2} to foretell.');
        player.manaPool = remForetell;
        moveCardToZone(next, perm.instanceId, 'exile', {
          faceDown: true,
          visibleToPlayerIds: [player.id],
          events,
        });
        setInternalTag(perm, 'foretold_by', `${player.id}@${next.turnNumber}`);
        const ftMsg = `${player.name} foretells a card face down into exile ({2}).`;
        events.push(ftMsg);
        appendLog(next, 'ability', ftMsg, { actorPlayerId: player.id });
        return finish();
      }

      // Support Feasting Troll King graveyard return: "Sacrifice three Foods: Return this card from your graveyard to the battlefield. Activate only during your turn."
      if (
        perm.zone === 'graveyard' &&
        perm.ownerId === player.id &&
        perm.card.name.trim().toLowerCase() === 'feasting troll king'
      ) {
        if (!isActive) {
          return fail('Feasting Troll King can only be returned from your graveyard during your turn.');
        }
        const ftkLm = hasActiveLayerEffects(next)
          ? evaluateContinuousEffects(next, { battlefieldOnly: true })
          : null;
        const ownFoods = next.zones.battlefield
          .map((bid) => next.cards[bid])
          .filter((c): c is CardInstance =>
            Boolean(
              c &&
                !isPhasedOut(c) &&
                c.controllerId === player.id &&
                (ftkLm?.[c.instanceId]
                  ? ftkLm[c.instanceId].subtypes.includes('Food')
                  : !c.faceDown && getActiveFaceTypeLine(c).toLowerCase().includes('food'))
            )
          )
          .slice(0, 3);
        if (ownFoods.length < 3) {
          return fail(`Feasting Troll King requires sacrificing 3 Foods (only ${ownFoods.length} available).`);
        }
        recordUndoSnapshot(next, `${player.name} sacrifices 3 Foods to return Feasting Troll King`);
        next.actionSequence += 1;
        for (const f of ownFoods) {
          moveCardToZone(next, f.instanceId, 'graveyard', { events });
          fireTriggers(next, 'sacrifice', { sourceInstanceId: f.instanceId, actorPlayerId: player.id }, events);
        }
        perm.controllerId = player.id;
        const ftkTapped = evaluateEnteredTapped(next, perm.instanceId).entersTapped;
        moveCardToZone(next, perm.instanceId, 'battlefield', {
          toOwnerId: player.id,
          tapped: ftkTapped,
          events,
          onEnteredBattlefield: (enteredId) => {
            fireTriggers(next, 'etb', { sourceInstanceId: enteredId, actorPlayerId: player.id }, events);
          },
        });
        const ftkMsg = `${player.name} sacrifices 3 Foods to return Feasting Troll King from graveyard to the battlefield.`;
        events.push(ftkMsg);
        appendLog(next, 'ability', ftkMsg, { actorPlayerId: player.id, cardName: perm.card.name, instanceId: perm.instanceId });
        runStateBasedActions(next, events, (deadId, deadCtrl) =>
          fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
        );
        return finish();
      }

      // Support graveyard activated self-return abilities (e.g. The Falcon, Airship Restored)
      if (perm.zone === 'graveyard' && perm.ownerId === player.id) {
        const gyCompiled = compileCard(perm.card);
        const gyEffs = gyCompiled.effects.filter(
          (e) =>
            e.timing === 'activated' &&
            e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.startsWith('return_self_from_gy:'))
        );
        const chosenGy = action.effectId
          ? gyEffs.find((e) => e.id === action.effectId)
          : gyEffs[action.abilityIndex ?? 0] ?? gyEffs[0];
        if (!chosenGy) return fail('You do not control that permanent on the battlefield.');
        if (/\bactivate\s+only\s+as\s+a\s+sorcery\b/i.test(chosenGy.description ?? '') && (!isActive || !isMainPhase || next.stack.length > 0)) {
          return fail(`${perm.card.name}'s graveyard ability can only be activated as a sorcery.`);
        }
        const gyDiscard = chosenGy.activationCost?.discard ?? 0;
        if (gyDiscard > 0 && (next.zones.hands[player.id]?.length ?? 0) < gyDiscard) {
          return fail(`Requires discarding ${gyDiscard} card(s) from hand.`);
        }
        const gyMana = chosenGy.activationCost?.mana ? parseManaCost(chosenGy.activationCost.mana) : null;
        const gyPlan = gyMana ? computeAutoTapPlan(next, player.id, gyMana, 0, 0) : { taps: [], resultingPool: player.manaPool };
        if (gyMana && !gyPlan) return fail(`Not enough mana to activate ${perm.card.name} from graveyard.`);
        recordUndoSnapshot(next, `${player.name} activates ${perm.card.name} from graveyard`);
        next.actionSequence += 1;
        if (gyMana && gyPlan) {
          executeAutoTap(next, player, gyPlan.taps, events);
          const remGy = payManaFromPoolForContext(next, player, gyMana, 0, 0);
          if (!remGy) return fail('Failed to pay activation mana cost.');
          player.manaPool = remGy;
        }
        for (let di = 0; di < gyDiscard; di++) {
          const hand = next.zones.hands[player.id] ?? [];
          const dId = hand[hand.length - 1];
          if (dId) {
            moveCardToZone(next, dId, 'graveyard', { events });
            fireTriggers(next, 'discard', { sourceInstanceId: dId, actorPlayerId: player.id }, events);
          }
        }
        next.stack.push({
          id: `stk_${next.actionSequence}_${perm.instanceId}`,
          kind: 'activated_ability',
          sourceInstanceId: perm.instanceId,
          controllerId: player.id,
          cardName: perm.card.name,
          card: perm.card,
          abilityText: chosenGy.description,
          targets: [],
          automationTier: chosenGy.tier,
          compiledEffects: [chosenGy],
          createdAtTurn: next.turnNumber,
        });
        next.passedPriorityPlayerIds = [];
        const gyMsg = `${player.name} activates ${perm.card.name} from graveyard: ${chosenGy.description}`;
        events.push(gyMsg);
        appendLog(next, 'ability', gyMsg, { actorPlayerId: player.id, cardName: perm.card.name });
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

      // Planeswalker loyalty ability routing (CR 306.5d / 606 — check ACTIVE face so Creature//PW DFCs can activate front-face abilities!)
      if (isActivePlaneswalker(perm) && (!action.effectId || action.effectId.startsWith('ext_loyalty:'))) {
        const activeFaceIdx = perm.activeFaceIndex ?? 0;
        const loyaltyAbilities = parseLoyaltyAbilities(perm.card, activeFaceIdx);
        if (loyaltyAbilities.length > 0) {
          let loyaltyIdx = action.abilityIndex ?? 0;
          if (action.effectId && action.effectId.startsWith('ext_loyalty:')) {
            const compiledPw = compileCard(perm.card);
            const matchedEff = compiledPw.effects.find((e) => e.id === action.effectId);
            if (matchedEff) {
              const foundIdx = findLoyaltyAbilityIndex(perm.card, matchedEff, activeFaceIdx);
              if (foundIdx !== -1) loyaltyIdx = foundIdx;
            }
          }
          recordUndoSnapshot(next, `${player.name} activates ${perm.card.name} loyalty ability`);
          next.actionSequence += 1;
          const pwRes = activateLoyaltyAbility(next, player.id, perm.instanceId, loyaltyIdx, action.xValue, {
            targets: action.targets,
            events,
            onDied: (deadId, deadCtrl, prevFace) =>
              fireTriggers(
                next,
                'dies',
                { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                events
              ),
          });
          if (!pwRes.ok) return fail(pwRes.error ?? 'Cannot activate loyalty ability.');
          events.push(...pwRes.events);
          next.passedPriorityPlayerIds = [];
          runStateBasedActions(next, events, (deadId, deadCtrl, prevFace) =>
            fireTriggers(
              next,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            )
          );
          return finish();
        }
      }

      const activeLayerForGrant =
        hasActiveLayerEffects(next) || boardMayHaveAbilityRemoval(next)
          ? evaluateContinuousEffects(next, { battlefieldOnly: true })
          : null;
      const actRestriction = getPlayerCastOrActivateRestriction(next, player.id, 'activate', perm, activeLayerForGrant);
      if (actRestriction) return fail(actRestriction);

      const compiled = compileCard(perm.card);
      // CR 708.2: Face-down permanents have NO printed activated or mana abilities!
      const activatable = perm.faceDown
        ? []
        : compiled.effects.filter(
            (e) =>
              (e.timing === 'activated' || e.timing === 'mana_ability') &&
              effectBelongsToActiveFace(perm, e, compiled.effects)
          );
      // Drana and Linvala: borrow all activated abilities of all creatures your opponents control!
      if (!perm.faceDown) {
        for (const borrowed of getDranaBorrowedActivatedEffects(next, perm, activeLayerForGrant)) {
          activatable.push(borrowed);
        }
      }
      // Support Ragost, Deft Gastronaut granted Food ability on any artifact you control & Clan Crafter granted Background ability on commanders you own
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
      // Animal Boneyard & Underworld Connections granted land abilities
      if (activeLayerForGrant?.[perm.instanceId]?.isLand ?? isActiveLand(perm)) {
        for (const bid of next.zones.battlefield) {
          const att = next.cards[bid];
          if (!att || isPhasedOut(att) || att.faceDown || att.attachedTo !== perm.instanceId) continue;
          if (activeLayerForGrant?.[bid]?.abilitiesRemoved) continue;
          const an = (activeLayerForGrant?.[bid]?.activeName ?? att.card.name).trim().toLowerCase();
          if (an === 'animal boneyard') {
            activatable.push({
              id: 'granted_animal_boneyard',
              timing: 'activated',
              tier: 'scripted',
              description: "{T}, Sacrifice a creature: You gain life equal to the sacrificed creature's toughness. (Animal Boneyard)",
              activationCost: { tap: true },
              actions: [{ type: 'scripted_handler', scriptId: 'v4:f1_animal_boneyard_act' }],
            });
          } else if (an === 'underworld connections') {
            activatable.push({
              id: 'granted_underworld_connections',
              timing: 'activated',
              tier: 'scripted',
              description: '{T}, Pay 1 life: Draw a card. (Underworld Connections)',
              activationCost: { tap: true, life: 1 },
              actions: [{ type: 'draw', amount: 1, target: 'self' }],
            });
          }
        }
      }
      // Quilled Sliver: All Slivers have "{T}: This permanent deals 1 damage to target attacking or blocking creature."
      const hasAnyQuilledSliverOnBoard = next.zones.battlefield.some((bid) => {
        const bp = next.cards[bid];
        return Boolean(
          bp &&
            !isPhasedOut(bp) &&
            !bp.faceDown &&
            !activeLayerForGrant?.[bid]?.abilitiesRemoved &&
            (activeLayerForGrant?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase() === 'quilled sliver'
        );
      });
      if (hasAnyQuilledSliverOnBoard && hasInstanceSubtype(next, perm, 'sliver')) {
        activatable.push({
          id: 'f3_quilled_sliver_ping',
          timing: 'activated',
          tier: 'scripted',
          description: '{T}: This permanent deals 1 damage to target attacking or blocking creature. (Quilled Sliver)',
          activationCost: { tap: true },
          actions: [{ type: 'scripted_handler', scriptId: 'v4:f3_quilled_sliver_ping' }],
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

      // Special non-tap / token-tap / artifact-tap mana abilities (Vivi Ornitier, Baylen, Urza LHA, Hazel)
      const specialManaKind = getSpecialDirectManaKind(perm, chosen);
      if (specialManaKind) {
        if (!canActivateSpecialDirectMana(next, player, perm, chosen, specialManaKind, isActive, activeLayerForGrant)) {
          return fail(`${perm.card.name}'s mana ability cannot be activated right now.`);
        }
        recordUndoSnapshot(next, `${player.name} activates ${perm.card.name}`);
        next.actionSequence += 1;
        if (specialManaKind === 'vivi') {
          const onceKey = `act_once_${chosen.id.replace(/[^a-z0-9_]/gi, '')}`;
          setInternalTag(perm, onceKey, String(next.turnNumber));
          const amt = Math.max(0, getEffectivePowerToughness(next, perm.instanceId)?.power ?? 0);
          const col: ManaColor = action.manaColorChoice === 'U' ? 'U' : 'R';
          player.manaPool[col] += amt;
          const m = `${player.name} activates ${perm.card.name} for ${amt} {${col}}.`;
          events.push(m);
          appendLog(next, 'ability', m, { actorPlayerId: player.id, cardName: perm.card.name, instanceId: perm.instanceId });
        } else if (specialManaKind === 'cabbage_merchant') {
          const foods = next.zones.battlefield
            .map((id) => next.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    !c.faceDown &&
                    c.controllerId === player.id &&
                    !c.tapped &&
                    getActiveFaceTypeLine(c).toLowerCase().includes('food')
                )
            )
            .slice(0, 2);
          for (const f of foods) f.tapped = true;
          const col: ManaColor = action.manaColorChoice && action.manaColorChoice !== 'C' ? action.manaColorChoice : 'G';
          player.manaPool[col] += 1;
          const m = `${player.name} taps 2 Foods for ${perm.card.name} and adds {${col}}.`;
          events.push(m);
          appendLog(next, 'ability', m, { actorPlayerId: player.id, cardName: perm.card.name, instanceId: perm.instanceId });
        } else if (specialManaKind === 'baylen') {
          const toks = next.zones.battlefield
            .map((id) => next.cards[id])
            .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === player.id && c.isToken && !c.tapped))
            .slice(0, 2);
          for (const t of toks) t.tapped = true;
          const col: ManaColor = action.manaColorChoice && action.manaColorChoice !== 'C' ? action.manaColorChoice : 'G';
          player.manaPool[col] += 1;
          const m = `${player.name} taps 2 tokens for ${perm.card.name} and adds {${col}}.`;
          events.push(m);
          appendLog(next, 'ability', m, { actorPlayerId: player.id, cardName: perm.card.name, instanceId: perm.instanceId });
        } else if (specialManaKind === 'urza_lha') {
          const art = next.zones.battlefield
            .map((id) => next.cards[id])
            .find((c) => {
              if (!c || isPhasedOut(c) || c.controllerId !== player.id || c.tapped) return false;
              const isArt = activeLayerForGrant?.[c.instanceId]
                ? activeLayerForGrant[c.instanceId].isArtifact
                : !c.faceDown && isArtifact(c.card);
              return isArt;
            });
          if (art) art.tapped = true;
          player.manaPool.U += 1;
          const m = `${player.name} taps ${art?.card.name ?? 'an artifact'} for ${perm.card.name} and adds {U}.`;
          events.push(m);
          appendLog(next, 'ability', m, { actorPlayerId: player.id, cardName: perm.card.name, instanceId: perm.instanceId });
        } else if (specialManaKind === 'hazel') {
          perm.tapped = true;
          if (
            !isFullManualMode(next) &&
            (activeLayerForGrant?.[perm.instanceId]?.isCreature ?? isActiveCreature(perm, next.turnNumber))
          ) {
            fireTapOpponentCreatureTriggers(next, player.id, perm.instanceId, events);
          }
          const lifeRep = applyLifeChangeReplacements(next, player.id, -2);
          if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
            player.life += lifeRep.finalDelta;
            if (lifeRep.finalDelta < 0) {
              fireTriggers(next, 'lose_life', { actorPlayerId: player.id, xValue: Math.abs(lifeRep.finalDelta) }, events);
            }
          }
          const availToks = next.zones.battlefield
            .map((id) => next.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.controllerId === player.id &&
                    c.isToken &&
                    !c.tapped &&
                    c.instanceId !== perm.instanceId
                )
            );
          const chosenToks = availToks;
          for (const t of chosenToks) t.tapped = true;
          const col: ManaColor = action.manaColorChoice && action.manaColorChoice !== 'C' ? action.manaColorChoice : 'G';
          player.manaPool[col] += chosenToks.length;
          const m = `${player.name} taps ${perm.card.name} and ${chosenToks.length} token(s) for ${chosenToks.length} {${col}}.`;
          events.push(m);
          appendLog(next, 'ability', m, { actorPlayerId: player.id, cardName: perm.card.name, instanceId: perm.instanceId });
        }
        runStateBasedActions(next, events, (deadId, deadCtrl) =>
          fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
        );
        return { state: next, ok: true, events };
      }

      // #63 rule: NEVER allow activating `ext_act:<tag>:...` abilities with truly unsupported extended costs for free!
      const parsedExtCosts = parseExtendedActCostTags(chosen.id, chosen.description, chosen, perm.card.name);
      if (parsedExtCosts === null) {
        return fail(
          `${perm.card.name}'s ability requires an additional cost — resolve via Tabletop Assist.`
        );
      }

      const restrictionErr = checkActivationRestrictions(next, perm, chosen, isActive, isMainPhase);
      if (restrictionErr) {
        return fail(restrictionErr);
      }

      // Route pure tap mana abilities (with NO extended activation costs) to TAP_FOR_MANA cleanly
      if (chosen.timing === 'mana_ability' && parsedExtCosts.length === 0) {
        return applyAction(state, {
          type: 'TAP_FOR_MANA',
          playerId: action.playerId,
          instanceId: action.instanceId,
          color: action.manaColorChoice,
        });
      }

      const isEquipPlaneswalker = chosen.actions.some(
        (a) => a.type === 'scripted_handler' && a.scriptId.startsWith('equip:planeswalker:')
      );
      const isEquip = isEquipPlaneswalker || chosen.actions.some((a) => a.type === 'equip');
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

      const saddleAct = chosen.actions.find(
        (a): a is { type: 'scripted_handler'; scriptId: string } =>
          a.type === 'scripted_handler' &&
          (a.scriptId.startsWith('saddle_mount:') || a.scriptId.startsWith('v4:saddle_mount:'))
      );
      if (saddleAct) {
        if (!isActive || !isMainPhase || next.stack.length > 0) {
          return fail(`Saddle on ${perm.card.name} can only be activated as a sorcery.`);
        }
        const saddleParts = saddleAct.scriptId.split(':');
        const saddleReq = Math.max(1, parseInt(saddleParts[saddleParts.length - 1] ?? '1', 10) || 1);
        let availPower = 0;
        for (const bid of next.zones.battlefield) {
          if (bid === perm.instanceId) continue;
          const c = next.cards[bid];
          if (!c || isPhasedOut(c) || c.controllerId !== player.id || c.tapped) continue;
          if (!(activeLayerForGrant?.[bid]?.isCreature ?? isActiveCreature(c, next.turnNumber))) continue;
          availPower += Math.max(0, getEffectivePowerToughness(next, bid, activeLayerForGrant)?.power ?? 0);
        }
        if (availPower < saddleReq) {
          return fail(
            `Saddle ${saddleReq} on ${perm.card.name} requires other untapped creatures with total power ${saddleReq} (only ${availPower} available).`
          );
        }
      }

      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'commander_effect:lathril_drain_10')) {
        const otherUntappedElves = next.zones.battlefield.filter((bid) => {
          if (bid === perm.instanceId) return false;
          const e = next.cards[bid];
          if (!e || isPhasedOut(e) || e.controllerId !== player.id || e.tapped) return false;
          return hasInstanceSubtype(next, e, 'elf');
        }).length;
        if (otherUntappedElves < 10) {
          return fail(`Lathril, Blade of the Elves requires tapping 10 other untapped Elves (only ${otherUntappedElves} available).`);
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:morcant_proliferate')) {
        const untappedElves = next.zones.battlefield.filter((bid) => {
          const e = next.cards[bid];
          if (!e || isPhasedOut(e) || e.controllerId !== player.id || e.tapped) return false;
          return hasInstanceSubtype(next, e, 'elf');
        }).length;
        if (untappedElves < 3) {
          return fail(`High Perfect Morcant requires tapping 3 untapped Elves (only ${untappedElves} available).`);
        }
      }
      // CR 716.2a: Class level-up progression — strictly sorcery speed & sequential (`curLvl === targetLvl - 1`)!
      const classTargetLvl = getClassLevelUpTarget(chosen);
      if (classTargetLvl !== null) {
        if (!isActive || !isMainPhase || next.stack.length > 0) {
          return fail(`${perm.card.name}: Class level-up abilities can only be activated as a sorcery.`);
        }
        const curClassLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
        if (curClassLvl !== classTargetLvl - 1) {
          return fail(
            `${perm.card.name} must be Level ${classTargetLvl - 1} to advance to Level ${classTargetLvl} (currently Level ${curClassLvl}).`
          );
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
          return Boolean(
            cr &&
              !isPhasedOut(cr) &&
              cr.controllerId === player.id &&
              !cr.tapped &&
              (activeLayerForGrant?.[bid]?.isCreature ?? isActiveCreature(cr, next.turnNumber))
          );
        }).length;
        const hasOwnTrig = next.stack.some((s) => s.kind === 'triggered_ability' && s.controllerId === player.id);
        if (untappedCreas < 2 || !hasOwnTrig) {
          return fail('Kirol requires tapping two untapped creatures you control and targeting a triggered ability you control.');
        }
      }

      const reqActTarget = isEquipPlaneswalker
        ? 'own_planeswalker'
        : isEquip
          ? 'own_creature'
          : getRequiredTargetKind([chosen], false, true);
      const actTargets: TargetRef[] = action.targets ? [...action.targets] : [];
      if (isEquipPlaneswalker) {
        if (actTargets.length > 0) {
          const ref = actTargets[0];
          const refCard = ref.type === 'card' ? next.cards[ref.instanceId] : undefined;
          const refIsPw = refCard
            ? (activeLayerForGrant?.[refCard.instanceId]?.isPlaneswalker ?? isActivePlaneswalker(refCard))
            : false;
          if (
            ref.type !== 'card' ||
            !refCard ||
            !canTargetPermanent(next, ref.instanceId, player.id, activeLayerForGrant) ||
            refCard.controllerId !== player.id ||
            !refIsPw
          ) {
            return fail('Equip planeswalker target must be a planeswalker you control that can be targeted.');
          }
        } else {
          const legalEquipPwTargets = getLegalTargetsForKind(next, player.id, 'own_planeswalker', activeLayerForGrant);
          if (legalEquipPwTargets.length === 0) {
            return fail('No legal planeswalker you control to equip.');
          }
        }
      } else if (isEquip) {
        if (actTargets.length > 0) {
          const ref = actTargets[0];
          const refCard = ref.type === 'card' ? next.cards[ref.instanceId] : undefined;
          const refIsCrea = refCard
            ? (activeLayerForGrant?.[refCard.instanceId]?.isCreature ?? isActiveCreature(refCard, next.turnNumber))
            : false;
          if (
            ref.type !== 'card' ||
            !refCard ||
            !canTargetPermanent(next, ref.instanceId, player.id, activeLayerForGrant) ||
            refCard.controllerId !== player.id ||
            !refIsCrea
          ) {
            return fail('Equip target must be a creature you control that can be targeted.');
          }
        } else {
          const legalEquipTargets = getLegalTargetsForKind(next, player.id, 'own_creature', activeLayerForGrant);
          if (legalEquipTargets.length === 0) {
            return fail('No legal creature you control to equip.');
          }
        }
      } else if (reqActTarget) {
        if (actTargets.length > 0) {
          for (const ref of actTargets) {
            if (!isValidExplicitTarget(next, player.id, ref, reqActTarget, perm, activeLayerForGrant)) {
              return fail(
                `Invalid target for ${perm.card.name}'s ability (wrong type, wrong zone, or protected by Hexproof/Shroud).`
              );
            }
          }
        } else {
          const legalActTargets = getLegalTargetsForKind(next, player.id, reqActTarget, activeLayerForGrant).filter(
            (ref) => ref.type !== 'card' || !sourceBlockedByTargetProtection(next, perm, ref.instanceId, activeLayerForGrant)
          );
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

      // Class level-up abilities (CR 716.2a): sorcery speed & strictly sequential
      const classLvlAction = chosen.actions.find(
        (a): a is { type: 'scripted_handler'; scriptId: string } =>
          a.type === 'scripted_handler' && a.scriptId.startsWith('v4:class_level_up:')
      );
      if (classLvlAction) {
        if (!isActive || !isMainPhase || next.stack.length > 0) {
          return fail('Class level abilities can only be activated as a sorcery.');
        }
        const targetLvl = parseInt(classLvlAction.scriptId.split(':')[2] ?? '2', 10) || 2;
        const curLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
        if (curLvl !== targetLvl - 1) {
          return fail(`${perm.card.name} must be Level ${targetLvl - 1} to advance to Level ${targetLvl}.`);
        }
      }

      // Room door unlock validation (Spiked Corridor // Torture Pit): sorcery speed & door must be locked
      const roomDoorActVal = chosen.actions.find(
        (a): a is { type: 'scripted_handler'; scriptId: string } =>
          a.type === 'scripted_handler' && a.scriptId.startsWith('v4:f1_unlock_room_door:')
      );
      if (roomDoorActVal) {
        if (!isActive || !isMainPhase || next.stack.length > 0) {
          return fail('Unlocking a Room door can only be done as a sorcery.');
        }
        const dIdx = roomDoorActVal.scriptId.endsWith(':1') ? '1' : '0';
        if (getInternalTagValue(perm, `room_door_${dIdx}`) === '1') {
          return fail(`That Room door on ${perm.card.name} is already unlocked.`);
        }
      }

      // Isochron Scepter: requires an imprinted instant card in exile
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f1_isochron_copy_cast')) {
        const impId = getInternalTagValue(perm, 'imprinted_card_id');
        if (!impId || next.cards[impId]?.zone !== 'exile') {
          return fail('Isochron Scepter has no imprinted card in exile.');
        }
      }

      // Rhys the Exiled: requires sacrificing another Elf
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f1_rhys_regen')) {
        const hasOtherElf = next.zones.battlefield.some((bid) => {
          if (bid === perm.instanceId) return false;
          const e = next.cards[bid];
          return Boolean(e && !isPhasedOut(e) && e.controllerId === player.id && hasInstanceSubtype(next, e, 'elf'));
        });
        if (!hasOtherElf) {
          return fail('Rhys the Exiled requires sacrificing another Elf.');
        }
      }

      // Animal Boneyard: requires sacrificing a creature
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f1_animal_boneyard_act')) {
        const hasSacCrea = next.zones.battlefield.some((bid) => {
          const e = next.cards[bid];
          if (!e || isPhasedOut(e) || e.controllerId !== player.id) return false;
          return activeLayerForGrant?.[bid] ? activeLayerForGrant[bid].isCreature : isActiveCreature(e, next.turnNumber);
        });
        if (!hasSacCrea) {
          return fail('Animal Boneyard requires sacrificing a creature.');
        }
      }

      // Wave F3 activated ability target validators (Quilled Sliver, Sorceress Queen, Tough Cookie, Selfless Samurai)
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_quilled_sliver_ping')) {
        if (!next.combat.active) {
          return fail('Quilled Sliver ability requires an attacking or blocking creature.');
        }
        const combatIds = new Set<string>([
          ...next.combat.attackers.map((a) => a.attackerId),
          ...next.combat.blockers.map((b) => b.blockerId),
        ]);
        const isLegalCombatTgt = (cid: string): boolean => {
          const ct = next.cards[cid];
          return Boolean(
            combatIds.has(cid) &&
              ct &&
              ct.zone === 'battlefield' &&
              !isPhasedOut(ct) &&
              canTargetPermanent(next, cid, player.id, activeLayerForGrant) &&
              !sourceBlockedByTargetProtection(next, perm, cid, activeLayerForGrant)
          );
        };
        if (actTargets.length > 0) {
          const ref = actTargets[0];
          if (ref.type !== 'card' || !isLegalCombatTgt(ref.instanceId)) {
            return fail('Quilled Sliver target must be an attacking or blocking creature.');
          }
        } else if (!Array.from(combatIds).some((cid) => isLegalCombatTgt(cid))) {
          return fail('No legal attacking or blocking creature to target.');
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_sorceress_queen')) {
        const isLegalSqTgt = (cid: string): boolean => {
          if (cid === perm.instanceId) return false;
          const t = next.cards[cid];
          if (!t || t.zone !== 'battlefield' || isPhasedOut(t)) return false;
          const isCrea = activeLayerForGrant?.[cid] ? activeLayerForGrant[cid].isCreature : isActiveCreature(t, next.turnNumber);
          return isCrea && canTargetPermanent(next, cid, player.id, activeLayerForGrant) && !sourceBlockedByTargetProtection(next, perm, cid, activeLayerForGrant);
        };
        if (actTargets.length > 0) {
          const ref = actTargets[0];
          if (ref.type !== 'card' || !isLegalSqTgt(ref.instanceId)) {
            return fail('Sorceress Queen requires another target creature.');
          }
        } else if (!next.zones.battlefield.some((bid) => isLegalSqTgt(bid))) {
          return fail('No other legal creature target for Sorceress Queen.');
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_tough_cookie_anim')) {
        const isLegalTcTgt = (cid: string): boolean => {
          const t = next.cards[cid];
          if (!t || t.zone !== 'battlefield' || isPhasedOut(t) || t.controllerId !== player.id) return false;
          const isArt = activeLayerForGrant?.[cid] ? activeLayerForGrant[cid].isArtifact : (!t.faceDown && isArtifact(t.card));
          const isCrea = activeLayerForGrant?.[cid] ? activeLayerForGrant[cid].isCreature : isActiveCreature(t, next.turnNumber);
          return isArt && !isCrea && canTargetPermanent(next, cid, player.id, activeLayerForGrant) && !sourceBlockedByTargetProtection(next, perm, cid, activeLayerForGrant);
        };
        if (actTargets.length > 0) {
          const ref = actTargets[0];
          if (ref.type !== 'card' || !isLegalTcTgt(ref.instanceId)) {
            return fail('Tough Cookie requires a target noncreature artifact you control.');
          }
        } else if (!next.zones.battlefield.some((bid) => isLegalTcTgt(bid))) {
          return fail('No legal noncreature artifact you control for Tough Cookie.');
        }
      }
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_selfless_samurai_indestructible')) {
        const isLegalSamuraiTgt = (cid: string): boolean => {
          if (cid === perm.instanceId) return false;
          const t = next.cards[cid];
          if (!t || t.zone !== 'battlefield' || isPhasedOut(t) || t.controllerId !== player.id) return false;
          const isCrea = activeLayerForGrant?.[cid] ? activeLayerForGrant[cid].isCreature : isActiveCreature(t, next.turnNumber);
          return isCrea && canTargetPermanent(next, cid, player.id, activeLayerForGrant) && !sourceBlockedByTargetProtection(next, perm, cid, activeLayerForGrant);
        };
        if (actTargets.length > 0) {
          const ref = actTargets[0];
          if (ref.type !== 'card' || !isLegalSamuraiTgt(ref.instanceId)) {
            return fail('Selfless Samurai requires another target creature you control.');
          }
        } else if (!next.zones.battlefield.some((bid) => isLegalSamuraiTgt(bid))) {
          return fail('No other legal creature you control for Selfless Samurai.');
        }
      }

      // Wick, the Whorled Mind: "{U}{B}{R}, Sacrifice a Snail" requires controlling a Snail
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:wick_sac_snail')) {
        const hasOwnSnail = next.zones.battlefield.some((bid) => {
          const b = next.cards[bid];
          if (!b || isPhasedOut(b) || b.controllerId !== player.id) return false;
          const bIsCrea = activeLayerForGrant?.[bid]
            ? activeLayerForGrant[bid].isCreature
            : isActiveCreature(b, next.turnNumber);
          return bIsCrea && hasInstanceSubtype(next, b, 'snail');
        });
        if (!hasOwnSnail) {
          return fail('You must control a Snail to activate Wick, the Whorled Mind.');
        }
      }

      // Kogla, the Titan Ape: {1}{G} bounce requires controlling a legal Human target (Layer 1/4 & face-down aware)
      const isKoglaBounce = chosen.actions.some(
        (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:kogla_bounce_human'
      );
      if (isKoglaBounce) {
        const isLegalOwnHuman = (cid: string): boolean => {
          const b = next.cards[cid];
          if (!b || b.zone !== 'battlefield' || isPhasedOut(b) || b.faceDown || b.controllerId !== player.id) {
            return false;
          }
          return hasInstanceSubtype(next, b, 'human') && canTargetPermanent(next, cid, player.id);
        };
        if (actTargets.length > 0) {
          const ref = actTargets[0];
          if (ref.type !== 'card' || !isLegalOwnHuman(ref.instanceId)) {
            return fail('Kogla requires a target Human you control.');
          }
        } else {
          const hasHuman = next.zones.battlefield.some((bid) => bid !== perm.instanceId && isLegalOwnHuman(bid));
          if (!hasHuman) {
            return fail('You must control a Human to activate Kogla.');
          }
        }
      }

      // Camellia, the Seedmiser: Forage requires a Food you control OR 3+ cards in graveyard
      const isCamelliaForage = chosen.actions.some(
        (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:camellia_forage'
      );
      if (isCamelliaForage) {
        const hasFood = next.zones.battlefield.some((bid) => {
          const b = next.cards[bid];
          return Boolean(
            b &&
              !isPhasedOut(b) &&
              b.controllerId === player.id &&
              getActiveFaceTypeLine(b).toLowerCase().includes('food')
          );
        });
        const has3Gy = (next.zones.graveyards[player.id]?.length ?? 0) >= 3;
        if (!hasFood && !has3Gy) {
          return fail('Camellia requires a Food or 3 cards in your graveyard to Forage.');
        }
      }

      // Lair of the Hydra: X cannot be 0 (`v4:animate_land:*:X`)
      const isAnimateLandX = chosen.actions.some(
        (a) =>
          a.type === 'scripted_handler' &&
          a.scriptId.startsWith('v4:animate_land:') &&
          a.scriptId.split(':')[4]?.toUpperCase() === 'X'
      );
      if (isAnimateLandX && action.xValue !== undefined && action.xValue <= 0) {
        return fail(`${perm.card.name}: X must be 1 or greater.`);
      }

      // Chatterfang: validate explicit X <= number of Squirrels controlled (Layer 1/4 aware, allowing X=0!)
      const isChatterfangAct = chosen.actions.some(
        (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:chatterfang_pump'
      );
      if (isChatterfangAct && action.xValue !== undefined && action.xValue > 0) {
        const sqCount = next.zones.battlefield.filter((bid) => {
          const b = next.cards[bid];
          return Boolean(
            b &&
              !isPhasedOut(b) &&
              !b.faceDown &&
              b.controllerId === player.id &&
              hasInstanceSubtype(next, b, 'squirrel')
          );
        }).length;
        if (action.xValue > sqCount) {
          return fail(`Chatterfang requires sacrificing ${action.xValue} Squirrels (only ${sqCount} controlled).`);
        }
      }

      const isOddAcornPump = chosen.actions.some(
        (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:odd_acorn_gang_pump'
      );
      if (isOddAcornPump) {
        if (!isActive || !isMainPhase || next.stack.length > 0) {
          return fail("The Odd Acorn Gang's ability can only be activated as a sorcery.");
        }
        const hasUntappedSq = next.zones.battlefield.some((bid) => {
          const b = next.cards[bid];
          return Boolean(
            b &&
              !isPhasedOut(b) &&
              !b.faceDown &&
              b.controllerId === player.id &&
              !b.tapped &&
              hasInstanceSubtype(next, b, 'squirrel') &&
              (!b.summoningSick || hasKeyword(getEffectiveKeywords(next, bid), 'haste'))
          );
        });
        if (!hasUntappedSq) {
          return fail('The Odd Acorn Gang requires an untapped Squirrel without summoning sickness.');
        }
      }
      const isSquirrelNestAct = chosen.actions.some(
        (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:squirrel_nest_token'
      );
      if (isSquirrelNestAct) {
        const attachedLand = perm.attachedTo ? next.cards[perm.attachedTo] : undefined;
        if (!attachedLand || attachedLand.zone !== 'battlefield' || attachedLand.tapped) {
          return fail('Squirrel Nest requires an untapped enchanted land.');
        }
      }

      const cost = chosen.activationCost;
      const stationSacReq = getStationSacrificeRequirement(chosen.id);
      const stationSacCandidates = stationSacReq
        ? findStationSacrificeCandidates(next, player.id, stationSacReq, perm.instanceId)
        : [];
      if (stationSacReq && stationSacCandidates.length === 0) {
        return fail(`${perm.card.name} requires sacrificing a ${stationSacReq}.`);
      }
      if (!isEquip && actTargets.length > 0) {
        const actReqKind = getRequiredTargetKind([chosen], false, true);
        if (actReqKind) {
          for (const ref of actTargets) {
            if (!isValidExplicitTarget(next, player.id, ref, actReqKind, perm)) {
              return fail(`Invalid target for ${perm.card.name}'s activated ability.`);
            }
          }
        }
      }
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
        // CR 119.4: A player whose life total can't change (Platinum Emperion / Teferi's Protection) cannot pay life > 0,
        // so there is no life-payment event for Ashiok, Wicked Manipulator to replace!
        if (applyLifeChangeReplacements(next, player.id, -cost.life).blocked) {
          return fail("Cannot pay life cost while your life total can't change.");
        }
        const hasOwnAshiok = next.zones.battlefield.some((bid) => {
          const bp = next.cards[bid];
          return Boolean(
            bp &&
              !isPhasedOut(bp) &&
              !bp.faceDown &&
              !activeLayerForGrant?.[bid]?.abilitiesRemoved &&
              bp.controllerId === player.id &&
              (activeLayerForGrant?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase() === 'ashiok, wicked manipulator'
          );
        });
        const canPayViaAshiok = hasOwnAshiok && (next.zones.libraries[player.id]?.length ?? 0) >= cost.life;
        if (!canPayViaAshiok && player.life < cost.life) {
          return fail('Not enough life to activate ability.');
        }
      }
      if (cost?.discard && (next.zones.hands[player.id]?.length ?? 0) < cost.discard) {
        return fail(`Requires discarding ${cost.discard} card(s) from hand.`);
      }
      if (
        cost?.sacrificeSelf &&
        !perm.faceDown &&
        !activeLayerForGrant?.[perm.instanceId]?.abilitiesRemoved &&
        (activeLayerForGrant?.[perm.instanceId]?.activeName ?? perm.card.name).trim().toLowerCase() === 'hithlain rope'
      ) {
        return fail(`${perm.card.name} can't be sacrificed.`);
      }

      const rawActX = (action as { xValue?: number }).xValue;
      const isGogoAbility = chosen.actions.some(
        (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:gogo_copy_ability'
      );
      const actXValue = isGogoAbility
        ? rawActX !== undefined
          ? Math.max(0, rawActX)
          : 1
        : Math.max(0, rawActX ?? 0);
      if (isGogoAbility) {
        if (actXValue <= 0) {
          return fail("Gogo, Master of Mimicry: X can't be 0.");
        }
        const isGogoStackItem = (s: StackItem): boolean =>
          Boolean(
            s.compiledEffects?.some((ce) =>
              ce.actions.some((ca) => ca.type === 'scripted_handler' && ca.scriptId === 'v4:gogo_copy_ability')
            )
          );
        const explicitStackTgt = actTargets.find((t) => t.type === 'stack');
        if (explicitStackTgt && explicitStackTgt.type === 'stack') {
          const targetS = next.stack.find((s) => s.id === explicitStackTgt.stackItemId);
          if (!targetS || targetS.kind === 'spell' || targetS.controllerId !== player.id || isGogoStackItem(targetS)) {
            return fail("Gogo, Master of Mimicry can only copy another activated or triggered ability you control (and cannot copy itself).");
          }
        } else {
          const copyable = next.stack.some(
            (s) => s.kind !== 'spell' && s.controllerId === player.id && !isGogoStackItem(s)
          );
          if (!copyable) {
            return fail("No copyable activated or triggered ability you control on the stack for Gogo, Master of Mimicry.");
          }
        }
      }

      const targetsOwnCreatureForHojo =
        isEquip ||
        reqActTarget === 'own_creature' ||
        actTargets.some(
          (ref) =>
            ref.type === 'card' &&
            next.cards[ref.instanceId]?.controllerId === player.id &&
            (activeLayerForGrant?.[ref.instanceId]?.isCreature ?? isActiveCreature(next.cards[ref.instanceId], next.turnNumber))
        );
      let tapPlan: ReturnType<typeof computeAutoTapPlan> = {
        taps: [],
        resultingPool: player.manaPool,
      };
      const isDranaBorrowAct = chosen.id.startsWith('drana_borrow:');
      const parsedActMana = cost?.mana ? parseManaCost(cost.mana) : null;
      const effectiveActMana =
        parsedActMana && isDranaBorrowAct
          ? {
              ...parseManaCost(''),
              generic: getReducedTotalManaCost(parsedActMana),
              xCount: parsedActMana.xCount,
              cmc: getReducedTotalManaCost(parsedActMana),
            }
          : parsedActMana;
      const reducedAct = effectiveActMana
        ? applyActivatedAbilityCostReduction(next, perm, effectiveActMana, activeLayerForGrant, {
            targetsOwnCreature: targetsOwnCreatureForHojo,
            effectId: chosen.id,
          })
        : { cost: null, usedHojoId: undefined };
      const manaCost = reducedAct.cost;
      const isValkiCopy = chosen.actions.some(
        (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:valki_become_copy'
      );
      let resolvedActX = isGogoAbility
        ? actXValue
        : manaCost && manaCost.xCount > 0
          ? isAnimateLandX
            ? Math.max(1, action.xValue ?? 1)
            : Math.max(0, action.xValue ?? 1)
          : actXValue;
      if (isValkiCopy && action.xValue === undefined && manaCost && manaCost.xCount > 0) {
        const availForValki = cost?.tap
          ? collectPlayerManaSources(next, player.id, activeLayerForGrant).sortedSources.filter(
              (s) => s.instanceId !== perm.instanceId
            )
          : undefined;
        const valkiExiled = next.zones.exile
          .map((eid) => next.cards[eid])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  isCreature(c.card) &&
                  (getInternalTagValue(c, 'exiled_by_valki') === perm.instanceId ||
                    getInternalTagValue(c, 'exiled_by') === perm.instanceId)
              )
          );
        const poolExiled =
          valkiExiled.length > 0
            ? valkiExiled
            : next.zones.exile
                .map((eid) => next.cards[eid])
                .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)));
        const sortedByCmc = [...poolExiled].sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
        const affordableCmc = sortedByCmc.find(
          (c) =>
            computeAutoTapPlan(
              next,
              player.id,
              manaCost,
              0,
              Math.max(0, c.card.cmc ?? 0),
              activeLayerForGrant,
              undefined,
              availForValki,
              null,
              null,
              {
                sourceCard: perm.card,
                isEquip: false,
                isArtifactSource: Boolean(activeLayerForGrant?.[perm.instanceId]?.isArtifact ?? isActiveArtifact(perm)),
              }
            ) !== null
        )?.card.cmc;
        resolvedActX = affordableCmc ?? sortedByCmc[0]?.card.cmc ?? 1;
      }
      if (manaCost) {
        const availManaSources = cost?.tap
          ? collectPlayerManaSources(next, player.id, activeLayerForGrant).sortedSources.filter(
              (s) => s.instanceId !== perm.instanceId
            )
          : undefined;
        tapPlan = computeAutoTapPlan(
          next,
          player.id,
          manaCost,
          0,
          resolvedActX,
          activeLayerForGrant,
          undefined,
          availManaSources,
          null,
          null,
          {
            sourceCard: perm.card,
            isEquip,
            isArtifactSource: Boolean(activeLayerForGrant?.[perm.instanceId]?.isArtifact ?? isActiveArtifact(perm)),
          }
        );
        if (!tapPlan) {
          return fail(`Not enough mana to activate ${perm.card.name}.`);
        }
      }

      // CR 702.171a Saddle N: select other untapped active creatures (Layer-4 aware) to tap at activation time!
      const saddleTapIds: string[] = [];
      if (saddleAct) {
        const saddleParts = saddleAct.scriptId.split(':');
        const saddleReq = Math.max(1, parseInt(saddleParts[saddleParts.length - 1] ?? '1', 10) || 1);
        const reserved = new Set<string>(tapPlan ? tapPlan.taps.map((t) => t.instanceId) : []);
        reserved.add(perm.instanceId);
        const riders = next.zones.battlefield
          .map((bid) => next.cards[bid])
          .filter((cr): cr is CardInstance =>
            Boolean(
              cr &&
                !isPhasedOut(cr) &&
                cr.controllerId === player.id &&
                !cr.tapped &&
                !reserved.has(cr.instanceId) &&
                (activeLayerForGrant?.[cr.instanceId]?.isCreature ?? isActiveCreature(cr, next.turnNumber))
            )
          )
          .map((cr) => ({
            cr,
            pow: Math.max(0, getEffectivePowerToughness(next, cr.instanceId, activeLayerForGrant)?.power ?? 0),
          }))
          .filter((r) => r.pow > 0)
          .sort((a, b) => b.pow - a.pow);
        let totalPow = 0;
        for (const r of riders) {
          saddleTapIds.push(r.cr.instanceId);
          totalPow += r.pow;
          if (totalPow >= saddleReq) break;
        }
        if (totalPow < saddleReq) {
          return fail(
            `Saddle ${saddleReq} on ${perm.card.name} requires other untapped creatures with total power ${saddleReq} (only ${totalPow} available).`
          );
        }
      }

      const kirolTapIds: string[] = [];
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:kirol_copy_trigger')) {
        const reserved = new Set<string>(tapPlan ? tapPlan.taps.map((t) => t.instanceId) : []);
        if (cost?.tap) reserved.add(perm.instanceId);
        const untappedForKirol = next.zones.battlefield
          .map((bid) => next.cards[bid])
          .filter(
            (cr): cr is CardInstance =>
              Boolean(
                cr &&
                  !isPhasedOut(cr) &&
                  cr.controllerId === player.id &&
                  !cr.tapped &&
                  !reserved.has(cr.instanceId) &&
                  (activeLayerForGrant?.[cr.instanceId]?.isCreature ?? isActiveCreature(cr, next.turnNumber))
              )
          )
          .slice(0, 2);
        if (untappedForKirol.length < 2) {
          return fail('Kirol requires tapping two untapped creatures you control.');
        }
        for (const cr of untappedForKirol) kirolTapIds.push(cr.instanceId);
      }

      const peregrinFoodIds: string[] = [];
      if (chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:peregrin_sac_foods')) {
        const foods = next.zones.battlefield
          .map((bid) => next.cards[bid])
          .filter((f): f is CardInstance =>
            Boolean(
              f &&
                !isPhasedOut(f) &&
                f.controllerId === player.id &&
                (activeLayerForGrant?.[f.instanceId]
                  ? activeLayerForGrant[f.instanceId].subtypes.includes('Food')
                  : !f.faceDown && f.card.typeLine.toLowerCase().includes('food'))
            )
          )
          .slice(0, 3);
        if (foods.length < 3) {
          return fail(`Peregrin Took requires sacrificing 3 Foods (only ${foods.length} available).`);
        }
        for (const f of foods) peregrinFoodIds.push(f.instanceId);
      }

      const protectedTargetIds = new Set(
        actTargets.filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card').map((t) => t.instanceId)
      );
      const extRes =
        parsedExtCosts.length > 0
          ? selectExtendedActCostResources(
              next,
              player,
              perm,
              chosen,
              parsedExtCosts,
              tapPlan ? new Set(tapPlan.taps.map((t) => t.instanceId)) : undefined,
              activeLayerForGrant,
              rawActX,
              protectedTargetIds
            )
          : null;
      if (extRes && !extRes.ok) {
        return fail(extRes.error ?? `Cannot pay additional cost for ${perm.card.name}.`);
      }

      recordUndoSnapshot(next, `${player.name} activates ${perm.card.name}`);
      next.actionSequence += 1;

      if (
        /(?:activate\s+(?:only\s+)?once\s+each\s+turn|only\s+once\s+each\s+turn|\bonce\s+each\s+turn\.|^boast\b|\bboast\s*[—-])/i.test(
          chosen.description ?? ''
        )
      ) {
        const onceKey = `act_once_${chosen.id.replace(/[^a-z0-9_]/gi, '')}`;
        setInternalTag(perm, onceKey, String(next.turnNumber));
      }

      const effectiveChosen =
        extRes && extRes.ok && extRes.sacIds.length > 0
          ? stripPaidSelfSacrificeActions(chosen)
          : chosen;
      // Sage of Hours: removing all +1/+1 counters is an ACTIVATION COST (CR 602.2), so capture count onto stackItem.xValue immediately!
      const isSageOfHoursAct = chosen.actions.some(
        (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_sage_of_hours_act'
      );
      let sageCountersRemoved: number | undefined;
      if (isSageOfHoursAct) {
        sageCountersRemoved = Math.max(0, perm.counters['+1/+1'] ?? 0);
        if (sageCountersRemoved > 0) {
          delete perm.counters['+1/+1'];
        }
      }
      const isImmediateMana = isPureExtendedManaAbility(chosen, parsedExtCosts.length > 0);
      let stackItem: StackItem | null = null;
      if (!isImmediateMana) {
        // CR 602.2a / 603.3: Put the activated ability onto the stack BEFORE paying costs so triggers
        // fired during cost payment (e.g. Sakura-Tribe Elder sacrifice + Blood Artist + Zulaport Cutthroat)
        // go on top of the activated ability and are captured cleanly by simultaneous trigger ordering!
        stackItem = {
          id: `stk_${next.actionSequence}_${perm.instanceId}`,
          kind: 'activated_ability',
          sourceInstanceId: perm.instanceId,
          controllerId: player.id,
          cardName: perm.card.name,
          card: perm.card,
          abilityText: chosen.description,
          targets: actTargets,
          xValue:
            sageCountersRemoved !== undefined
              ? sageCountersRemoved
              : (manaCost?.xCount ?? 0) > 0 || rawActX !== undefined
                ? resolvedActX
                : undefined,
          automationTier: chosen.tier,
          compiledEffects: [effectiveChosen],
          createdAtTurn: next.turnNumber,
        };
        next.stack.push(stackItem);
        // Illusionist's Bracers: Whenever an ability of equipped creature is activated, if it isn't a mana ability (CR 605.1a), copy it!
        const isLoyaltyAbility =
          chosen.id.startsWith('ext_loyalty:') || /^[+\-\u2212]?(?:\d+|X):/i.test((chosen.description ?? '').trim());
        const isCr605ManaAbility =
          chosen.timing === 'mana_ability' ||
          (!isLoyaltyAbility &&
            reqActTarget === null &&
            actTargets.length === 0 &&
            (chosen.actions.some(
              (a) =>
                a.type === 'add_mana' ||
                (a.type === 'scripted_handler' &&
                  /^(?:v4:)?(?:mana_scaled:|mana_add:|add_mana|dynamic:add_mana|tap_for_mana)/.test(a.scriptId))
            ) ||
              /^[^:]*:\s*add\b/i.test(chosen.description ?? '')));
        if (!isCr605ManaAbility) {
          const permIsCreaForBracers = activeLayerForGrant?.[perm.instanceId]
            ? activeLayerForGrant[perm.instanceId].isCreature
            : isActiveCreature(perm, next.turnNumber);
          if (permIsCreaForBracers) {
            let bracersCount = 0;
            for (const bid of next.zones.battlefield) {
              const eq = next.cards[bid];
              if (!eq || isPhasedOut(eq) || eq.faceDown || eq.attachedTo !== perm.instanceId) continue;
              if (activeLayerForGrant?.[bid]?.abilitiesRemoved) continue;
              if ((activeLayerForGrant?.[bid]?.activeName ?? eq.card.name).trim().toLowerCase() === "illusionist's bracers") {
                bracersCount++;
              }
            }
            for (let bi = 0; bi < bracersCount; bi++) {
              next.stack.push({
                ...stackItem,
                id: `${stackItem.id}_bracers_copy_${bi + 1}`,
                isCopy: true,
                targets: actTargets.map((t) => ({ ...t })),
                abilityText: `Illusionist's Bracers copy: ${chosen.description}`,
              });
            }
            if (bracersCount > 0) {
              events.push(`Illusionist's Bracers copies ${perm.card.name}'s activated ability ${bracersCount} time(s).`);
            }
          }
        }
        next.passedPriorityPlayerIds = [];
      }

      if (manaCost && tapPlan) {
        executeAutoTap(next, player, tapPlan.taps, events);
        const rem = payManaFromPoolForContext(next, player, manaCost, 0, resolvedActX, null, null, {
          sourceCard: perm.card,
          isEquip,
          isArtifactSource: Boolean(activeLayerForGrant?.[perm.instanceId]?.isArtifact ?? isActiveArtifact(perm)),
        });
        if (!rem) return fail('Failed to pay activation mana cost.');
        player.manaPool = rem;
      }
      if (reducedAct.usedHojoId && next.cards[reducedAct.usedHojoId]) {
        setInternalTag(next.cards[reducedAct.usedHojoId], 'hojo_reduce_used_turn', String(next.turnNumber));
        events.push(`Professor Hojo reduces activation cost by {2}.`);
      }
      // Professor Hojo once-per-turn card draw: decoupled from mana cost & own-turn restriction!
      // Triggers whenever one or more creatures controlled by Hojo's controller become the target of ANY activated ability!
      const targetedCreatureControllers = new Set<string>();
      for (const ref of actTargets) {
        if (ref.type === 'card') {
          const tc = next.cards[ref.instanceId];
          if (
            tc &&
            tc.zone === 'battlefield' &&
            (activeLayerForGrant?.[tc.instanceId]?.isCreature ?? isActiveCreature(tc, next.turnNumber))
          ) {
            targetedCreatureControllers.add(tc.controllerId);
          }
        }
      }
      if (isEquip && targetedCreatureControllers.size === 0) {
        targetedCreatureControllers.add(player.id);
      }
      for (const targetCtrlId of targetedCreatureControllers) {
        for (const bid of next.zones.battlefield) {
          const hp = next.cards[bid];
          if (
            !hp ||
            isPhasedOut(hp) ||
            hp.faceDown ||
            activeLayerForGrant?.[bid]?.abilitiesRemoved ||
            hp.controllerId !== targetCtrlId ||
            hp.card.name.trim().toLowerCase() !== 'professor hojo'
          ) {
            continue;
          }
          if (getInternalTagValue(hp, 'hojo_draw_used_turn') === String(next.turnNumber)) continue;
          setInternalTag(hp, 'hojo_draw_used_turn', String(next.turnNumber));
          drawCardsForPlayer(next, targetCtrlId, 1, events);
          events.push(`Professor Hojo triggers: ${next.players.find((pl) => pl.id === targetCtrlId)?.name ?? targetCtrlId} draws a card.`);
        }
      }
      if (cost?.tap) {
        perm.tapped = true;
        if (activeLayerForGrant?.[perm.instanceId]?.isCreature ?? isActiveCreature(perm, next.turnNumber)) {
          fireTapOpponentCreatureTriggers(next, player.id, perm.instanceId, events);
        }
      }
      // CR 702.171a: Tap Saddle riders at activation time (not resolution!) and mark cost paid
      if (saddleTapIds.length > 0) {
        for (const sid of saddleTapIds) {
          const sInst = next.cards[sid];
          if (sInst) sInst.tapped = true;
        }
        if (stackItem) {
          const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
          setInternalTag(perm, `saddle_cost_paid_${safeId}`, '1');
        }
      }
      // Pay Kirol tap-2-creatures cost at activation time
      for (const kid of kirolTapIds) {
        const kInst = next.cards[kid];
        if (kInst) kInst.tapped = true;
      }
      // Pay Peregrin Took sacrifice-3-Foods cost at activation time (CR 602.2b: prevents infinite stack spam!)
      if (peregrinFoodIds.length === 3) {
        for (const fid of peregrinFoodIds) {
          if (next.cards[fid]?.zone === 'battlefield') {
            moveCardToZone(next, fid, 'graveyard', { events });
            fireTriggers(next, 'sacrifice', { sourceInstanceId: fid, actorPlayerId: player.id }, events);
          }
        }
        if (stackItem) {
          const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
          const pAnchor = getStablePlayerTagAnchor(next, player.id) ?? perm;
          if (pAnchor) setInternalTag(pAnchor, `peregrin_cost_paid_${safeId}`, '1');
        }
      }
      // Pay Phoenix Down / Senu, Keen-Eyed Protector exile-self cost at activation time (CR 602.2b!)
      if (
        chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:phoenix_down_act') &&
        perm.zone === 'battlefield'
      ) {
        moveCardToZone(next, perm.instanceId, 'exile', { events });
        events.push(`${perm.card.name} is exiled as part of its activation cost.`);
      }
      if (
        chosen.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:senu_exile_activate') &&
        perm.zone === 'battlefield'
      ) {
        moveCardToZone(next, perm.instanceId, 'exile', { skipCommanderReplacement: true, events });
        events.push(`${perm.card.name} is exiled as part of its activation cost.`);
      }
      // Squirrel Nest taps its enchanted land as part of activation cost!
      if (isSquirrelNestAct && perm.attachedTo) {
        const attachedLand = next.cards[perm.attachedTo];
        if (attachedLand && attachedLand.zone === 'battlefield') {
          attachedLand.tapped = true;
        }
      }
      if (cost?.life) {
        const lifeBeforePay = player.life;
        payLifeWithAshiokReplacement(next, player.id, cost.life, events);
        if (player.life < lifeBeforePay) {
          fireTriggers(
            next,
            'lose_life',
            { actorPlayerId: player.id, xValue: lifeBeforePay - player.life },
            events
          );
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
        const selfSacSnapshot = { ...perm.card };
        moveCardToZone(next, perm.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            fireTriggers(
              next,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
        fireTriggers(
          next,
          'sacrifice',
          { sourceInstanceId: perm.instanceId, actorPlayerId: player.id, sacrificedCard: selfSacSnapshot },
          events
        );
      }
      if (stationSacReq && stationSacCandidates.length > 0) {
        const sacPerm = stationSacCandidates[0];
        const stationSacSnapshot = { ...sacPerm.card };
        moveCardToZone(next, sacPerm.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            fireTriggers(
              next,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
        fireTriggers(
          next,
          'sacrifice',
          { sourceInstanceId: sacPerm.instanceId, actorPlayerId: player.id, sacrificedCard: stationSacSnapshot },
          events
        );
      }

      // Pay validated extended activation costs (sac, remove counters, tap untapped, exile GY, discard, energy, untap, bounce)
      let sacrificedPower: number | undefined;
      let sacrificedToughness: number | undefined;
      let sacrificedManaValue: number | undefined;
      if (extRes && extRes.ok) {
        if (extRes.untapSelf) perm.tapped = false;
        if (extRes.energyCost > 0) {
          setPlayerEnergy(next, player.id, Math.max(0, getPlayerEnergy(next, player.id) - extRes.energyCost));
        }
        for (const rem of extRes.counterRemovals) {
          const targetInst = next.cards[rem.instanceId];
          if (!targetInst) continue;
          const left = (targetInst.counters[rem.counterType] ?? 0) - rem.count;
          if (left <= 0) delete targetInst.counters[rem.counterType];
          else targetInst.counters[rem.counterType] = left;
        }
        for (const tid of extRes.tapIds) {
          const tInst = next.cards[tid];
          if (tInst) tInst.tapped = true;
        }
        if (extRes.millCount > 0) {
          const lib = next.zones.libraries[player.id] ?? [];
          for (let mi = 0; mi < extRes.millCount && lib.length > 0; mi++) {
            const topId = lib[0];
            if (topId) moveCardToZone(next, topId, 'graveyard', { events });
          }
        }
        if (extRes.exileSelf && perm.zone === 'battlefield') {
          moveCardToZone(next, perm.instanceId, 'exile', { events });
        }
        const isCraftAct = /\bcraft\b/i.test(chosen.description ?? '');
        const craftLm =
          isCraftAct && (hasActiveLayerEffects(next) || boardMayHaveAbilityRemoval(next))
            ? evaluateContinuousEffects(next, { battlefieldOnly: true })
            : null;
        for (const eid of extRes.exilePermIds) {
          const exTarget = next.cards[eid];
          if (exTarget?.zone === 'battlefield') {
            const exActiveName = (craftLm?.[eid]?.activeName ?? exTarget.card.name).trim().toLowerCase();
            const isMarketGnomeCraft =
              isCraftAct &&
              !exTarget.faceDown &&
              !craftLm?.[eid]?.abilitiesRemoved &&
              exActiveName === 'market gnome';
            moveCardToZone(next, eid, 'exile', { events });
            if (isMarketGnomeCraft) {
              const lRep = applyLifeChangeReplacements(next, player.id, 1);
              if (!lRep.blocked && lRep.finalDelta > 0) {
                player.life += lRep.finalDelta;
                recordTurnLifeChange(next, player.id, lRep.finalDelta);
                fireTriggers(next, 'gain_life', { actorPlayerId: player.id, xValue: lRep.finalDelta }, events);
              }
              drawCardsForPlayer(next, player.id, 1, events);
              events.push('Market Gnome (exiled while activating craft) grants 1 life and draws a card.');
            }
          }
        }
        for (const bid of extRes.bounceIds) {
          if (next.cards[bid]?.zone === 'battlefield') {
            moveCardToZone(next, bid, 'hand', { events });
          }
        }
        for (const gid of extRes.exileGyIds) {
          if (next.cards[gid]?.zone === 'graveyard') {
            moveCardToZone(next, gid, 'exile', { events });
          }
        }
        for (const did of extRes.discardIds) {
          if (next.cards[did]?.zone === 'hand') {
            moveCardToZone(next, did, 'graveyard', { events });
            fireTriggers(next, 'discard', { sourceInstanceId: did, actorPlayerId: player.id }, events);
          }
        }
        for (const sid of extRes.sacIds) {
          const sacInst = next.cards[sid];
          if (!sacInst || sacInst.zone !== 'battlefield') continue;
          sacrificedManaValue = (sacrificedManaValue ?? 0) + (sacInst.faceDown ? 0 : Math.max(0, sacInst.card.cmc ?? 0));
          const sacIsCrea = activeLayerForGrant?.[sid]
            ? activeLayerForGrant[sid].isCreature
            : isActiveCreature(sacInst, next.turnNumber);
          if (sacIsCrea) {
            const pt = getEffectivePowerToughness(next, sid, activeLayerForGrant);
            sacrificedPower = (sacrificedPower ?? 0) + Math.max(0, pt?.power ?? 0);
            sacrificedToughness = (sacrificedToughness ?? 0) + Math.max(0, pt?.toughness ?? 0);
          }
          const sacSnapshot = { ...sacInst.card };
          moveCardToZone(next, sid, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, prevFace) =>
              fireTriggers(
                next,
                'dies',
                { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                events
              ),
          });
          fireTriggers(
            next,
            'sacrifice',
            { sourceInstanceId: sid, actorPlayerId: player.id, sacrificedCard: sacSnapshot },
            events
          );
        }
        if (stackItem && extRes.sacIds.length > 0) {
          const lkiAnchor = getStablePlayerTagAnchor(next, player.id) ?? next.cards[perm.instanceId];
          if (lkiAnchor) {
            const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
            setInternalTag(lkiAnchor, `sac_paid_ids_${safeId}`, extRes.sacIds.join(','));
            if (
              chosen.actions.some(
                (a) => a.type === 'scripted_handler' && a.scriptId === 'commander_effect:bolas_citadel_drain'
              )
            ) {
              setInternalTag(lkiAnchor, `bolas_citadel_paid_${safeId}`, '1');
            }
          }
        }
        if (
          stackItem &&
          (sacrificedPower !== undefined || sacrificedToughness !== undefined || sacrificedManaValue !== undefined)
        ) {
          const lkiAnchor = getStablePlayerTagAnchor(next, player.id) ?? next.cards[perm.instanceId];
          if (lkiAnchor) {
            const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
            const pStr = sacrificedPower !== undefined ? String(sacrificedPower) : '';
            const tStr = sacrificedToughness !== undefined ? String(sacrificedToughness) : '';
            const mStr = sacrificedManaValue !== undefined ? String(sacrificedManaValue) : '';
            setInternalTag(lkiAnchor, `sac_lki_${safeId}`, `${pStr},${tStr},${mStr}`);
          }
        }
      }

      if (stackItem) {
        const descLow = (chosen.description ?? '').toLowerCase();
        if (extRes?.paidExtX !== undefined) {
          stackItem.xValue = extRes.paidExtX;
        } else if (sacrificedToughness !== undefined && descLow.includes('toughness') && !descLow.includes('power')) {
          stackItem.xValue = sacrificedToughness;
        } else if (sacrificedManaValue !== undefined && descLow.includes('mana value')) {
          stackItem.xValue = sacrificedManaValue;
        } else if (sacrificedPower !== undefined) {
          stackItem.xValue = sacrificedPower;
        }
      }

      // CR 605.3b: Pure extended-cost mana abilities (Kykar, Ramos, Meria, Runaway Steam-Kin, Illuminor Szeras, Food Chain, Deranged Assistant, Thornvault Forager, Haruspex) resolve IMMEDIATELY without using the stack!
      if (isImmediateMana) {
        const immediateX =
          extRes?.paidExtX !== undefined
            ? extRes.paidExtX
            : sacrificedManaValue !== undefined && (chosen.description ?? '').toLowerCase().includes('mana value')
              ? sacrificedManaValue
              : sacrificedPower;
        for (const act of chosen.actions) {
          if (act.type === 'add_mana') {
            if (act.anyColor) {
              const col: ManaColor = action.manaColorChoice && action.manaColorChoice !== 'C' ? action.manaColorChoice : 'G';
              player.manaPool[col] += act.amount;
            } else if (act.colors.length > 1 && act.amount === act.colors.length) {
              for (const col of act.colors) player.manaPool[col] += 1;
            } else {
              const col: ManaColor =
                (action.manaColorChoice && act.colors.includes(action.manaColorChoice)
                  ? action.manaColorChoice
                  : act.colors[0]) ?? 'C';
              player.manaPool[col] += act.amount;
            }
          } else if (act.type === 'scripted_handler' && act.scriptId.startsWith('v4:mana_add:')) {
            const mParts = act.scriptId.split(':');
            const colsRaw = (mParts[2] ?? 'C').toUpperCase();
            const amtRaw = mParts[3];
            const parsedAmt = Math.max(0, parseInt(amtRaw ?? '1', 10) || 1);
            const validCols = colsRaw
              .split('')
              .filter(
                (ch): ch is ManaColor =>
                  ch === 'W' || ch === 'U' || ch === 'B' || ch === 'R' || ch === 'G' || ch === 'C'
              );
            const isChoiceClause = /\bin\s+any\s+combination\b|\bor\s+\{[WUBRGC]\}/i.test(chosen.description ?? '');
            if (colsRaw === 'ANY') {
              const col: ManaColor =
                action.manaColorChoice && action.manaColorChoice !== 'C' ? action.manaColorChoice : 'G';
              player.manaPool[col] += parsedAmt;
            } else if (
              validCols.length > 1 &&
              (amtRaw === undefined || (parsedAmt === validCols.length && !isChoiceClause))
            ) {
              for (const ch of validCols) {
                player.manaPool[ch] += 1;
              }
            } else {
              // Strictly validate `manaColorChoice` against allowed colors so a caller cannot forge `{U}` from `v4:mana_add:R:1`!
              const col: ManaColor =
                action.manaColorChoice && validCols.includes(action.manaColorChoice)
                  ? action.manaColorChoice
                  : (validCols[0] ?? 'C');
              player.manaPool[col] += parsedAmt;
            }
          } else if (
            act.type === 'scripted_handler' &&
            (act.scriptId.startsWith('v4:mana_scaled:') || act.scriptId.startsWith('dynamic:add_mana:'))
          ) {
            const mParts = act.scriptId.split(':');
            const colsRaw = (mParts[2] ?? 'G').toUpperCase();
            const metricSpec = mParts[3] ?? 'x';
            const probeItem: StackItem = {
              id: `stk_mana_${next.actionSequence}_${perm.instanceId}`,
              kind: 'activated_ability',
              sourceInstanceId: perm.instanceId,
              controllerId: player.id,
              cardName: perm.card.name,
              card: perm.card,
              abilityText: chosen.description,
              targets: actTargets,
              xValue: immediateX,
              automationTier: chosen.tier,
              compiledEffects: [chosen],
              createdAtTurn: next.turnNumber,
            };
            const amt =
              metricSpec.toLowerCase() === 'sac_mv' && sacrificedManaValue !== undefined
                ? sacrificedManaValue
                : metricSpec.toLowerCase().includes('for_each') && extRes?.paidExtX !== undefined
                  ? extRes.paidExtX * (/\bthree\s+mana\b/i.test(chosen.description ?? '') ? 3 : 1)
                  : Math.max(0, evaluateDynamicMetric(next, player.id, metricSpec, probeItem));
            if (amt > 0) {
              const validCols = colsRaw
                .split('')
                .filter(
                  (ch): ch is ManaColor =>
                    ch === 'W' || ch === 'U' || ch === 'B' || ch === 'R' || ch === 'G' || ch === 'C'
                );
              const col: ManaColor =
                colsRaw === 'ANY'
                  ? action.manaColorChoice && action.manaColorChoice !== 'C'
                    ? action.manaColorChoice
                    : 'G'
                  : action.manaColorChoice && validCols.includes(action.manaColorChoice)
                    ? action.manaColorChoice
                    : (validCols[0] ?? 'G');
              player.manaPool[col] += amt;
            }
          }
        }
        const m = `${player.name} activates ${perm.card.name}: ${chosen.description}`;
        events.push(m);
        appendLog(next, 'ability', m, {
          actorPlayerId: player.id,
          cardName: perm.card.name,
          instanceId: perm.instanceId,
        });
        runStateBasedActions(next, events, (deadId, deadCtrl) =>
          fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
        );
        return { state: next, ok: true, events };
      }
      for (const ref of actTargets) {
        if (ref.type === 'card' && next.cards[ref.instanceId]?.zone === 'battlefield') {
          fireTriggers(
            next,
            'becomes_target',
            {
              sourceInstanceId: ref.instanceId,
              actorPlayerId: player.id,
              targetingStackItemId: stackItem?.id,
            },
            events
          );
        } else if (ref.type === 'player') {
          fireTriggers(
            next,
            'becomes_target',
            {
              targetPlayerId: ref.playerId,
              actorPlayerId: player.id,
              targetingStackItemId: stackItem?.id,
            },
            events
          );
        }
      }
      fireVadmirCrimeTriggers(next, player.id, actTargets, events);
      enforceWardOnTargets(next, player, actTargets, stackItem, events, activeLayerForGrant);

      if (reqActTarget && actTargets.length === 0 && stackItem) {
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
      if (nextDefIdx === -1) {
        fireSenuExileUnblockedTriggers(next, events);
      }

      runStateBasedActions(next, events, (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );
      return finish();
    }

    case 'PASS_PRIORITY': {
      if (!hasPriority) return fail('You do not currently hold priority.');
      // CR 701.38b / 508.1d: Active player cannot bypass Goad or attacks_each_combat by passing out of declare_attackers with 0 attackers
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
        const mustAttackIds = getMustAttackEachCombatIds(next, player.id);
        if (mustAttackIds.length > 0) {
          const mustInst = next.cards[mustAttackIds[0]];
          return fail(`${mustInst?.card.name ?? mustAttackIds[0]} must attack each combat if able.`);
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
        const mustAttackIds = getMustAttackEachCombatIds(next, player.id);
        if (mustAttackIds.length > 0) {
          const mustInst = next.cards[mustAttackIds[0]];
          return fail(`${mustInst?.card.name ?? mustAttackIds[0]} must attack each combat if able.`);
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
      const prevIds =
        placement.isToken || placement.counters ? new Set(Object.keys(state.cards)) : null;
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
        if (prevIds) {
          for (const cid of Object.keys(state.cards)) {
            if (prevIds.has(cid)) continue;
            const spawned = state.cards[cid];
            if (!spawned) continue;
            if (placement.isToken) spawned.isToken = true;
            if (placement.counters) {
              for (const [ck, cv] of Object.entries(placement.counters)) {
                if (typeof cv === 'number' && Number.isFinite(cv) && cv !== 0) {
                  spawned.counters[ck] = cv;
                }
              }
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
