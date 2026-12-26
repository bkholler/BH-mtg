import type {
  BotDifficulty,
  CardData,
  CardInstance,
  CompiledCardEffect,
  GameAction,
  GameState,
  ManaColor,
  ManaPool,
  PlayerState,
  StackItem,
  TargetRef,
} from '@/types';
import {
  effectBelongsToActiveFace,
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  isActiveArtifact,
  isActiveCreature,
  isArtifact,
  isAura,
  isCreature,
  isEnchantment,
  isEquipment,
  isInstant,
  isLand,
  isPlaneswalker,
  isSorcery,
} from './cardUtils';
import {
  canCreatureBlockAttacker,
  createCombatBlockContext,
  getAttackTaxForAttacker,
  getAttackTaxPerCreature,
  getCombatAttackerLimits,
  getEligibleBlockers,
  getMustAttackEachCombatIds,
  hasDefenderDeclaredBlockers,
  isCreaturePreventedFromAttacking,
  type CombatBlockContext,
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
  canActivateLoyaltyAbility,
  getCurrentLoyalty,
  parseLoyaltyAbilities,
  type LoyaltyAbility,
} from './planeswalkers';
import {
  applyAction,
  checkActivationRestrictions,
  computeConvokeAssist,
  computeEffectiveSpellCost,
  computeHarmonizeAssist,
  getExilePlayPermission,
  getGraveyardCastPermission,
  getLegalActions,
  getLegalModalModeIndices,
  getLegalTargetsForCardSpell,
  getLegalTargetsForKind,
  getOverloadCostString,
  getReducedTotalManaCost,
  hasConvoke,
} from './reducer';
import { applyLifeChangeReplacements, getActiveCombatFogSource, isPhasedOut } from './replacements';
import { canTargetPermanent, canTargetPlayer, getInternalTagValue, hasInternalTag } from './sba';

function getDifficulty(bot: PlayerState): BotDifficulty {
  return bot.botDifficulty ?? 'standard';
}

function getNextLivingPlayerId(state: GameState, fromIndex: number): string | null {
  const n = state.players.length;
  for (let offset = 1; offset <= n; offset++) {
    const p = state.players[(fromIndex + offset) % n];
    if (p && !p.eliminated) return p.id;
  }
  return null;
}

/** Public-information-safe land check (face-down battlefield permanents are generic 2/2 creatures, NEVER lands). */
function isPublicLand(
  c: CardInstance,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  if (c.faceDown) return false;
  if (boardLayerMap?.[c.instanceId]) return boardLayerMap[c.instanceId].isLand;
  return isLand(c.card);
}

/** Nashi, Moon Sage's Scion: prevent bots from committing lethal suicide by paying life = MV from exile across ALL cast sites. */
function isNashiSuicideCast(
  state: GameState,
  bot: PlayerState,
  inst: CardInstance,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  if (inst.zone !== 'exile' || !hasInternalTag(inst, 'nashi_batch')) return false;
  const mv = Math.max(0, inst.card.cmc ?? 0);
  if (mv <= 0 || bot.life > mv) return false;
  // If bot controls active Ashiok, Wicked Manipulator with enough cards in library, life payment is replaced by library exile (safe!)
  const hasAshiok = state.zones.battlefield.some((bid) => {
    const p = state.cards[bid];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== bot.id) return false;
    if (boardLayerMap?.[bid]?.abilitiesRemoved) return false;
    return (boardLayerMap?.[bid]?.activeName ?? p.card.name).trim().toLowerCase() === 'ashiok, wicked manipulator';
  });
  if (hasAshiok && (state.zones.libraries[bot.id]?.length ?? 0) >= mv) return false;
  return true;
}

/**
 * Shared target-aware castability guard across Main Phase, Opponent-Turn Interaction, AND Stack-Response:
 * prevents Nashi suicide AND Spellwild Ouphe target-cost rejections (including exile/graveyard/convoke/harmonize!).
 */
function canBotPaySpellWithTargets(
  state: GameState,
  bot: PlayerState,
  inst: CardInstance,
  targets: TargetRef[],
  xValue: number,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null,
  getManaCache: () => { highTideCount: number; sortedSources: ManaSourceInfo[] }
): boolean {
  if (isNashiSuicideCast(state, bot, inst, boardLayerMap)) return false;
  if (targets.length === 0) return true;
  const hasActiveOuphe = state.zones.battlefield.some((bid) => {
    const bp = state.cards[bid];
    return Boolean(
      bp &&
        !isPhasedOut(bp) &&
        !bp.faceDown &&
        !boardLayerMap?.[bid]?.abilitiesRemoved &&
        (boardLayerMap?.[bid]?.activeName ?? bp.card.name).trim().toLowerCase() === 'spellwild ouphe'
    );
  });
  if (!hasActiveOuphe) return true;
  const targetsOuphe = targets.some(
    (t) =>
      t.type === 'card' &&
      (boardLayerMap?.[t.instanceId]?.activeName ?? state.cards[t.instanceId]?.card.name ?? '')
        .trim()
        .toLowerCase() === 'spellwild ouphe'
  );
  if (targetsOuphe) return true;

  const { highTideCount, sortedSources } = getManaCache();
  const eff = computeEffectiveSpellCost(state, bot, inst, boardLayerMap, { targets });
  if (
    computeAutoTapPlan(
      state,
      bot.id,
      eff.cost,
      eff.additionalGeneric,
      xValue,
      boardLayerMap,
      highTideCount,
      sortedSources,
      inst.card,
      inst.zone
    ) !== null
  ) {
    return true;
  }
  const exilePerm = inst.zone === 'exile' ? getExilePlayPermission(state, bot, inst) : null;
  if (
    exilePerm?.anyMana &&
    computeAutoTapPlan(
      state,
      bot.id,
      { ...parseManaCost(''), generic: getReducedTotalManaCost(eff.cost), xCount: eff.cost.xCount },
      eff.additionalGeneric,
      xValue,
      boardLayerMap,
      highTideCount,
      sortedSources,
      inst.card,
      inst.zone
    ) !== null
  ) {
    return true;
  }
  const gyPerm = inst.zone === 'graveyard' ? getGraveyardCastPermission(state, bot, inst, boardLayerMap) : null;
  if (
    gyPerm?.harmonize &&
    computeHarmonizeAssist(
      state,
      bot.id,
      eff.cost,
      eff.additionalGeneric,
      xValue,
      boardLayerMap,
      highTideCount,
      sortedSources,
      inst,
      inst.zone
    ) !== null
  ) {
    return true;
  }
  if (
    hasConvoke(inst.card) &&
    computeConvokeAssist(
      state,
      bot.id,
      eff.cost,
      eff.additionalGeneric,
      xValue,
      boardLayerMap,
      highTideCount,
      sortedSources,
      inst,
      inst.zone
    ) !== null
  ) {
    return true;
  }
  return false;
}

/** Public-information-safe CMC check (face-down battlefield permanents have CMC 0 per CR 708.2). */
function getPublicCmc(c: CardInstance): number {
  return c.faceDown ? 0 : (c.card.cmc ?? 0);
}

/** Public-information-safe artifact check (face-down battlefield permanents are generic 2/2 creatures, NEVER face-up artifacts). */
function isPublicArtifact(
  c: CardInstance,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  if (c.faceDown) return false;
  if (boardLayerMap?.[c.instanceId]) return boardLayerMap[c.instanceId].isArtifact;
  return isArtifact(c.card);
}

/** Public-information-safe creature check on battlefield (face-down permanents are always 2/2 creatures). */
function isPublicBattlefieldCreature(
  c: CardInstance,
  turnNumber: number,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  if (c.faceDown) return true;
  if (boardLayerMap?.[c.instanceId]) return boardLayerMap[c.instanceId].isCreature;
  return isActiveCreature(c, turnNumber);
}

function computeThreatFromStats(
  power: number,
  toughness: number,
  isCommander: boolean,
  kws: string[]
): number {
  let score = power * 2 + toughness;
  if (isCommander) score += 5;
  if (hasKeyword(kws, 'flying')) score += 2;
  if (hasKeyword(kws, 'trample')) score += 2;
  if (hasKeyword(kws, 'deathtouch')) score += 2;
  if (hasKeyword(kws, 'lifelink')) score += 1.5;
  if (hasKeyword(kws, 'double strike')) score += 3;
  if (hasKeyword(kws, 'first strike')) score += 1.5;
  if (hasKeyword(kws, 'infect')) score += 4;
  if (hasKeyword(kws, 'indestructible')) score += 2.5;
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
  return computeThreatFromStats(pt?.power ?? 0, pt?.toughness ?? 0, inst.isCommander, kws);
}

/**
 * Table Archenemy threat score for an opponent (strictly face-down safe):
 * `(boardPower * 2 + nonlandPermanents * 1.5 + handSize + (commanderOnBoard ? 5 : 0) + life * 0.25)`
 */
function scoreOpponentThreat(
  state: GameState,
  opp: PlayerState,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): number {
  let boardPower = 0;
  let nonlandPermanents = 0;
  let commanderOnBoard = false;

  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (!c || c.controllerId !== opp.id || isPhasedOut(c)) continue;
    if (!isPublicLand(c, boardLayerMap)) {
      nonlandPermanents += 1;
    }
    if (c.isCommander || opp.commanders.includes(id)) {
      commanderOnBoard = true;
    }
    if (isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap)) {
      const pt = getEffectivePowerToughness(state, id, boardLayerMap);
      boardPower += Math.max(0, pt?.power ?? 0);
    }
  }

  const handSize = state.zones.hands[opp.id]?.length ?? 0;
  return (
    boardPower * 2 +
    nonlandPermanents * 1.5 +
    handSize +
    (commanderOnBoard ? 5 : 0) +
    opp.life * 0.25
  );
}

function getArchenemyPlayerId(
  state: GameState,
  botId: string,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): string | null {
  const opponents = state.players.filter((p) => p.id !== botId && !p.eliminated);
  if (opponents.length === 0) return null;
  const sorted = [...opponents].sort((a, b) => {
    const diff = scoreOpponentThreat(state, b, boardLayerMap) - scoreOpponentThreat(state, a, boardLayerMap);
    if (diff !== 0) return diff;
    return a.seatIndex - b.seatIndex;
  });
  return sorted[0].id;
}

function getCreaturePoisonOnHit(
  state: GameState,
  instanceId: string,
  kws: string[],
  power: number,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): number {
  if (power <= 0) return 0;
  const strikes = hasKeyword(kws, 'double strike') ? 2 : 1;
  let poison = 0;
  if (hasKeyword(kws, 'infect')) {
    poison += power * strikes;
  }
  for (const kw of kws) {
    const m = kw.match(/^toxic\s+(\d+)$/i);
    if (m) {
      poison += parseInt(m[1], 10) * strikes;
    }
  }
  const inst = state.cards[instanceId];
  if (inst && !inst.faceDown && !boardLayerMap?.[instanceId]?.abilitiesRemoved) {
    const oracle = inst.card.oracleText ?? '';
    if (poison === 0) {
      const toxicMatch = oracle.match(/\btoxic\s+(\d+)\b/i);
      if (toxicMatch) {
        poison += parseInt(toxicMatch[1], 10) * strikes;
      }
    }
  }
  return poison;
}

// ============================================================================
// Precomputed O(1) Combat Stats & Hoisted-Layer Blocking Context (Fixes P0 Stall)
// ============================================================================

interface PrecomputedCreatureStats {
  id: string;
  controllerId: string;
  rawPower: number;
  power: number;
  toughness: number;
  remTgh: number;
  keywords: string[];
  threat: number;
  poison: number;
  isCommander: boolean;
  tapped: boolean;
  faceDown: boolean;
  colors: ManaColor[];
  isArtifact: boolean;
  isWall: boolean;
  abilitiesRemoved: boolean;
  flying: boolean;
  reach: boolean;
  firstStrike: boolean;
  doubleStrike: boolean;
  deathtouch: boolean;
  trample: boolean;
  lifelink: boolean;
  indestructible: boolean;
  menace: boolean;
  vigilance: boolean;
  haste: boolean;
  defender: boolean;
  decayed: boolean;
  shadow: boolean;
  horsemanship: boolean;
  skulk: boolean;
  fear: boolean;
  intimidate: boolean;
  unblockable: boolean;
  cantBlockBySelf: boolean;
  unblockableBySelf: boolean;
  powerLteCap: number | null;
  powerGteCap: number | null;
  activeOracleLower: string;
}

interface BotCombatContext {
  stats: Map<string, PrecomputedCreatureStats>;
  landSubtypesByPlayer: Map<string, Set<string>>;
  attachedUnblockable: Set<string>;
  attachedWallsOnly: Set<string>;
  attachedProtTexts: Map<string, string[]>;
  untappedBlockersByPlayer: Map<string, string[]>;
}

const LANDWALK_CHECKS: Array<{ keyword: string; subtype: string }> = [
  { keyword: 'plainswalk', subtype: 'plains' },
  { keyword: 'islandwalk', subtype: 'island' },
  { keyword: 'swampwalk', subtype: 'swamp' },
  { keyword: 'mountainwalk', subtype: 'mountain' },
  { keyword: 'forestwalk', subtype: 'forest' },
];

const PROTECTION_COLOR_CHECKS: Array<{ keyword: string; color: ManaColor }> = [
  { keyword: 'protection from white', color: 'W' },
  { keyword: 'protection from blue', color: 'U' },
  { keyword: 'protection from black', color: 'B' },
  { keyword: 'protection from red', color: 'R' },
  { keyword: 'protection from green', color: 'G' },
];

const COLOR_WORD_TO_CODE: Record<string, ManaColor> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getActiveOracleLower(inst: CardInstance): string {
  if (inst.faceDown) return '';
  if (inst.activeFaceIndex !== undefined && inst.card.cardFaces?.[inst.activeFaceIndex]?.oracleText) {
    return (inst.card.cardFaces[inst.activeFaceIndex].oracleText ?? '').toLowerCase();
  }
  return (inst.card.oracleText ?? '').toLowerCase();
}

function matchesProtectionText(text: string, blkColors: ManaColor[], blkIsArtifact: boolean): boolean {
  if (/\bprotection from (?:everything|creatures)\b/.test(text)) return true;
  if (/\bprotection from all colors\b/.test(text) && blkColors.length > 0) return true;
  if (/\bprotection from multicolored\b/.test(text) && blkColors.length >= 2) return true;
  if (/\bprotection from monocolored\b/.test(text) && blkColors.length === 1) return true;
  if (/\bprotection from artifacts\b/.test(text) && blkIsArtifact) return true;
  const colorProtRegex =
    /\bprotection from (white|blue|black|red|green)(?:\s+and\s+(?:from\s+)?(white|blue|black|red|green))?/g;
  let m: RegExpExecArray | null;
  while ((m = colorProtRegex.exec(text)) !== null) {
    const c1 = COLOR_WORD_TO_CODE[m[1]];
    if (c1 && blkColors.includes(c1)) return true;
    if (m[2]) {
      const c2 = COLOR_WORD_TO_CODE[m[2]];
      if (c2 && blkColors.includes(c2)) return true;
    }
  }
  return false;
}

/**
 * Build an O(N) combat context ONCE per bot decision using the already-hoisted `boardLayerMap`.
 * When `blockCtx` from `combat.ts` is supplied (in `declare_blockers`), reuses its cached PT/keywords
 * and skips regex evasion scanning (since `canCreatureBlockAttacker(..., blockCtx)` handles legality canonically).
 */
function buildBotCombatContext(
  state: GameState,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null,
  blockCtx?: CombatBlockContext
): BotCombatContext {
  const stats = new Map<string, PrecomputedCreatureStats>();
  const landSubtypesByPlayer = new Map<string, Set<string>>();
  const attachedUnblockable = new Set<string>();
  const attachedWallsOnly = new Set<string>();
  const attachedProtTexts = new Map<string, string[]>();
  const untappedBlockersByPlayer = new Map<string, string[]>();
  const botReadBatch = {};

  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (!c || isPhasedOut(c)) continue;
    const chars = boardLayerMap?.[id] ?? null;

    // Record land subtypes & attachment evasion only when not delegating blocking legality to `blockCtx`
    if (!blockCtx && !c.faceDown) {
      const isLnd = chars ? chars.isLand : isLand(c.card);
      if (isLnd) {
        let subSet = landSubtypesByPlayer.get(c.controllerId);
        if (!subSet) {
          subSet = new Set<string>();
          landSubtypesByPlayer.set(c.controllerId, subSet);
        }
        if (chars) {
          for (const s of chars.subtypes) subSet.add(s.toLowerCase());
        } else {
          const tl = c.card.typeLine.toLowerCase();
          for (const lw of LANDWALK_CHECKS) {
            if (tl.includes(lw.subtype)) subSet.add(lw.subtype);
          }
        }
      }

      // Record attached equipment/aura unblockable & protection grants
      if (c.attachedTo && !chars?.abilitiesRemoved) {
        const attName = c.card.name.toLowerCase();
        const attOracle = getActiveOracleLower(c);
        if (
          attName === 'invisibility' ||
          /(?:equipped|enchanted) creature[^.\n]*\bcan't be blocked except by walls\b/.test(attOracle)
        ) {
          attachedWallsOnly.add(c.attachedTo);
        } else if (
          attName === 'whispersilk cloak' ||
          /(?:equipped|enchanted) creature[^.\n]*\bcan't be blocked(?!\s+(?:except|by))/.test(attOracle)
        ) {
          attachedUnblockable.add(c.attachedTo);
        }
        const grantedMatch = attOracle.match(/(?:equipped|enchanted) creature[^.\n]*\b(protection from [^.\n]+)/);
        if (grantedMatch) {
          const list = attachedProtTexts.get(c.attachedTo) ?? [];
          list.push(grantedMatch[1]);
          attachedProtTexts.set(c.attachedTo, list);
        }
      }
    }

    const effIsCreature = chars ? chars.isCreature : isActiveCreature(c, state.turnNumber);
    if (!effIsCreature) continue;

    const pt = blockCtx ? blockCtx.getPT(id) : getEffectivePowerToughness(state, id, boardLayerMap, botReadBatch);
    const kws = blockCtx ? blockCtx.getKeywords(id) : getEffectiveKeywords(state, id, boardLayerMap, botReadBatch);
    const rawPower = pt?.power ?? 0;
    const power = Math.max(0, rawPower);
    const toughness = pt?.toughness ?? 0;
    const remTgh = Math.max(0, pt?.remainingToughness ?? 0);
    const abilitiesRemoved = Boolean(chars?.abilitiesRemoved);
    const activeOracleLower = !blockCtx && !abilitiesRemoved ? getActiveOracleLower(c) : '';

    let cantBlockBySelf =
      !blockCtx && Boolean(c.notes && (hasInternalTag(c, 'cant_block_eot') || hasInternalTag(c, 'cant_block')));
    let unblockableBySelf = !blockCtx && Boolean(c.notes && hasInternalTag(c, 'unblockable_eot'));
    let powerLteCap: number | null = null;
    let powerGteCap: number | null = null;

    if (!blockCtx && !c.faceDown && !abilitiesRemoved && activeOracleLower.length > 0) {
      if (activeOracleLower.includes("can't block") || activeOracleLower.includes("can't be blocked")) {
        const fullEsc = escapeRegexLiteral(c.card.name.toLowerCase());
        const shortName = c.card.name.includes(',') ? c.card.name.split(',')[0].trim().toLowerCase() : '';
        const shortEsc = shortName.length >= 3 ? `|${escapeRegexLiteral(shortName)}` : '';
        if (
          !cantBlockBySelf &&
          activeOracleLower.includes("can't block") &&
          new RegExp(
            `(?:^|\\n)(?:(?:${fullEsc}${shortEsc}|this creature)\\s+)?can't block(?:\\s+and\\s+can't\\s+be\\s+blocked)?\\.?$`,
            'm'
          ).test(activeOracleLower)
        ) {
          cantBlockBySelf = true;
        }
        if (
          !unblockableBySelf &&
          activeOracleLower.includes("can't be blocked") &&
          new RegExp(
            `(?:^|\\n)(?:(?:${fullEsc}${shortEsc}|this creature)(?:\\s+can't block and)?\\s+)?can't be blocked\\.?$`,
            'm'
          ).test(activeOracleLower)
        ) {
          unblockableBySelf = true;
        }
        const lteM = activeOracleLower.match(/can't be blocked by creatures with power (\d+) or less/);
        if (lteM) powerLteCap = parseInt(lteM[1], 10);
        const gteM = activeOracleLower.match(/can't be blocked by creatures with power (\d+) or greater/);
        if (gteM) powerGteCap = parseInt(gteM[1], 10);
      }
    }

    const entry: PrecomputedCreatureStats = {
      id,
      controllerId: c.controllerId,
      rawPower,
      power,
      toughness,
      remTgh,
      keywords: kws,
      threat: computeThreatFromStats(pt?.power ?? 0, toughness, c.isCommander, kws),
      poison: getCreaturePoisonOnHit(state, id, kws, power, boardLayerMap),
      isCommander: Boolean(c.isCommander),
      tapped: c.tapped,
      faceDown: Boolean(c.faceDown),
      colors: chars ? chars.colors : c.faceDown ? [] : c.card.colors,
      isArtifact: chars ? chars.isArtifact : c.faceDown ? false : isArtifact(c.card),
      isWall: chars
        ? chars.subtypes.some((s) => s.toLowerCase() === 'wall') || hasKeyword(chars.keywords, 'changeling')
        : !c.faceDown && (c.card.typeLine.toLowerCase().includes('wall') || hasKeyword(kws, 'changeling')),
      abilitiesRemoved,
      flying: hasKeyword(kws, 'flying'),
      reach: hasKeyword(kws, 'reach'),
      firstStrike: hasKeyword(kws, 'first strike'),
      doubleStrike: hasKeyword(kws, 'double strike'),
      deathtouch: hasKeyword(kws, 'deathtouch'),
      trample: hasKeyword(kws, 'trample'),
      lifelink: hasKeyword(kws, 'lifelink'),
      indestructible: hasKeyword(kws, 'indestructible'),
      menace: hasKeyword(kws, 'menace'),
      vigilance: hasKeyword(kws, 'vigilance'),
      haste: hasKeyword(kws, 'haste'),
      defender: hasKeyword(kws, 'defender'),
      decayed: hasKeyword(kws, 'decayed'),
      shadow: hasKeyword(kws, 'shadow'),
      horsemanship: hasKeyword(kws, 'horsemanship'),
      skulk: hasKeyword(kws, 'skulk'),
      fear: hasKeyword(kws, 'fear'),
      intimidate: hasKeyword(kws, 'intimidate'),
      unblockable: hasKeyword(kws, 'unblockable'),
      cantBlockBySelf,
      unblockableBySelf,
      powerLteCap,
      powerGteCap,
      activeOracleLower,
    };

    stats.set(id, entry);

    if (!c.tapped) {
      const list = untappedBlockersByPlayer.get(c.controllerId) ?? [];
      list.push(id);
      untappedBlockersByPlayer.set(c.controllerId, list);
    }
  }

  return {
    stats,
    landSubtypesByPlayer,
    attachedUnblockable,
    attachedWallsOnly,
    attachedProtTexts,
    untappedBlockersByPlayer,
  };
}

/**
 * O(1) hoisted-layer mirror of `getBlockIneligibilityReason` / `canCreatureBlockAttacker` from `combat.ts`.
 */
function canCreatureBlockFast(ctx: BotCombatContext, blockerId: string, attackerId: string): boolean {
  const blk = ctx.stats.get(blockerId);
  const atk = ctx.stats.get(attackerId);
  if (!blk || !atk) return false;
  if (blk.tapped || blk.decayed || blk.cantBlockBySelf) return false;

  if (atk.unblockable || atk.unblockableBySelf || ctx.attachedUnblockable.has(attackerId)) {
    return false;
  }
  if (ctx.attachedWallsOnly.has(attackerId) && !blk.isWall) {
    return false;
  }
  if (atk.powerLteCap !== null && blk.rawPower <= atk.powerLteCap) return false;
  if (atk.powerGteCap !== null && blk.rawPower >= atk.powerGteCap) return false;

  if (atk.flying && !blk.flying && !blk.reach) return false;
  if (atk.shadow !== blk.shadow) return false;
  if (atk.horsemanship && !blk.horsemanship) return false;
  if (atk.skulk && blk.rawPower > atk.rawPower) return false;
  if (atk.fear && !blk.isArtifact && !blk.colors.includes('B')) return false;
  if (atk.intimidate && !blk.isArtifact && !blk.colors.some((col) => atk.colors.includes(col))) {
    return false;
  }

  const defLands = ctx.landSubtypesByPlayer.get(blk.controllerId);
  if (defLands && defLands.size > 0) {
    for (const lw of LANDWALK_CHECKS) {
      if (hasKeyword(atk.keywords, lw.keyword) && defLands.has(lw.subtype)) {
        return false;
      }
    }
  }

  for (const prot of PROTECTION_COLOR_CHECKS) {
    if (hasKeyword(atk.keywords, prot.keyword) && blk.colors.includes(prot.color)) {
      return false;
    }
  }
  if (
    atk.activeOracleLower.includes('protection from') &&
    matchesProtectionText(atk.activeOracleLower, blk.colors, blk.isArtifact)
  ) {
    return false;
  }
  const attProts = ctx.attachedProtTexts.get(attackerId);
  if (attProts) {
    for (const pt of attProts) {
      if (matchesProtectionText(pt, blk.colors, blk.isArtifact)) return false;
    }
  }

  return true;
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
    nameLower === 'dreadful apathy' ||
    nameLower === 'curse of chains' ||
    nameLower === 'narcolepsy' ||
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
  if (/\b(?:destroy|exile|deals?\s+(?:\d+|x)\s+damage|-\d+\/-\d+|fight|bite|goad|tap target|return target .+ to its owner's hand)\b/.test(oracle)) {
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
            a.scriptId.startsWith('v4:grant_eot:') ||
            (a.scriptId.startsWith('v4:counters:') &&
              a.scriptId.includes(':+1/+1:') &&
              !a.scriptId.includes(':+1/+1:-'))))
    )
  );
}

function isRampCard(card: CardInstance): boolean {
  const lower = card.card.name.toLowerCase();
  if (
    lower === 'sol ring' ||
    lower === 'arcane signet' ||
    lower === 'mana vault' ||
    lower === 'mana crypt' ||
    lower === 'cultivate' ||
    lower === "kodama's reach" ||
    lower === 'rampant growth' ||
    lower === 'farseek' ||
    lower === "nature's lore" ||
    lower === 'three visits' ||
    lower === 'mind stone' ||
    lower === 'fellwar stone' ||
    lower === 'chromatic lantern' ||
    lower === 'llanowar elves' ||
    lower === 'birds of paradise' ||
    lower === 'elvish mystic' ||
    lower === 'fyndhorn elves' ||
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

function isBoardWipeCard(card: CardData): boolean {
  const oracle = (card.oracleText ?? '').toLowerCase();
  const nameLower = card.name.toLowerCase();
  if (
    nameLower === 'wrath of god' ||
    nameLower === 'damnation' ||
    nameLower === 'blasphemous act' ||
    nameLower === 'toxic deluge' ||
    nameLower === 'farewell' ||
    nameLower === 'day of judgment' ||
    nameLower === 'austere command' ||
    nameLower === 'vanquish the horde' ||
    nameLower === 'supreme verdict' ||
    nameLower === 'merciless eviction' ||
    nameLower === "in garruk's wake"
  ) {
    return true;
  }
  return /\b(?:destroy|exile)\s+all\s+(?:creatures|nonland permanents|permanents)\b|\bdeals?\s+\d+\s+damage\s+to\s+each\s+creature\b/i.test(
    oracle
  );
}

function isDrawEngineCard(card: CardData): boolean {
  const lower = card.name.toLowerCase();
  if (
    lower === 'rhystic study' ||
    lower === 'mystic remora' ||
    lower === 'smothering tithe' ||
    lower === 'sylvan library' ||
    lower === 'phyrexian arena' ||
    lower === 'guardian project' ||
    lower === 'necropotence' ||
    lower === 'esper sentinel' ||
    lower === 'the one ring' ||
    lower === 'beast whisperer' ||
    lower === 'skullclamp'
  ) {
    return true;
  }
  const compiled = compileCard(card);
  return compiled.effects.some(
    (e) => e.timing === 'triggered' && e.actions.some((a) => a.type === 'draw')
  );
}

function isWinconCard(card: CardData): boolean {
  const lower = card.name.toLowerCase();
  return (
    lower === 'craterhoof behemoth' ||
    lower === 'triumph of the hordes' ||
    lower === 'torment of hailfire' ||
    lower === 'exsanguinate' ||
    lower === 'cyclonic rift' ||
    lower === 'aetherflux reservoir' ||
    lower === "thassa's oracle" ||
    lower === 'tooth and nail' ||
    lower === 'finale of devastation' ||
    lower === "akroma's will" ||
    lower === 'overwhelming stampede' ||
    lower === 'insurrection'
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
            a.scriptId === 'scaling:vandalblast:overload' ||
            a.scriptId === 'control_magic' ||
            a.scriptId === 'act_of_treason' ||
            a.scriptId === 'gain_control_creature' ||
            a.scriptId === 'gain_control_creature_eot' ||
            a.scriptId === 'gain_control_permanent' ||
            a.scriptId === 'gain_control_nonland_permanent' ||
            a.scriptId.startsWith('destroy_bonus:') ||
            a.scriptId.startsWith('exile_bonus:') ||
            a.scriptId.startsWith('bounce_filtered:') ||
            a.scriptId.startsWith('v4:destroy') ||
            a.scriptId.startsWith('v4:exile') ||
            a.scriptId.startsWith('v4:bounce') ||
            a.scriptId.startsWith('v4:damage')))
    )
  );
}

function isCombatDefensiveInstant(card: CardData): boolean {
  if (!isInstant(card)) return false;
  const lower = card.name.trim().toLowerCase();
  if (
    lower === 'fog' ||
    lower === 'aetherize' ||
    lower === 'deflecting palm' ||
    lower === 'holy day' ||
    lower === 'darkness' ||
    lower === 'constant mists' ||
    lower === 'obscuring haze' ||
    lower === 'arachnogenesis' ||
    lower === 'settle the wreckage'
  ) {
    return true;
  }
  const oracle = (card.oracleText ?? '').toLowerCase();
  return (
    /\bprevent\s+all\s+combat\s+damage\b/.test(oracle) ||
    /\breturn\s+all\s+attacking\s+creatures\b/.test(oracle) ||
    /\bexile\s+all\s+attacking\s+creatures\b/.test(oracle)
  );
}

function isTargetRedirectionSpell(card: CardInstance): boolean {
  if (card.card.name.trim().toLowerCase() === 'deflecting swat') return true;
  const compiled = compileCard(card.card);
  return compiled.effects.some(
    (e) =>
      e.timing === 'spell_resolution' &&
      e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'deflecting_swat')
  );
}

function isCounterspell(card: CardInstance): boolean {
  if (isTargetRedirectionSpell(card)) return false;
  const compiled = compileCard(card.card);
  const reqKind = getRequiredTargetKindForCard(card.card, compiled.effects);
  return (
    reqKind === 'spell' ||
    reqKind === 'spell_or_ability' ||
    reqKind === 'noncreature_spell' ||
    reqKind === 'instant_spell' ||
    reqKind === 'sorcery_spell' ||
    compiled.effects.some((e) => e.actions.some((a) => a.type === 'counter_spell'))
  );
}

/** Fast O(1) static check for modal spells with a counterspell mode (Pyroblast, REB, Hydroblast, BEB, Archmage's Charm, etc.). */
function isModalCounterspell(card: CardInstance): boolean {
  const oracle = card.card.oracleText ?? '';
  if (!/counter\s+target/i.test(oracle)) return false;
  const modalSpec = parseModalChoices(oracle, card.card.typeLine);
  if (!modalSpec) return false;
  return modalSpec.modes.some((m) => /\bcounter\s+target\b/i.test(m.text));
}

/**
 * Returns true if `card` is a modal spell with a counterspell mode (e.g. Pyroblast, Red Elemental Blast,
 * Hydroblast, Blue Elemental Blast, Archmage's Charm, Cryptic Command) AND there is a legal, sensible
 * opponent spell currently on the stack matching that mode's color / type requirement.
 */
function hasSensibleModalCounterspellTarget(
  state: GameState,
  botId: string,
  card: CardInstance,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  if (state.stack.length === 0) return false;
  const modalSpec = parseModalChoices(card.card.oracleText ?? '', card.card.typeLine);
  if (!modalSpec) return false;
  const batchKey = {};
  for (const mode of modalSpec.modes) {
    const modeEffects = compileModalModeClauses(card.card, [mode.text]);
    const req = getRequiredTargetKind(modeEffects);
    const isStackCounterReq =
      req === 'spell' ||
      req === 'spell_or_ability' ||
      req === 'noncreature_spell' ||
      req === 'instant_spell' ||
      req === 'sorcery_spell';
    if (!isStackCounterReq && !/\bcounter\s+target\b/i.test(mode.text)) continue;
    const effectiveReq = isStackCounterReq ? req : 'spell';
    const reqColor = getRequiredColorFromClause(mode.text);
    const tlist = getLegalTargetsForKind(state, botId, effectiveReq, boardLayerMap, undefined, batchKey);
    const hasMatch = tlist.some((ref) => {
      if (ref.type !== 'stack') return false;
      const item = state.stack.find((s) => s.id === ref.stackItemId);
      if (!item || item.controllerId === botId) return false;
      if (reqColor && !(item.card?.colors.includes(reqColor) ?? false)) return false;
      const oracleLow = (item.card?.oracleText ?? '').toLowerCase();
      if (/this\s+spell\s+can't\s+be\s+countered|can't\s+be\s+countered\b/.test(oracleLow)) return false;
      return true;
    });
    if (hasMatch) return true;
  }
  return false;
}

/**
 * Inspect whether a removal spell can meaningfully remove `targetInst`
 * (e.g. don't cast a destroy-only spell at an Indestructible creature, or Lightning Bolt at a 5/5).
 */
function canRemovalSpellAffectTarget(
  state: GameState,
  card: CardData,
  compiledEffects: CompiledCardEffect[],
  targetInst: CardInstance,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  const targetKws = getEffectiveKeywords(state, targetInst.instanceId, boardLayerMap);
  const isTargetIndestructible = hasKeyword(targetKws, 'indestructible');

  const actions = compiledEffects.flatMap((e) => e.actions);
  const hasExileOrBounceOrSteal = actions.some(
    (a) =>
      a.type === 'exile' ||
      a.type === 'bounce' ||
      (a.type === 'scripted_handler' &&
        (a.scriptId === 'swords_to_plowshares' ||
          a.scriptId === 'path_to_exile' ||
          a.scriptId === 'chaos_warp' ||
          a.scriptId === 'cyclonic_rift' ||
          a.scriptId === 'control_magic' ||
          a.scriptId.startsWith('gain_control') ||
          a.scriptId.startsWith('exile_bonus:') ||
          a.scriptId.startsWith('bounce_filtered:') ||
          a.scriptId.startsWith('v4:exile') ||
          a.scriptId.startsWith('v4:bounce')))
  );
  if (hasExileOrBounceOrSteal) return true;

  const hasDestroy = actions.some(
    (a) =>
      a.type === 'destroy' ||
      (a.type === 'scripted_handler' &&
        (a.scriptId === 'beast_within' ||
          a.scriptId === 'generous_gift' ||
          a.scriptId.startsWith('destroy_bonus:') ||
          a.scriptId.startsWith('v4:destroy')))
  );
  if (hasDestroy) {
    return !isTargetIndestructible;
  }

  const targetIsCreature = isPublicBattlefieldCreature(targetInst, state.turnNumber, boardLayerMap);

  // Pure damage removal (Lightning Bolt, Abrade, etc.): check if damage kills target creature
  const damageActions = actions.filter(
    (a): a is Extract<typeof a, { type: 'deal_damage' }> => a.type === 'deal_damage'
  );
  if (damageActions.length > 0 && targetIsCreature) {
    if (isTargetIndestructible) return false;
    const totalDmg = damageActions.reduce((sum, a) => sum + a.amount, 0);
    const pt = getEffectivePowerToughness(state, targetInst.instanceId, boardLayerMap);
    if (pt && totalDmg > 0 && pt.remainingToughness > totalDmg) {
      return false;
    }
  }

  // Oracle fallback for -N/-N removal
  const minusMatch = (card.oracleText ?? '').match(/gets -(\d+)\/-(\d+)/i);
  if (minusMatch && targetIsCreature) {
    const tghDrop = parseInt(minusMatch[2], 10);
    const pt = getEffectivePowerToughness(state, targetInst.instanceId, boardLayerMap);
    if (pt && tghDrop < pt.remainingToughness) return false;
  }

  return true;
}

/** Check direct fixed damage amount a spell can deal to a player (for lethal burn detection). */
function getDirectPlayerBurnAmount(card: CardData, compiledEffects: CompiledCardEffect[]): number {
  const reqKind = getRequiredTargetKindForCard(card, compiledEffects);
  if (reqKind !== 'any' && reqKind !== 'player') return 0;
  let dmg = 0;
  for (const eff of compiledEffects) {
    if (eff.timing !== 'spell_resolution') continue;
    for (const act of eff.actions) {
      if (act.type === 'deal_damage' && (act.target === 'any' || act.target === 'player')) {
        dmg += act.amount;
      } else if (act.type === 'lose_life' && act.target === 'target_player') {
        dmg += act.amount;
      }
    }
  }
  return dmg;
}

/**
 * Competitive counterspell evaluator: skips uncounterable spells (Supreme Verdict, Dovin's Veto, Chimil),
 * counters high-CMC (>= 3), commanders, lethal spells, removal aimed at our high-value permanents,
 * board wipes hurting our board, or game-ending staples. Avoids wasting counters on 1-2 mana cantrips.
 */
function shouldCompetitiveCounterSpell(
  state: GameState,
  bot: PlayerState,
  item: StackItem,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  if (item.controllerId === bot.id) return false;

  const card = item.card;
  if (!card) return false;

  // 0. Never waste a counterspell on spells that can't be countered (Supreme Verdict, Dovin's Veto, Chimil, etc.)
  if (/can't be countered/i.test(card.oracleText ?? '')) {
    return false;
  }
  const hasUncounterableGrant = state.zones.battlefield.some((id) => {
    const p = state.cards[id];
    if (!p || p.faceDown || isPhasedOut(p) || p.controllerId !== item.controllerId) return false;
    if (boardLayerMap?.[id]?.abilitiesRemoved) return false;
    const o = (p.card.oracleText ?? '').toLowerCase();
    return (
      o.includes("spells you control can't be countered") ||
      (isCreature(card) && o.includes("creature spells you control can't be countered"))
    );
  });
  if (hasUncounterableGrant) {
    return false;
  }

  const srcInst = state.cards[item.sourceInstanceId];
  // 1. Always counter opposing Commanders!
  if (srcInst?.isCommander) return true;

  const compiled = item.compiledEffects ?? compileCard(card).effects;

  // 2. Counter lethal spells targeting us or draining/damaging everyone for lethal
  for (const eff of compiled) {
    for (const act of eff.actions) {
      if (act.type === 'deal_damage' || act.type === 'lose_life') {
        const amt = act.amount > 0 ? act.amount : (item.xValue ?? 0);
        const hitsBot =
          act.target === 'each_opponent' ||
          act.target === 'each_player' ||
          item.targets.some((t) => t.type === 'player' && t.playerId === bot.id);
        if (hitsBot && amt >= bot.life) {
          return true;
        }
      }
    }
  }

  // 3. Counter opposing counterspells targeting our spells on the stack
  const countersOurSpell = item.targets.some(
    (t) => t.type === 'stack' && state.stack.find((s) => s.id === t.stackItemId)?.controllerId === bot.id
  );
  if (countersOurSpell) return true;

  // 4. Counter hostile removal targeting our Commander or high-threat creature/permanent
  const targetsOurKeyPerm = item.targets.some((t) => {
    if (t.type !== 'card') return false;
    const targetCard = state.cards[t.instanceId];
    if (!targetCard || targetCard.controllerId !== bot.id) return false;
    return targetCard.isCommander || scoreCreatureThreat(state, t.instanceId, boardLayerMap) >= 10;
  });
  if (targetsOurKeyPerm && !isPositiveTargetSpell(card, compiled)) {
    return true;
  }

  // 5. Counter board wipes when we have a meaningful board
  if (isBoardWipeCard(card)) {
    const ownCreatures = state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      return c && !isPhasedOut(c) && c.controllerId === bot.id && isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap);
    });
    if (ownCreatures.length >= 2 || ownCreatures.some((id) => state.cards[id]?.isCommander)) {
      return true;
    }
  }

  // 6. Counter high-impact low-CMC wincons / tutors (Demonic Tutor, Vampiric Tutor, Cyclonic Rift, Thassa's Oracle)
  const nameLower = card.name.toLowerCase();
  if (
    isWinconCard(card) ||
    nameLower === 'demonic tutor' ||
    nameLower === 'vampiric tutor' ||
    nameLower === 'underworld breach' ||
    nameLower === 'ad nauseam'
  ) {
    return true;
  }

  // 7. Counter high-CMC spells (>= 3)
  if ((card.cmc ?? 0) >= 3) {
    return true;
  }

  // Save counterspells from wasting on 1-2 mana cantrips (Opt, Ponder, Brainstorm) or minor plays
  return false;
}

/** Extract conditional color requirement from blast/hate modal text (e.g. Pyroblast "if it's blue", Hydroblast "if it's red"). */
function getRequiredColorFromClause(clauseText: string): ManaColor | null {
  const m = clauseText.match(/\bif\s+it's\s+(white|blue|black|red|green)\b/i) ??
    clauseText.match(/\btarget\s+(white|blue|black|red|green)\s+(?:spell|permanent|creature)\b/i);
  if (!m) return null;
  const word = m[1].toLowerCase();
  if (word === 'white') return 'W';
  if (word === 'blue') return 'U';
  if (word === 'black') return 'B';
  if (word === 'red') return 'R';
  if (word === 'green') return 'G';
  return null;
}

function permanentHasColor(
  c: CardInstance,
  color: ManaColor,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  const comp = boardLayerMap?.[c.instanceId];
  const cols = comp ? comp.colors : (c.faceDown ? [] : c.card.colors);
  return cols.includes(color);
}

function chooseTargetForBotSpell(
  state: GameState,
  botId: string,
  card: CardInstance,
  difficulty: BotDifficulty,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): TargetRef[] | null {
  const bot = state.players.find((p) => p.id === botId);
  if (!bot) return null;
  const chooseBatchKey = {};

  // Cast-time modal spells (Abrade, Warping Wail, Over the Edge, Collective Resistance, Pyroblast) defer mode & target
  // selection to `RESOLVE_CHOICE` (`modal` -> `targeting`); verify at least one sensible legal mode exists!
  const modalSpec = parseModalChoices(card.card.oracleText ?? '', card.card.typeLine);
  if (modalSpec) {
    const legalModeIndices = getLegalModalModeIndices(state, botId, card.card, modalSpec, boardLayerMap, chooseBatchKey);
    const minUnique = modalSpec.allowDuplicates
      ? modalSpec.minSelections > 0
        ? 1
        : 0
      : modalSpec.minSelections;
    if (legalModeIndices.length < minUnique) return null;
    const hasSensibleMode = legalModeIndices.some((idx) => {
      const mode = modalSpec.modes[idx];
      if (!mode) return false;
      const modeEffects = compileModalModeClauses(card.card, [mode.text]);
      const req = getRequiredTargetKind(modeEffects);
      if (!req) return true;
      if (req === 'own_creature' || req === 'own_permanent' || req === 'own_land' || req === 'forest') {
        return true;
      }
      const needsGyMvCheck = /less\s+than\s+or\s+equal\s+to\s+the\s+number\s+of\s+cards\s+in\s+its\s+controller's\s+graveyard/i.test(
        mode.text
      );
      const reqColor = getRequiredColorFromClause(mode.text);
      const tlist = getLegalTargetsForKind(state, botId, req, boardLayerMap, undefined, chooseBatchKey);
      return tlist.some((ref) => {
        if (ref.type === 'card') {
          const c = state.cards[ref.instanceId];
          if (!c || c.controllerId === botId) return false;
          if (reqColor && !permanentHasColor(c, reqColor, boardLayerMap)) return false;
          if (needsGyMvCheck && c.card.cmc > (state.zones.graveyards[c.controllerId]?.length ?? 0)) return false;
          return true;
        }
        if (ref.type === 'player') {
          return ref.playerId !== botId;
        }
        const s = state.stack.find((si) => si.id === ref.stackItemId);
        if (!s || s.controllerId === botId) return false;
        if (reqColor && !(s.card?.colors.includes(reqColor) ?? false)) return false;
        if (needsGyMvCheck && s.card && s.card.cmc > (state.zones.graveyards[s.controllerId]?.length ?? 0)) return false;
        return true;
      });
    });
    return hasSensibleMode ? [] : null;
  }

  const compiled = compileCard(card.card);
  const reqKind = getRequiredTargetKindForCard(card.card, compiled.effects);

  // Generic CR 702.96 Overload spell handling (Cyclonic Rift, Vandalblast, Mizzium Mortars, Mizzix's Mastery,
  // Rise and Shine, and any other Overload spell whose reducer path treats `targets: []` as an Overload cast!):
  // Cast Overloaded (`[]`) ONLY when Overload mana is payable AND beneficial (2+ targets); otherwise fall back
  // to single-target mode with a verified legal target (or `null` if neither mode is payable/useful).
  const overloadCostStr = getOverloadCostString(card.card);
  if (overloadCostStr && !reqKind) {
    const canPayBase = (): boolean => {
      const { cost: baseCost, additionalGeneric: baseAdd } = computeEffectiveSpellCost(
        state,
        bot,
        card,
        boardLayerMap
      );
      return computeAutoTapPlan(state, botId, baseCost, baseAdd, 0, boardLayerMap, undefined, undefined, card.card, card.zone) !== null;
    };
    const canPayOverload = (): boolean => {
      const { cost: ovCost, additionalGeneric: ovAdd } = computeEffectiveSpellCost(
        state,
        bot,
        card,
        boardLayerMap,
        { overload: true }
      );
      return computeAutoTapPlan(state, botId, ovCost, ovAdd, 0, boardLayerMap, undefined, undefined, card.card, card.zone) !== null;
    };

    // Cheaper Overload (e.g. Mind Rake: base {2}{B}, Overload {1}{B}): when Overload is affordable
    // and base cost is NOT, MUST cast overloaded (`[]`) — never return a single target that forces unpayable Base cost!
    if (!canPayBase()) {
      return canPayOverload() ? [] : null;
    }

    const nameLower = card.card.name.trim().toLowerCase();
    const oracleLower = (card.card.oracleText ?? '').toLowerCase();

    if (nameLower === 'vandalblast') {
      const oppArtifacts = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                !isPhasedOut(c) &&
                c.controllerId !== botId &&
                isPublicArtifact(c, boardLayerMap) &&
                !hasKeyword(getEffectiveKeywords(state, c.instanceId, boardLayerMap), 'indestructible')
            )
        );
      if (oppArtifacts.length === 0) return null;
      if (oppArtifacts.length >= 2 && canPayOverload()) {
        return [];
      }
      const targetable = oppArtifacts.find((c) => canTargetPermanent(state, c.instanceId, botId, boardLayerMap));
      return targetable ? [{ type: 'card', instanceId: targetable.instanceId }] : null;
    }

    if (nameLower === 'cyclonic rift') {
      const oppNonlands = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(c && !isPhasedOut(c) && c.controllerId !== botId && !isPublicLand(c, boardLayerMap))
        );
      if (oppNonlands.length === 0) return null;
      if (oppNonlands.length >= 2 && canPayOverload()) {
        return [];
      }
      const targetable = oppNonlands
        .filter((c) => canTargetPermanent(state, c.instanceId, botId, boardLayerMap))
        .sort((a, b) => {
          const aScore =
            (a.isCommander ? 30 : 0) +
            (isPublicBattlefieldCreature(a, state.turnNumber, boardLayerMap)
              ? scoreCreatureThreat(state, a.instanceId, boardLayerMap)
              : getPublicCmc(a) * 2);
          const bScore =
            (b.isCommander ? 30 : 0) +
            (isPublicBattlefieldCreature(b, state.turnNumber, boardLayerMap)
              ? scoreCreatureThreat(state, b.instanceId, boardLayerMap)
              : getPublicCmc(b) * 2);
          return bScore - aScore;
        });
      return targetable.length > 0 ? [{ type: 'card', instanceId: targetable[0].instanceId }] : null;
    }

    if (nameLower === 'mizzium mortars') {
      const oppCreatures = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                !isPhasedOut(c) &&
                c.controllerId !== botId &&
                isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap) &&
                !hasKeyword(getEffectiveKeywords(state, c.instanceId, boardLayerMap), 'indestructible')
            )
        );
      if (oppCreatures.length === 0) return null;
      if (oppCreatures.length >= 2 && canPayOverload()) {
        return [];
      }
      const targetable = oppCreatures
        .filter((c) => canTargetPermanent(state, c.instanceId, botId, boardLayerMap))
        .sort((a, b) => {
          const aKill = (getEffectivePowerToughness(state, a.instanceId, boardLayerMap)?.remainingToughness ?? 99) <= 4 ? 1 : 0;
          const bKill = (getEffectivePowerToughness(state, b.instanceId, boardLayerMap)?.remainingToughness ?? 99) <= 4 ? 1 : 0;
          if (aKill !== bKill) return bKill - aKill;
          return scoreCreatureThreat(state, b.instanceId, boardLayerMap) - scoreCreatureThreat(state, a.instanceId, boardLayerMap);
        });
      return targetable.length > 0 ? [{ type: 'card', instanceId: targetable[0].instanceId }] : null;
    }

    if (nameLower === "mizzix's mastery") {
      const gyInstSorc = (state.zones.graveyards[botId] ?? [])
        .map((id) => state.cards[id])
        .filter((c): c is CardInstance => Boolean(c && (isInstant(c.card) || isSorcery(c.card))));
      if (gyInstSorc.length === 0) return null;
      if (gyInstSorc.length >= 2 && canPayOverload()) {
        return [];
      }
      const best = [...gyInstSorc].sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
      return best ? [{ type: 'card', instanceId: best.instanceId }] : null;
    }

    if (nameLower === 'rise and shine') {
      const ownNoncreaArts = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                !isPhasedOut(c) &&
                c.controllerId === botId &&
                isPublicArtifact(c, boardLayerMap) &&
                !isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap)
            )
        );
      if (ownNoncreaArts.length === 0) return null;
      if (ownNoncreaArts.length >= 2 && canPayOverload()) {
        return [];
      }
      const targetable = ownNoncreaArts.find((c) => canTargetPermanent(state, c.instanceId, botId, boardLayerMap));
      return targetable ? [{ type: 'card', instanceId: targetable.instanceId }] : null;
    }

    // Fallback for any other `!reqKind` Overload spell (e.g. Mind Rake, March of Progress, Scale Up, Teleportal, Corporeal Projection):
    // NEVER return `[]` unless Overload mana is genuinely payable!
    if (/\btarget\s+(?:player|opponent)\b/.test(oracleLower)) {
      const opponents = state.players.filter((p) => p.id !== botId && !p.eliminated);
      if (opponents.length === 0) return null;
      if (opponents.length >= 2 && canPayOverload()) {
        return [];
      }
      const targetableOpps = opponents.filter((p) => canTargetPlayer(state, p.id, botId, boardLayerMap));
      if (targetableOpps.length === 0) {
        return canPayOverload() ? [] : null;
      }
      const bestOpp = [...targetableOpps].sort(
        (a, b) => (state.zones.hands[b.id]?.length ?? 0) - (state.zones.hands[a.id]?.length ?? 0)
      )[0];
      return bestOpp ? [{ type: 'player', playerId: bestOpp.id }] : null;
    }
    const targetsOpp = /\byou\s+don't\s+control\b|\ban\s+opponent\s+controls\b/.test(oracleLower);
    const targetsArtifactCreature = /\btarget\s+artifact\s+creature\b/.test(oracleLower);
    const targetsCreature = /\btarget\s+(?:[^.,;]*\s+)?creature\b/.test(oracleLower);
    const targetsArtifact = /\btarget\s+(?:[^.,;]*\s+)?artifact\b/.test(oracleLower);
    const matchingPerms = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c): c is CardInstance => {
        if (!c || isPhasedOut(c)) return false;
        if (targetsOpp ? c.controllerId === botId : c.controllerId !== botId) return false;
        if (targetsArtifactCreature) {
          return isPublicArtifact(c, boardLayerMap) && isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap);
        }
        if (targetsCreature) return isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap);
        if (targetsArtifact) return isPublicArtifact(c, boardLayerMap);
        return !isPublicLand(c, boardLayerMap);
      });
    if (matchingPerms.length === 0) return null;
    if (matchingPerms.length >= 2 && canPayOverload()) {
      return [];
    }
    const singleTarget = matchingPerms.find((c) => canTargetPermanent(state, c.instanceId, botId, boardLayerMap));
    return singleTarget ? [{ type: 'card', instanceId: singleTarget.instanceId }] : null;
  }

  if (!reqKind) return [];

  // Single source of truth: draw STRICTLY from `getLegalTargetsForCardSpell` (includes exact Aura host checks)
  const legalTargets = getLegalTargetsForCardSpell(state, botId, card, reqKind, boardLayerMap, chooseBatchKey);
  if (legalTargets.length === 0) return null;

  if (
    reqKind === 'spell' ||
    reqKind === 'spell_or_ability' ||
    reqKind === 'noncreature_spell' ||
    reqKind === 'instant_spell' ||
    reqKind === 'sorcery_spell'
  ) {
    if (isTargetRedirectionSpell(card)) {
      if (difficulty === 'casual') return null;
      // Target redirection (e.g. Deflecting Swat): ONLY cast on stack items that ACTUALLY have targets
      // AND either harm the bot (targeting bot / bot's permanents / bot's stack items) OR beneficially target an opponent!
      // NEVER waste Deflecting Swat on untargeted board wipes (Wrath of God) or permanents (Rhystic Study)!
      let bestRef: TargetRef | null = null;
      let bestScore = 0;
      for (const ref of legalTargets) {
        if (ref.type !== 'stack') continue;
        const item = state.stack.find((s) => s.id === ref.stackItemId);
        if (!item || item.targets.length === 0) continue;
        const txt = `${item.abilityText ?? ''} ${item.card?.oracleText ?? ''}`.toLowerCase();
        const isBeneficial =
          /\b(?:draw|gain\s+\d+\s+life|gets?\s+\+|gains?\s+(?:hexproof|indestructible|flying|trample|double\s+strike|lifelink|haste)|put\s+.*\+1\/\+1\s+counter)\b/.test(
            txt
          ) && !/\b(?:destroy|exile|damage|lose\s+\d+\s+life|-\d+\/-\d+|counter\s+target)\b/.test(txt);

        const targetsBot = item.targets.some((t) => t.type === 'player' && t.playerId === botId);
        const targetsBotPerm = item.targets.some(
          (t) => t.type === 'card' && state.cards[t.instanceId]?.controllerId === botId
        );
        const targetsBotStack = item.targets.some(
          (t) => t.type === 'stack' && state.stack.find((si) => si.id === t.stackItemId)?.controllerId === botId
        );
        const targetsOpp = item.targets.some((t) => t.type === 'player' && t.playerId !== botId);
        const targetsOppPerm = item.targets.some(
          (t) => t.type === 'card' && state.cards[t.instanceId]?.controllerId !== botId
        );

        let score = 0;
        if (item.controllerId !== botId && !isBeneficial && (targetsBot || targetsBotPerm || targetsBotStack)) {
          score = 20 + (item.card?.cmc ?? 2) * 3;
          if (targetsBotStack) score += 15;
        } else if (item.controllerId !== botId && isBeneficial && (targetsOpp || targetsOppPerm)) {
          score = 10 + (item.card?.cmc ?? 1) * 2;
        }
        if (score > bestScore) {
          bestScore = score;
          bestRef = ref;
        }
      }
      return bestRef ? [bestRef] : null;
    }

    if (difficulty === 'casual') return null;

    if (difficulty === 'competitive') {
      const archenemyId = getArchenemyPlayerId(state, botId, boardLayerMap);
      const scoredStack = legalTargets
        .filter((r): r is { type: 'stack'; stackItemId: string } => r.type === 'stack')
        .map((ref) => {
          const item = state.stack.find((s) => s.id === ref.stackItemId);
          if (!item || !shouldCompetitiveCounterSpell(state, bot, item, boardLayerMap)) {
            return { ref, score: -1 };
          }
          let score = (item.card?.cmc ?? 0) * 4;
          if (state.cards[item.sourceInstanceId]?.isCommander) score += 30;
          if (item.controllerId === archenemyId) score += 15;
          if (item.card && isWinconCard(item.card)) score += 35;
          if (item.card && isBoardWipeCard(item.card)) score += 20;
          return { ref, score };
        })
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score);
      return scoredStack.length > 0 ? [scoredStack[0].ref] : null;
    }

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

  if (reqKind === 'player' || reqKind === 'opponent') {
    // Paradox Haze grants the enchanted player an extra upkeep — always enchant SELF!
    if (reqKind === 'player' && card.card.name.trim().toLowerCase() === 'paradox haze') {
      const selfRef = legalTargets.find((r) => r.type === 'player' && r.playerId === botId);
      if (selfRef) return [selfRef];
    }
    const burnAmt = getDirectPlayerBurnAmount(card.card, compiled.effects);
    const oppRefs = legalTargets
      .filter((r): r is { type: 'player'; playerId: string } => r.type === 'player' && r.playerId !== botId)
      .sort((a, b) => {
        const pa = state.players.find((p) => p.id === a.playerId);
        const pb = state.players.find((p) => p.id === b.playerId);
        if (!pa || !pb) return 0;
        if (difficulty === 'competitive') {
          if (burnAmt > 0) {
            const aLethal = pa.life <= burnAmt ? 1 : 0;
            const bLethal = pb.life <= burnAmt ? 1 : 0;
            if (aLethal !== bLethal) return bLethal - aLethal;
          }
          const diff = scoreOpponentThreat(state, pb, boardLayerMap) - scoreOpponentThreat(state, pa, boardLayerMap);
          if (diff !== 0) return diff;
          return pa.seatIndex - pb.seatIndex;
        }
        return (pb.life ?? 0) - (pa.life ?? 0);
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
  const archenemyId = difficulty === 'competitive' ? getArchenemyPlayerId(state, botId, boardLayerMap) : null;
  const oppThreatById = new Map<string, number>();
  if (difficulty === 'competitive') {
    for (const p of state.players) {
      if (p.id !== botId && !p.eliminated) {
        oppThreatById.set(p.id, scoreOpponentThreat(state, p, boardLayerMap));
      }
    }
  }

  // Strictly face-down safe permanent scoring with per-id memoization (never leaks hidden card identity/CMC/engine status!)
  const permBaseScoreCache = new Map<string, number>();
  const scorePerm = (id: string, forHostile: boolean) => {
    const c = state.cards[id];
    if (!c) return 0;
    let base = permBaseScoreCache.get(id);
    if (base === undefined) {
      if (c.faceDown) {
        base = scoreCreatureThreat(state, id, boardLayerMap) + 10;
      } else if (isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap)) {
        base = scoreCreatureThreat(state, id, boardLayerMap) + 10;
      } else {
        base =
          getPublicCmc(c) * 2 +
          (isPublicLand(c, boardLayerMap) ? 1 : 5) +
          (isDrawEngineCard(c.card) ? 10 : 0);
      }
      permBaseScoreCache.set(id, base);
    }
    if (forHostile && difficulty === 'competitive') {
      return (
        base +
        (oppThreatById.get(c.controllerId) ?? 0) * 0.35 +
        (c.controllerId === archenemyId ? 6 : 0) +
        (c.isCommander ? 6 : 0)
      );
    }
    return base;
  };

  // Positive buffs / own-target spells / beneficial Auras
  if (
    reqKind === 'own_creature' ||
    reqKind === 'own_land' ||
    reqKind === 'own_permanent' ||
    reqKind === 'forest' ||
    isPositiveTargetSpell(card.card, compiled.effects)
  ) {
    const ownRefs = cardRefs
      .filter((r) => state.cards[r.instanceId]?.controllerId === botId)
      .sort((a, b) => scorePerm(b.instanceId, false) - scorePerm(a.instanceId, false));
    return ownRefs.length > 0 ? [ownRefs[0]] : null;
  }

  // Competitive lethal burn to face before targeting a creature!
  if (difficulty === 'competitive' && reqKind === 'any') {
    const burnAmt = getDirectPlayerBurnAmount(card.card, compiled.effects);
    if (burnAmt > 0) {
      const lethalPlayer = legalTargets
        .filter((r): r is { type: 'player'; playerId: string } => r.type === 'player' && r.playerId !== botId)
        .find((r) => {
          const p = state.players.find((pl) => pl.id === r.playerId);
          return p && !p.eliminated && p.life <= burnAmt && !applyLifeChangeReplacements(state, p.id, -burnAmt).blocked;
        });
      if (lethalPlayer) return [lethalPlayer];
    }
  }

  // Hostile removal / debuff Auras / Control Magic: target highest-threat OPPONENT permanent
  let oppRefs = cardRefs.filter((r) => state.cards[r.instanceId]?.controllerId !== botId);
  if (difficulty === 'competitive' && isRemovalSpell(card)) {
    oppRefs = oppRefs.filter((r) => {
      const targetInst = state.cards[r.instanceId];
      return targetInst && canRemovalSpellAffectTarget(state, card.card, compiled.effects, targetInst, boardLayerMap);
    });
  }
  oppRefs.sort((a, b) => scorePerm(b.instanceId, true) - scorePerm(a.instanceId, true));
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
        if (!pa || !pb) return 0;
        return (pa.life ?? 999) - (pb.life ?? 999) || pa.seatIndex - pb.seatIndex;
      });
    if (oppPlayerRefs.length > 0) return [oppPlayerRefs[0]];
  }

  return null;
}

/**
 * Resolve legal targets for an activated or Planeswalker loyalty ability.
 * Passes `includeActivated = true` to `getRequiredTargetKind` so targeted activated abilities
 * (Kenrith, Simic Ascendancy, Ozolith, Tyrite Sanctum, Wizard Class, etc.) always supply legal targets
 * and NEVER activate illegally on empty boards!
 */
function chooseTargetsForAbilityEffects(
  state: GameState,
  botId: string,
  abilityCard: CardData,
  compiledEffects: CompiledCardEffect[],
  difficulty: BotDifficulty,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): TargetRef[] | null {
  const reqKind = getRequiredTargetKind(compiledEffects, false, true);
  if (!reqKind) return [];

  const legalTargets = getLegalTargetsForKind(state, botId, reqKind, boardLayerMap);
  if (legalTargets.length === 0) return null;

  if (
    reqKind === 'own_graveyard_creature' ||
    reqKind === 'any_graveyard_creature' ||
    reqKind === 'graveyard_card'
  ) {
    const isGyHate = /\bexile\b/i.test(abilityCard.oracleText ?? '');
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

  const positive =
    reqKind === 'own_creature' ||
    reqKind === 'own_land' ||
    reqKind === 'own_permanent' ||
    reqKind === 'forest' ||
    isPositiveTargetSpell(abilityCard, compiledEffects);

  if (reqKind === 'player' || reqKind === 'opponent') {
    if (
      reqKind === 'player' &&
      /\b(?:draws?|gains?\s+\d+\s+life|looks?\s+at\s+the\s+top)\b/i.test(abilityCard.oracleText ?? '') &&
      !/\bloses?\b/i.test(abilityCard.oracleText ?? '')
    ) {
      const selfRef = legalTargets.find((r) => r.type === 'player' && r.playerId === botId);
      if (selfRef) return [selfRef];
    }
    const oppRefs = legalTargets
      .filter((r): r is { type: 'player'; playerId: string } => r.type === 'player' && r.playerId !== botId)
      .sort((a, b) => {
        const pa = state.players.find((p) => p.id === a.playerId);
        const pb = state.players.find((p) => p.id === b.playerId);
        if (!pa || !pb) return 0;
        if (difficulty === 'competitive') {
          return scoreOpponentThreat(state, pb, boardLayerMap) - scoreOpponentThreat(state, pa, boardLayerMap);
        }
        return pb.life - pa.life;
      });
    return oppRefs.length > 0 ? [oppRefs[0]] : null;
  }

  const cardRefs = legalTargets.filter((r): r is { type: 'card'; instanceId: string } => r.type === 'card');
  if (positive) {
    const ownRefs = cardRefs
      .filter((r) => state.cards[r.instanceId]?.controllerId === botId)
      .sort((a, b) => scoreCreatureThreat(state, b.instanceId, boardLayerMap) - scoreCreatureThreat(state, a.instanceId, boardLayerMap));
    return ownRefs.length > 0 ? [ownRefs[0]] : null;
  }

  const archenemyId = difficulty === 'competitive' ? getArchenemyPlayerId(state, botId, boardLayerMap) : null;
  const oppRefs = cardRefs
    .filter((r) => state.cards[r.instanceId]?.controllerId !== botId)
    .sort((a, b) => {
      const ca = state.cards[a.instanceId];
      const cb = state.cards[b.instanceId];
      const sa =
        (ca && isPublicBattlefieldCreature(ca, state.turnNumber, boardLayerMap)
          ? scoreCreatureThreat(state, a.instanceId, boardLayerMap)
          : (ca ? getPublicCmc(ca) : 0) * 2) +
        (ca?.controllerId === archenemyId ? 8 : 0);
      const sb =
        (cb && isPublicBattlefieldCreature(cb, state.turnNumber, boardLayerMap)
          ? scoreCreatureThreat(state, b.instanceId, boardLayerMap)
          : (cb ? getPublicCmc(cb) : 0) * 2) +
        (cb?.controllerId === archenemyId ? 8 : 0);
      return sb - sa;
    });
  if (oppRefs.length > 0) return [oppRefs[0]];

  if (reqKind === 'any') {
    const oppPlayer = legalTargets.find((r) => r.type === 'player' && r.playerId !== botId);
    if (oppPlayer) return [oppPlayer];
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
  if (perm.zone !== 'battlefield') return false;
  if (eff.timing !== 'activated') return false;
  if (!effectBelongsToActiveFace(perm, eff, compileCard(perm.card).effects)) return false;
  if (eff.id.startsWith('ext_act:')) {
    const parts = eff.id.split(':');
    if (parts.length >= 3 && parts[1].length > 0) return false;
  }
  if (eff.id.startsWith('ext_loyalty:')) return false;

  const isActive = state.players[state.activePlayerIndex]?.id === bot.id;
  const isMainPhase = state.phase === 'precombat_main' || state.phase === 'postcombat_main';
  if (checkActivationRestrictions(state, perm, eff, isActive, isMainPhase)) return false;

  // Wave F1 safety guards: room doors, Isochron Scepter imprint, Rhys Elf sacrifice, Legion's Initiative self-wipe
  const roomDoor = eff.actions.find(
    (a): a is { type: 'scripted_handler'; scriptId: string } =>
      a.type === 'scripted_handler' && a.scriptId.startsWith('v4:f1_unlock_room_door:')
  );
  if (roomDoor) {
    if (!isActive || !isMainPhase || state.stack.length > 0) return false;
    const dIdx = roomDoor.scriptId.endsWith(':1') ? '1' : '0';
    if (getInternalTagValue(perm, `room_door_${dIdx}`) === '1') return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f1_isochron_copy_cast')) {
    const impId = getInternalTagValue(perm, 'imprinted_card_id');
    if (!impId || state.cards[impId]?.zone !== 'exile') return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f1_rhys_regen')) {
    const hasOtherElf = state.zones.battlefield.some((bid) => {
      if (bid === perm.instanceId) return false;
      const e = state.cards[bid];
      if (!e || isPhasedOut(e) || e.controllerId !== bot.id) return false;
      const tl = boardLayerMap?.[bid]?.typeLine ?? getActiveFaceTypeLine(e);
      return tl.toLowerCase().includes('elf');
    });
    if (!hasOtherElf) return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f1_legions_initiative_act')) {
    return false;
  }
  // Wave F3 safety guards: prevent infinite loops, self-harm, or zero-value activations across all 3 bot tiers
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_sage_of_hours_act')) {
    if ((perm.counters['+1/+1'] ?? 0) < 5) return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_oviya_cheat')) {
    const hasHandPermanent = (state.zones.hands[bot.id] ?? []).some((hid) => {
      const hc = state.cards[hid];
      return Boolean(hc && (isCreature(hc.card) || /\bvehicle\b/i.test(hc.card.typeLine)));
    });
    if (!hasHandPermanent) return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_pupu_ufo_land')) {
    const hasHandLand = (state.zones.hands[bot.id] ?? []).some((hid) => {
      const hc = state.cards[hid];
      return Boolean(hc && isLand(hc.card));
    });
    if (!hasHandLand) return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_pupu_ufo_towns')) {
    const hasTown = state.zones.battlefield.some((bid) => {
      const b = state.cards[bid];
      if (!b || isPhasedOut(b) || b.controllerId !== bot.id) return false;
      const tl = boardLayerMap?.[bid]?.typeLine ?? getActiveFaceTypeLine(b);
      return /\btown\b/i.test(tl);
    });
    const pupuVal = getInternalTagValue(perm, 'pupu_base_pow_eot');
    const pupuUsedThisTurn = pupuVal !== null && (pupuVal === String(state.turnNumber) || pupuVal.startsWith(`${state.turnNumber}@`));
    if (!hasTown || pupuUsedThisTurn) return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_scuttlemutt_color')) {
    return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_selfless_samurai_indestructible')) {
    if (!state.combat.active) return false;
    const hasOtherOwnCombatCrea = state.zones.battlefield.some((bid) => {
      if (bid === perm.instanceId) return false;
      const b = state.cards[bid];
      return Boolean(
        b &&
          !isPhasedOut(b) &&
          b.controllerId === bot.id &&
          isPublicBattlefieldCreature(b, state.turnNumber, boardLayerMap) &&
          canTargetPermanent(state, bid, bot.id, boardLayerMap)
      );
    });
    if (!hasOtherOwnCombatCrea) return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_sorceress_queen')) {
    const hasWorthwhileOpp = state.zones.battlefield.some((bid) => {
      if (bid === perm.instanceId) return false;
      const b = state.cards[bid];
      if (!b || isPhasedOut(b) || b.controllerId === bot.id) return false;
      if (!isPublicBattlefieldCreature(b, state.turnNumber, boardLayerMap)) return false;
      if (!canTargetPermanent(state, bid, bot.id, boardLayerMap)) return false;
      const sqVal = getInternalTagValue(b, 'sorceress_queen_eot');
      if (sqVal !== null && (sqVal === String(state.turnNumber) || sqVal.startsWith(`${state.turnNumber}@`))) return false;
      return (getEffectivePowerToughness(state, bid, boardLayerMap)?.power ?? 0) >= 2;
    });
    if (!hasWorthwhileOpp) return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_tough_cookie_anim')) {
    if (!isActive || (!isMainPhase && state.phase !== 'combat')) return false;
    const hasUntappedNoncreaArt = state.zones.battlefield.some((bid) => {
      const b = state.cards[bid];
      if (!b || isPhasedOut(b) || b.tapped || b.controllerId !== bot.id) return false;
      const isArt = boardLayerMap?.[bid]?.isArtifact ?? (!b.faceDown && isArtifact(b.card));
      const isCrea = isPublicBattlefieldCreature(b, state.turnNumber, boardLayerMap);
      return isArt && !isCrea && canTargetPermanent(state, bid, bot.id, boardLayerMap);
    });
    if (!hasUntappedNoncreaArt) return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_quilled_sliver_ping')) {
    if (!state.combat.active) return false;
    const combatIds = new Set<string>([
      ...state.combat.attackers.map((a) => a.attackerId),
      ...state.combat.blockers.map((b) => b.blockerId),
    ]);
    const hasOppCombatCrea = Array.from(combatIds).some((cid) => {
      const b = state.cards[cid];
      return Boolean(b && b.zone === 'battlefield' && !isPhasedOut(b) && b.controllerId !== bot.id && canTargetPermanent(state, cid, bot.id, boardLayerMap));
    });
    if (!hasOppCombatCrea) return false;
  }
  if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:senu_exile_activate')) {
    const hasOtherLegend = state.zones.battlefield.some((bid) => {
      if (bid === perm.instanceId) return false;
      const b = state.cards[bid];
      if (!b || isPhasedOut(b) || b.faceDown || b.controllerId !== bot.id) return false;
      return (boardLayerMap?.[bid]?.typeLine ?? getActiveFaceTypeLine(b)).toLowerCase().includes('legendary');
    });
    if (!hasOtherLegend && bot.life > 12) return false;
  }

  if (eff.activationCost?.tap) {
    if (perm.tapped) return false;
    if (
      isPublicBattlefieldCreature(perm, state.turnNumber, boardLayerMap) &&
      perm.summoningSick &&
      !hasKeyword(getEffectiveKeywords(state, perm.instanceId, boardLayerMap), 'haste')
    ) {
      return false;
    }
  }
  if (eff.activationCost?.mana) {
    const rawActCost = parseManaCost(eff.activationCost.mana);
    const actCost =
      eff.id === 'f1_hyldas_crown_tap' && isActive && rawActCost.generic >= 1
        ? { ...rawActCost, generic: rawActCost.generic - 1 }
        : rawActCost;
    // Reject {X} activated costs: ACTIVATE_ABILITY has no xValue field (would activate at X=0 or infinite-loop!)
    if (actCost.xCount > 0) return false;
    const abilitySpendCtx = {
      sourceCard: perm.card,
      isEquip: eff.actions.some(
        (a) => a.type === 'equip' || (a.type === 'scripted_handler' && a.scriptId.startsWith('equip:'))
      ),
      isArtifactSource: Boolean(boardLayerMap?.[perm.instanceId]?.isArtifact ?? isActiveArtifact(perm)),
    };
    const plan = computeAutoTapPlan(
      state,
      bot.id,
      actCost,
      0,
      0,
      boardLayerMap,
      highTideCount,
      sortedManaSources,
      null,
      null,
      abilitySpendCtx
    );
    if (plan === null) return false;
    // CRITICAL: If ability costs BOTH {mana} AND {T} (e.g. Rogue's Passage {4}, {T}),
    // verify other mana sources can pay the mana cost without tapping `perm` itself!
    if (eff.activationCost.tap && plan.taps.some((t) => t.instanceId === perm.instanceId)) {
      const filteredSources = sortedManaSources
        ? sortedManaSources.filter((s) => s.instanceId !== perm.instanceId)
        : undefined;
      const withoutSelfState: GameState = {
        ...state,
        cards: {
          ...state.cards,
          [perm.instanceId]: { ...perm, tapped: true },
        },
      };
      if (
        computeAutoTapPlan(
          withoutSelfState,
          bot.id,
          actCost,
          0,
          0,
          boardLayerMap,
          highTideCount,
          filteredSources,
          null,
          null,
          abilitySpendCtx
        ) === null
      ) {
        return false;
      }
    }
  }
  if (eff.activationCost?.life && eff.activationCost.life > 0) {
    if (bot.life <= eff.activationCost.life) return false;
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

interface BotManaCache {
  highTideCount: number;
  sortedSources: ManaSourceInfo[];
}

function computeMaxAffordableX(
  state: GameState,
  bot: PlayerState,
  inst: CardInstance,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null,
  highTideCount?: number,
  sortedManaSources?: readonly ManaSourceInfo[]
): number {
  const { cost, additionalGeneric } = computeEffectiveSpellCost(state, bot, inst, boardLayerMap);
  if (cost.xCount <= 0) return 0;

  const resolvedHighTide = highTideCount ?? getActiveHighTideCount(state);
  const resolvedSources =
    sortedManaSources ?? collectPlayerManaSources(state, bot.id, boardLayerMap, resolvedHighTide).sortedSources;

  let upperMana = getTotalMana(bot.manaPool);
  for (let i = 0; i < resolvedSources.length; i++) {
    const info = resolvedSources[i];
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
        resolvedHighTide,
        resolvedSources,
        inst.card,
        inst.zone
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
 * Pure O(B) two-phase combat simulator (First Strike + Regular Damage) reading strictly from precomputed statsMap.
 */
interface SimulatedBlockOutcome {
  attackerDies: boolean;
  dyingBlockerIds: string[];
  damageToPlayer: number;
  unblockedDamageToPlayer: number;
  preventedDamage: number;
  defenderLifelinkGain: number;
}

function simulateCombatBlock(
  ctx: BotCombatContext,
  attackerId: string,
  blockerIds: string[]
): SimulatedBlockOutcome {
  const atk = ctx.stats.get(attackerId);
  const aPow = atk?.power ?? 0;
  const aRemTgh = atk?.remTgh ?? 0;
  const aFS = Boolean(atk?.firstStrike);
  const aDS = Boolean(atk?.doubleStrike);
  const aDT = Boolean(atk?.deathtouch);
  const aTrample = Boolean(atk?.trample);
  const aInd = Boolean(atk?.indestructible);
  const unblockedDamageToPlayer = aPow * (aDS ? 2 : 1);

  if (blockerIds.length === 0) {
    return {
      attackerDies: false,
      dyingBlockerIds: [],
      damageToPlayer: unblockedDamageToPlayer,
      unblockedDamageToPlayer,
      preventedDamage: 0,
      defenderLifelinkGain: 0,
    };
  }

  const blockers = blockerIds.map((id) => {
    const b = ctx.stats.get(id);
    return {
      id,
      power: b?.power ?? 0,
      remTgh: b?.remTgh ?? 0,
      fs: Boolean(b?.firstStrike),
      ds: Boolean(b?.doubleStrike),
      dt: Boolean(b?.deathtouch),
      ll: Boolean(b?.lifelink),
      ind: Boolean(b?.indestructible),
      dmgTaken: 0,
      dtTaken: false,
      dead: false,
    };
  });

  let atkDmgTaken = 0;
  let atkDtTaken = false;
  let atkDead = false;
  let damageToPlayer = 0;
  let defenderLifelinkGain = 0;

  const hasFSPhase = aFS || aDS || blockers.some((b) => b.fs || b.ds);

  const runStrikePhase = (isFirstStrikePhase: boolean) => {
    const atkStrikes = !atkDead && (isFirstStrikePhase ? aFS || aDS : !aFS || aDS);
    const aliveBlockers = blockers.filter((b) => !b.dead);

    if (atkStrikes && aPow > 0) {
      let remPow = aPow;
      if (aliveBlockers.length === 0) {
        if (aTrample) {
          damageToPlayer += remPow;
        }
      } else {
        for (let i = 0; i < aliveBlockers.length && remPow > 0; i++) {
          const b = aliveBlockers[i];
          const needed = Math.max(0, aDT ? 1 : b.remTgh - b.dmgTaken);
          const isLast = i === aliveBlockers.length - 1;
          const assigned = isLast && !aTrample ? remPow : Math.min(remPow, needed);
          if (assigned > 0) {
            b.dmgTaken += assigned;
            if (aDT) b.dtTaken = true;
            remPow -= assigned;
          }
        }
        if (remPow > 0 && aTrample) {
          damageToPlayer += remPow;
        }
      }
    }

    if (!atkDead) {
      for (const b of aliveBlockers) {
        const bStrikes = isFirstStrikePhase ? b.fs || b.ds : !b.fs || b.ds;
        if (bStrikes && b.power > 0) {
          atkDmgTaken += b.power;
          if (b.dt) atkDtTaken = true;
          if (b.ll) defenderLifelinkGain += b.power;
        }
      }
    }

    if (!aInd && (atkDmgTaken >= aRemTgh || atkDtTaken)) {
      atkDead = true;
    }
    for (const b of aliveBlockers) {
      if (!b.ind && (b.dmgTaken >= b.remTgh || b.dtTaken)) {
        b.dead = true;
      }
    }
  };

  if (hasFSPhase) {
    runStrikePhase(true);
  }
  runStrikePhase(false);

  return {
    attackerDies: atkDead,
    dyingBlockerIds: blockers.filter((b) => b.dead).map((b) => b.id),
    damageToPlayer,
    unblockedDamageToPlayer,
    preventedDamage: Math.max(0, unblockedDamageToPlayer - damageToPlayer),
    defenderLifelinkGain,
  };
}

/**
 * O(N) hoisted-layer mirror of `getEligibleAttackers` from `combat.ts`.
 */
function getEligibleAttackersFast(
  state: GameState,
  playerId: string,
  ctx: BotCombatContext,
  boardLayerMap?: Record<string, ComputedCardCharacteristics> | null
): string[] {
  if (state.status !== 'playing' || state.step !== 'declare_attackers') return [];
  if (state.combat.attackers.length > 0) return [];
  const activePlayer = state.players[state.activePlayerIndex];
  if (!activePlayer || activePlayer.id !== playerId || activePlayer.eliminated) return [];
  if (!state.players.some((p) => p.id !== playerId && !p.eliminated)) return [];

  const untapped = ctx.untappedBlockersByPlayer.get(playerId) ?? [];
  const eligible: string[] = [];
  for (const id of untapped) {
    const c = state.cards[id];
    const st = ctx.stats.get(id);
    if (!c || !st || st.defender) continue;
    if (c.summoningSick && !st.haste) continue;
    if (isCreaturePreventedFromAttacking(state, c, boardLayerMap)) continue;
    eligible.push(id);
  }
  return eligible;
}

function computeBotBlockers(
  state: GameState,
  bot: PlayerState,
  difficulty: BotDifficulty,
  ctx: BotCombatContext,
  availableBlockers: string[],
  canBlock: (blockerId: string, attackerId: string) => boolean,
  boardLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): Array<{ blockerId: string; blockingAttackerId: string }> {
  const incoming = state.combat.attackers.filter((a) => a.defendingPlayerId === bot.id);
  if (incoming.length === 0 || availableBlockers.length === 0) return [];

  const getThreat = (id: string) => ctx.stats.get(id)?.threat ?? 0;

  // Pre-sort available blockers ascending by threat ONCE
  const sortedBlockersAsc = [...availableBlockers].sort((a, b) => getThreat(a) - getThreat(b));

  // Precompute legal blockers per attacker ONCE in O(A*B) with zero layer recomputation!
  const legalBlockersByAttacker = new Map<string, string[]>();
  for (const atk of incoming) {
    const legals: string[] = [];
    for (const bid of sortedBlockersAsc) {
      if (canBlock(bid, atk.attackerId)) {
        legals.push(bid);
      }
    }
    legalBlockersByAttacker.set(atk.attackerId, legals);
  }

  const cmdThreshold = state.settings.commanderDamageThreshold;
  const poisonThreshold = state.settings.poisonThreshold;

  const atkMeta = incoming.map((atk) => {
    const st = ctx.stats.get(atk.attackerId);
    const power = st?.power ?? 0;
    const unblockedDmg = power * (st?.doubleStrike ? 2 : 1);
    const attackingPlayer = !atk.defendingPlaneswalkerId;
    const playerDmg = attackingPlayer ? unblockedDmg : 0;
    const poison = attackingPlayer ? (st?.poison ?? 0) : 0;
    const isCommander = Boolean(st?.isCommander);
    const priorCmdDmg = attackingPlayer && isCommander ? (bot.commanderDamageTaken[atk.attackerId] ?? 0) : 0;
    const isCmdLethal = attackingPlayer && isCommander && priorCmdDmg + playerDmg >= cmdThreshold;
    const isPoisonLethal = attackingPlayer && poison > 0 && bot.poison + poison >= poisonThreshold;
    const atkCardInst = state.cards[atk.attackerId];
    const maxOnePerAttacker =
      state.zones.battlefield.some((aid) => {
        const a = state.cards[aid];
        if (!a || isPhasedOut(a) || a.faceDown || a.attachedTo !== atk.attackerId) return false;
        if (boardLayerMap?.[aid]?.abilitiesRemoved) return false;
        const nLow = a.card.name.trim().toLowerCase();
        return (
          nLow === 'alpha authority' ||
          /(?:enchanted|equipped)\s+creature[^.\n]*\bcan't\s+be\s+blocked\s+by\s+more\s+than\s+one\s+creature\b/i.test(
            getActiveOracleLower(a)
          )
        );
      }) ||
      Boolean(
        atkCardInst &&
          !atkCardInst.faceDown &&
          !st?.abilitiesRemoved &&
          (atkCardInst.card.name.trim().toLowerCase() === 'hungering hydra' ||
            /can't be blocked by more than one creature/.test(st?.activeOracleLower ?? getActiveOracleLower(atkCardInst)))
      );
    return {
      atk,
      attackerId: atk.attackerId,
      attackingPlayer,
      power,
      unblockedDmg,
      playerDmg,
      poison,
      isCommander,
      priorCmdDmg,
      isCmdLethal,
      isPoisonLethal,
      threat: st?.threat ?? 0,
      menace: Boolean(st?.menace),
      trample: Boolean(st?.trample),
      maxOnePerAttacker,
    };
  });

  // Strictly gate player life/commander/poison lethality on `!atk.defendingPlaneswalkerId`!
  const totalIncomingPlayerDmg = atkMeta.reduce((sum, a) => sum + a.playerDmg, 0);
  const totalIncomingPoison = atkMeta.reduce((sum, a) => sum + a.poison, 0);
  const isLethalIncoming =
    totalIncomingPlayerDmg >= bot.life ||
    atkMeta.some((a) => a.isCmdLethal) ||
    (totalIncomingPoison > 0 && bot.poison + totalIncomingPoison >= poisonThreshold);

  const blocks: Array<{ blockerId: string; blockingAttackerId: string }> = [];
  const usedBlockers = new Set<string>();

  // Respect Silent Arbiter / opposing attacking Mirri, Weatherlight Duelist (max 1 blocker total!)
  const maxOneBlocker =
    state.zones.battlefield.some((id) => {
      const p = state.cards[id];
      return Boolean(
        p &&
          !isPhasedOut(p) &&
          !p.faceDown &&
          !ctx.stats.get(id)?.abilitiesRemoved &&
          p.card.name.trim().toLowerCase() === 'silent arbiter'
      );
    }) ||
    (() => {
      const atkPid = state.players[state.activePlayerIndex]?.id;
      if (!atkPid || atkPid === bot.id) return false;
      return Object.values(state.cards).some((c) => {
        const v = getInternalTagValue(c, 'mirri_single_blocker_turn');
        return v === `${state.turnNumber}:${atkPid}` || (v === String(state.turnNumber) && c.controllerId === atkPid);
      });
    })();

  const activeAtkId = state.players[state.activePlayerIndex]?.id;
  const oppsMustBlock =
    Boolean(activeAtkId && activeAtkId !== bot.id) &&
    Object.values(state.cards).some(
      (c) => getInternalTagValue(c, 'opps_must_block_turn') === `${activeAtkId}@${state.turnNumber}`
    );

  const finalizeBlocks = (
    chosen: Array<{ blockerId: string; blockingAttackerId: string }>
  ): Array<{ blockerId: string; blockingAttackerId: string }> => {
    if (!oppsMustBlock) return chosen;
    const used = new Set(chosen.map((b) => b.blockerId));
    const counts = new Map<string, number>();
    for (const b of chosen) {
      counts.set(b.blockingAttackerId, (counts.get(b.blockingAttackerId) ?? 0) + 1);
    }
    const result = [...chosen];
    if (maxOneBlocker) {
      if (result.length === 0) {
        for (const a of atkMeta) {
          if (a.menace) continue;
          const cand = (legalBlockersByAttacker.get(a.attackerId) ?? []).find((bid) => !used.has(bid));
          if (cand) {
            result.push({ blockerId: cand, blockingAttackerId: a.attackerId });
            break;
          }
        }
      }
      return result;
    }
    const unused = sortedBlockersAsc.filter((bid) => !used.has(bid));
    for (const bid of unused) {
      if (used.has(bid)) continue;
      const directAtk = atkMeta.find((a) => {
        if (!canBlock(bid, a.attackerId)) return false;
        const cur = counts.get(a.attackerId) ?? 0;
        if (a.maxOnePerAttacker && cur >= 1) return false;
        if (a.menace && cur === 0) return false;
        return true;
      });
      if (directAtk) {
        result.push({ blockerId: bid, blockingAttackerId: directAtk.attackerId });
        used.add(bid);
        counts.set(directAtk.attackerId, (counts.get(directAtk.attackerId) ?? 0) + 1);
        continue;
      }
      const menaceAtk = atkMeta.find((a) => {
        if (!a.menace || a.maxOnePerAttacker) return false;
        if ((counts.get(a.attackerId) ?? 0) > 0) return false;
        if (!canBlock(bid, a.attackerId)) return false;
        return unused.some((other) => other !== bid && !used.has(other) && canBlock(other, a.attackerId));
      });
      if (menaceAtk) {
        const partner = unused.find(
          (other) => other !== bid && !used.has(other) && canBlock(other, menaceAtk.attackerId)
        )!;
        result.push(
          { blockerId: bid, blockingAttackerId: menaceAtk.attackerId },
          { blockerId: partner, blockingAttackerId: menaceAtk.attackerId }
        );
        used.add(bid);
        used.add(partner);
        counts.set(menaceAtk.attackerId, 2);
      }
    }
    return result;
  };

  if (maxOneBlocker) {
    // Only single non-Menace blocks are legal! Pick the single best block.
    const sorted = [...atkMeta]
      .filter((a) => !a.menace)
      .sort(
        (a, b) =>
          (b.isCmdLethal ? 1 : 0) - (a.isCmdLethal ? 1 : 0) ||
          (b.isPoisonLethal ? 1 : 0) - (a.isPoisonLethal ? 1 : 0) ||
          b.threat - a.threat ||
          b.unblockedDmg - a.unblockedDmg
      );
    for (const a of sorted) {
      const cands = legalBlockersByAttacker.get(a.attackerId) ?? [];
      if (cands.length === 0) continue;
      const fav =
        cands.find((bid) => {
          const sim = simulateCombatBlock(ctx, a.attackerId, [bid]);
          return !sim.dyingBlockerIds.includes(bid) || sim.attackerDies;
        }) ?? ((isLethalIncoming && a.attackingPlayer) || a.isCmdLethal ? cands[0] : undefined);
      if (fav) {
        return finalizeBlocks([{ blockerId: fav, blockingAttackerId: a.attackerId }]);
      }
    }
    return finalizeBlocks([]);
  }

  // TIER 1: CASUAL — Only blocks to survive or prevent direct lethal; skips complex favorable trades/double-blocks
  if (difficulty === 'casual') {
    if (!isLethalIncoming) {
      return finalizeBlocks([]);
    }
    const sorted = [...atkMeta]
      .filter((a) => a.attackingPlayer)
      .sort((a, b) => {
        const aLethal = a.isCmdLethal || a.isPoisonLethal ? 1 : 0;
        const bLethal = b.isCmdLethal || b.isPoisonLethal ? 1 : 0;
        return bLethal - aLethal || b.playerDmg - a.playerDmg;
      });
    let remainingDmg = totalIncomingPlayerDmg;
    let remainingPoison = totalIncomingPoison;

    for (const a of sorted) {
      const stillLethal =
        remainingDmg >= bot.life ||
        a.isCmdLethal ||
        (remainingPoison > 0 && bot.poison + remainingPoison >= poisonThreshold);
      if (!stillLethal) break;

      const cands = (legalBlockersByAttacker.get(a.attackerId) ?? []).filter((bid) => !usedBlockers.has(bid));
      if (a.menace && a.maxOnePerAttacker) continue;
      if (a.menace) {
        if (cands.length >= 2) {
          const sim = simulateCombatBlock(ctx, a.attackerId, [cands[0], cands[1]]);
          blocks.push(
            { blockerId: cands[0], blockingAttackerId: a.attackerId },
            { blockerId: cands[1], blockingAttackerId: a.attackerId }
          );
          usedBlockers.add(cands[0]);
          usedBlockers.add(cands[1]);
          remainingDmg -= sim.preventedDamage;
          if (sim.damageToPlayer === 0) remainingPoison -= a.poison;
        }
      } else if (cands.length >= 1) {
        const sim = simulateCombatBlock(ctx, a.attackerId, [cands[0]]);
        blocks.push({ blockerId: cands[0], blockingAttackerId: a.attackerId });
        usedBlockers.add(cands[0]);
        remainingDmg -= sim.preventedDamage;
        if (sim.damageToPlayer === 0) remainingPoison -= a.poison;
      }
    }
    return finalizeBlocks(blocks);
  }

  // TIER 2: STANDARD — Balanced favorable blocking + Menace double-blocks + chump when lethal
  if (difficulty === 'standard') {
    const sorted = [...atkMeta].sort(
      (a, b) =>
        (b.isCmdLethal ? 1 : 0) - (a.isCmdLethal ? 1 : 0) ||
        b.threat - a.threat ||
        b.unblockedDmg - a.unblockedDmg
    );

    for (const a of sorted) {
      const candidates = (legalBlockersByAttacker.get(a.attackerId) ?? []).filter(
        (bid) => !usedBlockers.has(bid)
      );
      if (candidates.length === 0) continue;
      if (a.menace && (a.maxOnePerAttacker || candidates.length < 2)) continue;

      if (a.menace) {
        if ((isLethalIncoming && a.attackingPlayer) || a.isCmdLethal || a.power >= 4) {
          blocks.push(
            { blockerId: candidates[0], blockingAttackerId: a.attackerId },
            { blockerId: candidates[1], blockingAttackerId: a.attackerId }
          );
          usedBlockers.add(candidates[0]);
          usedBlockers.add(candidates[1]);
        }
        continue;
      }

      const favorable = candidates.find((bid) => {
        const sim = simulateCombatBlock(ctx, a.attackerId, [bid]);
        const survives = !sim.dyingBlockerIds.includes(bid);
        return survives || (sim.attackerDies && a.threat >= getThreat(bid));
      });

      const chosenBlocker =
        favorable ??
        ((isLethalIncoming && a.attackingPlayer) || a.isCmdLethal || (a.isCommander && a.power >= 5)
          ? candidates[0]
          : undefined);

      if (chosenBlocker) {
        blocks.push({ blockerId: chosenBlocker, blockingAttackerId: a.attackerId });
        usedBlockers.add(chosenBlocker);
      }
    }
    return finalizeBlocks(blocks);
  }

  // TIER 3: COMPETITIVE — Sharp combat math: kills/survives/gang-blocks + incremental lethal prevention
  const assignedByAttacker = new Map<string, string[]>();
  const metaByAttacker = new Map<string, (typeof atkMeta)[number]>();
  for (const a of atkMeta) {
    assignedByAttacker.set(a.attackerId, []);
    metaByAttacker.set(a.attackerId, a);
  }

  const sorted = [...atkMeta].sort((a, b) => {
    const aUrgent = (a.isCmdLethal ? 2 : 0) + (a.isPoisonLethal ? 2 : 0) + (a.isCommander ? 1 : 0);
    const bUrgent = (b.isCmdLethal ? 2 : 0) + (b.isPoisonLethal ? 2 : 0) + (b.isCommander ? 1 : 0);
    if (aUrgent !== bUrgent) return bUrgent - aUrgent;
    if (b.threat !== a.threat) return b.threat - a.threat;
    return b.unblockedDmg - a.unblockedDmg;
  });

  // Pass 1: Value blocks (surviving kills, clean walls, favorable 1-for-1 trades, profitable 2-blocker gang-blocks)
  for (const a of sorted) {
    const cands = (legalBlockersByAttacker.get(a.attackerId) ?? []).filter((bid) => !usedBlockers.has(bid));
    if (cands.length === 0) continue;

    if (!a.menace) {
      const strictWin = cands.find((bid) => {
        const sim = simulateCombatBlock(ctx, a.attackerId, [bid]);
        return sim.attackerDies && sim.dyingBlockerIds.length === 0;
      });
      if (strictWin) {
        assignedByAttacker.get(a.attackerId)!.push(strictWin);
        usedBlockers.add(strictWin);
        continue;
      }

      const cleanWall = cands.find((bid) => {
        const sim = simulateCombatBlock(ctx, a.attackerId, [bid]);
        return sim.dyingBlockerIds.length === 0 && (sim.preventedDamage >= 2 || sim.defenderLifelinkGain > 0);
      });
      if (cleanWall) {
        assignedByAttacker.get(a.attackerId)!.push(cleanWall);
        usedBlockers.add(cleanWall);
        continue;
      }

      let bestTrade: { bid: string; gain: number } | null = null;
      for (const bid of cands) {
        const sim = simulateCombatBlock(ctx, a.attackerId, [bid]);
        if (!sim.attackerDies) continue;
        const gain = a.threat - getThreat(bid) + (a.isCommander ? 4 : 0);
        if (gain >= -1 && (!bestTrade || gain > bestTrade.gain)) {
          bestTrade = { bid, gain };
        }
      }
      if (bestTrade) {
        assignedByAttacker.get(a.attackerId)!.push(bestTrade.bid);
        usedBlockers.add(bestTrade.bid);
        continue;
      }
    }

    // 1d. Profitable 2-blocker gang-block (bounded pool <= 8)
    if (cands.length >= 2 && !a.maxOnePerAttacker) {
      let bestPair: { pair: [string, string]; score: number } | null = null;
      const pool = cands.slice(0, 8);
      for (let i = 0; i < pool.length; i++) {
        for (let j = i + 1; j < pool.length; j++) {
          const pair: [string, string] = [pool[i], pool[j]];
          const sim = simulateCombatBlock(ctx, a.attackerId, pair);
          if (!sim.attackerDies) continue;
          const lostThreat = sim.dyingBlockerIds.reduce((sum, id) => sum + getThreat(id), 0);
          const profit = a.threat + (a.isCommander ? 5 : 0) - lostThreat;
          if (profit > 0 && (!bestPair || profit > bestPair.score)) {
            bestPair = { pair, score: profit };
          }
        }
      }
      if (bestPair) {
        assignedByAttacker.get(a.attackerId)!.push(bestPair.pair[0], bestPair.pair[1]);
        usedBlockers.add(bestPair.pair[0]);
        usedBlockers.add(bestPair.pair[1]);
      }
    }
  }

  // Pass 2: Incremental Lethal-Prevention Pass (strictly player-directed attackers only!)
  const simByAttacker = new Map<string, SimulatedBlockOutcome>();
  let projLifeDmg = 0;
  let projPoisonDmg = 0;
  let projDefenderLifelink = 0;
  const lethalCmdIds = new Set<string>();

  for (const a of atkMeta) {
    const sim = simulateCombatBlock(ctx, a.attackerId, assignedByAttacker.get(a.attackerId) ?? []);
    simByAttacker.set(a.attackerId, sim);
    projDefenderLifelink += sim.defenderLifelinkGain;
    if (a.attackingPlayer) {
      projLifeDmg += sim.damageToPlayer;
      if (a.isCommander && a.priorCmdDmg + sim.damageToPlayer >= cmdThreshold) {
        lethalCmdIds.add(a.attackerId);
      }
      if (a.poison > 0 && sim.damageToPlayer > 0) {
        projPoisonDmg += a.poison;
      }
    }
  }

  const playerAttackers = atkMeta.filter((a) => a.attackingPlayer);

  for (let iter = 0; iter < availableBlockers.length; iter++) {
    const diesToLife = projLifeDmg >= bot.life + projDefenderLifelink;
    const diesToPoison = projPoisonDmg > 0 && bot.poison + projPoisonDmg >= poisonThreshold;
    if (!diesToLife && lethalCmdIds.size === 0 && !diesToPoison) break;

    let bestMove: {
      attackerId: string;
      addBlockers: string[];
      nextSim: SimulatedBlockOutcome;
      score: number;
    } | null = null;

    for (const a of playerAttackers) {
      const currentAssigned = assignedByAttacker.get(a.attackerId)!;
      if (a.maxOnePerAttacker && (currentAssigned.length >= 1 || a.menace)) continue;
      if (currentAssigned.length > 0 && !a.trample) continue;

      const curSim = simByAttacker.get(a.attackerId)!;
      if (curSim.damageToPlayer <= 0) continue;

      const unusedCands = (legalBlockersByAttacker.get(a.attackerId) ?? []).filter(
        (bid) => !usedBlockers.has(bid)
      );
      if (unusedCands.length === 0) continue;

      if (a.menace && currentAssigned.length === 0) {
        if (a.maxOnePerAttacker || unusedCands.length < 2) continue;
        const pair = [unusedCands[0], unusedCands[1]];
        const nextSim = simulateCombatBlock(ctx, a.attackerId, pair);
        const saved =
          curSim.damageToPlayer -
          nextSim.damageToPlayer +
          (nextSim.defenderLifelinkGain - curSim.defenderLifelinkGain);
        if (saved <= 0) continue;
        const urgency =
          (lethalCmdIds.has(a.attackerId) ? 200 : 0) +
          (diesToPoison && a.poison > 0 ? 200 : 0) +
          saved * 10 -
          (getThreat(pair[0]) + getThreat(pair[1]));
        if (!bestMove || urgency > bestMove.score) {
          bestMove = { attackerId: a.attackerId, addBlockers: pair, nextSim, score: urgency };
        }
      } else {
        // Test only the top strategic candidate(s): cheapest chump (+ highest toughness for trample + highest lifelink)
        const testIds: string[] = [unusedCands[0]];
        if (a.trample && unusedCands.length > 1) {
          let bestTghId = unusedCands[0];
          let bestTgh = ctx.stats.get(bestTghId)?.remTgh ?? 0;
          for (const bid of unusedCands) {
            const t = ctx.stats.get(bid)?.remTgh ?? 0;
            if (t > bestTgh) {
              bestTgh = t;
              bestTghId = bid;
            }
          }
          if (bestTghId !== unusedCands[0]) testIds.push(bestTghId);
        }
        let bestLlId: string | null = null;
        let bestLlPow = 0;
        for (const bid of unusedCands) {
          const st = ctx.stats.get(bid);
          if (st?.lifelink && st.power > bestLlPow) {
            bestLlPow = st.power;
            bestLlId = bid;
          }
        }
        if (bestLlId && !testIds.includes(bestLlId)) testIds.push(bestLlId);

        for (const bid of testIds) {
          const nextSim = simulateCombatBlock(ctx, a.attackerId, [...currentAssigned, bid]);
          const saved =
            curSim.damageToPlayer -
            nextSim.damageToPlayer +
            (nextSim.defenderLifelinkGain - curSim.defenderLifelinkGain);
          if (saved <= 0) continue;
          const urgency =
            (lethalCmdIds.has(a.attackerId) && a.priorCmdDmg + nextSim.damageToPlayer < cmdThreshold ? 250 : 0) +
            (diesToPoison && a.poison > 0 && nextSim.damageToPlayer === 0 ? 250 : 0) +
            saved * 12 +
            (nextSim.attackerDies ? 15 : 0) -
            getThreat(bid) * 0.8;
          if (!bestMove || urgency > bestMove.score) {
            bestMove = { attackerId: a.attackerId, addBlockers: [bid], nextSim, score: urgency };
          }
        }
      }
    }

    if (!bestMove) break;

    // Incremental update of running lethality totals (O(1) instead of re-simulating all A attackers!)
    const targetMeta = metaByAttacker.get(bestMove.attackerId)!;
    const prevSim = simByAttacker.get(bestMove.attackerId)!;
    const nextSim = bestMove.nextSim;

    projLifeDmg += nextSim.damageToPlayer - prevSim.damageToPlayer;
    projDefenderLifelink += nextSim.defenderLifelinkGain - prevSim.defenderLifelinkGain;
    if (targetMeta.isCommander) {
      if (targetMeta.priorCmdDmg + nextSim.damageToPlayer < cmdThreshold) {
        lethalCmdIds.delete(bestMove.attackerId);
      }
    }
    if (targetMeta.poison > 0 && prevSim.damageToPlayer > 0 && nextSim.damageToPlayer === 0) {
      projPoisonDmg -= targetMeta.poison;
    }

    simByAttacker.set(bestMove.attackerId, nextSim);
    assignedByAttacker.get(bestMove.attackerId)!.push(...bestMove.addBlockers);
    for (const bid of bestMove.addBlockers) usedBlockers.add(bid);
  }

  for (const [attackerId, blockerIds] of assignedByAttacker) {
    for (const blockerId of blockerIds) {
      blocks.push({ blockerId, blockingAttackerId: attackerId });
    }
  }
  return finalizeBlocks(blocks);
}

/**
 * Evaluate guaranteed minimum combat damage / commander damage / poison against `opp`
 * even under optimal blocking by `opp`'s untapped legal blockers (O(A*B) using precomputed `BotCombatContext`).
 */
function checkGuaranteedLethalOnOpponent(
  state: GameState,
  eligibleIds: string[],
  opp: PlayerState,
  ctx: BotCombatContext
): { isLethal: boolean; attackerIds: string[] } {
  const positiveAttackers = eligibleIds.filter((id) => (ctx.stats.get(id)?.power ?? 0) > 0);
  if (positiveAttackers.length === 0) return { isLethal: false, attackerIds: [] };

  const oppBlockers = ctx.untappedBlockersByPlayer.get(opp.id) ?? [];
  const cmdThreshold = state.settings.commanderDamageThreshold;
  const poisonThreshold = state.settings.poisonThreshold;

  interface AtkSpec {
    id: string;
    power: number;
    unblockedDmg: number;
    trample: boolean;
    doubleStrike: boolean;
    menace: boolean;
    isCommander: boolean;
    poison: number;
    legalBlockerIds: string[];
    unblockable: boolean;
  }

  const specs: AtkSpec[] = positiveAttackers.map((id) => {
    const st = ctx.stats.get(id)!;
    const legalBlockerIds = oppBlockers.filter((bid) => canCreatureBlockFast(ctx, bid, id));
    const unblockable = st.menace ? legalBlockerIds.length < 2 : legalBlockerIds.length === 0;
    return {
      id,
      power: st.power,
      unblockedDmg: st.power * (st.doubleStrike ? 2 : 1),
      trample: st.trample,
      doubleStrike: st.doubleStrike,
      menace: st.menace,
      isCommander: st.isCommander,
      poison: st.poison,
      legalBlockerIds,
      unblockable,
    };
  });

  const remainingBlockers = new Set(oppBlockers);
  const blockable = specs
    .filter((s) => !s.unblockable)
    .sort((a, b) => b.unblockedDmg - a.unblockedDmg || (b.isCommander ? 1 : 0) - (a.isCommander ? 1 : 0));

  let guaranteedLifeDmg = 0;
  let guaranteedPoison = 0;
  let maxOppLifelinkGain = 0;
  const guaranteedCmdDmg = new Map<string, number>();

  const recordDamage = (s: AtkSpec, dmg: number) => {
    if (dmg <= 0) return;
    guaranteedLifeDmg += dmg;
    if (s.isCommander) {
      guaranteedCmdDmg.set(s.id, (guaranteedCmdDmg.get(s.id) ?? 0) + dmg);
    }
    if (s.poison > 0) {
      guaranteedPoison += s.poison;
    }
  };

  for (const s of specs) {
    if (s.unblockable) recordDamage(s, s.unblockedDmg);
  }

  for (const s of blockable) {
    const avail = s.legalBlockerIds.filter((bid) => remainingBlockers.has(bid));
    const needed = s.menace ? 2 : 1;
    if (avail.length < needed) {
      recordDamage(s, s.unblockedDmg);
      continue;
    }

    const picked = [...avail]
      .sort((a, b) => {
        const sa = ctx.stats.get(a);
        const sb = ctx.stats.get(b);
        const aScore = (s.trample ? (sa?.remTgh ?? 0) * 3 : 0) + (sa?.lifelink ? (sa.power ?? 0) * 4 : 0);
        const bScore = (s.trample ? (sb?.remTgh ?? 0) * 3 : 0) + (sb?.lifelink ? (sb.power ?? 0) * 4 : 0);
        return bScore - aScore;
      })
      .slice(0, needed);

    for (const bid of picked) remainingBlockers.delete(bid);
    const sim = simulateCombatBlock(ctx, s.id, picked);
    recordDamage(s, sim.damageToPlayer);
    maxOppLifelinkGain += sim.defenderLifelinkGain;
  }

  const lifeBlocked = applyLifeChangeReplacements(state, opp.id, -guaranteedLifeDmg).blocked;
  const isLifeLethal = !lifeBlocked && guaranteedLifeDmg >= opp.life + maxOppLifelinkGain;
  const isPoisonLethal = guaranteedPoison > 0 && opp.poison + guaranteedPoison >= poisonThreshold;
  let isCmdLethal = false;
  for (const [cmdId, dmg] of guaranteedCmdDmg) {
    if ((opp.commanderDamageTaken[cmdId] ?? 0) + dmg >= cmdThreshold) {
      isCmdLethal = true;
      break;
    }
  }

  if (!isLifeLethal && !isPoisonLethal && !isCmdLethal) {
    return { isLethal: false, attackerIds: [] };
  }

  const unblockables = specs.filter((s) => s.unblockable);
  const unblockableLife = unblockables.reduce((sum, s) => sum + s.unblockedDmg, 0);
  const unblockablePoison = unblockables.reduce((sum, s) => sum + s.poison, 0);
  const unblockableCmdLethal = unblockables.some(
    (s) => s.isCommander && (opp.commanderDamageTaken[s.id] ?? 0) + s.unblockedDmg >= cmdThreshold
  );
  if (
    (!lifeBlocked && unblockableLife >= opp.life) ||
    (unblockablePoison > 0 && opp.poison + unblockablePoison >= poisonThreshold) ||
    unblockableCmdLethal
  ) {
    return { isLethal: true, attackerIds: unblockables.map((s) => s.id) };
  }

  return { isLethal: true, attackerIds: specs.map((s) => s.id) };
}

/**
 * Compute attacker declarations for all 3 difficulty tiers (O(A*B) using precomputed `BotCombatContext`).
 */
function computeBotAttackers(
  state: GameState,
  bot: PlayerState,
  difficulty: BotDifficulty,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null
): Array<{ attackerId: string; defendingPlayerId: string }> {
  const opponents = state.players.filter((p) => p.id !== bot.id && !p.eliminated);
  if (opponents.length === 0) return [];

  const ctx = buildBotCombatContext(state, boardLayerMap);
  const eligible = getEligibleAttackersFast(state, bot.id, ctx, boardLayerMap);
  if (eligible.length === 0) return [];
  const countUntappedBlockers = (oppId: string) => ctx.untappedBlockersByPlayer.get(oppId)?.length ?? 0;

  const getOppLegalBlockers = (oppId: string, atkId: string) => {
    const oppBlks = ctx.untappedBlockersByPlayer.get(oppId);
    if (!oppBlks || oppBlks.length === 0) return [];
    const out: string[] = [];
    for (const bid of oppBlks) {
      if (canCreatureBlockFast(ctx, bid, atkId)) out.push(bid);
    }
    return out;
  };

  // Precompute opponent threat scores ONCE before sorting
  const oppThreatScores = new Map<string, number>();
  if (difficulty === 'competitive') {
    for (const o of opponents) {
      oppThreatScores.set(o.id, scoreOpponentThreat(state, o, boardLayerMap));
    }
  }

  const rankedOpponents =
    difficulty === 'competitive'
      ? [...opponents].sort((a, b) => {
          const diff = (oppThreatScores.get(b.id) ?? 0) - (oppThreatScores.get(a.id) ?? 0);
          if (diff !== 0) return diff;
          return a.life - b.life || a.seatIndex - b.seatIndex;
        })
      : [...opponents].sort(
          (a, b) =>
            countUntappedBlockers(a.id) - countUntappedBlockers(b.id) ||
            a.life - b.life ||
            a.seatIndex - b.seatIndex
        );

  const declarations: Array<{ attackerId: string; defendingPlayerId: string }> = [];
  const committedAttackers = new Set<string>();

  // Respect Silent Arbiter (global max 1), Crawlspace (max 2 per defender), tapped Mirri (max 1 per defender),
  // and attack taxes (Ghostly Prison, Propaganda, Windborn Muse, Sphere of Safety)!
  const globalLimits = getCombatAttackerLimits(state, undefined, boardLayerMap);
  const perDefenderCount = new Map<string, number>();
  const perDefenderMax = new Map<string, number | null>();
  const perDefenderTax = new Map<string, number>();
  for (const o of opponents) {
    perDefenderMax.set(o.id, getCombatAttackerLimits(state, o.id, boardLayerMap).perDefenderMax);
    perDefenderTax.set(o.id, getAttackTaxPerCreature(state, o.id, false, boardLayerMap));
  }
  let totalAttackTaxCommitted = 0;
  const cachedBotManaSources = collectPlayerManaSources(state, bot.id, boardLayerMap).sortedSources;

  const canAddAttackerAt = (oppId: string, candidateAtkId?: string): boolean => {
    if (globalLimits.globalMax !== null && declarations.length >= globalLimits.globalMax) return false;
    const defMax = perDefenderMax.get(oppId) ?? null;
    if (defMax !== null && (perDefenderCount.get(oppId) ?? 0) >= defMax) return false;
    // Include per-creature counter attack taxes (e.g. Nils, Discipline Enforcer) alongside per-player taxes!
    const addTax = candidateAtkId
      ? getAttackTaxForAttacker(state, candidateAtkId, oppId, false, boardLayerMap)
      : (perDefenderTax.get(oppId) ?? 0);
    const nextTax = totalAttackTaxCommitted + addTax;
    if (nextTax > 0) {
      // Exclude ALL committed non-vigilance attackers PLUS candidate attacker (even when attacking an untaxed opponent!)
      // since CR 508.1f taps ALL non-vigilance attackers BEFORE CR 508.1i pays any committed attack taxes!
      const excludedIds = new Set<string>();
      for (const d of declarations) {
        if (!ctx.stats.get(d.attackerId)?.vigilance) excludedIds.add(d.attackerId);
      }
      if (candidateAtkId && !ctx.stats.get(candidateAtkId)?.vigilance) {
        excludedIds.add(candidateAtkId);
      }
      const availSources =
        excludedIds.size > 0
          ? cachedBotManaSources.filter((s) => !excludedIds.has(s.instanceId))
          : cachedBotManaSources;
      if (
        computeAutoTapPlan(
          state,
          bot.id,
          parseManaCost(`{${nextTax}}`),
          0,
          0,
          boardLayerMap,
          undefined,
          availSources
        ) === null
      ) {
        return false;
      }
    }
    return true;
  };

  const pushAttackDecl = (atkId: string, oppId: string): boolean => {
    const goad = getGoadConstraints(state, atkId);
    if (
      goad.isGoaded &&
      goad.requiredDefendingPlayerIds.length > 0 &&
      !goad.requiredDefendingPlayerIds.includes(oppId)
    ) {
      return false;
    }
    if (!canAddAttackerAt(oppId, atkId)) return false;
    declarations.push({ attackerId: atkId, defendingPlayerId: oppId });
    committedAttackers.add(atkId);
    perDefenderCount.set(oppId, (perDefenderCount.get(oppId) ?? 0) + 1);
    totalAttackTaxCommitted += getAttackTaxForAttacker(state, atkId, oppId, false, boardLayerMap);
    return true;
  };

  // Step 1 (ALL tiers): Satisfy mandatory Goad & CR 508.1d attacks_each_combat constraints FIRST so legality is 100% invariant.
  // Split into Pass 1a (mandatory TAX-FREE attacks) before Pass 1b (optional TAXED attacks) so an optional taxed
  // attack never commits mana / taps a mana dork needed for, or starves, mandatory tax-free attackers!
  const goadByAttacker = new Map<string, ReturnType<typeof getGoadConstraints>>();
  for (const atkId of eligible) {
    goadByAttacker.set(atkId, getGoadConstraints(state, atkId));
  }
  const mustAttackEachCombatIds = getMustAttackEachCombatIds(state, bot.id, boardLayerMap);

  // Pass 1a: Mandatory tax-free Goad attacks + mandatory tax-free mustAttackEachCombat attacks
  for (const atkId of eligible) {
    const goad = goadByAttacker.get(atkId)!;
    if (goad.mustAttack && goad.requiredDefendingPlayerIds.length > 0) {
      const taxFreeTarget =
        rankedOpponents.find(
          (o) =>
            goad.requiredDefendingPlayerIds.includes(o.id) &&
            getAttackTaxForAttacker(state, atkId, o.id, false, boardLayerMap) === 0 &&
            canAddAttackerAt(o.id, atkId)
        ) ??
        opponents.find(
          (o) =>
            goad.requiredDefendingPlayerIds.includes(o.id) &&
            getAttackTaxForAttacker(state, atkId, o.id, false, boardLayerMap) === 0 &&
            canAddAttackerAt(o.id, atkId)
        );
      if (taxFreeTarget) {
        pushAttackDecl(atkId, taxFreeTarget.id);
      }
    }
  }
  for (const mustId of mustAttackEachCombatIds) {
    if (committedAttackers.has(mustId)) continue;
    const goad = goadByAttacker.get(mustId) ?? getGoadConstraints(state, mustId);
    const isGoadLegalOpp = (oppId: string): boolean =>
      !goad.isGoaded || goad.requiredDefendingPlayerIds.length === 0 || goad.requiredDefendingPlayerIds.includes(oppId);
    const taxFreeTarget =
      rankedOpponents.find(
        (o) =>
          isGoadLegalOpp(o.id) &&
          getAttackTaxForAttacker(state, mustId, o.id, false, boardLayerMap) === 0 &&
          canAddAttackerAt(o.id, mustId)
      ) ??
      opponents.find(
        (o) =>
          isGoadLegalOpp(o.id) &&
          getAttackTaxForAttacker(state, mustId, o.id, false, boardLayerMap) === 0 &&
          canAddAttackerAt(o.id, mustId)
      );
    if (taxFreeTarget) {
      pushAttackDecl(mustId, taxFreeTarget.id);
    }
  }

  // Pass 1b: Optional taxed Goad attacks + optional taxed mustAttackEachCombat attacks
  for (const atkId of eligible) {
    if (committedAttackers.has(atkId)) continue;
    const goad = goadByAttacker.get(atkId)!;
    if (goad.mustAttack && goad.requiredDefendingPlayerIds.length > 0) {
      const taxedTarget =
        rankedOpponents.find((o) => goad.requiredDefendingPlayerIds.includes(o.id) && canAddAttackerAt(o.id, atkId)) ??
        opponents.find((o) => goad.requiredDefendingPlayerIds.includes(o.id) && canAddAttackerAt(o.id, atkId));
      if (taxedTarget) {
        pushAttackDecl(atkId, taxedTarget.id);
      } else {
        // All non-goader targets are blocked by tax/cap; never let later heuristics attack a forbidden goader
        committedAttackers.add(atkId);
      }
    }
  }
  for (const mustId of mustAttackEachCombatIds) {
    if (committedAttackers.has(mustId)) continue;
    const goad = goadByAttacker.get(mustId) ?? getGoadConstraints(state, mustId);
    const isGoadLegalOpp = (oppId: string): boolean =>
      !goad.isGoaded || goad.requiredDefendingPlayerIds.length === 0 || goad.requiredDefendingPlayerIds.includes(oppId);
    const taxedTarget =
      rankedOpponents.find((o) => isGoadLegalOpp(o.id) && canAddAttackerAt(o.id, mustId)) ??
      opponents.find((o) => isGoadLegalOpp(o.id) && canAddAttackerAt(o.id, mustId));
    if (taxedTarget) {
      pushAttackDecl(mustId, taxedTarget.id);
    }
  }

  // Compute maximum additional attackers legally & affordably declarable against `oppId`
  // (respects Silent Arbiter, Crawlspace, tapped Mirri, Ghostly Prison, Propaganda, Sphere of Safety!)
  const getMaxAdditionalAttackersAt = (oppId: string, candidatePool?: string[]): number => {
    const remGlobal =
      globalLimits.globalMax !== null ? Math.max(0, globalLimits.globalMax - declarations.length) : eligible.length;
    const defMax = perDefenderMax.get(oppId) ?? null;
    const remDef = defMax !== null ? Math.max(0, defMax - (perDefenderCount.get(oppId) ?? 0)) : eligible.length;
    const cap = Math.min(remGlobal, remDef, candidatePool ? candidatePool.length : eligible.length);
    if (cap <= 0) return 0;
    const addTax = perDefenderTax.get(oppId) ?? 0;
    if (addTax <= 0) return cap;

    const excludedIds = new Set<string>();
    for (const d of declarations) {
      if (!ctx.stats.get(d.attackerId)?.vigilance) excludedIds.add(d.attackerId);
    }
    const availSources =
      excludedIds.size > 0
        ? cachedBotManaSources.filter((s) => !excludedIds.has(s.instanceId))
        : cachedBotManaSources;
    const poolMana = Object.values(bot.manaPool).reduce((sum, v) => sum + (v > 0 ? v : 0), 0);
    const sourceMana = availSources.reduce((sum, s) => sum + Math.max(1, s.amount), 0);
    const upperBound = Math.min(cap, Math.floor(Math.max(0, poolMana + sourceMana - totalAttackTaxCommitted) / addTax));
    let affordable = 0;
    for (let k = 1; k <= upperBound; k++) {
      if (
        computeAutoTapPlan(
          state,
          bot.id,
          parseManaCost(`{${totalAttackTaxCommitted + k * addTax}}`),
          0,
          0,
          boardLayerMap,
          undefined,
          availSources
        ) !== null
      ) {
        affordable = k;
      } else {
        break;
      }
    }
    return affordable;
  };

  const canCommitAllLethalAttackers = (oppId: string, attackerIds: string[]): boolean => {
    if (attackerIds.length === 0) return false;
    const maxAtOpp = getMaxAdditionalAttackersAt(oppId, attackerIds);
    if (attackerIds.length > maxAtOpp) return false;
    for (const atkId of attackerIds) {
      const goad = getGoadConstraints(state, atkId);
      if (goad.isGoaded && goad.requiredDefendingPlayerIds.length > 0 && !goad.requiredDefendingPlayerIds.includes(oppId)) {
        return false;
      }
    }
    const addTax = perDefenderTax.get(oppId) ?? 0;
    const nextTax = totalAttackTaxCommitted + attackerIds.length * addTax;
    if (nextTax > 0) {
      const excludedIds = new Set<string>();
      for (const d of declarations) {
        if (!ctx.stats.get(d.attackerId)?.vigilance) excludedIds.add(d.attackerId);
      }
      for (const atkId of attackerIds) {
        if (!ctx.stats.get(atkId)?.vigilance) excludedIds.add(atkId);
      }
      const availSources =
        excludedIds.size > 0
          ? cachedBotManaSources.filter((s) => !excludedIds.has(s.instanceId))
          : cachedBotManaSources;
      if (
        computeAutoTapPlan(
          state,
          bot.id,
          parseManaCost(`{${nextTax}}`),
          0,
          0,
          boardLayerMap,
          undefined,
          availSources
        ) === null
      ) {
        return false;
      }
    }
    return true;
  };

  // Step 2 (COMPETITIVE ONLY): Guaranteed lethal check + Archenemy targeting
  if (difficulty === 'competitive') {
    const remainingEligible = eligible.filter((id) => !committedAttackers.has(id));
    for (const opp of rankedOpponents) {
      if (!canAddAttackerAt(opp.id)) continue;
      const stillFree = remainingEligible.filter((id) => !committedAttackers.has(id));
      if (stillFree.length === 0) break;
      const maxAtOpp = getMaxAdditionalAttackersAt(opp.id, stillFree);
      if (maxAtOpp <= 0) continue;
      const lethal = checkGuaranteedLethalOnOpponent(state, stillFree, opp, ctx);
      if (lethal.isLethal && canCommitAllLethalAttackers(opp.id, lethal.attackerIds)) {
        for (const atkId of lethal.attackerIds) {
          pushAttackDecl(atkId, opp.id);
        }
      }
    }

    for (const atkId of eligible) {
      if (committedAttackers.has(atkId)) continue;
      const st = ctx.stats.get(atkId);
      if (!st || st.power <= 0) continue;

      let chosenOppId: string | null = null;
      for (const opp of rankedOpponents) {
        if (!canAddAttackerAt(opp.id, atkId)) continue;
        const legalBlockers = getOppLegalBlockers(opp.id, atkId);
        const menaceUnblockable = st.menace && legalBlockers.length < 2;
        if (legalBlockers.length === 0 || menaceUnblockable || st.indestructible) {
          chosenOppId = opp.id;
          break;
        }

        let survivesAll = true;
        let worstCaseFavorable = true;
        for (const bid of legalBlockers) {
          const sim = simulateCombatBlock(ctx, atkId, [bid]);
          if (sim.attackerDies) {
            survivesAll = false;
            const bThreat = ctx.stats.get(bid)?.threat ?? 0;
            if (!sim.dyingBlockerIds.includes(bid) || bThreat < st.threat - 1) {
              worstCaseFavorable = false;
              break;
            }
          }
        }

        if (survivesAll) {
          chosenOppId = opp.id;
          break;
        }

        if (worstCaseFavorable && (st.power >= 3 || st.isCommander || st.vigilance)) {
          chosenOppId = opp.id;
          break;
        }

        const oppTotalUntapped = countUntappedBlockers(opp.id);
        const effectiveWidth = Math.min(
          eligible.length,
          (perDefenderCount.get(opp.id) ?? 0) + getMaxAdditionalAttackersAt(opp.id)
        );
        if (
          effectiveWidth >= oppTotalUntapped + 2 &&
          !st.isCommander &&
          (st.power >= 2 || (st.power >= 1 && effectiveWidth >= oppTotalUntapped + 4))
        ) {
          chosenOppId = opp.id;
          break;
        }
      }

      if (chosenOppId) {
        pushAttackDecl(atkId, chosenOppId);
      }
    }

    return declarations;
  }

  // TIER 1 (CASUAL) & TIER 2 (STANDARD)
  // Standard bots check guaranteed lethal first so go-wide token swarms (Scute Swarm, Homunculus Horde) close games cleanly
  // while strictly respecting Silent Arbiter / Crawlspace / Mirri / Ghostly Prison caps!
  if (difficulty === 'standard') {
    const remainingEligible = eligible.filter((id) => !committedAttackers.has(id));
    for (const opp of rankedOpponents) {
      if (!canAddAttackerAt(opp.id)) continue;
      const stillFree = remainingEligible.filter((id) => !committedAttackers.has(id));
      if (stillFree.length === 0) break;
      const maxAtOpp = getMaxAdditionalAttackersAt(opp.id, stillFree);
      if (maxAtOpp <= 0) continue;
      const lethal = checkGuaranteedLethalOnOpponent(state, stillFree, opp, ctx);
      if (lethal.isLethal && canCommitAllLethalAttackers(opp.id, lethal.attackerIds)) {
        for (const atkId of lethal.attackerIds) {
          pushAttackDecl(atkId, opp.id);
        }
      }
    }
  }

  const targetOpp = rankedOpponents.find((o) => canAddAttackerAt(o.id)) ?? rankedOpponents[0];
  const oppAllUntapped = ctx.untappedBlockersByPlayer.get(targetOpp.id) ?? [];
  const oppMaxBlockerPower = oppAllUntapped.reduce(
    (max, id) => Math.max(max, ctx.stats.get(id)?.power ?? 0),
    0
  );
  const effectiveTargetWidth = Math.min(
    eligible.length,
    (perDefenderCount.get(targetOpp.id) ?? 0) + getMaxAdditionalAttackersAt(targetOpp.id)
  );
  const hasGoWideSwarmAdvantage = effectiveTargetWidth >= oppAllUntapped.length + 4;

  for (const atkId of eligible) {
    if (committedAttackers.has(atkId)) continue;
    if (!canAddAttackerAt(targetOpp.id)) break;
    const st = ctx.stats.get(atkId);
    if (!st || st.power <= 0) continue;

    const legalBlockers = getOppLegalBlockers(targetOpp.id, atkId);
    let legalMaxPower = 0;
    let hasDeathtouchBlocker = false;
    for (const bid of legalBlockers) {
      const bst = ctx.stats.get(bid);
      if (bst) {
        if (bst.power > legalMaxPower) legalMaxPower = bst.power;
        if (bst.deathtouch) hasDeathtouchBlocker = true;
      }
    }

    if (difficulty === 'casual') {
      const isEvasiveOrSafe =
        legalBlockers.length === 0 ||
        st.indestructible ||
        st.vigilance ||
        oppMaxBlockerPower === 0 ||
        (st.toughness > legalMaxPower && !hasDeathtouchBlocker);
      if (isEvasiveOrSafe) {
        pushAttackDecl(atkId, targetOpp.id);
      }
    } else {
      const safe =
        legalBlockers.length === 0 ||
        oppMaxBlockerPower === 0 ||
        st.flying ||
        st.indestructible ||
        st.vigilance ||
        st.toughness > legalMaxPower ||
        st.power >= 3 ||
        (hasGoWideSwarmAdvantage && !st.isCommander);
      if (safe) {
        pushAttackDecl(atkId, targetOpp.id);
      }
    }
  }

  return declarations;
}

/**
 * Competitive instant-speed removal, lethal burn, draw, and end-step interaction on opponents' turns.
 */
function tryCompetitiveOpponentTurnInteraction(
  state: GameState,
  bot: PlayerState,
  legal: ReturnType<typeof getLegalActions>,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null,
  getManaCache: () => BotManaCache
): GameAction | null {
  if (state.stack.length > 0) return null;

  const isCombatWindow =
    (state.step === 'declare_attackers' && state.combat.attackers.length > 0) ||
    (state.step === 'declare_blockers' && state.combat.attackers.length > 0);
  const isPreTurnEndStep =
    state.step === 'end_step' &&
    getNextLivingPlayerId(state, state.activePlayerIndex) === bot.id;

  if (!isCombatWindow && !isPreTurnEndStep) return null;

  const archenemyId = getArchenemyPlayerId(state, bot.id, boardLayerMap);
  const cmdThreshold = state.settings.commanderDamageThreshold;
  const poisonThreshold = state.settings.poisonThreshold;

  const sortedInstants = [...legal.castableSpellIds].sort((a, b) => {
    const ca = state.cards[a];
    const cb = state.cards[b];
    return (ca?.card.cmc ?? 99) - (cb?.card.cmc ?? 99);
  });

  // 1. Direct lethal burn to finish an opponent immediately
  for (const spellId of sortedInstants) {
    const inst = state.cards[spellId];
    if (!inst || isCounterspell(inst)) continue;
    const compiled = compileCard(inst.card);
    const burnAmt = getDirectPlayerBurnAmount(inst.card, compiled.effects);
    if (burnAmt <= 0) continue;
    const reqKind = getRequiredTargetKindForCard(inst.card, compiled.effects);
    if (!reqKind) continue;
    const legalTargets = getLegalTargetsForCardSpell(state, bot.id, inst, reqKind, boardLayerMap);
    const killTarget = legalTargets.find((ref) => {
      if (ref.type !== 'player' || ref.playerId === bot.id) return false;
      const opp = state.players.find((p) => p.id === ref.playerId);
      return opp && !opp.eliminated && opp.life <= burnAmt && !applyLifeChangeReplacements(state, opp.id, -burnAmt).blocked;
    });
    if (killTarget && canBotPaySpellWithTargets(state, bot, inst, [killTarget], 0, boardLayerMap, getManaCache)) {
      return {
        type: 'CAST_SPELL',
        playerId: bot.id,
        instanceId: spellId,
        targets: [killTarget],
      };
    }
  }

  // 2. Combat Window: snipe highest-threat incoming attacker (gating player lethality on `!defendingPlaneswalkerId`!)
  if (isCombatWindow) {
    const incomingOnMePlayer = state.combat.attackers.filter(
      (a) => a.defendingPlayerId === bot.id && !a.defendingPlaneswalkerId
    );
    const totalIncomingDmg = incomingOnMePlayer.reduce((sum, a) => {
      const pt = getEffectivePowerToughness(state, a.attackerId, boardLayerMap);
      const kws = getEffectiveKeywords(state, a.attackerId, boardLayerMap);
      return sum + Math.max(0, pt?.power ?? 0) * (hasKeyword(kws, 'double strike') ? 2 : 1);
    }, 0);
    const lethalOnMe = totalIncomingDmg >= bot.life;

    const candidateAttackers = state.combat.attackers
      .map((atk) => {
        const c = state.cards[atk.attackerId];
        if (!c || c.controllerId === bot.id) return { atk, score: -1 };
        const pt = getEffectivePowerToughness(state, atk.attackerId, boardLayerMap);
        const kws = getEffectiveKeywords(state, atk.attackerId, boardLayerMap);
        const power = Math.max(0, pt?.power ?? 0);
        const dmg = power * (hasKeyword(kws, 'double strike') ? 2 : 1);
        const poison = getCreaturePoisonOnHit(state, atk.attackerId, kws, power, boardLayerMap);
        const threat = scoreCreatureThreat(state, atk.attackerId, boardLayerMap);
        const attackingMePlayer = atk.defendingPlayerId === bot.id && !atk.defendingPlaneswalkerId;
        const attackingMyPw = atk.defendingPlayerId === bot.id && Boolean(atk.defendingPlaneswalkerId);
        const cmdLethal =
          attackingMePlayer && c.isCommander && (bot.commanderDamageTaken[atk.attackerId] ?? 0) + dmg >= cmdThreshold;
        const poisonLethal = attackingMePlayer && poison > 0 && bot.poison + poison >= poisonThreshold;

        let score = -1;
        if (attackingMePlayer) {
          if (lethalOnMe || cmdLethal || poisonLethal || c.isCommander || power >= 3 || threat >= 7) {
            score =
              threat +
              (lethalOnMe ? 80 : 0) +
              (cmdLethal || poisonLethal ? 120 : 0) +
              (c.isCommander ? 25 : 0) +
              (atk.blocked ? -10 : 15);
          }
        } else if (attackingMyPw && (c.isCommander || threat >= 10)) {
          score = threat + (c.isCommander ? 15 : 0);
        } else if (c.controllerId === archenemyId && (c.isCommander || threat >= 12)) {
          score = threat + (c.isCommander ? 18 : 0);
        }
        return { atk, score };
      })
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score);

    if (candidateAttackers.length > 0) {
      // 2a. Combat-defensive instants (Fog, Aetherize, Deflecting Palm, Settle the Wreckage) when facing significant incoming damage
      // Skip if combat damage is already prevented by an active Fog effect!
      if (
        !getActiveCombatFogSource(state) &&
        incomingOnMePlayer.length > 0 &&
        (lethalOnMe || totalIncomingDmg >= 5 || incomingOnMePlayer.length >= 2)
      ) {
        const attackingPlayerId = state.players[state.activePlayerIndex]?.id;
        for (const spellId of sortedInstants) {
          const inst = state.cards[spellId];
          if (!inst || !isCombatDefensiveInstant(inst.card)) continue;
          const { cost } = computeEffectiveSpellCost(state, bot, inst, boardLayerMap);
          if (cost.xCount > 0) continue;
          const compiledDef = compileCard(inst.card);
          const defReq = getRequiredTargetKindForCard(inst.card, compiledDef.effects);
          if (!defReq && !getOverloadCostString(inst.card)) {
            if (!isNashiSuicideCast(state, bot, inst, boardLayerMap)) {
              return {
                type: 'CAST_SPELL',
                playerId: bot.id,
                instanceId: spellId,
              };
            }
            continue;
          }
          if (defReq === 'player' && attackingPlayerId) {
            const legalDefTargets = getLegalTargetsForCardSpell(state, bot.id, inst, defReq, boardLayerMap);
            const atkTarget = legalDefTargets.find(
              (ref) => ref.type === 'player' && ref.playerId === attackingPlayerId
            );
            if (atkTarget && canBotPaySpellWithTargets(state, bot, inst, [atkTarget], 0, boardLayerMap, getManaCache)) {
              return {
                type: 'CAST_SPELL',
                playerId: bot.id,
                instanceId: spellId,
                targets: [atkTarget],
              };
            }
          }
        }
      }

      for (const spellId of sortedInstants) {
        const inst = state.cards[spellId];
        if (!inst || isCounterspell(inst) || !isRemovalSpell(inst)) continue;
        if (isBoardWipeCard(inst.card)) continue;

        const { cost } = computeEffectiveSpellCost(state, bot, inst, boardLayerMap);
        let xValue: number | undefined;
        if (cost.xCount > 0) {
          const { highTideCount, sortedSources } = getManaCache();
          const bestX = computeMaxAffordableX(state, bot, inst, boardLayerMap, highTideCount, sortedSources);
          if (bestX < 1) continue;
          xValue = bestX;
        }

        const compiled = compileCard(inst.card);
        const reqKind = getRequiredTargetKindForCard(inst.card, compiled.effects);
        if (!reqKind) continue;
        const legalTargets = getLegalTargetsForCardSpell(state, bot.id, inst, reqKind, boardLayerMap);

        for (const cand of candidateAttackers) {
          const targetInst = state.cards[cand.atk.attackerId];
          if (!targetInst) continue;
          const isLegalTarget = legalTargets.some(
            (ref) => ref.type === 'card' && ref.instanceId === cand.atk.attackerId
          );
          if (!isLegalTarget) continue;
          if (!canRemovalSpellAffectTarget(state, inst.card, compiled.effects, targetInst, boardLayerMap)) {
            continue;
          }
          const candTarget: TargetRef = { type: 'card', instanceId: cand.atk.attackerId };
          if (!canBotPaySpellWithTargets(state, bot, inst, [candTarget], xValue ?? 0, boardLayerMap, getManaCache)) {
            continue;
          }
          return {
            type: 'CAST_SPELL',
            playerId: bot.id,
            instanceId: spellId,
            targets: [candTarget],
            xValue,
          };
        }
      }
    }
    return null;
  }

  // 3. End Step right before bot's turn: instant removal, instant draw, safe value engines
  if (isPreTurnEndStep) {
    // 3a. Instant-speed removal at archenemy commander / high threat / value engine (face-down safe!)
    for (const spellId of sortedInstants) {
      const inst = state.cards[spellId];
      if (!inst || isCounterspell(inst) || !isRemovalSpell(inst)) continue;
      if (isBoardWipeCard(inst.card)) continue;

      const { cost } = computeEffectiveSpellCost(state, bot, inst, boardLayerMap);
      let xValue: number | undefined;
      if (cost.xCount > 0) {
        const { highTideCount, sortedSources } = getManaCache();
        const bestX = computeMaxAffordableX(state, bot, inst, boardLayerMap, highTideCount, sortedSources);
        if (bestX < 1) continue;
        xValue = bestX;
      }

      const compiled = compileCard(inst.card);
      const reqKind = getRequiredTargetKindForCard(inst.card, compiled.effects);
      if (!reqKind) {
        if (getOverloadCostString(inst.card)) {
          const ovTargets = chooseTargetForBotSpell(state, bot.id, inst, 'competitive', boardLayerMap);
          if (ovTargets !== null) {
            if (ovTargets.length === 0) {
              if (!isNashiSuicideCast(state, bot, inst, boardLayerMap)) {
                return {
                  type: 'CAST_SPELL',
                  playerId: bot.id,
                  instanceId: spellId,
                  xValue,
                };
              }
              continue;
            }
            const tRef = ovTargets[0];
            if (tRef?.type === 'card') {
              const c = state.cards[tRef.instanceId];
              if (c && c.controllerId !== bot.id) {
                const isCreat = isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap);
                const isHighValueNonCreature =
                  !c.faceDown && !isCreat && (isDrawEngineCard(c.card) || isPlaneswalker(c.card));
                const threat = isCreat ? scoreCreatureThreat(state, c.instanceId, boardLayerMap) : 0;
                const worthRemoving =
                  c.isCommander ||
                  threat >= 10 ||
                  (c.controllerId === archenemyId && threat >= 7) ||
                  isHighValueNonCreature;
                if (worthRemoving && canBotPaySpellWithTargets(state, bot, inst, [tRef], xValue ?? 0, boardLayerMap, getManaCache)) {
                  return {
                    type: 'CAST_SPELL',
                    playerId: bot.id,
                    instanceId: spellId,
                    targets: [tRef],
                    xValue,
                  };
                }
              }
            }
          }
        }
        continue;
      }
      const legalTargets = getLegalTargetsForCardSpell(state, bot.id, inst, reqKind, boardLayerMap);
      const bestTarget = legalTargets
        .filter((r): r is { type: 'card'; instanceId: string } => r.type === 'card')
        .map((ref) => {
          const c = state.cards[ref.instanceId];
          if (!c || c.controllerId === bot.id) return { ref, score: -1 };
          if (!canRemovalSpellAffectTarget(state, inst.card, compiled.effects, c, boardLayerMap)) {
            return { ref, score: -1 };
          }
          const isCreat = isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap);
          const isHighValueNonCreature =
            !c.faceDown && !isCreat && (isDrawEngineCard(c.card) || isPlaneswalker(c.card));
          const threat = isCreat ? scoreCreatureThreat(state, c.instanceId, boardLayerMap) : 0;
          const worthRemoving =
            c.isCommander ||
            threat >= 10 ||
            (c.controllerId === archenemyId && threat >= 7) ||
            isHighValueNonCreature;
          if (!worthRemoving) return { ref, score: -1 };
          return {
            ref,
            score:
              threat +
              (c.isCommander ? 18 : 0) +
              (c.controllerId === archenemyId ? 10 : 0) +
              (isHighValueNonCreature ? 14 : 0),
          };
        })
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score)[0];

      if (bestTarget && canBotPaySpellWithTargets(state, bot, inst, [bestTarget.ref], xValue ?? 0, boardLayerMap, getManaCache)) {
        return {
          type: 'CAST_SPELL',
          playerId: bot.id,
          instanceId: spellId,
          targets: [bestTarget.ref],
          xValue,
        };
      }
    }

    // 3b. Instant-speed card draw (Opt, Brainstorm, Fact or Fiction, etc.) when deck has cards
    const libCount = state.zones.libraries[bot.id]?.length ?? 0;
    if (libCount >= 3) {
      for (const spellId of sortedInstants) {
        const inst = state.cards[spellId];
        if (!inst || isCounterspell(inst) || isRemovalSpell(inst)) continue;
        const compiled = compileCard(inst.card);
        const drawsCards = compiled.effects.some(
          (e) => e.timing === 'spell_resolution' && e.actions.some((a) => a.type === 'draw')
        );
        if (!drawsCards) continue;
        const { cost } = computeEffectiveSpellCost(state, bot, inst, boardLayerMap);
        let xValue: number | undefined;
        if (cost.xCount > 0) {
          const { highTideCount, sortedSources } = getManaCache();
          const bestX = computeMaxAffordableX(state, bot, inst, boardLayerMap, highTideCount, sortedSources);
          if (bestX < 1) continue;
          xValue = bestX;
        }
        const targets = chooseTargetForBotSpell(state, bot.id, inst, 'competitive', boardLayerMap);
        if (targets !== null && canBotPaySpellWithTargets(state, bot, inst, targets, xValue ?? 0, boardLayerMap, getManaCache)) {
          return {
            type: 'CAST_SPELL',
            playerId: bot.id,
            instanceId: spellId,
            targets: targets.length > 0 ? targets : undefined,
            xValue,
          };
        }
      }
    }

    // 3c. End-step tap value engines (Krenko, fetch lands, tap-to-draw / token generators)
    // Mirrors 5c's flood guard for sacrificeSelf draw artifacts (never cracks Turn-2 Mind Stone!) & life floor (>= 6).
    const myLands = state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      return c && !isPhasedOut(c) && c.controllerId === bot.id && isPublicLand(c, boardLayerMap);
    }).length;
    const myHandSize = state.zones.hands[bot.id]?.length ?? 0;

    if (legal.activatablePermanentIds.length > 0) {
      const { highTideCount, sortedSources } = getManaCache();
      for (const permId of legal.activatablePermanentIds) {
        const perm = state.cards[permId];
        if (!perm || perm.faceDown || isPlaneswalker(perm.card)) continue;
        const compiled = compileCard(perm.card);

        const endStepEff = compiled.effects.find((e) => {
          if (e.timing !== 'activated') return false;
          if (e.actions.some((a) => a.type === 'equip')) return false;
          if (!canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources)) return false;
          if (e.activationCost?.life && bot.life - e.activationCost.life < 6) return false;

          if (e.actions.some((a) => a.type === 'ramp_basic_land')) {
            return true;
          }
          if (e.activationCost?.sacrificeSelf) {
            const isDrawSac = e.actions.some((a) => a.type === 'draw');
            if (!isDrawSac || myLands < 5 || myHandSize > 3 || libCount < 3) return false;
          }
          return (
            Boolean(e.activationCost?.tap) &&
            e.actions.some(
              (a) =>
                a.type === 'create_token' ||
                (a.type === 'draw' && libCount >= 3) ||
                (a.type === 'scripted_handler' && a.scriptId === 'krenko_goblins')
            )
          );
        });
        if (endStepEff) {
          const targets = chooseTargetsForAbilityEffects(
            state,
            bot.id,
            { ...perm.card, oracleText: endStepEff.description },
            [endStepEff],
            'competitive',
            boardLayerMap
          );
          if (targets !== null) {
            return {
              type: 'ACTIVATE_ABILITY',
              playerId: bot.id,
              instanceId: permId,
              effectId: endStepEff.id,
              targets: targets.length > 0 ? targets : undefined,
            };
          }
        }
      }
    }
  }

  return null;
}

/**
 * Activate Rogue's Passage / Access Tunnel (`cant_be_blocked_eot`) before combat
 * targeting the bot's biggest attack-ready printed creature (`isCreature(c.card)` per `runtimeHandlers.ts:876`!).
 */
function tryActivatePrecombatEvasion(
  state: GameState,
  bot: PlayerState,
  legal: ReturnType<typeof getLegalActions>,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null,
  getManaCache: () => BotManaCache
): GameAction | null {
  if (legal.activatablePermanentIds.length === 0) return null;
  const opponents = state.players.filter((p) => p.id !== bot.id && !p.eliminated);
  if (opponents.length === 0) return null;

  let ctx: BotCombatContext | null = null;
  const { highTideCount, sortedSources } = getManaCache();

  for (const permId of legal.activatablePermanentIds) {
    const perm = state.cards[permId];
    if (!perm || perm.faceDown) continue;
    const compiled = compileCard(perm.card);
    const evasionEff = compiled.effects.find(
      (e) =>
        e.timing === 'activated' &&
        e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'cant_be_blocked_eot') &&
        canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources)
    );
    if (!evasionEff) continue;

    if (!ctx) ctx = buildBotCombatContext(state, boardLayerMap);
    const combatCtx = ctx;

    const powerCapMatch = evasionEff.description.match(/power\s+(\d+)\s+or\s+less/i);
    const maxPowerCap = powerCapMatch ? parseInt(powerCapMatch[1], 10) : Infinity;

    const oppUntappedIds: string[] = [];
    for (const opp of opponents) {
      const blks = combatCtx.untappedBlockersByPlayer.get(opp.id);
      if (blks) oppUntappedIds.push(...blks);
    }
    if (oppUntappedIds.length === 0) continue;

    const candidates: Array<{ id: string; score: number }> = [];
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      // Must be a printed non-face-down creature (`isCreature(c.card)` per runtimeHandlers.ts:876) & active creature!
      if (
        !c ||
        c.faceDown ||
        isPhasedOut(c) ||
        c.controllerId !== bot.id ||
        !isCreature(c.card) ||
        !isActiveCreature(c, state.turnNumber)
      ) {
        continue;
      }
      if (c.tapped) continue;
      const st = combatCtx.stats.get(id);
      if (!st || st.defender) continue;
      if (c.summoningSick && !st.haste) continue;
      if (st.unblockable || st.unblockableBySelf || combatCtx.attachedUnblockable.has(id)) continue;
      if (!canTargetPermanent(state, id, bot.id, boardLayerMap)) continue;
      if (st.power < 3 || st.power > maxPowerCap) continue;

      const hasAnyBlocker = oppUntappedIds.some((bid) => canCreatureBlockFast(combatCtx, bid, id));
      if (!hasAnyBlocker) continue;

      candidates.push({
        id,
        score: st.power * 3 + (st.isCommander ? 15 : 0) + st.threat,
      });
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score);
      return {
        type: 'ACTIVATE_ABILITY',
        playerId: bot.id,
        instanceId: permId,
        effectId: evasionEff.id,
        targets: [{ type: 'card', instanceId: candidates[0].id }],
      };
    }
  }
  return null;
}

/**
 * Evaluate and select a Planeswalker loyalty activation for `standard` (+) or `competitive` (+/0/-).
 */
function tryActivatePlaneswalkerAbility(
  state: GameState,
  bot: PlayerState,
  perm: CardInstance,
  difficulty: BotDifficulty,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null
): GameAction | null {
  if (difficulty === 'casual' || perm.faceDown) return null;

  const abilities = parseLoyaltyAbilities(perm.card);
  if (abilities.length === 0) return null;

  const currentLoyalty = getCurrentLoyalty(perm);
  const oppMaxThreat = state.zones.battlefield.reduce((max, id) => {
    const c = state.cards[id];
    if (!c || isPhasedOut(c) || c.controllerId === bot.id || !isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap)) {
      return max;
    }
    return Math.max(max, scoreCreatureThreat(state, id, boardLayerMap));
  }, 0);

  let bestChoice: { ability: LoyaltyAbility; targets: TargetRef[]; score: number } | null = null;

  for (const ability of abilities) {
    if (ability.isX) continue;
    if (difficulty === 'standard' && ability.delta <= 0) continue;
    if (!canActivateLoyaltyAbility(state, bot.id, perm.instanceId, ability.index)) continue;

    const syntheticCard: CardData = {
      ...perm.card,
      name: `${perm.card.name} (Loyalty Ability)`,
      typeLine: 'Sorcery',
      oracleText: ability.text,
      keywords: [],
    };
    const compiled = compileCard(syntheticCard);
    const resolutionEffects = compiled.effects.filter((e) => e.timing === 'spell_resolution');
    const targets = chooseTargetsForAbilityEffects(
      state,
      bot.id,
      syntheticCard,
      resolutionEffects,
      difficulty,
      boardLayerMap
    );
    if (targets === null) continue;

    // Jeska, Thrice Reborn 0: ("Choose target creature...") requires a legal target creature on board!
    const isJeskaTripleCombat =
      ability.delta === 0 && /deals?\s+triple\s+that\s+damage\s+to\s+that\s+player\s+instead/i.test(ability.text);
    if (isJeskaTripleCombat) {
      const ownCreas = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                !isPhasedOut(c) &&
                c.controllerId === bot.id &&
                isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap) &&
                canTargetPermanent(state, c.instanceId, bot.id, boardLayerMap)
            )
        );
      if (ownCreas.length === 0) continue;
      if (targets.length === 0) {
        ownCreas.sort(
          (a, b) =>
            (getEffectivePowerToughness(state, b.instanceId, boardLayerMap)?.power ?? 0) -
            (getEffectivePowerToughness(state, a.instanceId, boardLayerMap)?.power ?? 0)
        );
        targets.push({ type: 'card', instanceId: ownCreas[0].instanceId });
      }
    }

    if (difficulty === 'standard') {
      const score = 50 + ability.delta * 5;
      if (!bestChoice || score > bestChoice.score) {
        bestChoice = { ability, targets, score };
      }
      continue;
    }

    const survives = currentLoyalty + ability.delta > 0;
    const textLower = ability.text.toLowerCase();
    const isRemoval =
      resolutionEffects.some((e) =>
        e.actions.some(
          (a) =>
            a.type === 'destroy' ||
            a.type === 'exile' ||
            a.type === 'bounce' ||
            a.type === 'deal_damage'
        )
      ) || /\b(?:destroy|exile|return target|deals?\s+\d+\s+damage)\b/.test(textLower);
    const isDrawOrToken =
      resolutionEffects.some((e) =>
        e.actions.some(
          (a) => a.type === 'draw' || a.type === 'create_token' || a.type === 'ramp_basic_land'
        )
      ) || /\b(?:draw\s+(?:a|\w+|\d+)\s+cards?|create\s+.+token)\b/.test(textLower);
    const isUltimate = ability.delta <= -5 && /\b(?:emblem|extra turn|exile all|search your library)\b/.test(textLower);

    let score = -1;
    if (isUltimate && (survives || currentLoyalty >= Math.abs(ability.delta))) {
      score = 100;
    } else if (isRemoval && oppMaxThreat >= 10 && targets.length > 0) {
      score = survives ? 92 : oppMaxThreat >= 14 ? 75 : -1;
    } else if (isDrawOrToken && ability.delta >= 0) {
      score = 88 + ability.delta * 3;
    } else if (isDrawOrToken && ability.delta < 0 && survives) {
      score = 82;
    } else if (ability.delta > 0) {
      score = 70 + ability.delta * 4;
    } else if (ability.delta === 0) {
      score = isDrawOrToken ? 84 : 55;
    } else if (ability.delta < 0 && survives && isRemoval && oppMaxThreat >= 6 && targets.length > 0) {
      score = 78;
    }

    if (score >= 0 && (!bestChoice || score > bestChoice.score)) {
      bestChoice = { ability, targets, score };
    }
  }

  if (!bestChoice) return null;

  return {
    type: 'ACTIVATE_ABILITY',
    playerId: bot.id,
    instanceId: perm.instanceId,
    abilityIndex: bestChoice.ability.index,
    targets: bestChoice.targets.length > 0 ? bestChoice.targets : undefined,
  };
}

/**
 * Evaluate main-phase activated abilities for all 3 tiers.
 */
function tryMainPhaseActivatedAbilities(
  state: GameState,
  bot: PlayerState,
  legal: ReturnType<typeof getLegalActions>,
  difficulty: BotDifficulty,
  boardLayerMap: Record<string, ComputedCardCharacteristics> | null,
  getManaCache: () => BotManaCache
): GameAction | null {
  if (legal.activatablePermanentIds.length === 0) return null;
  const libCount = state.zones.libraries[bot.id]?.length ?? 0;

  // 1. Competitive precombat Rogue's Passage / Access Tunnel before combat
  if (difficulty === 'competitive' && state.step === 'precombat_main') {
    const evasionAction = tryActivatePrecombatEvasion(state, bot, legal, boardLayerMap, getManaCache);
    if (evasionAction) return evasionAction;
  }

  // 2. Planeswalker loyalty abilities (Standard: + only; Competitive: optimal +/0/-; Casual: skipped!)
  if (difficulty !== 'casual') {
    for (const permId of legal.activatablePermanentIds) {
      const perm = state.cards[permId];
      if (!perm || perm.faceDown || !isPlaneswalker(perm.card)) continue;
      const pwAction = tryActivatePlaneswalkerAbility(state, bot, perm, difficulty, boardLayerMap);
      if (pwAction) return pwAction;
    }
  }

  const { highTideCount, sortedSources } = getManaCache();

  // 3. Competitive Skullclamp on 1-toughness printed creatures/tokens (draws 2 cards when libCount >= 2!)
  if (difficulty === 'competitive' && libCount >= 2) {
    for (const permId of legal.activatablePermanentIds) {
      const perm = state.cards[permId];
      if (!perm || perm.faceDown || perm.card.name.toLowerCase() !== 'skullclamp') continue;
      const compiled = compileCard(perm.card);
      const equipEff = compiled.effects.find(
        (e) =>
          e.timing === 'activated' &&
          e.actions.some((a) => a.type === 'equip') &&
          canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources)
      );
      if (!equipEff) continue;

      const clampCandidates = state.zones.battlefield.filter((id) => {
        const c = state.cards[id];
        // Must match reducer.ts:4145 (`isCreature(c.card)`) & non-face-down!
        if (
          !c ||
          c.faceDown ||
          isPhasedOut(c) ||
          c.controllerId !== bot.id ||
          !isCreature(c.card) ||
          !isActiveCreature(c, state.turnNumber) ||
          c.isCommander ||
          id === permId ||
          id === perm.attachedTo ||
          !canTargetPermanent(state, id, bot.id, boardLayerMap)
        ) {
          return false;
        }
        const pt = getEffectivePowerToughness(state, id, boardLayerMap);
        return pt !== null && pt.toughness === 1;
      });
      const clampThreatCache = new Map<string, number>();
      for (const cid of clampCandidates) {
        clampThreatCache.set(cid, scoreCreatureThreat(state, cid, boardLayerMap));
      }
      const clampVictim = clampCandidates.sort((a, b) => {
        const ca = state.cards[a];
        const cb = state.cards[b];
        const tokenDiff = (cb?.isToken ? 1 : 0) - (ca?.isToken ? 1 : 0);
        if (tokenDiff !== 0) return tokenDiff;
        return (clampThreatCache.get(a) ?? 0) - (clampThreatCache.get(b) ?? 0);
      })[0];

      if (clampVictim) {
        return {
          type: 'ACTIVATE_ABILITY',
          playerId: bot.id,
          instanceId: permId,
          effectId: equipEff.id,
          targets: [{ type: 'card', instanceId: clampVictim }],
        };
      }
    }
  }

  // Count own printed creatures once for Standard sole-creature Skullclamp guard
  let ownCreatureCount = 0;
  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (c && !isPhasedOut(c) && c.controllerId === bot.id && isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap)) {
      ownCreatureCount += 1;
    }
  }

  // 4. Unattached Equipment + Ramp Fetch Sacrifices (all tiers)
  for (const permId of legal.activatablePermanentIds) {
    const perm = state.cards[permId];
    if (!perm || perm.faceDown) continue;
    const compiled = compileCard(perm.card);

    if (!perm.attachedTo) {
      const affordableEquipEff = compiled.effects.find(
        (e) =>
          e.timing === 'activated' &&
          e.actions.some((a) => a.type === 'equip') &&
          canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources)
      );
      if (affordableEquipEff) {
        const isSkullclamp = perm.card.name.toLowerCase() === 'skullclamp';
        const equipCandidates = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          // Must match reducer.ts:4145 (`isCreature(c.card)`) & non-face-down!
          if (
            !c ||
            c.faceDown ||
            isPhasedOut(c) ||
            c.controllerId !== bot.id ||
            !isCreature(c.card) ||
            !isActiveCreature(c, state.turnNumber) ||
            id === permId ||
            !canTargetPermanent(state, id, bot.id, boardLayerMap)
          ) {
            return false;
          }
          if (isSkullclamp) {
            const pt = getEffectivePowerToughness(state, id, boardLayerMap);
            if (pt && (pt.toughness <= 1 || pt.remainingToughness <= 1)) {
              // NEVER self-deckout with Skullclamp across ALL tiers when libCount < 2!
              if (libCount < 2) return false;
              if (c.isCommander) return false;
              if (difficulty === 'casual') return false;
              // Don't kill bot's sole creature in Standard
              if (difficulty === 'standard' && ownCreatureCount <= 1) return false;
            }
          }
          return true;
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
            playerId: bot.id,
            instanceId: permId,
            effectId: affordableEquipEff.id,
            targets: [{ type: 'card', instanceId: bestCreature }],
          };
        }
      }
    }

    const rampEff = compiled.effects.find(
      (e) =>
        e.timing === 'activated' &&
        e.actions.some((a) => a.type === 'ramp_basic_land') &&
        canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources)
    );
    if (rampEff) {
      return {
        type: 'ACTIVATE_ABILITY',
        playerId: bot.id,
        instanceId: permId,
        effectId: rampEff.id,
      };
    }

    // Class enchantment level-up abilities (CR 716.2a — Hunter's Talent, Leader's Talent, Artist's Talent,
    // Wizard Class, Caretaker's Talent, etc.): advance sequentially at sorcery speed when affordable!
    if (perm.card.typeLine.toLowerCase().includes('class') && state.stack.length === 0) {
      const curClassLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      const classLvlEff = compiled.effects.find((e) => {
        if (e.timing !== 'activated') return false;
        let targetLvl: number | null = null;
        for (const a of e.actions) {
          if (a.type !== 'scripted_handler') continue;
          const m = a.scriptId.match(/^v4:class_level_up:(\d+)$/);
          if (m) {
            targetLvl = parseInt(m[1], 10);
            break;
          }
          if (a.scriptId === 'v4:caretakers_talent_l2' || a.scriptId === 'v4:wizard_class_l2') {
            targetLvl = 2;
            break;
          }
          if (a.scriptId === 'v4:caretakers_talent_l3') {
            targetLvl = 3;
            break;
          }
        }
        if (targetLvl === null || curClassLvl !== targetLvl - 1) return false;
        return canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources);
      });
      if (classLvlEff) {
        return {
          type: 'ACTIVATE_ABILITY',
          playerId: bot.id,
          instanceId: permId,
          effectId: classLvlEff.id,
        };
      }
    }

    // Sage of Hours: activate for extra turn(s) as soon as >= 5 +1/+1 counters are accumulated!
    const sageEff = compiled.effects.find(
      (e) =>
        e.timing === 'activated' &&
        e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f3_sage_of_hours_act') &&
        canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources)
    );
    if (sageEff && (perm.counters['+1/+1'] ?? 0) >= 5) {
      return {
        type: 'ACTIVATE_ABILITY',
        playerId: bot.id,
        instanceId: permId,
        effectId: sageEff.id,
      };
    }

    // The One Ring: {T}: Put a burden counter on The One Ring, then draw a card for each burden counter
    const oneRingEff = compiled.effects.find(
      (e) =>
        e.timing === 'activated' &&
        e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'the_one_ring_draw') &&
        canBotPayActivatedEffect(state, bot, perm, e, boardLayerMap, highTideCount, sortedSources)
    );
    if (oneRingEff) {
      const nextBurdens = (perm.counters['burden'] ?? 0) + 1;
      if (libCount >= nextBurdens + 1 && bot.life > nextBurdens + 4) {
        return {
          type: 'ACTIVATE_ABILITY',
          playerId: bot.id,
          instanceId: permId,
          effectId: oneRingEff.id,
        };
      }
    }
  }

  // 5. Competitive proactive value / token / draw / sacrifice activated abilities
  if (difficulty !== 'competitive') return null;

  let myLands = 0;
  let oppCreatureCount = 0;
  let oppTotalPower = 0;
  let ownTotalPower = 0;
  let oppMaxThreat = 0;
  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (!c || isPhasedOut(c)) continue;
    if (c.controllerId === bot.id && isPublicLand(c, boardLayerMap)) {
      myLands += 1;
    }
    if (!isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap)) continue;
    const pwr = Math.max(0, getEffectivePowerToughness(state, id, boardLayerMap)?.power ?? 0);
    if (c.controllerId === bot.id) {
      ownTotalPower += pwr;
    } else {
      oppCreatureCount += 1;
      oppTotalPower += pwr;
      oppMaxThreat = Math.max(oppMaxThreat, scoreCreatureThreat(state, id, boardLayerMap));
    }
  }
  const myHandSize = state.zones.hands[bot.id]?.length ?? 0;

  for (const permId of legal.activatablePermanentIds) {
    const perm = state.cards[permId];
    if (!perm || perm.faceDown || isPlaneswalker(perm.card)) continue;
    const compiled = compileCard(perm.card);

    for (const eff of compiled.effects) {
      if (eff.timing !== 'activated') continue;
      if (eff.actions.some((a) => a.type === 'equip' || a.type === 'ramp_basic_land')) continue;
      if (!canBotPayActivatedEffect(state, bot, perm, eff, boardLayerMap, highTideCount, sortedSources)) continue;

      // 5a. Krenko, Mob Boss
      const isKrenko = eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'krenko_goblins');
      if (isKrenko) {
        return {
          type: 'ACTIVATE_ABILITY',
          playerId: bot.id,
          instanceId: permId,
          effectId: eff.id,
        };
      }

      // 5b. Ashnod's Altar / Phyrexian Altar (`altar_sac_mana:*`)
      // Strictly verifies: (1) first creature is expendable token, (2) either aristocrats payoff OR
      // unlocks a genuinely mana-blocked, legally-targetable, main-phase-castable spell!
      const altarAct = eff.actions.find(
        (a): a is Extract<typeof a, { type: 'scripted_handler' }> =>
          a.type === 'scripted_handler' && a.scriptId.startsWith('altar_sac_mana:')
      );
      if (altarAct) {
        const firstOwnCreature = state.zones.battlefield
          .map((id) => state.cards[id])
          .find((c) => c && !isPhasedOut(c) && c.controllerId === bot.id && isCreature(c.card));
        if (!firstOwnCreature) continue;
        const firstPt = getEffectivePowerToughness(state, firstOwnCreature.instanceId, boardLayerMap);
        const isExpendableToken =
          firstOwnCreature.isToken && !firstOwnCreature.isCommander && (firstPt?.power ?? 0) <= 2;
        if (!isExpendableToken) continue;

        const hasAristocratsPayoff = state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          if (!c || c.faceDown || isPhasedOut(c) || c.controllerId !== bot.id) return false;
          const n = c.card.name.toLowerCase();
          return (
            n === 'blood artist' ||
            n === 'zulaport cutthroat' ||
            n === 'cruel celebrant' ||
            n === 'bastion of remembrance' ||
            n === 'syr konrad, the grim' ||
            n === 'falkenrath noble'
          );
        });

        let unlocksSpell = false;
        if (!hasAristocratsPayoff) {
          const bonusPool: ManaPool = { ...bot.manaPool };
          if (altarAct.scriptId === 'altar_sac_mana:cc') {
            bonusPool.C += 2;
          } else {
            const cmdId = bot.commanders[0];
            const cmdColors = cmdId ? state.cards[cmdId]?.card.colorIdentity.filter((c) => c !== 'C') : [];
            const col = (cmdColors && cmdColors[0]) || 'G';
            bonusPool[col] += 1;
          }
          const boostedState: GameState = {
            ...state,
            players: state.players.map((p) => (p.id === bot.id ? { ...p, manaPool: bonusPool } : p)),
            cards: {
              ...state.cards,
              [firstOwnCreature.instanceId]: { ...firstOwnCreature, tapped: true },
            },
          };
          const filteredSources = sortedSources.filter((s) => s.instanceId !== firstOwnCreature.instanceId);
          const candSpellIds = [
            ...(state.zones.hands[bot.id] ?? []),
            ...(state.zones.command[bot.id] ?? []),
          ];
          for (const sid of candSpellIds) {
            if (legal.castableSpellIds.includes(sid)) continue;
            const sc = state.cards[sid];
            if (!sc || isLand(sc.card) || isCounterspell(sc)) continue;
            const { cost, additionalGeneric } = computeEffectiveSpellCost(state, bot, sc, boardLayerMap);
            if (cost.xCount > 0) continue;
            // (a) Verify mana was ACTUALLY the blocker right now!
            if (
              computeAutoTapPlan(
                state,
                bot.id,
                cost,
                additionalGeneric,
                0,
                boardLayerMap,
                highTideCount,
                sortedSources,
                sc.card,
                sc.zone
              ) !== null
            ) {
              continue;
            }
            // (b) Verify spell has legal targets right now (don't sac tokens for untargetable Reanimate!)
            const targets = chooseTargetForBotSpell(state, bot.id, sc, 'competitive', boardLayerMap);
            if (targets === null) continue;
            // (c) Verify spell would actually be cast in Main Phase (not skipped board wipe / held instant removal)
            if (isBoardWipeCard(sc.card)) {
              if (!(oppCreatureCount >= ownCreatureCount + 2 || oppTotalPower >= ownTotalPower + 8)) {
                continue;
              }
            } else if (isRemovalSpell(sc) && isInstant(sc.card)) {
              const targetInst =
                targets[0]?.type === 'card' ? state.cards[targets[0].instanceId] : undefined;
              const urgentTarget =
                Boolean(targetInst?.isCommander) ||
                oppMaxThreat >= 12 ||
                Boolean(targetInst && scoreCreatureThreat(state, targetInst.instanceId, boardLayerMap) >= 10);
              if (!urgentTarget) continue;
            }
            // (d) Verify +altar mana actually makes the spell affordable!
            if (
              computeAutoTapPlan(
                boostedState,
                bot.id,
                cost,
                additionalGeneric,
                0,
                boardLayerMap,
                highTideCount,
                filteredSources,
                sc.card,
                sc.zone
              ) !== null
            ) {
              unlocksSpell = true;
              break;
            }
          }
        }

        if (hasAristocratsPayoff || unlocksSpell) {
          return {
            type: 'ACTIVATE_ABILITY',
            playerId: bot.id,
            instanceId: permId,
            effectId: eff.id,
          };
        }
        continue;
      }

      // 5c. Finite-cost value sinks (strictly require tap, positive non-X mana cost, or safe sacrificeSelf!)
      const parsedMana = eff.activationCost?.mana ? parseManaCost(eff.activationCost.mana) : null;
      const hasPositiveNonXMana = Boolean(parsedMana && parsedMana.cmc > 0 && parsedMana.xCount === 0);
      const hasFiniteCost = Boolean(
        eff.activationCost?.tap || hasPositiveNonXMana || eff.activationCost?.sacrificeSelf
      );
      if (!hasFiniteCost) continue;
      if (eff.activationCost?.life && bot.life - eff.activationCost.life < 6) continue;
      if (eff.activationCost?.sacrificeSelf) {
        const isDrawSac = eff.actions.some((a) => a.type === 'draw');
        if (!isDrawSac || myLands < 5 || myHandSize > 3 || libCount < 3) continue;
      }

      const isValueAbility = eff.actions.some(
        (a) =>
          a.type === 'create_token' ||
          (a.type === 'draw' && libCount >= 3) ||
          a.type === 'scry' ||
          a.type === 'surveil' ||
          (a.type === 'add_counters' && a.counterType === '+1/+1') ||
          (a.type === 'scripted_handler' &&
            a.scriptId.startsWith('v4:counters:') &&
            a.scriptId.includes(':+1/+1:') &&
            !a.scriptId.includes(':+1/+1:-')) ||
          (a.type === 'pump_until_eot' && state.step === 'precombat_main')
      );
      if (!isValueAbility) continue;

      const targets = chooseTargetsForAbilityEffects(
        state,
        bot.id,
        { ...perm.card, oracleText: eff.description },
        [eff],
        'competitive',
        boardLayerMap
      );
      if (targets === null) continue;

      return {
        type: 'ACTIVATE_ABILITY',
        playerId: bot.id,
        instanceId: permId,
        effectId: eff.id,
        targets: targets.length > 0 ? targets : undefined,
      };
    }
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

  const difficulty = getDifficulty(bot);

  // 1. Resolve PendingChoice if targeted at this bot (blocks other prompts per CR precedence)
  if (state.pendingChoice) {
    if (state.pendingChoice.playerId !== botPlayerId) return null;
  }

  // 1b. Resolve bot-owned PendingTriggerOrder immediately via APNAP auto-order
  if (!state.pendingChoice && state.pendingTriggerOrder) {
    if (state.pendingTriggerOrder.controllerId !== botPlayerId) return null;
    return {
      type: 'ORDER_TRIGGERS',
      playerId: botPlayerId,
      orderedItemIds: state.pendingTriggerOrder.items.map((item) => item.id),
      autoOrder: true,
    };
  }

  // 1c. Resolve bot-owned PendingDamageAssignment immediately via engine defaults
  if (!state.pendingChoice && state.pendingDamageAssignment) {
    if (state.pendingDamageAssignment.playerId !== botPlayerId) return null;
    return {
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: botPlayerId,
      assignments: [],
      useDefault: true,
    };
  }

  // 1d. Resolve PendingChoice details for this bot
  if (state.pendingChoice && state.pendingChoice.playerId === botPlayerId) {
    const choice = state.pendingChoice;
    const boardLayerMap = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;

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
        const myLands = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return c && !isPhasedOut(c) && c.controllerId === botPlayerId && isPublicLand(c, boardLayerMap);
        }).length;
        const handLandCount = hand.filter((id) => state.cards[id] && isLand(state.cards[id].card)).length;

        const sorted = [...hand].sort((a, b) => {
          const ca = state.cards[a];
          const cb = state.cards[b];
          if (!ca || !cb) return 0;
          if (difficulty === 'competitive') {
            const keepValue = (c: CardInstance) => {
              if (isLand(c.card)) {
                return myLands >= 5 && handLandCount > 1 ? 5 : myLands < 4 ? 85 : 35;
              }
              let v = 50;
              if (isRampCard(c) && myLands < 5) v += 30;
              if (isCounterspell(c) || isRemovalSpell(c)) v += 20;
              if (isWinconCard(c.card) && myLands >= 4) v += 25;
              if (c.card.cmc > myLands + 3) v -= (c.card.cmc - myLands) * 8;
              return v;
            };
            return keepValue(ca) - keepValue(cb);
          }
          return (cb.card.cmc ?? 0) - (ca.card.cmc ?? 0);
        });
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
          return c && !isPhasedOut(c) && c.controllerId === botPlayerId && isPublicLand(c, boardLayerMap);
        }).length;
        const handLands = (state.zones.hands[botPlayerId] ?? []).filter(
          (id) => state.cards[id] && isLand(state.cards[id].card)
        ).length;
        const bottomIds: string[] = [];
        const topIds: string[] = [];

        for (const cid of candidates) {
          const c = state.cards[cid];
          if (!c) continue;
          let keep: boolean;
          if (difficulty === 'competitive') {
            if (isLand(c.card)) {
              keep = myLands < 4 && handLands === 0 ? true : myLands < 3 && handLands <= 1;
            } else {
              const playableSoon = c.card.cmc <= myLands + 2 || isRampCard(c);
              const highImpact =
                isRemovalSpell(c) || isDrawEngineCard(c.card) || (isWinconCard(c.card) && myLands >= 4);
              keep = playableSoon || (highImpact && myLands >= 3);
            }
          } else {
            keep = (isLand(c.card) && myLands < 5) || (!isLand(c.card) && myLands >= 3);
          }
          if (keep) topIds.push(cid);
          else bottomIds.push(cid);
        }

        if (difficulty === 'competitive' && topIds.length > 1) {
          topIds.sort((a, b) => {
            const ca = state.cards[a];
            const cb = state.cards[b];
            if (!ca || !cb) return 0;
            const aNeedLand = isLand(ca.card) && myLands < 4 && handLands === 0 ? 100 : 0;
            const bNeedLand = isLand(cb.card) && myLands < 4 && handLands === 0 ? 100 : 0;
            if (aNeedLand !== bNeedLand) return bNeedLand - aNeedLand;
            return (ca.card.cmc ?? 0) - (cb.card.cmc ?? 0);
          });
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
        if (difficulty === 'competitive' && opts.length > 0) {
          const myLands = state.zones.battlefield.filter((id) => {
            const c = state.cards[id];
            return c && !isPhasedOut(c) && c.controllerId === botPlayerId && isPublicLand(c, boardLayerMap);
          }).length;
          const ownCreatures = state.zones.battlefield.filter((id) => {
            const c = state.cards[id];
            return c && !isPhasedOut(c) && c.controllerId === botPlayerId && isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap);
          }).length;
          let oppCreatures = 0;
          let oppTotalPower = 0;
          let oppMaxThreat = 0;
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (!c || isPhasedOut(c) || c.controllerId === botPlayerId || !isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap)) {
              continue;
            }
            oppCreatures += 1;
            const pt = getEffectivePowerToughness(state, id, boardLayerMap);
            oppTotalPower += Math.max(0, pt?.power ?? 0);
            oppMaxThreat = Math.max(oppMaxThreat, scoreCreatureThreat(state, id, boardLayerMap));
          }
          const myHandSize = state.zones.hands[botPlayerId]?.length ?? 0;

          const scoredOpts = [...opts].sort((a, b) => {
            const scoreTutorOpt = (o: (typeof opts)[number]) => {
              const inst = o.instanceId ? state.cards[o.instanceId] : undefined;
              if (!inst) return 0;
              const c = inst.card;
              let s = 10;

              if (isBoardWipeCard(c) && (oppCreatures >= ownCreatures + 2 || oppTotalPower >= bot.life * 0.55)) {
                s += 110;
              }
              if (isWinconCard(c) && (myLands >= 5 || ownCreatures >= 3)) {
                s += 105;
              }
              if (myLands < 4 && isRampCard(inst)) {
                s += c.name.toLowerCase() === 'sol ring' ? 100 : 85;
              }
              if (oppMaxThreat >= 12 && isRemovalSpell(inst) && !isBoardWipeCard(c)) {
                s += 95 - Math.min(20, c.cmc * 3);
              }
              if (myHandSize <= 2 && isDrawEngineCard(c)) {
                s += 80;
              }
              if (isDrawEngineCard(c)) s += 20;
              if (isRampCard(inst) && c.cmc <= 2) s += 15;
              if (isCreature(c)) s += 12 + Math.min(10, c.cmc);
              if (c.cmc <= myLands + 2) s += 10;
              return s;
            };
            return scoreTutorOpt(b) - scoreTutorOpt(a);
          });

          const picked = scoredOpts[0];
          return {
            type: 'RESOLVE_CHOICE',
            playerId: botPlayerId,
            choiceId: choice.id,
            selectedIds: picked ? [picked.id] : [],
          };
        }

        const picked =
          opts.find((o) => o.label.toLowerCase() === 'sol ring') ??
          opts.find((o) => o.instanceId && state.cards[o.instanceId] && isCreature(state.cards[o.instanceId].card)) ??
          opts[0];
        return {
          type: 'RESOLVE_CHOICE',
          playerId: botPlayerId,
          choiceId: choice.id,
          selectedIds: picked ? [picked.id] : [],
        };
      }

      case 'modal': {
        // Hylda of the Icy Crown triggered modal choice: pick best positive mode (never decline if mana affordable)
        if (choice.id.startsWith('choice_hylda_')) {
          const ownCreas = state.zones.battlefield.filter((id) => {
            const c = state.cards[id];
            return Boolean(c && !isPhasedOut(c) && c.controllerId === botPlayerId && isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap));
          }).length;
          const pickId = ownCreas >= 3 ? 'mode_1' : 'mode_0';
          return {
            type: 'RESOLVE_CHOICE',
            playerId: botPlayerId,
            choiceId: choice.id,
            selectedIds: [pickId],
          };
        }
        // Pick valid modes using hoisted `boardLayerMap` and rank modes to avoid self-harm (e.g. Abrade shooting own creature!)
        const stackItem = state.stack.find((s) => s.id === choice.stackItemId);
        let candidateOpts = choice.options;
        if (stackItem?.card) {
          const scoredModes: Array<{ opt: (typeof choice.options)[number]; legal: boolean; score: number }> =
            choice.options.map((opt) => {
              const m = opt.id.match(/^mode_(\d+)/) ?? opt.id.match(/(\d+)$/);
              if (!m) return { opt, legal: true, score: 50 };
              const idx = parseInt(m[1], 10);
              const clauses = getSelectedModeClauses(stackItem.card!.oracleText ?? '', [idx]);
              if (clauses.length === 0) return { opt, legal: true, score: 50 };
              const effs = compileModalModeClauses(stackItem.card!, clauses);
              const req = getRequiredTargetKind(effs);
              if (!req) return { opt, legal: true, score: 60 };
              const reqColor = getRequiredColorFromClause(clauses.join('\n'));
              const tlist = getLegalTargetsForKind(state, botPlayerId, req, boardLayerMap, stackItem.id);
              if (tlist.length === 0) return { opt, legal: false, score: -1000 };

              const modeSyntheticCard: CardData = {
                ...stackItem.card!,
                oracleText: clauses.join('\n'),
              };
              const isOwnBeneficial =
                req === 'own_creature' ||
                req === 'own_permanent' ||
                req === 'own_land' ||
                req === 'forest' ||
                isPositiveTargetSpell(modeSyntheticCard, effs);

              if (isOwnBeneficial) {
                const hasOwn = tlist.some(
                  (ref) =>
                    (ref.type === 'card' && state.cards[ref.instanceId]?.controllerId === botPlayerId) ||
                    (ref.type === 'player' && ref.playerId === botPlayerId)
                );
                return { opt, legal: true, score: hasOwn ? 85 : 20 };
              }

              const hasOppTarget = tlist.some((ref) => {
                if (ref.type === 'card') {
                  const c = state.cards[ref.instanceId];
                  if (!c || c.controllerId === botPlayerId) return false;
                  if (reqColor && !permanentHasColor(c, reqColor, boardLayerMap)) return false;
                  return true;
                }
                if (ref.type === 'player') {
                  return ref.playerId !== botPlayerId;
                }
                const s = state.stack.find((si) => si.id === ref.stackItemId);
                if (!s || s.controllerId === botPlayerId) return false;
                if (reqColor && !(s.card?.colors.includes(reqColor) ?? false)) return false;
                return true;
              });
              // Strongly penalize hostile modes that ONLY have self-targets (prevents Abrade shooting own creature / Pyroblast hitting non-blue!),
              // and prefer countering a live opponent stack spell (score 120) over battlefield removal (score 100) when responding on the stack!
              const isStackCounterMode =
                req === 'spell' ||
                req === 'spell_or_ability' ||
                req === 'noncreature_spell' ||
                req === 'instant_spell' ||
                req === 'sorcery_spell';
              return { opt, legal: true, score: hasOppTarget ? (isStackCounterMode ? 120 : 100) : -50 };
            });

          const legalModes = scoredModes
            .filter((x) => x.legal)
            .sort((a, b) => b.score - a.score)
            .map((x) => x.opt);
          if (legalModes.length >= choice.minSelections) {
            candidateOpts = legalModes;
          }
        }
        const picked = candidateOpts.slice(0, choice.minSelections).map((o) => o.id);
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
        const archenemyId = difficulty === 'competitive' ? getArchenemyPlayerId(state, botPlayerId, boardLayerMap) : null;
        const targetingReqColor = stackItem?.card
          ? getRequiredColorFromClause(
              stackItem.chosenModes && stackItem.chosenModes.length > 0
                ? getSelectedModeClauses(stackItem.card.oracleText ?? '', stackItem.chosenModes).join('\n')
                : stackItem.card.oracleText ?? ''
            )
          : null;
        const optScores = new Map<string, number>();
        for (const o of choice.options) {
          let sc = 50;
          if (o.target?.type === 'card') {
            const c = state.cards[o.target.instanceId];
            if (!c) {
              sc = -20000;
            } else {
              const isOwn = c.controllerId === botPlayerId;
              const permScore = isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap)
                ? scoreCreatureThreat(state, c.instanceId, boardLayerMap)
                : getPublicCmc(c);
              if ((!wantOwn && isOwn) || (wantOwn && !isOwn)) {
                // Wrong-side targets MUST NEVER beat right-side targets regardless of P/T or color match;
                // if forced to self-target with a hostile spell, hit own smallest permanent!
                sc = -10000 - permScore;
              } else {
                const colorBonus = targetingReqColor
                  ? permanentHasColor(c, targetingReqColor, boardLayerMap)
                    ? 500
                    : -500
                  : 0;
                const archenemyBonus = !wantOwn && !isOwn && c.controllerId === archenemyId ? 10 : 0;
                sc = 1000 + colorBonus + archenemyBonus + permScore;
              }
            }
          } else if (o.target?.type === 'player') {
            if (o.target.playerId === botPlayerId) sc = -10000;
            else if (difficulty === 'competitive' && o.target.playerId === archenemyId) sc = 95;
            else sc = 80;
          } else if (o.target?.type === 'stack') {
            const stackItemId = o.target.stackItemId;
            const item = state.stack.find((s) => s.id === stackItemId);
            if (!item) {
              sc = -20000;
            } else if (!wantOwn && item.controllerId === botPlayerId) {
              sc = -10000 - (item.card?.cmc ?? 0);
            } else {
              const colorBonus =
                targetingReqColor
                  ? item.card?.colors.includes(targetingReqColor)
                    ? 500
                    : -500
                  : 0;
              sc = 1000 + colorBonus + (item.card?.cmc ?? 0);
            }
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
        if (choice.kind === 'mulligan_bottom' && difficulty === 'competitive') {
          const scored = [...choice.options].sort((a, b) => {
            const ca = a.instanceId ? state.cards[a.instanceId] : undefined;
            const cb = b.instanceId ? state.cards[b.instanceId] : undefined;
            return (cb?.card.cmc ?? 0) - (ca?.card.cmc ?? 0);
          });
          return {
            type: 'RESOLVE_CHOICE',
            playerId: botPlayerId,
            choiceId: choice.id,
            selectedIds: scored.slice(0, choice.minSelections).map((o) => o.id),
          };
        }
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

  // 2. London Mulligan decision (distinct thresholds per difficulty tier)
  if (state.status === 'mulligan') {
    if (bot.hasKeptHand) return null;
    if (state.settings.rulesMode === 'full_manual') {
      return { type: 'KEEP_HAND', playerId: botPlayerId, bottomInstanceIds: [] };
    }
    const handIds = state.zones.hands[botPlayerId] ?? [];
    const landIds = handIds.filter((id) => state.cards[id] && isLand(state.cards[id].card));
    const nonLandIds = handIds.filter((id) => !landIds.includes(id));

    let shouldKeep: boolean;
    if (difficulty === 'casual') {
      shouldKeep =
        bot.mulliganCount >= 1 || (landIds.length >= 1 && landIds.length <= 6) || handIds.length < 7;
    } else if (difficulty === 'competitive') {
      const hasRamp = nonLandIds.some((id) => state.cards[id] && isRampCard(state.cards[id]));
      const hasEarlyCurve = nonLandIds.some((id) => {
        const c = state.cards[id];
        return c && (isRampCard(c) || c.card.cmc <= 3);
      });
      if (bot.mulliganCount >= 3 || handIds.length < 7) {
        shouldKeep = true;
      } else if (landIds.length <= 1 || landIds.length >= 6) {
        shouldKeep = false;
      } else if (bot.mulliganCount === 0) {
        shouldKeep =
          (landIds.length >= 2 && landIds.length <= 4 && hasEarlyCurve) ||
          (landIds.length === 5 && hasRamp);
      } else {
        shouldKeep =
          (landIds.length >= 2 && landIds.length <= 4) ||
          (landIds.length === 5 && hasEarlyCurve);
      }
    } else {
      shouldKeep =
        bot.mulliganCount >= 2 || (landIds.length >= 2 && landIds.length <= 5) || handIds.length < 7;
    }

    if (!shouldKeep) {
      return { type: 'TAKE_MULLIGAN', playerId: botPlayerId };
    }

    const requiredBottom = Math.max(
      0,
      bot.mulliganCount - (state.settings.freeFirstMulligan ? 1 : 0)
    );
    const surplusLands =
      difficulty === 'competitive'
        ? landIds.length > 3
          ? landIds.slice(3)
          : []
        : landIds.length > 4
          ? landIds.slice(4)
          : [];
    const sortedNonLandsForBottom = [...nonLandIds].sort((a, b) => {
      const ca = state.cards[a];
      const cb = state.cards[b];
      if (!ca || !cb) return 0;
      if (difficulty === 'competitive') {
        const aKeep = (isRampCard(ca) ? 100 : 0) - ca.card.cmc * 5;
        const bKeep = (isRampCard(cb) ? 100 : 0) - cb.card.cmc * 5;
        return aKeep - bKeep;
      }
      return (cb.card.cmc ?? 0) - (ca.card.cmc ?? 0);
    });
    const bottomCandidates = [...surplusLands, ...sortedNonLandsForBottom, ...landIds];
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

  if (state.settings.rulesMode === 'full_manual') {
    return { type: 'PASS_PRIORITY', playerId: botPlayerId };
  }

  const activePlayer = state.players[state.activePlayerIndex];
  const isActive = activePlayer?.id === botPlayerId;

  // Fast exit for steps where bots never take priority actions (avoids redundant getLegalActions / layer scans!)
  if (state.stack.length === 0) {
    const isInteractiveStep =
      state.step === 'declare_blockers' ||
      state.step === 'declare_attackers' ||
      (isActive &&
        (state.step === 'precombat_main' ||
          state.step === 'postcombat_main' ||
          (state.step === 'beginning_of_combat' && difficulty === 'competitive'))) ||
      (!isActive &&
        state.step === 'end_step' &&
        difficulty === 'competitive' &&
        getNextLivingPlayerId(state, state.activePlayerIndex) === botPlayerId);
    if (!isInteractiveStep) {
      return { type: 'PASS_PRIORITY', playerId: botPlayerId };
    }
  } else if (difficulty === 'casual') {
    return { type: 'PASS_PRIORITY', playerId: botPlayerId };
  }

  // Lazy hoisted layer map, legal actions, and sorted mana sources (computed at most ONCE per decision!)
  let layerMapResolved = false;
  let cachedBoardLayerMap: Record<string, ComputedCardCharacteristics> | null = null;
  const getBoardLayerMap = () => {
    if (!layerMapResolved) {
      layerMapResolved = true;
      cachedBoardLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    }
    return cachedBoardLayerMap;
  };

  let cachedLegal: ReturnType<typeof getLegalActions> | null = null;
  const getLegal = () => {
    if (!cachedLegal) cachedLegal = getLegalActions(state, botPlayerId, getBoardLayerMap());
    return cachedLegal;
  };

  let manaInfoCache: BotManaCache | null = null;
  const getManaCache = (): BotManaCache => {
    if (!manaInfoCache) {
      const highTideCount = getActiveHighTideCount(state);
      const { sortedSources } = collectPlayerManaSources(state, botPlayerId, getBoardLayerMap(), highTideCount);
      manaInfoCache = { highTideCount, sortedSources };
    }
    return manaInfoCache;
  };

  // 3a. Stack interaction (counterspells — O(H) fast-path when holding no counterspell; computes X for Syncopate!)
  if (state.stack.length > 0) {
    let mayHaveCounterspell = false;
    const isStackReactive = (c: CardInstance): boolean =>
      isCounterspell(c) ||
      isModalCounterspell(c) ||
      isTargetRedirectionSpell(c) ||
      c.card.name.trim().toLowerCase() === 'dualcaster mage';
    const isOffHandReactive = (c: CardInstance): boolean =>
      isCounterspell(c) || isModalCounterspell(c) || isTargetRedirectionSpell(c);
    const handIds = state.zones.hands[botPlayerId] ?? [];
    for (let i = 0; i < handIds.length; i++) {
      const c = state.cards[handIds[i]];
      if (c && !isLand(c.card) && isStackReactive(c)) {
        mayHaveCounterspell = true;
        break;
      }
    }
    if (!mayHaveCounterspell) {
      const cmdIds = state.zones.command[botPlayerId] ?? [];
      for (let i = 0; i < cmdIds.length; i++) {
        const c = state.cards[cmdIds[i]];
        if (c && !isLand(c.card) && isOffHandReactive(c)) {
          mayHaveCounterspell = true;
          break;
        }
      }
    }
    if (!mayHaveCounterspell) {
      const topLibId = state.zones.libraries[botPlayerId]?.[0];
      if (topLibId) {
        const topCard = state.cards[topLibId];
        if (topCard && !isLand(topCard.card) && isOffHandReactive(topCard)) {
          mayHaveCounterspell = true;
        }
      }
    }
    if (!mayHaveCounterspell) {
      for (let i = 0; i < state.zones.exile.length; i++) {
        const c = state.cards[state.zones.exile[i]];
        if (c && !isLand(c.card) && isOffHandReactive(c)) {
          mayHaveCounterspell = true;
          break;
        }
      }
    }
    if (!mayHaveCounterspell) {
      const gyIds = state.zones.graveyards[botPlayerId] ?? [];
      for (let i = 0; i < gyIds.length; i++) {
        const c = state.cards[gyIds[i]];
        if (c && !isLand(c.card) && isOffHandReactive(c)) {
          mayHaveCounterspell = true;
          break;
        }
      }
    }
    if (!mayHaveCounterspell) {
      return { type: 'PASS_PRIORITY', playerId: botPlayerId };
    }

    const boardLayerMap = getBoardLayerMap();
    const legal = getLegal();
    const hasBeneficialDualcasterSpell = state.stack.some((s) => {
      if (s.kind !== 'spell' || !s.card || (!isInstant(s.card) && !isSorcery(s.card))) return false;
      const txt = `${s.card.oracleText ?? ''} ${s.abilityText ?? ''}`.toLowerCase();
      const targetsBot = s.targets.some((t) => t.type === 'player' && t.playerId === botPlayerId);
      const targetsBotPerm = s.targets.some(
        (t) => t.type === 'card' && state.cards[t.instanceId]?.controllerId === botPlayerId
      );
      const targetsBotSpell = s.targets.some(
        (t) => t.type === 'stack' && state.stack.find((si) => si.id === t.stackItemId)?.controllerId === botPlayerId
      );
      const isCounter = /\bcounter\s+target\b/.test(txt);
      if (isCounter) {
        // Verify a copy of `s` can legally target `s` itself (e.g. NEVER flash Dualcaster Mage on Essence Scatter!)
        if (/\btarget\s+creature\s+spell\b/.test(txt) && !isCreature(s.card)) return false;
        if (/\btarget\s+sorcery\s+spell\b/.test(txt) && !isSorcery(s.card)) return false;
        if (/\btarget\s+instant\s+spell\b/.test(txt) && !isInstant(s.card)) return false;
        if (/\btarget\s+noncreature\s+spell\b/.test(txt) && isCreature(s.card)) return false;
        return s.controllerId !== botPlayerId && targetsBotSpell;
      }
      const isHostile =
        /\b(?:destroy|exile|deals?\s+\d+\s+damage|loses?\s+\d+\s+life|-\d+\/-\d+|sacrifices?)\b/.test(txt) &&
        !/\bdraw\b/.test(txt);
      if (s.controllerId === botPlayerId) {
        return !(isHostile && (targetsBot || targetsBotPerm));
      }
      if (isHostile) return false;
      return /\b(?:draw|search\s+your\s+library|create\s+.*token|gain\s+\d+\s+life|put\s+.*land.*onto\s+the\s+battlefield|extra\s+turn)\b/.test(
        txt
      );
    });
    for (const spellId of legal.castableSpellIds) {
      const card = state.cards[spellId];
      if (!card || isNashiSuicideCast(state, bot, card, boardLayerMap)) continue;
      if (card.card.name.trim().toLowerCase() === 'dualcaster mage') {
        if (hasBeneficialDualcasterSpell) {
          return {
            type: 'CAST_SPELL',
            playerId: botPlayerId,
            instanceId: spellId,
          };
        }
        continue;
      }
      const modalCounter = hasSensibleModalCounterspellTarget(state, botPlayerId, card, boardLayerMap);
      if (!isCounterspell(card) && !isTargetRedirectionSpell(card) && !modalCounter) continue;

      const { cost } = computeEffectiveSpellCost(state, bot, card, boardLayerMap);
      let xValue: number | undefined;
      if (cost.xCount > 0) {
        const { highTideCount, sortedSources } = getManaCache();
        const bestX = computeMaxAffordableX(state, bot, card, boardLayerMap, highTideCount, sortedSources);
        if (bestX < 1) continue;
        xValue = bestX;
      }

      const targets = chooseTargetForBotSpell(state, botPlayerId, card, difficulty, boardLayerMap);
      if (
        targets &&
        (targets.length > 0 || modalCounter) &&
        canBotPaySpellWithTargets(state, bot, card, targets, xValue ?? 0, boardLayerMap, getManaCache)
      ) {
        return {
          type: 'CAST_SPELL',
          playerId: botPlayerId,
          instanceId: spellId,
          ...(targets.length > 0 ? { targets } : {}),
          xValue,
        };
      }
    }
    return { type: 'PASS_PRIORITY', playerId: botPlayerId };
  }

  // 3b. Declare Blockers (canonical `CombatBlockContext` + hoisted `BotCombatContext` — ZERO parity drift & < 5ms!)
  if (state.step === 'declare_blockers') {
    const incoming = state.combat.attackers.filter((a) => a.defendingPlayerId === botPlayerId);
    const alreadyDeclared = hasDefenderDeclaredBlockers(state, botPlayerId);

    if (incoming.length > 0 && !alreadyDeclared) {
      const boardLayerMap = getBoardLayerMap();
      const blockCtx = createCombatBlockContext(state, boardLayerMap);
      const availableBlockers = getEligibleBlockers(state, botPlayerId, boardLayerMap, blockCtx);

      if (availableBlockers.length === 0) {
        if (difficulty === 'competitive' && !isActive) {
          const instantPlay = tryCompetitiveOpponentTurnInteraction(
            state,
            bot,
            getLegal(),
            boardLayerMap,
            getManaCache
          );
          if (instantPlay) return instantPlay;
        }
        return {
          type: 'DECLARE_BLOCKERS',
          playerId: botPlayerId,
          blockers: [],
        };
      }

      const ctx = buildBotCombatContext(state, boardLayerMap, blockCtx);
      const canBlock = (bid: string, atkId: string) =>
        canCreatureBlockAttacker(state, bid, atkId, boardLayerMap, blockCtx);

      const blocks = computeBotBlockers(state, bot, difficulty, ctx, availableBlockers, canBlock, boardLayerMap);
      return {
        type: 'DECLARE_BLOCKERS',
        playerId: botPlayerId,
        blockers: blocks,
      };
    }

    // Active-player Ninjutsu / Commander Ninjutsu (Yuriko, Nashi, Satoru) in declare_blockers after blockers are declared!
    if (isActive && state.stack.length === 0 && state.combat.active) {
      const legalBlk = getLegal();
      const boardLm = getBoardLayerMap();
      const ninjutsuIds = legalBlk.activatablePermanentIds.filter((aid) => {
        const c = state.cards[aid];
        return Boolean(c && (c.zone === 'hand' || c.zone === 'command'));
      });
      if (ninjutsuIds.length > 0) {
        const unblockedMine = state.combat.attackers
          .filter((a) => {
            const ac = state.cards[a.attackerId];
            return Boolean(
              ac &&
                ac.zone === 'battlefield' &&
                ac.controllerId === botPlayerId &&
                !a.blocked &&
                a.blockerIds.length === 0 &&
                hasDefenderDeclaredBlockers(state, a.defendingPlayerId)
            );
          })
          .sort(
            (a, b) =>
              (getEffectivePowerToughness(state, a.attackerId, boardLm)?.power ?? 0) -
              (getEffectivePowerToughness(state, b.attackerId, boardLm)?.power ?? 0)
          );
        const bounceEntry = unblockedMine[0];
        if (bounceEntry) {
          const bounceCard = state.cards[bounceEntry.attackerId];
          const bounceNameLow = bounceCard?.card.name.trim().toLowerCase() ?? '';
          const bouncePow = getEffectivePowerToughness(state, bounceEntry.attackerId, boardLm)?.power ?? 0;
          const isBounceHighValueNinja =
            bounceNameLow === "yuriko, the tiger's shadow" || bounceNameLow === "nashi, moon sage's scion";
          const bestNinjaId = ninjutsuIds.find((nid) => {
            const nc = state.cards[nid];
            if (!nc) return false;
            const nLow = nc.card.name.trim().toLowerCase();
            if (nLow === bounceNameLow) return false;
            if (isBounceHighValueNinja) return false;
            if (nLow === "yuriko, the tiger's shadow" || nLow === "nashi, moon sage's scion") return true;
            return (parseInt(nc.card.power ?? '0', 10) || 0) > bouncePow;
          });
          if (bestNinjaId) {
            return {
              type: 'ACTIVATE_ABILITY',
              playerId: botPlayerId,
              instanceId: bestNinjaId,
              targets: [{ type: 'card', instanceId: bounceEntry.attackerId }],
            };
          }
        }
      }
    }

    if (difficulty === 'competitive' && !isActive) {
      const instantPlay = tryCompetitiveOpponentTurnInteraction(
        state,
        bot,
        getLegal(),
        getBoardLayerMap(),
        getManaCache
      );
      if (instantPlay) return instantPlay;
    }

    return { type: 'PASS_PRIORITY', playerId: botPlayerId };
  }

  // 3c. Beginning of Combat (Competitive: Rogue's Passage before Declare Attackers if entered directly)
  if (state.step === 'beginning_of_combat' && isActive && difficulty === 'competitive') {
    const evasionAction = tryActivatePrecombatEvasion(
      state,
      bot,
      getLegal(),
      getBoardLayerMap(),
      getManaCache
    );
    if (evasionAction) return evasionAction;
  }

  // 3d. Declare Attackers
  if (state.step === 'declare_attackers') {
    if (isActive && state.combat.attackers.length === 0) {
      const declarations = computeBotAttackers(state, bot, difficulty, getBoardLayerMap());
      if (declarations.length > 0) {
        return {
          type: 'DECLARE_ATTACKERS',
          playerId: botPlayerId,
          attackers: declarations,
        };
      }
      return { type: 'PASS_PRIORITY', playerId: botPlayerId };
    }

    if (!isActive && difficulty === 'competitive' && state.combat.attackers.length > 0) {
      const instantPlay = tryCompetitiveOpponentTurnInteraction(
        state,
        bot,
        getLegal(),
        getBoardLayerMap(),
        getManaCache
      );
      if (instantPlay) return instantPlay;
    }

    return { type: 'PASS_PRIORITY', playerId: botPlayerId };
  }

  // 3e. Opponent End-Step Interaction (Competitive only)
  if (!isActive && difficulty === 'competitive' && state.step === 'end_step') {
    const instantPlay = tryCompetitiveOpponentTurnInteraction(
      state,
      bot,
      getLegal(),
      getBoardLayerMap(),
      getManaCache
    );
    if (instantPlay) return instantPlay;
  }

  // 3f. Main Phase decisions (when active & stack is empty)
  if (isActive && (state.step === 'precombat_main' || state.step === 'postcombat_main')) {
    const boardLayerMap = getBoardLayerMap();
    const legal = getLegal();

    // Priority 1: Play a land (face-down safe, precomputed scores!)
    if (legal.canPlayLand && legal.playableLandIds.length > 0) {
      const existingColors = new Set<string>();
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === botPlayerId && isPublicLand(c, boardLayerMap)) {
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
          if (!entersTapped) score += difficulty === 'competitive' ? 8 : 5;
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

    // Priority 2: Cast spells in strategic order
    if (legal.castableSpellIds.length > 0) {
      let boardStats: {
        ownCount: number;
        oppCount: number;
        ownTotalPower: number;
        oppTotalPower: number;
        oppMaxThreat: number;
        myLands: number;
      } | null = null;
      const getMainBoardStats = () => {
        if (!boardStats) {
          let ownCount = 0;
          let oppCount = 0;
          let ownTotalPower = 0;
          let oppTotalPower = 0;
          let oppMaxThreat = 0;
          let myLands = 0;
          for (const bid of state.zones.battlefield) {
            const c = state.cards[bid];
            if (!c || isPhasedOut(c)) continue;
            if (c.controllerId === botPlayerId && isPublicLand(c, boardLayerMap)) {
              myLands += 1;
            }
            if (!isPublicBattlefieldCreature(c, state.turnNumber, boardLayerMap)) continue;
            if (c.controllerId === botPlayerId) {
              ownCount += 1;
              if (difficulty === 'competitive') {
                ownTotalPower += Math.max(0, getEffectivePowerToughness(state, bid, boardLayerMap)?.power ?? 0);
              }
            } else {
              oppCount += 1;
              if (difficulty === 'competitive') {
                oppTotalPower += Math.max(0, getEffectivePowerToughness(state, bid, boardLayerMap)?.power ?? 0);
                oppMaxThreat = Math.max(oppMaxThreat, scoreCreatureThreat(state, bid, boardLayerMap));
              }
            }
          }
          boardStats = { ownCount, oppCount, ownTotalPower, oppTotalPower, oppMaxThreat, myLands };
        }
        return boardStats;
      };

      const scored = legal.castableSpellIds
        .map((id) => {
          const inst = state.cards[id];
          if (!inst) return { id, priority: -1, targets: null as TargetRef[] | null, xValue: undefined as number | undefined };
          // Nashi, Moon Sage's Scion suicide guard: never cast a pay-life-equal-MV exiled spell that drops bot to <= 0 life!
          if (isNashiSuicideCast(state, bot, inst, boardLayerMap)) {
            return { id, priority: -1, targets: null, xValue: undefined };
          }
          if (isCounterspell(inst)) return { id, priority: -1, targets: null, xValue: undefined };
          // NEVER waste combat-only defensive instants (Fog, Aetherize, Deflecting Palm) on an empty main phase!
          if (isCombatDefensiveInstant(inst.card)) return { id, priority: -1, targets: null, xValue: undefined };
          // Hold Dualcaster Mage for stack interaction unless desperate (no creatures and low priority fallback)
          if (inst.card.name.trim().toLowerCase() === 'dualcaster mage') {
            return { id, priority: -1, targets: null, xValue: undefined };
          }

          // Soul Immolation / Blight X safety: NEVER cast with 0 creatures, and never suicide our own
          // Commander/biggest creature on an empty opponent board unless lethal to an opponent or a net wipe!
          let xValue: number | undefined;
          const isBlightXSpell =
            inst.card.name.trim().toLowerCase() === 'soul immolation' ||
            /^as\s+an\s+additional\s+cost\s+to\s+cast\s+this\s+spell,\s*blight\s+x\b/im.test(
              inst.card.oracleText ?? ''
            );
          if (isBlightXSpell) {
            const ownCreas = state.zones.battlefield
              .map((bid) => state.cards[bid])
              .filter((b): b is CardInstance =>
                Boolean(
                  b &&
                    !isPhasedOut(b) &&
                    b.controllerId === botPlayerId &&
                    (boardLayerMap?.[b.instanceId]?.isCreature ?? isActiveCreature(b, state.turnNumber))
                )
              )
              .map((b) => ({
                inst: b,
                tgh: Math.max(0, getEffectivePowerToughness(state, b.instanceId, boardLayerMap)?.toughness ?? 0),
              }))
              .sort((a, b) => b.tgh - a.tgh);
            const maxTgh = ownCreas[0]?.tgh ?? 0;
            if (ownCreas.length === 0 || maxTgh <= 0) {
              return { id, priority: -1, targets: null, xValue: undefined };
            }
            const lethalToOpp = state.players.some(
              (p) => p.id !== botPlayerId && !p.eliminated && p.life <= maxTgh
            );
            const oppCreas = state.zones.battlefield
              .map((bid) => state.cards[bid])
              .filter((b): b is CardInstance =>
                Boolean(
                  b &&
                    !isPhasedOut(b) &&
                    b.controllerId !== botPlayerId &&
                    (boardLayerMap?.[b.instanceId]?.isCreature ?? isActiveCreature(b, state.turnNumber))
                )
              );
            if (lethalToOpp) {
              return { id, priority: 118, targets: [], xValue: maxTgh };
            }
            if (oppCreas.length === 0) {
              return { id, priority: -1, targets: null, xValue: undefined };
            }
            const safeX = maxTgh - 1;
            const oppKillsAtMax = oppCreas.filter(
              (oc) => (getEffectivePowerToughness(state, oc.instanceId, boardLayerMap)?.toughness ?? 0) <= maxTgh
            ).length;
            if (safeX >= 1) {
              xValue = safeX;
            } else if (!ownCreas[0].inst.isCommander && oppKillsAtMax >= 2) {
              xValue = maxTgh;
            } else {
              return { id, priority: -1, targets: null, xValue: undefined };
            }
          }

          const { cost } = computeEffectiveSpellCost(state, bot, inst, boardLayerMap);
          if (cost.xCount > 0) {
            const { highTideCount, sortedSources } = getManaCache();
            const bestX = computeMaxAffordableX(state, bot, inst, boardLayerMap, highTideCount, sortedSources);
            if (bestX < 1) {
              return { id, priority: -1, targets: null, xValue: undefined };
            }
            xValue = bestX;
          }

          const targets = chooseTargetForBotSpell(state, botPlayerId, inst, difficulty, boardLayerMap);
          if (targets === null) return { id, priority: -1, targets: null, xValue: undefined };
          // Shared target-aware cost & Nashi suicide parity check (covers Ouphe + exile/graveyard/convoke/harmonize!)
          if (!canBotPaySpellWithTargets(state, bot, inst, targets, xValue ?? 0, boardLayerMap, getManaCache)) {
            return { id, priority: -1, targets: null, xValue: undefined };
          }

          let priority = 30;
          if (difficulty === 'competitive') {
            const { ownCount, oppCount, ownTotalPower, oppTotalPower, oppMaxThreat, myLands } =
              getMainBoardStats();
            const isWipe = isBoardWipeCard(inst.card);
            const compiled = compileCard(inst.card);
            const burnAmt = getDirectPlayerBurnAmount(inst.card, compiled.effects);
            const isLethalBurn =
              burnAmt > 0 &&
              targets.some((t) => {
                if (t.type !== 'player' || t.playerId === botPlayerId) return false;
                const opp = state.players.find((p) => p.id === t.playerId);
                return Boolean(opp && opp.life <= burnAmt);
              });

            if (isLethalBurn) {
              priority = 120;
            } else if (isWipe) {
              if (oppCount >= ownCount + 2 || oppTotalPower >= ownTotalPower + 8) {
                priority = 92;
              } else {
                return { id, priority: -1, targets: null, xValue: undefined };
              }
            } else if (isRampCard(inst)) {
              priority = myLands < 5 ? 95 : 70;
            } else if (inst.isCommander && inst.zone === 'command') {
              priority = 86;
            } else if (isDrawEngineCard(inst.card)) {
              priority = 84;
            } else if (isPlaneswalker(inst.card)) {
              priority = 82;
            } else if (isWinconCard(inst.card) && ownCount >= 2 && state.step === 'precombat_main') {
              priority = 96;
            } else if (isCreature(inst.card)) {
              const hasteBonus =
                state.step === 'precombat_main' && hasKeyword(inst.card.keywords, 'haste') ? 10 : 0;
              priority = 70 + Math.min(10, inst.card.cmc) + hasteBonus;
            } else if (isRemovalSpell(inst)) {
              if (isInstant(inst.card)) {
                const targetInst =
                  targets[0]?.type === 'card' ? state.cards[targets[0].instanceId] : undefined;
                const isOverloadedWipe = targets.length === 0 && Boolean(getOverloadCostString(inst.card));
                const urgentTarget =
                  isOverloadedWipe ||
                  Boolean(targetInst?.isCommander) ||
                  oppMaxThreat >= 12 ||
                  (targetInst && scoreCreatureThreat(state, targetInst.instanceId, boardLayerMap) >= 10);
                priority = urgentTarget ? (isOverloadedWipe ? 94 : 72) : -1;
              } else {
                priority =
                  targets.length > 0 || oppCount > 0 || Boolean(getOverloadCostString(inst.card)) ? 76 : -1;
              }
            } else if (isAura(inst.card)) {
              priority = 62;
            } else if (isEquipment(inst.card) || isArtifact(inst.card) || isEnchantment(inst.card)) {
              priority = 60;
            }
          } else {
            if (isRampCard(inst)) priority = 90;
            else if (inst.isCommander && inst.zone === 'command') priority = 80;
            else if (isPlaneswalker(inst.card)) priority = 72;
            else if (isCreature(inst.card)) priority = 65 + Math.min(10, inst.card.cmc);
            else if (isAura(inst.card)) priority = 58;
            else if (isEquipment(inst.card) || isArtifact(inst.card)) priority = 55;
            else if (isRemovalSpell(inst)) {
              const isWipe = isBoardWipeCard(inst.card);
              const { ownCount, oppCount } = getMainBoardStats();
              if (isWipe && oppCount <= ownCount) {
                return { id, priority: -1, targets: null, xValue: undefined };
              }
              priority =
                targets.length > 0 || oppCount > 0 || Boolean(getOverloadCostString(inst.card)) ? 50 : -1;
            }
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
          targets: scored[0].targets && scored[0].targets.length > 0 ? scored[0].targets : undefined,
          xValue: scored[0].xValue,
        };
      }
    }

    // Priority 3: Activated Abilities (hoisted mana cache & precomputed equipment threat scores)
    const actAction = tryMainPhaseActivatedAbilities(
      state,
      bot,
      legal,
      difficulty,
      boardLayerMap,
      getManaCache
    );
    if (actAction) return actAction;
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
    } else if (current.pendingTriggerOrder) {
      const targetPlayer = current.players.find(
        (p) => p.id === current.pendingTriggerOrder!.controllerId
      );
      if (targetPlayer && targetPlayer.isBot && !targetPlayer.eliminated) {
        actingBotId = targetPlayer.id;
      }
    } else if (current.pendingDamageAssignment) {
      const targetPlayer = current.players.find(
        (p) => p.id === current.pendingDamageAssignment!.playerId
      );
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
    if (
      !result.ok &&
      current.status === 'playing' &&
      !current.pendingChoice &&
      !current.pendingTriggerOrder &&
      !current.pendingDamageAssignment
    ) {
      result = applyAction(current, { type: 'PASS_PRIORITY', playerId: actingBotId });
    }
    if (!result.ok) break;

    current = result.state;
    actionsExecuted += 1;
    events.push(...result.events);
  }

  return { state: current, actionsExecuted, events };
}
