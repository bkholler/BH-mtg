import type { CardData, CardInstance, GameState, ManaColor, ManaCost, ManaPool } from '@/types';
import {
  boardMayHaveAbilityRemoval,
  effectBelongsToActiveFace,
  getActiveFaceOracleText,
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  isActiveArtifact,
  isActiveCreature,
  isActiveEnchantment,
  isActiveLand,
  isActiveLegendary,
  isArtifact,
  isCreature,
  isEnchantment,
  isLand,
  isPlaneswalker,
  KNOWN_CREATURE_SUBTYPES,
} from './cardUtils';
import { compileCard } from './compiler';
import { evaluateCardCharacteristics, evaluateContinuousEffects, type ComputedCardCharacteristics } from './layers';
import { hasBattlefieldCreatureSubtype, isPhasedOut } from './replacements';
import { getInternalTagValue, getStablePlayerTagAnchor, removeInternalTag, setInternalTag } from './sba';

export const MANA_COLORS: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'] as const;
export const WUBRG_COLORS: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'] as const;

export function createEmptyManaPool(): ManaPool {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
}

export function cloneManaPool(pool: ManaPool): ManaPool {
  return {
    W: pool.W,
    U: pool.U,
    B: pool.B,
    R: pool.R,
    G: pool.G,
    C: pool.C,
  };
}

export function getTotalMana(pool: ManaPool): number {
  return pool.W + pool.U + pool.B + pool.R + pool.G + pool.C;
}

export function addManaToPool(pool: ManaPool, color: ManaColor, amount = 1): ManaPool {
  const next = cloneManaPool(pool);
  next[color] += amount;
  return next;
}

const parsedManaCostCache = new Map<string, ManaCost>();

/**
 * Parse an MTG mana cost string like "{2}{W}{W}", "{X}{U}{R}", "{W/U}", "{2/B}", "{G/P}", "{C}".
 */
export function parseManaCost(manaCost: string): ManaCost {
  const key = manaCost ?? '';
  const cached = parsedManaCostCache.get(key);
  if (cached) {
    return {
      raw: cached.raw,
      generic: cached.generic,
      W: cached.W,
      U: cached.U,
      B: cached.B,
      R: cached.R,
      G: cached.G,
      C: cached.C,
      xCount: cached.xCount,
      cmc: cached.cmc,
      hybrid: cached.hybrid ? cached.hybrid.slice() : undefined,
      phyrexian: cached.phyrexian ? cached.phyrexian.slice() : undefined,
    };
  }

  const fullRaw = key.trim();
  // Split / Adventure / MDFC cards carry "front // back": parse ONLY the active/front face (never sum both halves!)
  const raw = fullRaw.includes(' // ')
    ? fullRaw.split(' // ')[0].trim() || fullRaw.split(' // ')[1].trim()
    : fullRaw;
  const result: ManaCost = {
    raw,
    generic: 0,
    W: 0,
    U: 0,
    B: 0,
    R: 0,
    G: 0,
    C: 0,
    xCount: 0,
    cmc: 0,
  };

  if (!raw) {
    if (parsedManaCostCache.size > 1024) parsedManaCostCache.clear();
    parsedManaCostCache.set(key, { ...result });
    return result;
  }

  const hybrid: string[] = [];
  const phyrexian: ManaColor[] = [];
  const tokenRegex = /\{([^}]+)\}/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(raw)) !== null) {
    const symbol = match[1].trim().toUpperCase();
    if (!symbol) continue;

    if (/^\d+$/.test(symbol)) {
      const n = parseInt(symbol, 10);
      result.generic += n;
      result.cmc += n;
    } else if (symbol === 'X' || symbol === 'Y' || symbol === 'Z') {
      result.xCount += 1;
    } else if (
      symbol === 'W' ||
      symbol === 'U' ||
      symbol === 'B' ||
      symbol === 'R' ||
      symbol === 'G' ||
      symbol === 'C'
    ) {
      result[symbol] += 1;
      result.cmc += 1;
    } else if (symbol === 'S') {
      // Snow mana: treat as 1 generic for pool calculation
      result.generic += 1;
      result.cmc += 1;
    } else if (symbol.includes('/')) {
      const parts = symbol.split('/');
      if (parts.includes('P')) {
        const colorPart = parts.find(
          (p) => p === 'W' || p === 'U' || p === 'B' || p === 'R' || p === 'G' || p === 'C'
        ) as ManaColor | undefined;
        if (colorPart) {
          phyrexian.push(colorPart);
        }
        result.cmc += 1;
      } else {
        hybrid.push(symbol);
        const numericPart = parts.find((p) => /^\d+$/.test(p));
        result.cmc += numericPart ? parseInt(numericPart, 10) : 1;
      }
    }
  }

  if (hybrid.length > 0) {
    result.hybrid = hybrid;
  }
  if (phyrexian.length > 0) {
    result.phyrexian = phyrexian;
  }

  if (parsedManaCostCache.size > 1024) parsedManaCostCache.clear();
  parsedManaCostCache.set(key, {
    ...result,
    hybrid: result.hybrid ? result.hybrid.slice() : undefined,
    phyrexian: result.phyrexian ? result.phyrexian.slice() : undefined,
  });
  return result;
}

interface HybridResolution {
  remainingPool: ManaPool;
  extraGeneric: number;
}

/**
 * Full backtracking solver for hybrid & twobrid ({2/W}) mana symbols.
 * Tries colored pip options before numeric generic options and verifies that
 * total remaining pool can pay `baseGeneric + extraGeneric` before accepting a branch!
 */
function resolveHybridSymbols(
  pool: ManaPool,
  hybridSymbols: string[],
  index: number,
  baseGeneric: number,
  extraGeneric: number
): HybridResolution | null {
  if (index >= hybridSymbols.length) {
    return getTotalMana(pool) >= baseGeneric + extraGeneric
      ? { remainingPool: pool, extraGeneric }
      : null;
  }

  // Sort parts so colored/colorless pip options are tried BEFORE numeric twobrid options (e.g. 'W' before '2')
  const parts = hybridSymbols[index].split('/').sort((a, b) => {
    const aNum = /^\d+$/.test(a) ? 1 : 0;
    const bNum = /^\d+$/.test(b) ? 1 : 0;
    return aNum - bNum;
  });

  for (const part of parts) {
    if (
      part === 'W' ||
      part === 'U' ||
      part === 'B' ||
      part === 'R' ||
      part === 'G' ||
      part === 'C'
    ) {
      if (pool[part] > 0) {
        const nextPool = cloneManaPool(pool);
        nextPool[part] -= 1;
        const resolved = resolveHybridSymbols(
          nextPool,
          hybridSymbols,
          index + 1,
          baseGeneric,
          extraGeneric
        );
        if (resolved) return resolved;
      }
    } else if (/^\d+$/.test(part)) {
      const n = parseInt(part, 10);
      if (getTotalMana(pool) >= baseGeneric + extraGeneric + n) {
        const resolved = resolveHybridSymbols(
          pool,
          hybridSymbols,
          index + 1,
          baseGeneric,
          extraGeneric + n
        );
        if (resolved) return resolved;
      }
    }
  }

  return null;
}

/**
 * Determine whether `pool` can pay `cost` plus optional `additionalGeneric` (e.g. Commander tax)
 * and optional `xValue` (multiplied by `cost.xCount`).
 */
export function canPayManaCost(
  pool: ManaPool,
  cost: ManaCost,
  additionalGeneric = 0,
  xValue = 0
): boolean {
  return payManaCost(pool, cost, additionalGeneric, xValue) !== null;
}

/**
 * Purely deducts `cost` (+ `additionalGeneric` + `xValue * xCount`) from `pool`.
 * Returns the remaining pool, or `null` if the pool cannot pay.
 */
export function payManaCost(
  pool: ManaPool,
  cost: ManaCost,
  additionalGeneric = 0,
  xValue = 0
): ManaPool | null {
  const working = cloneManaPool(pool);

  // 1. Pay strict colored and colorless pips
  for (const color of MANA_COLORS) {
    const required = cost[color];
    if (working[color] < required) {
      return null;
    }
    working[color] -= required;
  }

  // 2. Pay phyrexian pips with mana if available
  if (cost.phyrexian && cost.phyrexian.length > 0) {
    for (const color of cost.phyrexian) {
      if (working[color] > 0) {
        working[color] -= 1;
      } else {
        return null;
      }
    }
  }

  const baseGeneric =
    Math.max(0, cost.generic) +
    Math.max(0, additionalGeneric) +
    Math.max(0, xValue) * cost.xCount;

  // 3. Pay hybrid / twobrid pips via full backtracking verified against baseGeneric
  let hybridExtraGeneric = 0;
  let afterHybrid = working;
  if (cost.hybrid && cost.hybrid.length > 0) {
    const resolved = resolveHybridSymbols(working, cost.hybrid, 0, baseGeneric, 0);
    if (!resolved) {
      return null;
    }
    afterHybrid = resolved.remainingPool;
    hybridExtraGeneric = resolved.extraGeneric;
  }

  // 4. Pay total generic mana (prefer spending C first, then colors with largest surplus)
  let genericRemaining = baseGeneric + hybridExtraGeneric;

  if (getTotalMana(afterHybrid) < genericRemaining) {
    return null;
  }

  if (genericRemaining > 0 && afterHybrid.C > 0) {
    const takeC = Math.min(afterHybrid.C, genericRemaining);
    afterHybrid.C -= takeC;
    genericRemaining -= takeC;
  }

  while (genericRemaining > 0) {
    let bestColor: ManaColor | null = null;
    let bestAmount = 0;
    for (const c of WUBRG_COLORS) {
      if (afterHybrid[c] > bestAmount) {
        bestAmount = afterHybrid[c];
        bestColor = c;
      }
    }
    if (!bestColor || bestAmount === 0) {
      return null;
    }
    afterHybrid[bestColor] -= 1;
    genericRemaining -= 1;
  }

  return afterHybrid;
}

export interface ManaSourceInfo {
  instanceId: string;
  colors: ManaColor[];
  amount: number;
  anyColor: boolean;
  /** True when multi-mana `anyColor` output can be split across different colors ("in any combination of colors", e.g. Selvala). */
  anyCombination?: boolean;
  requiresGenericInput: number;
  /** Optional colored mana pips required to activate this mana ability (e.g. Selvala, Heart of the Wilds requires `{G}`). */
  requiresColoredInput?: ManaColor[];
  producesMultiBundle?: ManaColor[];
  /** Printed/native colors that produce `amount` / `painDamage` when extra colors are granted by Layer 4/6 (e.g. Chromatic Lantern on Ancient Tomb). */
  baseColors?: ManaColor[];
  /** Optional life loss / damage dealt to controller when tapping (e.g. Talismans, Painlands, City of Brass, Ancient Tomb). */
  painDamage?: number;
  /** If set, painDamage applies only when tapping for one of these colors (e.g. colored modes of Talismans / Painlands). */
  painColors?: ManaColor[];
  /** Extra {U} added on top of the tapped mana (e.g. High Tide on a multi-color Island). */
  highTideBonusBlue?: number;
  /** Extra mana added on top of the tapped mana by attached land Auras (e.g. Wild Growth / Utopia Sprawl). */
  bonusMana?: ManaColor[];
  /** True when an extra-input land (e.g. Three Tree City) also has a free `{T}: Add {C}` fallback mode when its input fuel cannot be paid. */
  fallbackColorlessTap?: boolean;
  /** Optional mana spend restriction parsed from `"Spend this mana only to cast ..."` (e.g. `'creature'`, `'artifact'`, `'instant_or_sorcery'`, `'multicolored'`, `'non_hand'`, `'subtype:dragon'`). */
  spendRestriction?: string;
  /** Optional unrestricted fallback mana mode for dual-mode sources (e.g. Plaza of Heroes / Sliver Hive `{T}: Add {C}.` or Sol Ring under Galazeth/Mm'menon). */
  unrestrictedFallback?: ManaSourceInfo;
  priority: number; // Lower = tap first (basic lands before multi-lands before rocks before pain sources)
}

export interface ManaAbilitySpendContext {
  sourceCard: CardData;
  isEquip?: boolean;
  isArtifactSource?: boolean;
}

function parseSpendRestrictionFromLine(line: string): string | undefined {
  const actOnlyM = line.match(/spend\s+this\s+mana\s+only\s+to\s+activate\s+abilities(?:\.|\s*$)/i);
  if (actOnlyM) return 'activated_ability';
  const m = line.match(/spend\s+this\s+mana\s+only\s+to\s+cast\s+([^.\n]+)/i);
  if (!m) return undefined;
  const spec = m[1].trim().replace(/\.$/, '').toLowerCase();
  if (/^a\s+spell\s+from\s+anywhere\s+other\s+than\s+your\s+hand$/.test(spec)) return 'non_hand';
  if (/^(?:instant\s+(?:and\/or|or)\s+sorcery\s+spells?|an?\s+instant\s+or\s+sorcery\s+spell)$/.test(spec)) {
    return 'instant_or_sorcery';
  }
  if (/^(?:noncreature\s+spells?|a\s+noncreature\s+spell)$/.test(spec)) return 'noncreature';
  if (/^aura\s+(?:and\/or|or)\s+equipment\s+spells?$/.test(spec)) return 'aura_or_equipment';
  if (/^dragon\s+creature\s+spells?$/.test(spec)) return 'dragon_creature';
  if (/^creature\s+spells?\s+with\s+mana\s+value\s+4\s+or\s+greater\s+or\s+creature\s+spells?\s+with\s+\{x\}\s+in\s+their\s+mana\s+costs?$/.test(spec)) {
    return 'creature_mv4_or_x';
  }
  if (/^spells?\s+with\s+mana\s+value\s+5\s+or\s+greater\s+or\s+spells?\s+with\s+\{x\}\s+in\s+their\s+mana\s+costs?$/.test(spec)) {
    return 'mv5_or_x';
  }
  if (/^dwarf,\s*equipment,\s*and\s+saga\s+spells?$/.test(spec)) return 'dwarf_equipment_or_saga';
  if (/^an?\s+equipment\s+spell\s+or\s+activate\s+an\s+equip\s+ability$/.test(spec)) {
    return 'equipment_or_equip_ability';
  }
  if (/^artifact\s+spells?\s+or\s+activate\s+abilities\s+of\s+artifacts$/.test(spec)) {
    return 'artifact_or_artifact_ability';
  }
  if (/^(?:artifact\s+spells?|an\s+artifact\s+spell)$/.test(spec)) return 'artifact';
  if (/^(?:enchantment\s+spells?|an\s+enchantment\s+spell)$/.test(spec)) return 'enchantment';
  if (/^(?:creature\s+spells?|a\s+creature\s+spell)$/.test(spec)) return 'creature';
  if (/^(?:multicolored\s+spells?|a\s+multicolored\s+spell)$/.test(spec)) return 'multicolored';
  if (/^(?:legendary\s+spells?|a\s+legendary\s+spell)$/.test(spec)) return 'legendary';
  if (/^(?:colorless\s+spells?|a\s+colorless\s+spell)$/.test(spec)) return 'colorless';
  const tribeM = spec.match(/^(?:a|an)?\s*([a-z]+)\s+spells?$/);
  if (tribeM && tribeM[1] && KNOWN_CREATURE_SUBTYPES.has(tribeM[1])) {
    return `subtype:${tribeM[1]}`;
  }
  return undefined;
}

/** Check whether a mana source's spend restriction allows paying for `spellCard` or `forAbilityContext` (fails CLOSED when neither matches!). */
export function manaSourceMatchesSpell(
  info: ManaSourceInfo,
  spellCard?: CardData | null,
  spellZone?: string | null,
  forAbilityContext?: ManaAbilitySpendContext | null
): boolean {
  if (!info.spendRestriction) return true;
  const r = info.spendRestriction;
  if (r === 'activated_ability') {
    return Boolean(forAbilityContext);
  }
  if (r === 'equipment_or_equip_ability') {
    if (forAbilityContext) return Boolean(forAbilityContext.isEquip);
    return Boolean(spellCard && spellCard.typeLine.toLowerCase().includes('equipment'));
  }
  if (r === 'artifact_or_artifact_ability') {
    if (forAbilityContext) {
      return forAbilityContext.isArtifactSource !== undefined
        ? forAbilityContext.isArtifactSource
        : isArtifact(forAbilityContext.sourceCard);
    }
    return Boolean(spellCard && isArtifact(spellCard));
  }
  if (!spellCard) return false;
  const tl = spellCard.typeLine.toLowerCase();
  if (r === 'non_hand') return Boolean(spellZone && spellZone !== 'hand');
  if (r === 'noncreature') return !isCreature(spellCard);
  if (r === 'aura_or_equipment') return tl.includes('aura') || tl.includes('equipment');
  if (r === 'dragon_creature') {
    return isCreature(spellCard) && (/\bdragon\b/i.test(tl) || hasKeyword(spellCard.keywords ?? [], 'changeling'));
  }
  if (r === 'creature_mv4_or_x') {
    return isCreature(spellCard) && ((spellCard.cmc ?? 0) >= 4 || (spellCard.manaCost ?? '').toUpperCase().includes('{X}'));
  }
  if (r === 'mv5_or_x') {
    return (spellCard.cmc ?? 0) >= 5 || (spellCard.manaCost ?? '').toUpperCase().includes('{X}');
  }
  if (r === 'dwarf_equipment_or_saga') {
    return (
      /\bdwarf\b/i.test(tl) ||
      hasKeyword(spellCard.keywords ?? [], 'changeling') ||
      tl.includes('equipment') ||
      tl.includes('saga')
    );
  }
  if (r.startsWith('chosen_type_or_legendary_creature:')) {
    if (!isCreature(spellCard)) return false;
    if (tl.includes('legendary')) return true;
    const sub = r.slice('chosen_type_or_legendary_creature:'.length).trim();
    if (!sub) return false;
    const subRe = new RegExp(`\\b${sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    return subRe.test(tl) || hasKeyword(spellCard.keywords ?? [], 'changeling');
  }
  if (r === 'creature') return isCreature(spellCard);
  if (r === 'artifact') return isArtifact(spellCard);
  if (r === 'enchantment') return isEnchantment(spellCard);
  if (r === 'instant_or_sorcery') return tl.includes('instant') || tl.includes('sorcery');
  if (r === 'multicolored') return spellCard.colors.filter((c) => c !== 'C').length >= 2;
  if (r === 'legendary') return tl.includes('legendary');
  if (r === 'colorless') return spellCard.colors.filter((c) => c !== 'C').length === 0;
  if (r.startsWith('subtype:')) {
    const sub = r.slice('subtype:'.length);
    const subRe = new RegExp(`\\b${sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    return subRe.test(tl) || hasKeyword(spellCard.keywords ?? [], 'changeling');
  }
  return false;
}

const RESTRICTED_MANA_TAG_KEY = 'restricted_mana_pool';

interface RestrictedManaEntry {
  spendRestriction: string;
  pool: ManaPool;
}

function parseRestrictedManaEntries(raw: string | null): RestrictedManaEntry[] {
  if (!raw) return [];
  const entries: RestrictedManaEntry[] = [];
  for (const seg of raw.split(';')) {
    const eqIdx = seg.indexOf('=');
    if (eqIdx <= 0) continue;
    const spendRestriction = seg.slice(0, eqIdx).trim();
    const rest = seg.slice(eqIdx + 1).trim();
    if (!spendRestriction || !rest) continue;
    const pool = createEmptyManaPool();
    let total = 0;
    for (const pair of rest.split(',')) {
      const cIdx = pair.indexOf(':');
      if (cIdx <= 0) continue;
      const col = pair.slice(0, cIdx).trim() as ManaColor;
      const amt = parseInt(pair.slice(cIdx + 1), 10) || 0;
      if (amt > 0 && MANA_COLORS.includes(col)) {
        pool[col] += amt;
        total += amt;
      }
    }
    if (total > 0) {
      entries.push({ spendRestriction, pool });
    }
  }
  return entries;
}

function serializeRestrictedManaEntries(entries: RestrictedManaEntry[]): string {
  const parts: string[] = [];
  for (const e of entries) {
    const pairs: string[] = [];
    for (const c of MANA_COLORS) {
      if (e.pool[c] > 0) pairs.push(`${c}:${e.pool[c]}`);
    }
    if (pairs.length > 0) {
      parts.push(`${e.spendRestriction}=${pairs.join(',')}`);
    }
  }
  return parts.join(';');
}

function saveRestrictedManaEntries(state: GameState, playerId: string, entries: RestrictedManaEntry[]): void {
  const anchor = getStablePlayerTagAnchor(state, playerId);
  if (!anchor) return;
  const serialized = serializeRestrictedManaEntries(entries);
  if (serialized) {
    setInternalTag(anchor, RESTRICTED_MANA_TAG_KEY, serialized);
  } else {
    removeInternalTag(anchor, RESTRICTED_MANA_TAG_KEY);
  }
}

/** CR 106.6: Record newly produced floating mana that carries a `spendRestriction`. */
export function addPlayerRestrictedMana(
  state: GameState,
  playerId: string,
  spendRestriction: string,
  delta: Partial<Record<ManaColor, number>>
): void {
  if (!spendRestriction) return;
  const anchor = getStablePlayerTagAnchor(state, playerId);
  if (!anchor) return;
  const entries = parseRestrictedManaEntries(getInternalTagValue(anchor, RESTRICTED_MANA_TAG_KEY));
  let target = entries.find((e) => e.spendRestriction === spendRestriction);
  if (!target) {
    target = { spendRestriction, pool: createEmptyManaPool() };
    entries.push(target);
  }
  let added = 0;
  for (const c of MANA_COLORS) {
    const amt = delta[c] ?? 0;
    if (amt > 0) {
      target.pool[c] += amt;
      added += amt;
    }
  }
  if (added > 0) {
    saveRestrictedManaEntries(state, playerId, entries);
  }
}

/** Clear all CR 106.6 restricted floating mana tags when a player's mana pool empties. */
export function clearPlayerRestrictedMana(state: GameState, playerId: string): void {
  const anchor = getStablePlayerTagAnchor(state, playerId);
  if (!anchor) return;
  removeInternalTag(anchor, RESTRICTED_MANA_TAG_KEY);
}

/** Reconcile restricted floating mana across step-end mana retention (`keep_mana_eot` / `Horizon Stone`). */
export function reconcilePlayerRestrictedManaAfterRetention(
  state: GameState,
  playerId: string,
  keepCols?: Set<ManaColor>,
  keepAsColorless = false
): void {
  const anchor = getStablePlayerTagAnchor(state, playerId);
  if (!anchor) return;
  const raw = getInternalTagValue(anchor, RESTRICTED_MANA_TAG_KEY);
  if (!raw) return;
  const entries = parseRestrictedManaEntries(raw);
  for (const e of entries) {
    const nextPool = createEmptyManaPool();
    for (const c of MANA_COLORS) {
      const amt = e.pool[c];
      if (amt <= 0) continue;
      if (keepCols?.has(c)) {
        nextPool[c] += amt;
      } else if (keepAsColorless) {
        nextPool.C += amt;
      }
    }
    e.pool = nextPool;
  }
  saveRestrictedManaEntries(state, playerId, entries);
}

/**
 * CR 106.6: Compute the subset of `player.manaPool` legally spendable for `forSpellCard`/`forAbilityContext`.
 * Floating mana carrying an incompatible `spendRestriction` is excluded so manual `TAP_FOR_MANA` can NEVER launder mana!
 */
export function getSpendableManaPoolForContext(
  state: GameState,
  player: { id: string; manaPool: ManaPool },
  forSpellCard?: CardData | null,
  forSpellZone?: string | null,
  forAbilityContext?: ManaAbilitySpendContext | null
): ManaPool {
  const anchor = getStablePlayerTagAnchor(state, player.id);
  const raw = anchor ? getInternalTagValue(anchor, RESTRICTED_MANA_TAG_KEY) : null;
  if (!raw) {
    return cloneManaPool(player.manaPool);
  }
  const entries = parseRestrictedManaEntries(raw);
  if (entries.length === 0) {
    return cloneManaPool(player.manaPool);
  }
  const spendable = createEmptyManaPool();
  for (const c of MANA_COLORS) {
    const totalInPool = Math.max(0, player.manaPool[c] ?? 0);
    if (totalInPool === 0) continue;
    let totalRestricted = 0;
    let matchingRestricted = 0;
    for (const e of entries) {
      const amt = e.pool[c];
      if (amt <= 0) continue;
      totalRestricted += amt;
      const probe: ManaSourceInfo = {
        instanceId: '',
        colors: [c],
        amount: amt,
        anyColor: false,
        requiresGenericInput: 0,
        spendRestriction: e.spendRestriction,
        priority: 0,
      };
      if (manaSourceMatchesSpell(probe, forSpellCard, forSpellZone, forAbilityContext)) {
        matchingRestricted += amt;
      }
    }
    const unrestricted = Math.max(0, totalInPool - totalRestricted);
    spendable[c] = Math.min(totalInPool, unrestricted + matchingRestricted);
  }
  return spendable;
}

/**
 * CR 106.6: Pay `cost` + `additionalGeneric` + `xValue` from `player.manaPool`, spending ONLY mana legally usable
 * for `forSpellCard`/`forAbilityContext` (preferring matching restricted mana first and leaving non-matching restricted
 * mana untouched & still tagged!). Returns the updated `ManaPool` or `null` if unaffordable.
 */
export function payManaFromPoolForContext(
  state: GameState,
  player: { id: string; manaPool: ManaPool },
  cost: ManaCost,
  additionalGeneric = 0,
  xValue = 0,
  forSpellCard?: CardData | null,
  forSpellZone?: string | null,
  forAbilityContext?: ManaAbilitySpendContext | null
): ManaPool | null {
  const spendable = getSpendableManaPoolForContext(state, player, forSpellCard, forSpellZone, forAbilityContext);
  const afterSpendable = payManaCost(spendable, cost, additionalGeneric, xValue);
  if (!afterSpendable) return null;

  const anchor = getStablePlayerTagAnchor(state, player.id);
  const raw = anchor ? getInternalTagValue(anchor, RESTRICTED_MANA_TAG_KEY) : null;
  if (!raw) {
    return afterSpendable;
  }

  const nextPool = cloneManaPool(player.manaPool);
  const entries = parseRestrictedManaEntries(raw);
  for (const c of MANA_COLORS) {
    const spent = Math.max(0, spendable[c] - afterSpendable[c]);
    if (spent <= 0) continue;
    nextPool[c] = Math.max(0, nextPool[c] - spent);
    let remToDeduct = spent;
    for (const e of entries) {
      if (remToDeduct <= 0) break;
      if (e.pool[c] <= 0) continue;
      const probe: ManaSourceInfo = {
        instanceId: '',
        colors: [c],
        amount: e.pool[c],
        anyColor: false,
        requiresGenericInput: 0,
        spendRestriction: e.spendRestriction,
        priority: 0,
      };
      if (!manaSourceMatchesSpell(probe, forSpellCard, forSpellZone, forAbilityContext)) continue;
      const take = Math.min(e.pool[c], remToDeduct);
      e.pool[c] -= take;
      remToDeduct -= take;
    }
  }
  // Clamp any stale restricted entries against actual `nextPool`
  for (const c of MANA_COLORS) {
    let remCap = nextPool[c];
    for (const e of entries) {
      if (e.pool[c] > remCap) e.pool[c] = remCap;
      remCap = Math.max(0, remCap - e.pool[c]);
    }
  }
  saveRestrictedManaEntries(state, player.id, entries);
  return nextPool;
}

function getAttachedLandAuraBonusMana(
  state: GameState,
  landInstanceId: string,
  layerMap?: Record<string, ComputedCardCharacteristics> | null
): ManaColor[] {
  const out: ManaColor[] = [];
  for (const id of state.zones.battlefield) {
    const aura = state.cards[id];
    if (!aura || aura.attachedTo !== landInstanceId || isPhasedOut(aura) || aura.faceDown) continue;
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    const n = aura.card.name.toLowerCase();
    if (n === 'wild growth') {
      out.push('G');
    } else if (n === 'utopia sprawl') {
      const chosen = (getInternalTagValue(aura, 'chosen_color') ?? 'G').toUpperCase();
      const color: ManaColor =
        chosen === 'W' || chosen === 'U' || chosen === 'B' || chosen === 'R' || chosen === 'G'
          ? chosen
          : 'G';
      out.push(color);
    }
  }
  return out;
}

interface ManaBoardContext {
  hasChromaticLantern: boolean;
  hasJaheira: boolean;
  hasRagost: boolean;
  hasNightOfTheSweetsRevenge: boolean;
  hasCreatureAnyColorGrantor: boolean;
  hasCreatureGreenGrantor: boolean;
  hasKatilda: boolean;
  hasSpringleafParade: boolean;
  hasGalazethPrismari: boolean;
  hasMmmenon: boolean;
  hasLandAnyColorGrantor: boolean;
  hasOppDranaAndLinvala: boolean;
  hasActiveOppGrandAbolisher: boolean;
  esikaFrontInstanceId: string | null;
  attachedLandBonusByHost: Map<string, ManaColor[]> | null;
}

function buildManaBoardContext(
  state: GameState,
  playerId: string,
  layerMap?: Record<string, ComputedCardCharacteristics> | null
): ManaBoardContext {
  let hasChromaticLantern = false;
  let hasJaheira = false;
  let hasRagost = false;
  let hasNightOfTheSweetsRevenge = false;
  let hasCreatureAnyColorGrantor = false;
  let hasCreatureGreenGrantor = false;
  let hasKatilda = false;
  let hasSpringleafParade = false;
  let hasGalazethPrismari = false;
  let hasMmmenon = false;
  let hasLandAnyColorGrantor = false;
  let hasOppDranaAndLinvala = false;
  let hasActiveOppGrandAbolisher = false;
  let esikaFrontInstanceId: string | null = null;
  let attachedLandBonusByHost: Map<string, ManaColor[]> | null = null;

  const activeTurnPlayerId = state.players[state.activePlayerIndex]?.id;
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const id = bf[i];
    const c = cards[id];
    if (!c || isPhasedOut(c) || c.faceDown) continue;
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    const cn = c.card.name.trim().toLowerCase();
    const activeNameLow = layerMap?.[id]?.activeName ? layerMap[id].activeName.trim().toLowerCase() : cn;
    if (c.controllerId === playerId) {
      if (cn === 'chromatic lantern') hasChromaticLantern = true;
      else if (cn === 'jaheira, friend of the forest') hasJaheira = true;
      else if (cn === 'ragost, deft gastronaut') hasRagost = true;
      else if (cn === "night of the sweets' revenge") hasNightOfTheSweetsRevenge = true;
      else if (
        cn === 'cryptolith rite' ||
        cn === 'enduring vitality' ||
        cn === 'elven chorus' ||
        cn === 'inga and esika'
      ) {
        hasCreatureAnyColorGrantor = true;
      } else if (cn === 'citanul hierophants') {
        hasCreatureGreenGrantor = true;
      } else if (cn === 'katilda, dawnhart prime') {
        hasKatilda = true;
      } else if (cn === 'springleaf parade' || cn === 'insidious roots') {
        hasSpringleafParade = true;
      } else if (cn === 'galazeth prismari') {
        hasGalazethPrismari = true;
      } else if (cn === "mm'menon, the right hand") {
        hasMmmenon = true;
      } else if (cn === 'wrenn and realmbreaker' || cn === 'dune chanter' || cn === 'chromatic lantern') {
        hasLandAnyColorGrantor = true;
      } else if (
        (cn === 'esika, god of the tree' || cn.startsWith('esika, god of the tree //')) &&
        (c.activeFaceIndex ?? 0) === 0
      ) {
        esikaFrontInstanceId = id;
      } else {
        // Generic `v4:static:ability:grant_mana_ability` permanent check
        const oLow = getActiveFaceOracleText(c).toLowerCase();
        if (oLow.includes('have "{t}: add one mana of any color')) {
          if (oLow.includes('lands you control have')) hasLandAnyColorGrantor = true;
          else if (oLow.includes('creature tokens you control have')) hasSpringleafParade = true;
          else if (oLow.includes('creatures you control have')) hasCreatureAnyColorGrantor = true;
        } else if (oLow.includes('creatures you control have "{t}: add {g}')) {
          hasCreatureGreenGrantor = true;
        }
      }
    } else {
      if (activeNameLow === 'drana and linvala') {
        hasOppDranaAndLinvala = true;
      } else if (activeNameLow === 'grand abolisher' && activeTurnPlayerId === c.controllerId) {
        hasActiveOppGrandAbolisher = true;
      }
    }
    if (c.attachedTo) {
      if (cn === 'wild growth') {
        if (!attachedLandBonusByHost) attachedLandBonusByHost = new Map();
        const list = attachedLandBonusByHost.get(c.attachedTo);
        if (list) list.push('G');
        else attachedLandBonusByHost.set(c.attachedTo, ['G']);
      } else if (cn === 'utopia sprawl') {
        const chosen = (getInternalTagValue(c, 'chosen_color') ?? 'G').toUpperCase();
        const color: ManaColor =
          chosen === 'W' || chosen === 'U' || chosen === 'B' || chosen === 'R' || chosen === 'G'
            ? chosen
            : 'G';
        if (!attachedLandBonusByHost) attachedLandBonusByHost = new Map();
        const list = attachedLandBonusByHost.get(c.attachedTo);
        if (list) list.push(color);
        else attachedLandBonusByHost.set(c.attachedTo, [color]);
      }
    }
  }

  return {
    hasChromaticLantern,
    hasJaheira,
    hasRagost,
    hasNightOfTheSweetsRevenge,
    hasCreatureAnyColorGrantor,
    hasCreatureGreenGrantor,
    hasKatilda,
    hasSpringleafParade,
    hasGalazethPrismari,
    hasMmmenon,
    hasLandAnyColorGrantor,
    hasOppDranaAndLinvala,
    hasActiveOppGrandAbolisher,
    esikaFrontInstanceId,
    attachedLandBonusByHost,
  };
}

/** Count active High Tide effects on the current turn (`__high_tide_turn:<turnNumber>`). */
export function getActiveHighTideCount(state: GameState): number {
  const turnStr = String(state.turnNumber);
  let count = 0;
  const cards = state.cards;
  for (const id in cards) {
    const inst = cards[id];
    if (!inst.notes || !inst.notes.includes('__high_tide_turn:')) continue;
    const val = getInternalTagValue(inst, 'high_tide_turn');
    if (val === turnStr) {
      count += 1;
    } else if (val && val.startsWith(`${turnStr}:`)) {
      const n = parseInt(val.slice(turnStr.length + 1), 10);
      if (!Number.isNaN(n) && n > 0) count += n;
    }
  }
  return count;
}

/**
 * Inspect whether a battlefield permanent can currently be tapped for mana by `playerId`,
 * and what mana it produces. Uses `getEffectiveKeywords` so Equipment Haste (Greaves/Boots) works!
 */
export function getManaSourceInfo(
  state: GameState,
  instance: CardInstance,
  playerId: string,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null,
  precomputedHighTideCount?: number,
  precomputedManaBoardCtx?: ManaBoardContext
): ManaSourceInfo | null {
  if (instance.zone !== 'battlefield') return null;
  if (instance.controllerId !== playerId) return null;
  if (instance.tapped) return null;
  if (isPhasedOut(instance)) return null;

  // Evaluate CR 613 Layer 4/6 effects whenever layer effects or ability removal are on board
  const resolvedBoardLayerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state, instance.instanceId) || boardMayHaveAbilityRemoval(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const layerChars = resolvedBoardLayerMap?.[instance.instanceId] ?? null;

  const isLandCard = layerChars ? layerChars.isLand : isActiveLand(instance);
  const isCreatureCardEarly = layerChars
    ? layerChars.isCreature ||
      (instance.basePowerOverride !== undefined && instance.baseToughnessOverride !== undefined)
    : isActiveCreature(instance, state.turnNumber);
  const isArtifactCardEarly = layerChars ? layerChars.isArtifact : isActiveArtifact(instance);
  const isEnchantmentCardEarly = layerChars ? layerChars.isEnchantment : isActiveEnchantment(instance);

  // Enforce Drana and Linvala ("Activated abilities of creatures your opponents control can't be activated" — INCLUDES mana abilities!)
  // and Grand Abolisher ("During your turn, opponents can't activate abilities of artifacts, creatures, or enchantments" — INCLUDES mana abilities!)
  if (isCreatureCardEarly || isArtifactCardEarly || isEnchantmentCardEarly) {
    if (precomputedManaBoardCtx) {
      if (precomputedManaBoardCtx.hasOppDranaAndLinvala && isCreatureCardEarly) {
        return null;
      }
      if (precomputedManaBoardCtx.hasActiveOppGrandAbolisher) {
        return null;
      }
    } else {
      const activeTurnPlayerId = state.players[state.activePlayerIndex]?.id;
      for (const bfId of state.zones.battlefield) {
        const p = state.cards[bfId];
        if (!p || isPhasedOut(p) || p.faceDown || p.controllerId === playerId) continue;
        if (resolvedBoardLayerMap?.[bfId]?.abilitiesRemoved) continue;
        const pName = (resolvedBoardLayerMap?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase();
        if (pName === 'drana and linvala' && isCreatureCardEarly) {
          return null;
        }
        if (pName === 'grand abolisher' && activeTurnPlayerId === p.controllerId) {
          return null;
        }
      }
    }
  }
  const effectiveTypeLineLower = (layerChars?.typeLine ?? getActiveFaceTypeLine(instance)).toLowerCase();
  const isIslandLand =
    isLandCard &&
    ((layerChars?.subtypes ?? []).some((s) => s.toLowerCase() === 'island') ||
      /\bisland\b/i.test(effectiveTypeLineLower));
  const isSwampLand =
    isLandCard &&
    ((layerChars?.subtypes ?? []).some((s) => s.toLowerCase() === 'swamp') ||
      /\bswamp\b/i.test(effectiveTypeLineLower));

  const applyHighTideIfIsland = (info: ManaSourceInfo | null): ManaSourceInfo | null => {
    if (!info) return null;
    let res = info;
    if (isIslandLand) {
      const htCount =
        precomputedHighTideCount !== undefined ? precomputedHighTideCount : getActiveHighTideCount(state);
      if (htCount > 0) {
        if (res.colors.length === 1 && res.colors[0] === 'U' && !res.producesMultiBundle) {
          res = { ...res, amount: res.amount + htCount };
        } else {
          res = {
            ...res,
            highTideBonusBlue: (res.highTideBonusBlue ?? 0) + htCount,
          };
        }
      }
    }
    if (isSwampLand) {
      // Crypt Ghast: "Whenever you tap a Swamp for mana, add an additional {B}."
      let ghastCount = 0;
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== playerId) continue;
        if (resolvedBoardLayerMap?.[bfId]?.abilitiesRemoved) continue;
        if ((resolvedBoardLayerMap?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase() === 'crypt ghast') {
          ghastCount += 1;
        }
      }
      if (ghastCount > 0) {
        if (res.colors.length === 1 && res.colors[0] === 'B' && !res.producesMultiBundle) {
          res = { ...res, amount: res.amount + ghastCount };
        } else {
          const extraBs: ManaColor[] = Array(ghastCount).fill('B');
          res = {
            ...res,
            bonusMana: [...(res.bonusMana ?? []), ...extraBs],
          };
        }
      }
    }
    if (isLandCard) {
      const auraBonus = precomputedManaBoardCtx
        ? precomputedManaBoardCtx.attachedLandBonusByHost?.get(instance.instanceId) ?? []
        : getAttachedLandAuraBonusMana(state, instance.instanceId, resolvedBoardLayerMap);
      if (auraBonus.length > 0) {
        const remainingBonus: ManaColor[] = [];
        let extraSameColor = 0;
        for (const c of auraBonus) {
          if (res.colors.length === 1 && res.colors[0] === c && !res.producesMultiBundle) {
            extraSameColor += 1;
          } else {
            remainingBonus.push(c);
          }
        }
        if (extraSameColor > 0 || remainingBonus.length > 0) {
          res = {
            ...res,
            amount: res.amount + extraSameColor,
            bonusMana:
              remainingBonus.length > 0 ? [...(res.bonusMana ?? []), ...remainingBonus] : res.bonusMana,
          };
        }
      }
    }
    return res;
  };

  // Helper: union CR 613 Layer 4/6 granted mana (Urborg -> B, Yavimaya -> G, Dryad -> WUBRG, Chromatic Lantern, Ashaya -> G)
  // Uses `layerChars.layerGrantedMana` strictly so non-mana permanents whose Scryfall `producedMana` reflects
  // created Treasure tokens (e.g. Smothering Tithe, Storm-Kiln Artist) never become tap-for-mana sources!
  const withLayerMana = (info: ManaSourceInfo | null): ManaSourceInfo | null => {
    const granted = layerChars?.layerGrantedMana;
    if (!granted || granted.length === 0) return info;
    if (!info) {
      const unique = Array.from(new Set(granted));
      return {
        instanceId: instance.instanceId,
        colors: unique,
        amount: 1,
        anyColor: unique.filter((c) => c !== 'C').length >= 5,
        requiresGenericInput: 0,
        priority: 15,
      };
    }
    const extraColors = granted.filter((c) => !info.colors.includes(c));
    if (extraColors.length === 0) return info;
    const mergedColors = Array.from(new Set([...info.colors, ...extraColors]));
    const preserveBaseColors =
      info.baseColors ??
      (info.amount > 1 || info.producesMultiBundle || info.painDamage ? [...info.colors] : undefined);
    return {
      ...info,
      colors: mergedColors,
      baseColors: preserveBaseColors,
      anyColor: info.anyColor || mergedColors.filter((c) => c !== 'C').length >= 5,
    };
  };

  const isCreatureCard = isCreatureCardEarly;
  if (isCreatureCard && instance.summoningSick) {
    const effectiveKeywords = layerChars
      ? layerChars.keywords
      : getEffectiveKeywords(state, instance.instanceId, resolvedBoardLayerMap, precomputedManaBoardCtx);
    if (!hasKeyword(effectiveKeywords, 'haste')) {
      return null;
    }
  }

  // If Layer 4/6 stripped abilities (e.g. Blood Moon on nonbasic lands, Humility on Llanowar Elves):
  // ONLY intrinsic basic-land-subtype mana from `layerChars.producedMana` remains!
  if (layerChars?.abilitiesRemoved) {
    if (layerChars.producedMana.length > 0) {
      const unique = Array.from(new Set(layerChars.producedMana));
      return applyHighTideIfIsland({
        instanceId: instance.instanceId,
        colors: unique,
        amount: 1,
        anyColor: unique.filter((c) => c !== 'C').length >= 5,
        requiresGenericInput: 0,
        priority: 12,
      });
    }
    return null;
  }

  const baseInfo = getPrintedManaSourceInfo(state, instance, playerId, layerChars, resolvedBoardLayerMap);
  let afterLayer = withLayerMana(baseInfo);

  // Drana and Linvala: "Drana and Linvala has all activated abilities of all creatures your opponents control."
  // Borrow opponent creatures' {T} mana abilities (e.g. Llanowar Elves, Birds of Paradise) cleanly!
  if (
    !instance.faceDown &&
    !layerChars?.abilitiesRemoved &&
    (layerChars?.activeName ?? instance.card.name).trim().toLowerCase() === 'drana and linvala'
  ) {
    const borrowedColors: ManaColor[] = [];
    let borrowedAmount = 1;
    let borrowedAnyColor = false;
    for (const bfId of state.zones.battlefield) {
      const opp = state.cards[bfId];
      if (!opp || isPhasedOut(opp) || opp.faceDown || opp.controllerId === playerId) continue;
      const oppChars = resolvedBoardLayerMap?.[bfId] ?? null;
      if (oppChars?.abilitiesRemoved) continue;
      const oppIsCrea = oppChars ? oppChars.isCreature : isActiveCreature(opp, state.turnNumber);
      if (!oppIsCrea) continue;
      const oppPrinted = getPrintedManaSourceInfo(state, opp, opp.controllerId, oppChars, resolvedBoardLayerMap);
      if (!oppPrinted || oppPrinted.requiresGenericInput > 0 || (oppPrinted.requiresColoredInput?.length ?? 0) > 0) continue;
      for (const c of oppPrinted.colors) {
        if (!borrowedColors.includes(c)) borrowedColors.push(c);
      }
      if (oppPrinted.amount > borrowedAmount) borrowedAmount = oppPrinted.amount;
      if (oppPrinted.anyColor) borrowedAnyColor = true;
    }
    if (borrowedColors.length > 0) {
      if (!afterLayer) {
        afterLayer = {
          instanceId: instance.instanceId,
          colors: borrowedColors,
          amount: borrowedAmount,
          anyColor: borrowedAnyColor || borrowedColors.filter((c) => c !== 'C').length >= 5,
          requiresGenericInput: 0,
          priority: 35,
        };
      } else {
        const merged = Array.from(new Set([...afterLayer.colors, ...borrowedColors]));
        afterLayer = {
          ...afterLayer,
          colors: merged,
          amount: Math.max(afterLayer.amount, borrowedAmount),
          anyColor: afterLayer.anyColor || borrowedAnyColor || merged.filter((c) => c !== 'C').length >= 5,
        };
      }
    }
  }

  // Reuse the resolved board layer map computed above so Jaheira/Enduring Vitality/Chromatic Lantern stay Layer-6-accurate!
  const getBoardLayerMap = () => resolvedBoardLayerMap;

  // Chromatic Lantern / Wrenn and Realmbreaker / Dune Chanter grant lands "{T}: Add one mana of any color"
  if (isLandCard) {
    const hasChromaticLantern = precomputedManaBoardCtx
      ? precomputedManaBoardCtx.hasChromaticLantern || precomputedManaBoardCtx.hasLandAnyColorGrantor
      : state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.faceDown || c.controllerId !== playerId) return false;
          if (getBoardLayerMap()?.[id]?.abilitiesRemoved) return false;
          const cn = c.card.name.trim().toLowerCase();
          if (cn === 'chromatic lantern' || cn === 'wrenn and realmbreaker' || cn === 'dune chanter') return true;
          const oLow = getActiveFaceOracleText(c).toLowerCase();
          return oLow.includes('lands you control have "{t}: add one mana of any color');
        });
    if (hasChromaticLantern) {
      if (!afterLayer) {
        return applyHighTideIfIsland({
          instanceId: instance.instanceId,
          colors: ['W', 'U', 'B', 'R', 'G'],
          amount: 1,
          anyColor: true,
          requiresGenericInput: 0,
          priority: 25,
        });
      }
      const mergedColors = Array.from(new Set([...afterLayer.colors, ...WUBRG_COLORS]));
      const preserveBase =
        afterLayer.baseColors ??
        (afterLayer.amount > 1 || afterLayer.producesMultiBundle || afterLayer.painDamage
          ? [...afterLayer.colors]
          : undefined);
      return applyHighTideIfIsland({
        ...afterLayer,
        colors: mergedColors,
        baseColors: preserveBase,
        anyColor: true,
      });
    }
  }

  // Creature mana-granting permanents (Springleaf Parade / Insidious Roots for creature tokens; Cryptolith Rite / Enduring Vitality / Elven Chorus / Inga and Esika for all creatures; Paradise Mantle for equipped creature; Esika front face for other legendary creatures)
  if (isCreatureCard) {
    let grantsAnyColorToCreature = false;
    let grantsGreenToCreature = false;
    const isLegCreature = isActiveLegendary(instance);
    if (precomputedManaBoardCtx) {
      grantsAnyColorToCreature =
        precomputedManaBoardCtx.hasCreatureAnyColorGrantor ||
        (precomputedManaBoardCtx.hasSpringleafParade && instance.isToken) ||
        Boolean(
          isLegCreature &&
            precomputedManaBoardCtx.esikaFrontInstanceId &&
            precomputedManaBoardCtx.esikaFrontInstanceId !== instance.instanceId
        );
      grantsGreenToCreature = precomputedManaBoardCtx.hasCreatureGreenGrantor;
    } else {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.faceDown || c.controllerId !== playerId) continue;
        if (getBoardLayerMap()?.[id]?.abilitiesRemoved) continue;
        const cn = c.card.name.trim().toLowerCase();
        if (
          cn === 'cryptolith rite' ||
          cn === 'enduring vitality' ||
          cn === 'elven chorus' ||
          cn === 'inga and esika'
        ) {
          grantsAnyColorToCreature = true;
          break;
        }
        if (cn === 'citanul hierophants') {
          grantsGreenToCreature = true;
        }
        if ((cn === 'springleaf parade' || cn === 'insidious roots') && instance.isToken) {
          grantsAnyColorToCreature = true;
          break;
        }
        if (
          isLegCreature &&
          id !== instance.instanceId &&
          (cn === 'esika, god of the tree' || cn.startsWith('esika, god of the tree //')) &&
          (c.activeFaceIndex ?? 0) === 0
        ) {
          grantsAnyColorToCreature = true;
          break;
        }
        const oLow = getActiveFaceOracleText(c).toLowerCase();
        if (oLow.includes('creatures you control have "{t}: add one mana of any color')) {
          grantsAnyColorToCreature = true;
          break;
        }
        if (instance.isToken && oLow.includes('creature tokens you control have "{t}: add one mana of any color')) {
          grantsAnyColorToCreature = true;
          break;
        }
        if (oLow.includes('creatures you control have "{t}: add {g}')) {
          grantsGreenToCreature = true;
        }
      }
    }
    // Equipment/Aura granting mana to attached creature (Paradise Mantle, Multiclass Baldric, etc.)
    if (!grantsAnyColorToCreature) {
      for (const id of state.zones.battlefield) {
        const eq = state.cards[id];
        if (!eq || isPhasedOut(eq) || eq.faceDown || eq.attachedTo !== instance.instanceId) continue;
        if (getBoardLayerMap()?.[id]?.abilitiesRemoved) continue;
        const eqName = eq.card.name.trim().toLowerCase();
        if (
          eqName === 'paradise mantle' ||
          getActiveFaceOracleText(eq).toLowerCase().includes('equipped creature has "{t}: add one mana of any color')
        ) {
          grantsAnyColorToCreature = true;
          break;
        }
      }
    }
    if (grantsAnyColorToCreature) {
      if (!afterLayer) {
        return applyHighTideIfIsland({
          instanceId: instance.instanceId,
          colors: ['W', 'U', 'B', 'R', 'G'],
          amount: 1,
          anyColor: true,
          requiresGenericInput: 0,
          priority: 36,
        });
      }
      const mergedColors = Array.from(new Set([...afterLayer.colors, ...WUBRG_COLORS]));
      const preserveBase =
        afterLayer.baseColors ??
        (afterLayer.amount > 1 ||
        afterLayer.producesMultiBundle ||
        afterLayer.painDamage ||
        afterLayer.requiresGenericInput > 0 ||
        (afterLayer.requiresColoredInput?.length ?? 0) > 0
          ? [...afterLayer.colors]
          : undefined);
      return applyHighTideIfIsland({
        ...afterLayer,
        colors: mergedColors,
        baseColors: preserveBase,
        anyColor: true,
      });
    }
    if (grantsGreenToCreature) {
      if (!afterLayer) {
        afterLayer = {
          instanceId: instance.instanceId,
          colors: ['G'],
          amount: 1,
          anyColor: false,
          requiresGenericInput: 0,
          priority: 36,
        };
      } else if (!afterLayer.colors.includes('G')) {
        const mergedColors: ManaColor[] = Array.from(new Set([...afterLayer.colors, 'G']));
        const preserveBase =
          afterLayer.baseColors ??
          (afterLayer.amount > 1 ||
          afterLayer.producesMultiBundle ||
          afterLayer.painDamage ||
          afterLayer.requiresGenericInput > 0 ||
          (afterLayer.requiresColoredInput?.length ?? 0) > 0
            ? [...afterLayer.colors]
            : undefined);
        afterLayer = {
          ...afterLayer,
          colors: mergedColors,
          baseColors: preserveBase,
        };
      }
    }
    // Katilda, Dawnhart Prime: Human creatures you control have "{T}: Add one mana of any of this creature's colors."
    const hasKatildaGrant = precomputedManaBoardCtx
      ? precomputedManaBoardCtx.hasKatilda
      : state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.faceDown || c.controllerId !== playerId) return false;
          if (getBoardLayerMap()?.[id]?.abilitiesRemoved) return false;
          return c.card.name.trim().toLowerCase() === 'katilda, dawnhart prime';
        });
    if (
      hasKatildaGrant &&
      !instance.faceDown &&
      hasBattlefieldCreatureSubtype(state, instance, 'human', resolvedBoardLayerMap)
    ) {
      // CR 702.114a: Devoid creatures are colorless even before/without Layer 5 evaluation.
      const isDevoid =
        hasKeyword(layerChars?.keywords ?? instance.card.keywords ?? [], 'devoid') ||
        /\bdevoid\b/i.test(getActiveFaceOracleText(instance));
      const activeFaceColors =
        instance.activeFaceIndex !== undefined &&
        instance.card.cardFaces?.[instance.activeFaceIndex]?.colors
          ? instance.card.cardFaces[instance.activeFaceIndex]!.colors!
          : instance.card.colors;
      const rawColors = isDevoid ? [] : (layerChars?.colors ?? activeFaceColors);
      const katildaColors = Array.from(
        new Set(rawColors.filter((c): c is ManaColor => WUBRG_COLORS.includes(c)))
      );
      if (katildaColors.length > 0) {
        const katildaInfo: ManaSourceInfo = {
          instanceId: instance.instanceId,
          colors: katildaColors,
          amount: 1,
          anyColor: katildaColors.length >= 5,
          requiresGenericInput: 0,
          priority: 36,
        };
        if (!afterLayer) {
          afterLayer = katildaInfo;
        } else if (afterLayer.spendRestriction) {
          // Existing mana ability is spend-restricted (e.g. The Emperor of Palamecia):
          // expose Katilda's unrestricted "{T}: Add one mana of any of this creature's colors" as `unrestrictedFallback`!
          const prevFb = afterLayer.unrestrictedFallback;
          const mergedFb: ManaSourceInfo = prevFb
            ? {
                ...prevFb,
                colors: Array.from(new Set([...prevFb.colors, ...katildaColors])),
                anyColor:
                  prevFb.anyColor ||
                  Array.from(new Set([...prevFb.colors, ...katildaColors])).filter((c) => c !== 'C').length >= 5,
              }
            : katildaInfo;
          afterLayer = {
            ...afterLayer,
            unrestrictedFallback: mergedFb,
          };
        } else {
          const extra = katildaColors.filter((c) => !afterLayer!.colors.includes(c));
          if (extra.length > 0) {
            const mergedColors = Array.from(new Set([...afterLayer.colors, ...katildaColors]));
            const preserveBase =
              afterLayer.baseColors ??
              (afterLayer.amount > 1 ||
              afterLayer.producesMultiBundle ||
              afterLayer.painDamage ||
              afterLayer.requiresGenericInput > 0 ||
              (afterLayer.requiresColoredInput?.length ?? 0) > 0
                ? [...afterLayer.colors]
                : undefined);
            afterLayer = {
              ...afterLayer,
              colors: mergedColors,
              baseColors: preserveBase,
              anyColor: afterLayer.anyColor || mergedColors.filter((c) => c !== 'C').length >= 5,
            };
          }
        }
      }
    }
  }

  // Jaheira, Friend of the Forest ("Tokens you control have '{T}: Add {G}.'")
  // Night of the Sweets' Revenge ("Foods you control have '{T}: Add {G}.'")
  let grantsGreenToPermanent = false;
  if (precomputedManaBoardCtx) {
    if (instance.isToken && precomputedManaBoardCtx.hasJaheira) {
      grantsGreenToPermanent = true;
    } else if (precomputedManaBoardCtx.hasNightOfTheSweetsRevenge) {
      const instTypeLowerForGrant = (layerChars?.typeLine ?? getActiveFaceTypeLine(instance)).toLowerCase();
      if (
        instTypeLowerForGrant.includes('food') ||
        (precomputedManaBoardCtx.hasRagost && instTypeLowerForGrant.includes('artifact'))
      ) {
        grantsGreenToPermanent = true;
      }
    }
  } else {
    const instTypeLowerForGrant = (layerChars?.typeLine ?? getActiveFaceTypeLine(instance)).toLowerCase();
    const isFoodArtifact =
      instTypeLowerForGrant.includes('food') ||
      (instTypeLowerForGrant.includes('artifact') &&
        state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          return Boolean(
            c &&
              !isPhasedOut(c) &&
              !c.faceDown &&
              !resolvedBoardLayerMap?.[id]?.abilitiesRemoved &&
              c.controllerId === playerId &&
              c.card.name.toLowerCase() === 'ragost, deft gastronaut'
          );
        }));
    if (instance.isToken || isFoodArtifact) {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.faceDown || c.controllerId !== playerId) continue;
        if (resolvedBoardLayerMap?.[id]?.abilitiesRemoved) continue;
        const cn = c.card.name.trim().toLowerCase();
        if (instance.isToken && cn === 'jaheira, friend of the forest') {
          grantsGreenToPermanent = true;
          break;
        }
        if (isFoodArtifact && cn === "night of the sweets' revenge") {
          grantsGreenToPermanent = true;
          break;
        }
      }
    }
  }
  if (grantsGreenToPermanent) {
    if (!afterLayer) {
      afterLayer = {
        instanceId: instance.instanceId,
        colors: ['G'],
        amount: 1,
        anyColor: false,
        requiresGenericInput: 0,
        priority: isCreatureCard ? 36 : 33,
      };
    } else if (!afterLayer.colors.includes('G')) {
      const mergedColors: ManaColor[] = Array.from(new Set([...afterLayer.colors, 'G']));
      const preserveBase =
        afterLayer.baseColors ??
        (afterLayer.amount > 1 || afterLayer.producesMultiBundle || afterLayer.painDamage
          ? [...afterLayer.colors]
          : undefined);
      afterLayer = {
        ...afterLayer,
        colors: mergedColors,
        baseColors: preserveBase,
      };
    }
  }

  // Galazeth Prismari ("Artifacts you control have '{T}: Add one mana of any color.'") & Mm'menon ("Artifacts you control have '{T}: Add {U}.'")
  const isArtifactCard = layerChars ? layerChars.isArtifact : isActiveArtifact(instance);
  if (isArtifactCard) {
    const hasGalazeth = precomputedManaBoardCtx
      ? precomputedManaBoardCtx.hasGalazethPrismari
      : state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          return Boolean(
            c &&
              !isPhasedOut(c) &&
              !c.faceDown &&
              c.controllerId === playerId &&
              !resolvedBoardLayerMap?.[id]?.abilitiesRemoved &&
              c.card.name.toLowerCase() === 'galazeth prismari'
          );
        });
    if (hasGalazeth) {
      if (!afterLayer) {
        return applyHighTideIfIsland({
          instanceId: instance.instanceId,
          colors: ['W', 'U', 'B', 'R', 'G'],
          amount: 1,
          anyColor: true,
          requiresGenericInput: 0,
          spendRestriction: 'instant_or_sorcery',
          priority: 37,
        });
      }
      if (!afterLayer.anyColor || afterLayer.spendRestriction) {
        const mergedColors = Array.from(new Set([...afterLayer.colors, ...WUBRG_COLORS]));
        const preserveBase =
          afterLayer.baseColors ??
          (afterLayer.amount > 1 ||
          afterLayer.producesMultiBundle ||
          afterLayer.painDamage ||
          afterLayer.requiresGenericInput > 0 ||
          (afterLayer.requiresColoredInput?.length ?? 0) > 0
            ? [...afterLayer.colors]
            : undefined);
        return applyHighTideIfIsland({
          ...afterLayer,
          colors: mergedColors,
          baseColors: preserveBase,
          anyColor: true,
          spendRestriction: 'instant_or_sorcery',
          unrestrictedFallback: !afterLayer.spendRestriction ? afterLayer : afterLayer.unrestrictedFallback,
        });
      }
      return applyHighTideIfIsland(afterLayer);
    }
    const hasMmmenon = precomputedManaBoardCtx
      ? precomputedManaBoardCtx.hasMmmenon
      : state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          return Boolean(
            c &&
              !isPhasedOut(c) &&
              !c.faceDown &&
              c.controllerId === playerId &&
              !resolvedBoardLayerMap?.[id]?.abilitiesRemoved &&
              (c.card.name.toLowerCase() === "mm'menon, the right hand" ||
                getActiveFaceOracleText(c).toLowerCase().includes('artifacts you control have "{t}: add {u}'))
          );
        });
    if (hasMmmenon) {
      if (!afterLayer) {
        return applyHighTideIfIsland({
          instanceId: instance.instanceId,
          colors: ['U'],
          amount: 1,
          anyColor: false,
          requiresGenericInput: 0,
          spendRestriction: 'non_hand',
          priority: 37,
        });
      }
      if (!afterLayer.colors.includes('U')) {
        const mergedColors: ManaColor[] = Array.from(new Set([...afterLayer.colors, 'U']));
        const preserveBase =
          afterLayer.baseColors ??
          (afterLayer.amount > 1 ||
          afterLayer.producesMultiBundle ||
          afterLayer.painDamage ||
          afterLayer.requiresGenericInput > 0 ||
          (afterLayer.requiresColoredInput?.length ?? 0) > 0
            ? [...afterLayer.colors]
            : undefined);
        afterLayer = {
          ...afterLayer,
          colors: mergedColors,
          baseColors: preserveBase,
          spendRestriction: 'non_hand',
          unrestrictedFallback: !afterLayer.spendRestriction ? afterLayer : afterLayer.unrestrictedFallback,
        };
      }
    }
  }

  return applyHighTideIfIsland(afterLayer);
}

function lineCostHasSacrifice(line: string): boolean {
  const colonIdx = line.indexOf(':');
  if (colonIdx === -1) return false;
  return line.slice(0, colonIdx).toLowerCase().includes('sacrifice');
}

/** Reject lines whose activation cost requires extra mana pips (generic, colored, hybrid `{B/R}`, Phyrexian, twobrid, or `{X}`). */
function lineCostRequiresExtraMana(line: string): boolean {
  const colonIdx = line.indexOf(':');
  if (colonIdx === -1) return false;
  const costPart = line.slice(0, colonIdx);
  return /\{\d+\}|\{[WUBRGC]\}|\{[WUBRGC]\/[WUBRGC]\}|\{[WUBRGC]\/P\}|\{2\/[WUBRGC]\}|\{X\}/i.test(costPart);
}

/** Returns true when `{T}: Add ...` ONLY appears inside quoted granted ability text (e.g. Nexos, Cryptolith Rite). */
function isGrantedQuotedTapManaLine(line: string): boolean {
  if (!line.includes('"')) return false;
  const unquoted = line.replace(/"[^"]*"/g, '');
  return !/\{t\}[^:]*:\s*add\s+/i.test(unquoted);
}

/** Returns true when a mana ability has an unimplemented conditional activation or spend restriction. */
function isConditionalOrRestrictedMultiManaLine(line: string): boolean {
  if (/\bactivate\s+only\s+if\b|\bactivate\s+only\s+during\b/i.test(line)) return true;
  if (/\bspend\s+this\s+mana\s+only\b/i.test(line)) {
    return !parseSpendRestrictionFromLine(line);
  }
  return false;
}

function getPrintedManaSourceInfo(
  state: GameState,
  instance: CardInstance,
  playerId: string,
  layerChars: ReturnType<typeof evaluateCardCharacteristics> | null,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null,
  skipCloneRedirect = false
): ManaSourceInfo | null {
  // CR 708.2: Face-down permanents have NO printed mana abilities (external Layer-6 grantors still apply in getManaSourceInfo!).
  if (instance.faceDown) return null;
  // CR 707.2: Clones / temporary copies (e.g. Shifting Woodland copying Primeval Titan or Sol Ring) have the COPIED permanent's mana abilities, NOT the underlying card's!
  if (!skipCloneRedirect && (instance.counters['__sakashima_clone_active'] ?? 0) > 0) {
    const copySrcId = getInternalTagValue(instance, 'sakashima_copy_source_id');
    const copySrc = copySrcId ? state.cards[copySrcId] : undefined;
    if (copySrc) {
      const proxyInst: CardInstance = {
        ...instance,
        card: copySrc.card,
        activeFaceIndex: 0,
      };
      return getPrintedManaSourceInfo(state, proxyInst, playerId, layerChars, precomputedLayerMap, true);
    }
  }
  const typeLine = (layerChars?.typeLine ?? getActiveFaceTypeLine(instance)).toLowerCase();
  const nameLower = instance.card.name.toLowerCase();
  const oracle = getActiveFaceOracleText(instance);
  const isLandCard = layerChars ? layerChars.isLand : isActiveLand(instance);

  // Known staples with exact mana output
  if (nameLower === 'codsworth, handy helper') {
    return {
      instanceId: instance.instanceId,
      colors: ['W'],
      amount: 2,
      anyColor: false,
      requiresGenericInput: 0,
      spendRestriction: 'aura_or_equipment',
      priority: 37,
    };
  }
  if (nameLower === 'rivaz of the claw') {
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 2,
      anyColor: true,
      anyCombination: true,
      requiresGenericInput: 0,
      spendRestriction: 'dragon_creature',
      priority: 37,
    };
  }
  if (nameLower === 'helga, skittish seer') {
    const pow = Math.max(0, getEffectivePowerToughness(state, instance.instanceId, precomputedLayerMap)?.power ?? 0);
    if (pow <= 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: pow,
      anyColor: true,
      requiresGenericInput: 0,
      spendRestriction: 'creature_mv4_or_x',
      priority: 37,
    };
  }
  if (nameLower === 'troyan, gutsy explorer') {
    return {
      instanceId: instance.instanceId,
      colors: ['G', 'U'],
      amount: 2,
      anyColor: false,
      producesMultiBundle: ['G', 'U'],
      requiresGenericInput: 0,
      spendRestriction: 'mv5_or_x',
      priority: 37,
    };
  }
  if (
    nameLower === 'the emperor of palamecia' ||
    nameLower === 'the emperor of palamecia // the lord master of hell'
  ) {
    if ((instance.activeFaceIndex ?? 0) !== 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['U', 'R'],
      amount: 1,
      anyColor: false,
      requiresGenericInput: 0,
      spendRestriction: 'noncreature',
      priority: 37,
    };
  }
  if (
    nameLower === 'kolvori, god of kinship // the ringhart crest' ||
    nameLower === 'the ringhart crest'
  ) {
    if (nameLower !== 'the ringhart crest' && instance.activeFaceIndex !== 1) return null;
    const chosen = (getInternalTagValue(instance, 'chosen_type') ?? '').trim().toLowerCase();
    return {
      instanceId: instance.instanceId,
      colors: ['G'],
      amount: 1,
      anyColor: false,
      requiresGenericInput: 0,
      spendRestriction: `chosen_type_or_legendary_creature:${chosen}`,
      priority: 34,
    };
  }
  if (nameLower === 'fíli and kíli, joyous' || nameLower === 'fili and kili, joyous') {
    return {
      instanceId: instance.instanceId,
      colors: ['R'],
      amount: 2,
      anyColor: false,
      requiresGenericInput: 0,
      spendRestriction: 'dwarf_equipment_or_saga',
      priority: 37,
    };
  }
  if (nameLower === 'freya crescent') {
    return {
      instanceId: instance.instanceId,
      colors: ['R'],
      amount: 1,
      anyColor: false,
      requiresGenericInput: 0,
      spendRestriction: 'equipment_or_equip_ability',
      priority: 37,
    };
  }
  if (nameLower === 'dalakos, crafter of wonders') {
    return {
      instanceId: instance.instanceId,
      colors: ['C'],
      amount: 2,
      anyColor: false,
      requiresGenericInput: 0,
      spendRestriction: 'artifact_or_artifact_ability',
      priority: 37,
    };
  }
  if (nameLower === 'redshift, rocketeer chief') {
    const pow = Math.max(0, getEffectivePowerToughness(state, instance.instanceId, precomputedLayerMap)?.power ?? 0);
    if (pow <= 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: pow,
      anyColor: true,
      requiresGenericInput: 0,
      spendRestriction: 'activated_ability',
      priority: 37,
    };
  }
  if (nameLower === 'james, wandering dad' || nameLower === 'james, wandering dad // follow him') {
    if ((instance.activeFaceIndex ?? 0) !== 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['C'],
      amount: 2,
      anyColor: false,
      requiresGenericInput: 0,
      spendRestriction: 'activated_ability',
      priority: 37,
    };
  }

  if (nameLower === 'sol ring') {
    return {
      instanceId: instance.instanceId,
      colors: ['C'],
      amount: 2,
      anyColor: false,
      requiresGenericInput: 0,
      priority: 30,
    };
  }

  if (nameLower === 'ancient tomb') {
    return {
      instanceId: instance.instanceId,
      colors: ['C'],
      amount: 2,
      anyColor: false,
      requiresGenericInput: 0,
      painDamage: 2,
      priority: 40,
    };
  }

  if (nameLower === 'command tower' || nameLower === 'arcane signet') {
    const player = state.players.find((p) => p.id === playerId);
    const identity = getPlayerCommanderColorIdentity(state, player?.id ?? playerId);
    const colors: ManaColor[] = identity.length > 0 ? identity : ['W', 'U', 'B', 'R', 'G'];
    return {
      instanceId: instance.instanceId,
      colors,
      amount: 1,
      anyColor: colors.length >= 5,
      requiresGenericInput: 0,
      priority: isLandCard ? 20 : 35,
    };
  }

  if (nameLower === 'city of brass' || nameLower === 'mana confluence') {
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 1,
      anyColor: true,
      requiresGenericInput: 0,
      painDamage: 1,
      priority: 39,
    };
  }

  if (
    nameLower === 'chromatic lantern' ||
    nameLower === 'birds of paradise' ||
    nameLower === 'fellwar stone'
  ) {
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 1,
      anyColor: true,
      requiresGenericInput: 0,
      priority: isLandCard ? 22 : 38,
    };
  }

  if (
    nameLower === 'path of ancestry' ||
    nameLower === 'cavern of souls' ||
    nameLower === 'secluded courtyard' ||
    nameLower === 'unclaimed territory'
  ) {
    const identity = getPlayerCommanderColorIdentity(state, playerId);
    const colors: ManaColor[] = identity.length > 0 ? identity : ['W', 'U', 'B', 'R', 'G'];
    return {
      instanceId: instance.instanceId,
      colors: Array.from(new Set([...colors, 'C'] as ManaColor[])),
      amount: 1,
      anyColor: colors.length >= 5,
      requiresGenericInput: 0,
      priority: 21,
    };
  }

  if (nameLower === 'exotic orchard') {
    const oppColors = new Set<ManaColor>();
    for (const id of state.zones.battlefield) {
      const other = state.cards[id];
      if (!other || other.controllerId === playerId || isPhasedOut(other)) continue;
      const otl = other.card.typeLine.toLowerCase();
      if (!otl.includes('land')) continue;
      if (otl.includes('plains')) oppColors.add('W');
      if (otl.includes('island')) oppColors.add('U');
      if (otl.includes('swamp')) oppColors.add('B');
      if (otl.includes('mountain')) oppColors.add('R');
      if (otl.includes('forest')) oppColors.add('G');
      for (const c of other.card.producedMana ?? []) {
        if (c !== 'C') oppColors.add(c);
      }
      if (/add one mana of any color/i.test(other.card.oracleText ?? '')) {
        for (const c of WUBRG_COLORS) oppColors.add(c);
      }
    }
    const list = Array.from(oppColors);
    // In multiplayer/2P games use exact opponent land colors; in 1P Solo Goldfish fall back to commander identity
    const finalColors =
      list.length > 0
        ? list
        : state.players.length <= 1
        ? getPlayerCommanderColorIdentity(state, playerId)
        : [];
    if (finalColors.length === 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: finalColors,
      amount: 1,
      anyColor: finalColors.length >= 5,
      requiresGenericInput: 0,
      priority: 22,
    };
  }

  if (nameLower === 'reflecting pool') {
    const ownColors = new Set<ManaColor>();
    for (const id of state.zones.battlefield) {
      if (id === instance.instanceId) continue;
      const other = state.cards[id];
      if (!other || other.controllerId !== playerId || isPhasedOut(other)) continue;
      const otl = other.card.typeLine.toLowerCase();
      if (!otl.includes('land')) continue;
      if (otl.includes('plains')) ownColors.add('W');
      if (otl.includes('island')) ownColors.add('U');
      if (otl.includes('swamp')) ownColors.add('B');
      if (otl.includes('mountain')) ownColors.add('R');
      if (otl.includes('forest')) ownColors.add('G');
      for (const c of other.card.producedMana ?? []) {
        ownColors.add(c);
      }
      if (/add one mana of any color/i.test(other.card.oracleText ?? '')) {
        for (const c of WUBRG_COLORS) ownColors.add(c);
      }
    }
    const list = Array.from(ownColors);
    if (list.length === 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: list,
      amount: 1,
      anyColor: list.filter((c) => c !== 'C').length >= 5,
      requiresGenericInput: 0,
      priority: 23,
    };
  }

  if (nameLower === 'temple of the false god') {
    let landCount = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === playerId && c.card.typeLine.toLowerCase().includes('land')) {
        landCount++;
      }
    }
    if (landCount < 5) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['C'],
      amount: 2,
      anyColor: false,
      requiresGenericInput: 0,
      priority: 16,
    };
  }

  if (nameLower === 'mox opal') {
    let artCount = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === playerId && c.card.typeLine.toLowerCase().includes('artifact')) {
        artCount++;
      }
    }
    if (artCount < 3) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 1,
      anyColor: true,
      requiresGenericInput: 0,
      priority: 32,
    };
  }

  if (nameLower === 'mox amber') {
    const legColors = new Set<ManaColor>();
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
      const tl = c.card.typeLine.toLowerCase();
      if (tl.includes('legendary') && (tl.includes('creature') || tl.includes('planeswalker'))) {
        for (const col of c.card.colors) {
          if (col !== 'C') legColors.add(col);
        }
      }
    }
    const list = Array.from(legColors);
    if (list.length === 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: list,
      amount: 1,
      anyColor: list.length >= 5,
      requiresGenericInput: 0,
      priority: 32,
    };
  }

  if (nameLower === "gaea's cradle" || nameLower === 'circle of dreams druid') {
    let creatureCount = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === playerId && c.card.typeLine.toLowerCase().includes('creature')) {
        creatureCount++;
      }
    }
    if (creatureCount === 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['G'],
      amount: creatureCount,
      anyColor: false,
      requiresGenericInput: 0,
      priority: isLandCard ? 19 : 34,
    };
  }

  if (nameLower === 'priest of titania' || nameLower === 'elvish archdruid') {
    let elfCount = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c)) continue;
      if (nameLower === 'elvish archdruid' && c.controllerId !== playerId) continue;
      if (c.card.typeLine.toLowerCase().includes('elf')) elfCount++;
    }
    if (elfCount === 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['G'],
      amount: elfCount,
      anyColor: false,
      requiresGenericInput: 0,
      priority: 34,
    };
  }

  if (nameLower === 'sanctum weaver') {
    let enchCount = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === playerId && c.card.typeLine.toLowerCase().includes('enchantment')) {
        enchCount++;
      }
    }
    if (enchCount === 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: enchCount,
      anyColor: true,
      requiresGenericInput: 0,
      priority: 34,
    };
  }

  if (nameLower === 'bloom tender' || nameLower === 'faeburrow elder') {
    const colorsPresent = new Set<ManaColor>();
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
      for (const col of c.card.colors) {
        if (col !== 'C') colorsPresent.add(col);
      }
    }
    const bundle = Array.from(colorsPresent);
    if (bundle.length === 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: bundle,
      amount: bundle.length,
      anyColor: bundle.length >= 5,
      requiresGenericInput: 0,
      producesMultiBundle: bundle.length > 1 ? bundle : undefined,
      priority: 35,
    };
  }

  if (nameLower === 'shrine of the forsaken gods') {
    let landCount = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === playerId && isActiveLand(c)) {
        landCount++;
      }
    }
    return {
      instanceId: instance.instanceId,
      colors: ['C'],
      amount: landCount >= 7 ? 2 : 1,
      anyColor: false,
      requiresGenericInput: 0,
      priority: landCount >= 7 ? 16 : 12,
    };
  }

  if (nameLower === 'fanatic of rhonas') {
    let hasPower4 = false;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
      const pt = getEffectivePowerToughness(state, id, precomputedLayerMap);
      if (pt && pt.power >= 4) {
        hasPower4 = true;
        break;
      }
    }
    return {
      instanceId: instance.instanceId,
      colors: ['G'],
      amount: hasPower4 ? 4 : 1,
      anyColor: false,
      requiresGenericInput: 0,
      priority: hasPower4 ? 29 : 34,
    };
  }

  if (nameLower === 'marwyn, the nurturer') {
    const pt = getEffectivePowerToughness(state, instance.instanceId, precomputedLayerMap);
    const amt = Math.max(0, pt?.power ?? 1);
    if (amt <= 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['G'],
      amount: amt,
      anyColor: false,
      requiresGenericInput: 0,
      priority: 32,
    };
  }

  if (nameLower === "urza's saga") {
    // Chapter I grants "{T}: Add {C}" (and Urza's Saga enters with a lore counter).
    if ((instance.counters['lore'] ?? 0) >= 1 || instance.zone === 'battlefield') {
      return {
        instanceId: instance.instanceId,
        colors: ['C'],
        amount: 1,
        anyColor: false,
        requiresGenericInput: 0,
        priority: 12,
      };
    }
  }

  if (nameLower === 'cabal stronghold') {
    let basicSwamps = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
      const chars = precomputedLayerMap?.[id] ?? null;
      const tl = (chars?.typeLine ?? c.card.typeLine).toLowerCase();
      if (tl.includes('basic') && tl.includes('swamp')) basicSwamps++;
    }
    if (basicSwamps >= 4) {
      return {
        instanceId: instance.instanceId,
        colors: ['B'],
        amount: basicSwamps,
        anyColor: false,
        requiresGenericInput: 3,
        priority: 46,
      };
    }
    return {
      instanceId: instance.instanceId,
      colors: ['C'],
      amount: 1,
      anyColor: false,
      requiresGenericInput: 0,
      priority: 12,
    };
  }

  if (nameLower === 'ilysian caryatid') {
    let hasPower4 = false;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
      const pt = getEffectivePowerToughness(state, id, precomputedLayerMap);
      if (pt && pt.power >= 4) {
        hasPower4 = true;
        break;
      }
    }
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: hasPower4 ? 2 : 1,
      anyColor: true,
      requiresGenericInput: 0,
      priority: hasPower4 ? 30 : 35,
    };
  }

  if (nameLower === 'gwenna, eyes of gaea') {
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 2,
      anyColor: true,
      requiresGenericInput: 0,
      priority: 31,
    };
  }

  if (nameLower === 'three tree city') {
    const chosen = getInternalTagValue(instance, 'chosen_type');
    let count = 0;
    const isCreaMatching = (c: CardInstance, tribeLow: string): boolean => {
      const chars = precomputedLayerMap?.[c.instanceId];
      const isCrea = chars ? chars.isCreature : isActiveCreature(c, state.turnNumber);
      if (!isCrea) return false;
      return hasBattlefieldCreatureSubtype(state, c, tribeLow, precomputedLayerMap);
    };
    if (chosen) {
      const tribeLow = chosen.trim().toLowerCase();
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === playerId && isCreaMatching(c, tribeLow)) {
          count++;
        }
      }
    } else {
      const subCounts = new Map<string, number>();
      let allTypeCreatures = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
        const chars = precomputedLayerMap?.[id];
        const isCrea = chars ? chars.isCreature : isActiveCreature(c, state.turnNumber);
        if (!isCrea) continue;
        if (hasBattlefieldCreatureSubtype(state, c, '__all_creature_types_probe__', precomputedLayerMap)) {
          allTypeCreatures += 1;
          continue;
        }
        const subs = chars
          ? chars.subtypes.map((s) => s.toLowerCase())
          : c.faceDown
            ? []
            : (() => {
                const tl = getActiveFaceTypeLine(c);
                const dash = tl.indexOf('—');
                return dash === -1
                  ? []
                  : tl
                      .slice(dash + 1)
                      .split(/\s+/)
                      .map((s) => s.trim().toLowerCase())
                      .filter(Boolean);
              })();
        for (const s of subs) {
          subCounts.set(s, (subCounts.get(s) ?? 0) + 1);
        }
      }
      for (const v of subCounts.values()) {
        if (v > count) count = v;
      }
      count += allTypeCreatures;
    }
    if (count >= 3) {
      return {
        instanceId: instance.instanceId,
        colors: ['W', 'U', 'B', 'R', 'G'],
        amount: count,
        anyColor: true,
        requiresGenericInput: 2,
        fallbackColorlessTap: true,
        priority: 44,
      };
    }
    return {
      instanceId: instance.instanceId,
      colors: ['C'],
      amount: 1,
      anyColor: false,
      requiresGenericInput: 0,
      priority: 12,
    };
  }

  if (nameLower.startsWith('growing rites of itlimoc')) {
    if (instance.activeFaceIndex !== 1) return null;
    const itlimocLayerMap =
      precomputedLayerMap !== undefined
        ? precomputedLayerMap
        : hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
    let creatureCount = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
      const isCrea = itlimocLayerMap?.[id] ? itlimocLayerMap[id].isCreature : isActiveCreature(c, state.turnNumber);
      if (isCrea) {
        creatureCount++;
      }
    }
    return {
      instanceId: instance.instanceId,
      colors: ['G'],
      amount: Math.max(1, creatureCount),
      anyColor: false,
      requiresGenericInput: 0,
      priority: 19,
    };
  }
  if (nameLower === 'cabal coffers' || nameLower === 'magus of the coffers') {
    const coffersLayerMap =
      precomputedLayerMap !== undefined
        ? precomputedLayerMap
        : hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
    let swamps = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
      const chars = coffersLayerMap?.[id] ?? null;
      const tl = (chars?.typeLine ?? c.card.typeLine).toLowerCase();
      if (tl.includes('swamp')) swamps++;
    }
    if (swamps < 1) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['B'],
      amount: swamps,
      anyColor: false,
      requiresGenericInput: 2,
      priority: swamps >= 3 ? 46 : 60,
    };
  }

  // Nyx Lotus: "{T}: Choose a color. Add an amount of mana of that color equal to your devotion to that color."
  // CR 700.5 / CR 712.8e: Count normal, hybrid, and Phyrexian mana symbols on active faces of permanents you control!
  if (nameLower === 'nyx lotus') {
    const devByColor: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.faceDown || c.controllerId !== playerId) continue;
      const activeManaCost =
        c.card.cardFaces && c.card.cardFaces.length > 1
          ? (c.card.cardFaces[c.activeFaceIndex ?? 0]?.manaCost ?? '')
          : (c.activeFaceIndex ?? 0) === 1 && c.card.name.includes(' // ')
            ? (c.card.manaCost?.includes(' // ') ? c.card.manaCost.split(' // ')[1] ?? '' : '')
            : (c.card.manaCost ?? '');
      if (!activeManaCost) continue;
      const parsed = parseManaCost(activeManaCost);
      for (const col of WUBRG_COLORS) {
        devByColor[col] += parsed[col];
      }
      if (parsed.phyrexian) {
        for (const pCol of parsed.phyrexian) {
          if (WUBRG_COLORS.includes(pCol)) devByColor[pCol] += 1;
        }
      }
      if (parsed.hybrid) {
        for (const hyb of parsed.hybrid) {
          const seen = new Set<ManaColor>();
          for (const part of hyb.split('/')) {
            if ((WUBRG_COLORS as readonly string[]).includes(part) && !seen.has(part as ManaColor)) {
              seen.add(part as ManaColor);
              devByColor[part as ManaColor] += 1;
            }
          }
        }
      }
    }
    let bestDev = 0;
    for (const col of WUBRG_COLORS) {
      if (devByColor[col] > bestDev) bestDev = devByColor[col];
    }
    if (bestDev <= 0) return null;
    const bestCols = WUBRG_COLORS.filter((col) => devByColor[col] === bestDev);
    return {
      instanceId: instance.instanceId,
      colors: bestCols,
      amount: bestDev,
      anyColor: bestCols.length >= 5,
      requiresGenericInput: 0,
      priority: 31,
    };
  }

  // Multiversal Passage: "As this land enters, choose a basic land type... This land is the chosen type."
  if (nameLower === 'multiversal passage') {
    const chosenLand = (getInternalTagValue(instance, 'chosen_land_type') ?? '').toLowerCase();
    const landToColor: Record<string, ManaColor> = {
      plains: 'W',
      island: 'U',
      swamp: 'B',
      mountain: 'R',
      forest: 'G',
    };
    const col: ManaColor =
      landToColor[chosenLand] ??
      getPlayerCommanderColorIdentity(state, playerId).find((c) => c !== 'C') ??
      'G';
    return {
      instanceId: instance.instanceId,
      colors: [col],
      amount: 1,
      anyColor: false,
      requiresGenericInput: 0,
      priority: 12,
    };
  }

  // Chrome Mox: produces ONLY the imprinted card's colors (returns null when nothing is imprinted — NEVER free WUBRG!)
  if (nameLower === 'chrome mox') {
    const imprintedTag = getInternalTagValue(instance, 'imprinted_colors');
    if (!imprintedTag) return null;
    const cols = imprintedTag
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s): s is ManaColor => (WUBRG_COLORS as readonly string[]).includes(s));
    if (cols.length === 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: cols,
      amount: 1,
      anyColor: cols.length >= 5,
      requiresGenericInput: 0,
      priority: 32,
    };
  }

  // Jenson Carthalion, Druid Exile ("{5}, {T}: Add {W}{U}{B}{R}{G}") & Codie, Vociferous Codex ("{4}, {T}: Add {W}{U}{B}{R}{G}")
  if (nameLower === 'jenson carthalion, druid exile' || nameLower === 'codie, vociferous codex') {
    const genericIn = nameLower.startsWith('codie') ? 4 : 5;
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 5,
      anyColor: false,
      requiresGenericInput: genericIn,
      producesMultiBundle: ['W', 'U', 'B', 'R', 'G'],
      priority: 52,
    };
  }

  // Loot, the Pathfinder: "Exhaust — {G}, {T}: Add three mana of any one color."
  if (nameLower === 'loot, the pathfinder') {
    if (getInternalTagValue(instance, 'exhaust_mana_used') === '1') return null;
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 3,
      anyColor: true,
      requiresGenericInput: 0,
      requiresColoredInput: ['G'],
      priority: 45,
    };
  }

  // Arcum's Astrolabe ("{1}, {T}: Add one mana of any color.") & Orb of Dragonkind ("{1}, {T}: Add two mana in any combination of colors.")
  if (nameLower === "arcum's astrolabe") {
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 1,
      anyColor: true,
      requiresGenericInput: 1,
      priority: 48,
    };
  }
  if (nameLower === 'orb of dragonkind') {
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 2,
      anyColor: true,
      anyCombination: true,
      requiresGenericInput: 1,
      priority: 46,
    };
  }

  // Selvala, Heart of the Wilds: "{G}, {T}: Add X mana in any combination of colors, where X is the greatest power among creatures you control."
  if (nameLower === 'selvala, heart of the wilds') {
    let maxPower = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
      const isCrea = precomputedLayerMap?.[id]
        ? precomputedLayerMap[id].isCreature
        : isActiveCreature(c, state.turnNumber);
      if (!isCrea) continue;
      const pt = getEffectivePowerToughness(state, id, precomputedLayerMap);
      if (pt && pt.power > maxPower) maxPower = pt.power;
    }
    if (maxPower <= 0) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: maxPower,
      anyColor: true,
      anyCombination: true,
      requiresGenericInput: 0,
      requiresColoredInput: ['G'],
      priority: 43,
    };
  }

  // Cormela, Glamour Thief: "{1}, {T}: Add {U}{B}{R}. Spend this mana only to cast instant and/or sorcery spells."
  if (nameLower === 'cormela, glamour thief') {
    return {
      instanceId: instance.instanceId,
      colors: ['U', 'B', 'R'],
      amount: 3,
      anyColor: false,
      requiresGenericInput: 1,
      producesMultiBundle: ['U', 'B', 'R'],
      spendRestriction: 'instant_or_sorcery',
      priority: 44,
    };
  }

  // Hazel of the Rootbloom: "{T}, Pay 2 life, Tap X untapped tokens: Add X {B} or {G}" — NEVER treat as free {T} mana!
  if (nameLower === 'hazel of the rootbloom') {
    return null;
  }

  // Direct printed `{T}: Add an amount of {C} equal to <self>'s power` (Marwyn, Topiary Lecturer, Viridian Joiner, Cradle Clearcutter)
  // Always compute from live Layer-7 effective power (including +1/+1 counters, buffs, Equipment, Humility)!
  const oracleLowerFast = oracle.toLowerCase();
  const powerManaLineMatch = oracleLowerFast.match(
    /(?:^|\n)\{t\}:\s*add\s+an\s+amount\s+of\s+\{([wubrgc])\}\s+equal\s+to\s+(?:this\s+creature's|[^.\n']+'s)\s+power\b/
  );
  if (powerManaLineMatch) {
    const pt = getEffectivePowerToughness(state, instance.instanceId, precomputedLayerMap);
    const amount = Math.max(0, pt?.power ?? 0);
    if (amount <= 0) return null;
    const col = powerManaLineMatch[1].toUpperCase() as ManaColor;
    return {
      instanceId: instance.instanceId,
      colors: [col],
      amount,
      anyColor: false,
      requiresGenericInput: 0,
      priority: 44,
    };
  }

  // Marwyn, the Nurturer & general scaled `{T}: Add <color> equal to <metric>` mana abilities (`v4:mana_scaled:*`)
  if (
    nameLower === 'marwyn, the nurturer' ||
    nameLower === 'gyre sage' ||
    nameLower === 'the notary hobbits' ||
    nameLower === 'astral cornucopia' ||
    (oracleLowerFast.includes('{t}') &&
      (oracleLowerFast.includes('equal to') || oracleLowerFast.includes('for each')))
  ) {
    const compiled = compileCard(instance.card);
    for (const eff of compiled.effects) {
      if (eff.timing !== 'mana_ability') continue;
      if (!eff.activationCost?.tap) continue;
      if (eff.activationCost.life && eff.activationCost.life > 0) return null; // Special life+token costs like Hazel handled via ACTIVATE_ABILITY (never fall through!)
      if (eff.id.startsWith('ext_act:') && eff.id.split(':').length >= 3) return null;
      if (!effectBelongsToActiveFace(instance, eff, compiled.effects)) continue;
      const scaledAct = eff.actions.find(
        (a): a is { type: 'scripted_handler'; scriptId: string } =>
          a.type === 'scripted_handler' && a.scriptId.startsWith('v4:mana_scaled:')
      );
      if (!scaledAct) continue;
      const [, , colorRaw = 'G', metricRaw = '1'] = scaledAct.scriptId.split(':');
      const metric = metricRaw.toLowerCase();
      let amount = 0;
      if (metric === 'self_power') {
        const pt = getEffectivePowerToughness(state, instance.instanceId, precomputedLayerMap);
        amount = Math.max(0, pt?.power ?? 0);
      } else if (metric === 'self_counters') {
        amount = Object.entries(instance.counters)
          .filter(([k]) => !k.startsWith('__') && k !== 'loyalty_activated_turn')
          .reduce((s, [, v]) => s + Math.max(0, v), 0);
      } else if (metric === 'own_creatures') {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === playerId && isCreature(c.card)) amount++;
        }
      } else if (metric === 'own_artifacts') {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === playerId && isArtifact(c.card)) amount++;
        }
      } else if (metric === 'own_enchantments') {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === playerId && isEnchantment(c.card)) amount++;
        }
      } else if (metric === 'own_gy') {
        amount = (state.zones.graveyards[playerId] ?? []).length;
      } else if (metric.startsWith('tribe_')) {
        const tribe = metric.slice('tribe_'.length);
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === playerId && c.card.typeLine.toLowerCase().includes(tribe)) {
            amount++;
          }
        }
      } else if (metric === 'greatest_power') {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== playerId || !isCreature(c.card)) continue;
          const pt = getEffectivePowerToughness(state, id, precomputedLayerMap);
          if (pt && pt.power > amount) amount = pt.power;
        }
      }
      if (amount <= 0) return null;
      const isAny = colorRaw.toLowerCase() === 'any';
      const upper = colorRaw.toUpperCase() as ManaColor;
      const colors: ManaColor[] = isAny
        ? ['W', 'U', 'B', 'R', 'G']
        : MANA_COLORS.includes(upper)
          ? [upper]
          : ['G'];
      const extraCost = eff.activationCost.mana ? parseManaCost(eff.activationCost.mana) : null;
      const reqColored: ManaColor[] = [];
      if (extraCost) {
        for (const c of MANA_COLORS) {
          for (let k = 0; k < extraCost[c]; k++) reqColored.push(c);
        }
      }
      return {
        instanceId: instance.instanceId,
        colors,
        amount,
        anyColor: isAny,
        requiresGenericInput: extraCost?.generic ?? 0,
        requiresColoredInput: reqColored.length > 0 ? reqColored : undefined,
        priority: isLandCard ? 19 : 33,
      };
    }
  }

  // Ravnica Signets: "{1}, {T}: Add {X}{Y}."
  const signetMatch = oracle.match(/\{1\},\s*\{T\}:\s*Add\s+\{([WUBRGC])\}\{([WUBRGC])\}/i);
  if (signetMatch) {
    const c1 = signetMatch[1].toUpperCase() as ManaColor;
    const c2 = signetMatch[2].toUpperCase() as ManaColor;
    return {
      instanceId: instance.instanceId,
      colors: Array.from(new Set([c1, c2])),
      amount: 2,
      anyColor: false,
      requiresGenericInput: 1,
      producesMultiBundle: [c1, c2],
      priority: 45,
    };
  }

  // Split oracle text by line so sacrifice clauses on a SEPARATE ability (e.g. Commander's Sphere, Hedron Archive,
  // Dreamstone Hedron, Mind Stone) NEVER disqualify the permanent's non-sacrifice "{T}: Add ..." mana ability!
  // Also strip quoted abilities granted to OTHER permanents (e.g. Nexos: Basic lands you control have "{T}: Add {C}{C}...").
  const oracleLines = oracle.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const ownTapManaLines = oracleLines.filter(
    (line) => /\{t\}[^:]*:\s*add\s+/i.test(line) && !isGrantedQuotedTapManaLine(line)
  );
  const lineCostHasExtraNonManaCost = (line: string): boolean => {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) return false;
    const costPart = line.slice(0, colonIdx);
    // Keep 1-life painlands intact; filter out tap-another-creature, discard, exile, remove-counter, and 2+ / X life costs!
    return /\b(?:tap\s+(?:a|an|one|two|three|four|five|x|\d+)\s+(?:other\s+)?untapped|discard|exile|remove\s+(?:a|an|one|two|three|\d+)\s+[^,:\n]*counters?|pay\s+(?:[2-9]|\d{2,}|x)\s+life)\b/i.test(
      costPart
    );
  };
  const nonSacTapManaLines = ownTapManaLines.filter(
    (line) => !lineCostHasSacrifice(line) && !lineCostHasExtraNonManaCost(line)
  );
  const sacOnlyTapManaLines = ownTapManaLines.filter((line) => lineCostHasSacrifice(line));
  const hasQuotedGrantedManaAbility = oracleLines.some(
    (line) => /\{t\}[^:]*:\s*add\s+/i.test(line) && isGrantedQuotedTapManaLine(line)
  );

  const isActiveTurn = state.players[state.activePlayerIndex]?.id === playerId;
  const isMainPhase = state.step === 'precombat_main' || state.step === 'postcombat_main';
  const checkLineActivationRestrictions = (line: string): boolean => {
    const low = line.toLowerCase();
    if (/activate\s+only\s+as\s+a\s+sorcery/.test(low) && (!isActiveTurn || !isMainPhase || state.stack.length > 0)) {
      return false;
    }
    if (/activate\s+only\s+(?:during|on)\s+your\s+turn/.test(low) && !isActiveTurn) {
      return false;
    }
    if (/activate\s+only\s+during\s+your\s+upkeep/.test(low) && (!isActiveTurn || state.step !== 'upkeep')) {
      return false;
    }
    if (/activate\s+only\s+during\s+combat/.test(low) && state.phase !== 'combat') {
      return false;
    }
    if (/(?:activate\s+(?:only\s+)?once\s+each\s+turn|only\s+once\s+each\s+turn|\bonce\s+each\s+turn\.)/.test(low)) {
      if (getInternalTagValue(instance, 'mana_once_used_turn') === String(state.turnNumber)) {
        return false;
      }
      const manaCompiled = compileCard(instance.card);
      for (const me of manaCompiled.effects) {
        if (
          me.timing === 'mana_ability' &&
          effectBelongsToActiveFace(instance, me, manaCompiled.effects) &&
          /(?:activate\s+(?:only\s+)?once\s+each\s+turn|only\s+once\s+each\s+turn|\bonce\s+each\s+turn\.)/i.test(
            me.description ?? ''
          )
        ) {
          const onceKey = `act_once_${me.id.replace(/[^a-z0-9_]/gi, '')}`;
          if (getInternalTagValue(instance, onceKey) === String(state.turnNumber)) {
            return false;
          }
        }
      }
    }
    const actIf = line.match(/\bactivate\s+only\s+if\s+(.+?)(?:\.|$)/i);
    if (!actIf) return true;
    const cond = actIf[1].trim().toLowerCase();
    const ctrlListMatch = cond.match(
      /^you\s+control\s+(?:a|an)\s+([a-z]+(?:\s+or\s+(?:a|an)\s+[a-z]+)*)$/i
    );
    if (!ctrlListMatch) return false;
    const targets = ctrlListMatch[1]
      .split(/\s+or\s+(?:a|an)\s+/i)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return state.zones.battlefield.some((bid) => {
      const b = state.cards[bid];
      if (!b || isPhasedOut(b) || b.faceDown || b.controllerId !== playerId) return false;
      const bChars = precomputedLayerMap?.[bid];
      const bTl = (bChars?.typeLine ?? getActiveFaceTypeLine(b)).toLowerCase();
      const bSubs = bChars ? bChars.subtypes.map((s) => s.toLowerCase()) : null;
      return targets.some((reqWord) => {
        if (reqWord === 'creature') return bChars ? bChars.isCreature : isActiveCreature(b, state.turnNumber);
        if (reqWord === 'artifact') return bChars ? bChars.isArtifact : isArtifact(b.card);
        if (reqWord === 'enchantment') return bChars ? bChars.isEnchantment : isEnchantment(b.card);
        if (reqWord === 'land') return bChars ? bChars.isLand : isLand(b.card);
        if (reqWord === 'planeswalker') return bChars ? bChars.isPlaneswalker : isPlaneswalker(b.card);
        if (reqWord === 'commander') return b.isCommander;
        if (bSubs) return bSubs.includes(reqWord);
        return new RegExp(`\\b${reqWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(bTl);
      });
    });
  };

  // Per-line "{T}: Add one/two/three mana of any [one] color [in your commander's color identity]" (Commander's Sphere, Ancient Ziggurat, Somberwald Sage, Mox Jasper, Plaza of Heroes, Sliver Hive!)
  const anyColorLine = nonSacTapManaLines.find((line) => {
    if (!/\{T\}[^:]*:\s*Add\s+(?:one|two|three|four|\d+)\s+mana\s+of\s+any(?:\s+one)?\s+color/i.test(line)) {
      return false;
    }
    if (lineCostRequiresExtraMana(line) || !checkLineActivationRestrictions(line)) return false;
    if (/spend\s+this\s+mana\s+only/i.test(line) && !parseSpendRestrictionFromLine(line)) {
      return false;
    }
    return true;
  });
  if (anyColorLine) {
    const qtyMatch = anyColorLine.match(/Add\s+(one|two|three|four|\d+)\s+mana\s+of\s+any/i);
    const wordToNum: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };
    const rawQty = (qtyMatch?.[1] ?? 'one').toLowerCase();
    const amount = wordToNum[rawQty] ?? (parseInt(rawQty, 10) || 1);
    const isIdentityOnly = /commander's\s+color\s+identity/i.test(anyColorLine);
    const identity = isIdentityOnly ? getPlayerCommanderColorIdentity(state, playerId) : [];
    const colors: ManaColor[] = identity.length > 0 ? identity : ['W', 'U', 'B', 'R', 'G'];
    const dealsPain = /deals?\s+1\s+damage\s+to\s+you|pay\s+1\s+life/i.test(anyColorLine);
    const spendRestriction = parseSpendRestrictionFromLine(anyColorLine);
    let unrestrictedFallback: ManaSourceInfo | undefined;
    if (spendRestriction) {
      // Preserve dual-mode unrestricted fallback (e.g. Plaza of Heroes, Sliver Hive, Haven of the Spirit Dragon, Ally Encampment: "{T}: Add {C}.")
      const fallbackColors = new Set<ManaColor>();
      for (const fl of nonSacTapManaLines) {
        if (fl === anyColorLine || lineCostRequiresExtraMana(fl) || !checkLineActivationRestrictions(fl)) continue;
        if (/spend\s+this\s+mana\s+only/i.test(fl)) continue;
        const fm = fl.match(/\{T\}[^:]*:\s*Add\s+((?:\{[WUBRGC]\}(?:,\s*or\s+|\s+or\s+|,\s*)?)+)/i);
        if (!fm) continue;
        for (const symM of fm[1].matchAll(/\{([WUBRGC])\}/gi)) {
          fallbackColors.add(symM[1].toUpperCase() as ManaColor);
        }
      }
      if (fallbackColors.size > 0) {
        const fbList = Array.from(fallbackColors);
        unrestrictedFallback = {
          instanceId: instance.instanceId,
          colors: fbList,
          amount: 1,
          anyColor: false,
          requiresGenericInput: 0,
          priority: isLandCard ? 16 : 34,
        };
      }
    }
    const primaryColors =
      unrestrictedFallback && amount === unrestrictedFallback.amount
        ? Array.from(new Set([...colors, ...unrestrictedFallback.colors]))
        : colors;
    return {
      instanceId: instance.instanceId,
      colors: primaryColors,
      amount,
      anyColor: primaryColors.filter((c) => c !== 'C').length >= 5,
      requiresGenericInput: 0,
      painDamage: dealsPain ? 1 : undefined,
      spendRestriction,
      unrestrictedFallback,
      priority: isLandCard ? (dealsPain ? 39 : 22) : 36,
    };
  }

  // Per-line multi-mana single-tap like "{T}: Add {C}{C}" or "{T}: Add {G}{G}" (fixes Hedron Archive, Dreamstone Hedron!)
  for (const line of nonSacTapManaLines) {
    const multiSameMatch = line.match(/\{T\}[^:]*:\s*Add\s+(\{[WUBRGC]\}(?:\{[WUBRGC]\})+)/i);
    if (!multiSameMatch) continue;
    // Skip lines that require an extra mana cost before {T} (Signets, hybrid filter lands like Graven Cairns / Fetid Heath!)
    if (lineCostRequiresExtraMana(line)) continue;
    if (!checkLineActivationRestrictions(line)) continue;
    // Skip unimplemented conditional/restricted multi-mana abilities ("Activate only if...", unparsed "Spend this mana only...")
    if (isConditionalOrRestrictedMultiManaLine(line)) continue;
    const multiSpendRestriction = parseSpendRestrictionFromLine(line);
    const syms = Array.from(multiSameMatch[1].matchAll(/\{([WUBRGC])\}/gi)).map(
      (m) => m[1].toUpperCase() as ManaColor
    );
    const unique = Array.from(new Set(syms));
    const painMatch = line.match(/deals?\s+(\d+)\s+damage\s+to\s+you/i);
    const painDamage = painMatch ? parseInt(painMatch[1], 10) : undefined;
    if (unique.length === 1) {
      return {
        instanceId: instance.instanceId,
        colors: unique,
        amount: syms.length,
        anyColor: false,
        requiresGenericInput: 0,
        painDamage,
        spendRestriction: multiSpendRestriction,
        priority: isLandCard ? 15 : 30,
      };
    }
    return {
      instanceId: instance.instanceId,
      colors: unique,
      amount: syms.length,
      anyColor: false,
      requiresGenericInput: 0,
      producesMultiBundle: syms,
      painDamage,
      spendRestriction: multiSpendRestriction,
      priority: isLandCard ? 18 : 32,
    };
  }

  // Global scan over ALL non-sacrifice "{T} ...: Add ..." lines (catches Talismans, Painlands, single-color restricted mana, & 3-color Oxford-comma dorks like Urborg Elf!)
  if (nonSacTapManaLines.length > 0) {
    const allColors = new Set<ManaColor>();
    const unrestrictedColors = new Set<ManaColor>();
    const restrictedSets = new Set<string>();
    const painColors = new Set<ManaColor>();
    let painDamage: number | undefined;

    for (const line of nonSacTapManaLines) {
      if (lineCostRequiresExtraMana(line)) continue;
      if (!checkLineActivationRestrictions(line)) continue;
      const m = line.match(/\{T\}[^:]*:\s*Add\s+((?:\{[WUBRGC]\}(?:,\s*or\s+|\s+or\s+|,\s*)?)+)/i);
      if (!m) continue;
      const syms = Array.from(m[1].matchAll(/\{([WUBRGC])\}/gi)).map(
        (x) => x[1].toUpperCase() as ManaColor
      );
      const lineRestriction = parseSpendRestrictionFromLine(line);
      const hasUnparsedRestriction = !lineRestriction && /spend\s+this\s+mana\s+only/i.test(line);
      if (hasUnparsedRestriction) continue;
      const linePainMatch = line.match(/deals?\s+(\d+)\s+damage\s+to\s+you|pay\s+(\d+)\s+life/i);
      const linePain = linePainMatch
        ? parseInt(linePainMatch[1] ?? linePainMatch[2], 10)
        : 0;
      for (const s of syms) {
        allColors.add(s);
        if (lineRestriction) {
          restrictedSets.add(lineRestriction);
        } else {
          unrestrictedColors.add(s);
        }
        if (linePain > 0) {
          painColors.add(s);
          painDamage = Math.max(painDamage ?? 0, linePain);
        }
      }
    }

    const colorList = Array.from(allColors);
    if (colorList.length > 0) {
      const singleRestriction = restrictedSets.size === 1 ? Array.from(restrictedSets)[0] : undefined;
      const unrestrictedList = Array.from(unrestrictedColors);
      const spendRestriction =
        singleRestriction && unrestrictedList.length < colorList.length ? singleRestriction : undefined;
      const unrestrictedFallback: ManaSourceInfo | undefined =
        spendRestriction && unrestrictedList.length > 0
          ? {
              instanceId: instance.instanceId,
              colors: unrestrictedList,
              amount: 1,
              anyColor: unrestrictedList.filter((c) => c !== 'C').length >= 5,
              requiresGenericInput: 0,
              painDamage,
              painColors: painColors.size > 0 ? Array.from(painColors) : undefined,
              priority: isLandCard ? 16 : 34,
            }
          : undefined;
      return {
        instanceId: instance.instanceId,
        colors: colorList,
        amount: 1,
        anyColor: colorList.filter((c) => c !== 'C').length >= 5,
        requiresGenericInput: 0,
        painDamage,
        painColors: painColors.size > 0 ? Array.from(painColors) : undefined,
        spendRestriction,
        unrestrictedFallback,
        priority: isLandCard
          ? colorList.length === 1
            ? 10
            : painDamage
            ? 28
            : 18
          : painDamage
          ? 37
          : 34,
      };
    }
  }

  // Basic land subtypes & producedMana fallback
  const landColors: ManaColor[] = [];
  if (isLandCard) {
    if (typeLine.includes('plains')) landColors.push('W');
    if (typeLine.includes('island')) landColors.push('U');
    if (typeLine.includes('swamp')) landColors.push('B');
    if (typeLine.includes('mountain')) landColors.push('R');
    if (typeLine.includes('forest')) landColors.push('G');
    if (nameLower === 'wastes') landColors.push('C');
  }

  if (landColors.length > 0) {
    const unique = Array.from(new Set(landColors));
    return {
      instanceId: instance.instanceId,
      colors: unique,
      amount: 1,
      anyColor: false,
      requiresGenericInput: 0,
      priority: unique.length === 1 ? 5 : 15,
    };
  }

  const hasNonTapCostedManaLine = oracleLines.some((line) => {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) return false;
    if (isGrantedQuotedTapManaLine(line)) return false;
    const costPart = line.slice(0, colonIdx);
    const effectPart = line.slice(colonIdx + 1);
    return !/\{t\}/i.test(costPart) && /^\s*add\s+/i.test(effectPart);
  });

  const isDfcCard =
    (instance.card.cardFaces?.length ?? 0) >= 2 || instance.card.typeLine.includes('//');
  const hasUnquotedTapAddLine = oracleLines.some((line) => {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) return false;
    if (isGrantedQuotedTapManaLine(line)) return false;
    const costPart = line.slice(0, colonIdx);
    const effectPart = line.slice(colonIdx + 1);
    if (!/\{t\}/i.test(costPart) || !/^\s*add\s+/i.test(effectPart)) return false;
    if (
      /\b(?:sacrifice|pay\s+(?:\d+|x)\s+life|tap\s+(?:a|an|one|two|three|four|five|x|\d+)\s+(?:other\s+)?untapped|discard|exile|remove)\b/i.test(
        costPart
      )
    ) {
      return false;
    }
    return true;
  });
  const hasTapExtraNonManaCostLine = oracleLines.some((line) => {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) return false;
    if (isGrantedQuotedTapManaLine(line)) return false;
    const costPart = line.slice(0, colonIdx);
    const effectPart = line.slice(colonIdx + 1);
    return (
      /\{t\}/i.test(costPart) &&
      /\badd\s+/i.test(effectPart) &&
      /\b(?:sacrifice|pay\s+(?:\d+|x)\s+life|tap\s+(?:a|an|one|two|three|four|five|x|\d+)\s+(?:other\s+)?untapped|discard|exile|remove)\b/i.test(
        costPart
      )
    );
  });

  if (
    instance.card.producedMana &&
    instance.card.producedMana.length > 0 &&
    sacOnlyTapManaLines.length === 0 &&
    !hasQuotedGrantedManaAbility &&
    !hasNonTapCostedManaLine &&
    !hasTapExtraNonManaCostLine &&
    (isLandCard || (!isDfcCard && oracle.trim().length === 0) || hasUnquotedTapAddLine) &&
    !nonSacTapManaLines.some(
      (l) =>
        lineCostRequiresExtraMana(l) ||
        !checkLineActivationRestrictions(l) ||
        /spend\s+this\s+mana\s+only/i.test(l)
    )
  ) {
    const hasNonTapActivatedManaLine = oracleLines.some(
      (line) =>
        !isGrantedQuotedTapManaLine(line) &&
        /:\s*add\s+/i.test(line) &&
        !/\{t\}[^:]*:\s*add\s+/i.test(line)
    );
    const hasTriggeredManaLine = oracleLines.some(
      (line) =>
        !line.includes(':') &&
        /\b(?:when|whenever|at the beginning)\b[^.]*\badd\s+(?:\{[WUBRGC]\}|one|two|three|four|five|an|that\s+much|mana)/i.test(
          line
        )
    );
    if (!hasNonTapActivatedManaLine && (!hasTriggeredManaLine || hasUnquotedTapAddLine)) {
      const unique = Array.from(new Set(instance.card.producedMana));
      return {
        instanceId: instance.instanceId,
        colors: unique,
        amount: 1,
        anyColor: unique.filter((c) => c !== 'C').length >= 5,
        requiresGenericInput: 0,
        priority: isLandCard ? (unique.length === 1 ? 10 : 18) : 35,
      };
    }
  }

  return null;
}

/** Get the combined color identity of a player's commander(s). */
export function getPlayerCommanderColorIdentity(state: GameState, playerId: string): ManaColor[] {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return [];
  const colors = new Set<ManaColor>();
  for (const cmdId of player.commanders) {
    const inst = state.cards[cmdId];
    if (inst) {
      for (const c of inst.card.colorIdentity) {
        if (c !== 'C') colors.add(c);
      }
    }
  }
  return Array.from(colors);
}

/**
 * Determine which untapped mana sources to tap to satisfy `cost` + `additionalGeneric` + `xValue`.
 * Does NOT mutate `state`. Returns exact tapping plan (including exact `consumedColors` for Signets
 * and `painDamage` for painful taps) or `null` if unaffordable.
 */
export interface AutoTapPlan {
  taps: Array<{
    instanceId: string;
    color: ManaColor;
    amount: number;
    bundle?: ManaColor[];
    consumedColors?: ManaColor[];
    painDamage?: number;
    bonusBlue?: number;
    bonusMana?: ManaColor[];
    spendRestriction?: string;
  }>;
  resultingPool: ManaPool;
}

function getPainForTap(info: ManaSourceInfo, chosenColor: ManaColor): number {
  if (!info.painDamage) return 0;
  // Granted Chromatic Lantern / Urborg / Yavimaya colors don't trigger printed pain ability (e.g. Ancient Tomb tapped for {U})
  if (info.baseColors && !info.baseColors.includes(chosenColor)) return 0;
  if (!info.painColors) return info.painDamage;
  return info.painColors.includes(chosenColor) ? info.painDamage : 0;
}

function getAmountForTap(info: ManaSourceInfo, chosenColor: ManaColor): number {
  if (info.baseColors && !info.baseColors.includes(chosenColor)) return 1;
  return info.amount;
}

/**
 * Collect all currently tappable mana sources controlled by `playerId` in a single O(B) pass,
 * returning both raw battlefield-ordered IDs and priority-sorted `ManaSourceInfo[]` reusable
 * across multiple `computeAutoTapPlan` calls in `getLegalActions` / `bot.ts`!
 */
export function collectPlayerManaSources(
  state: GameState,
  playerId: string,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null,
  precomputedHighTideCount?: number
): { sourceIds: string[]; sortedSources: ManaSourceInfo[] } {
  const boardLayerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const highTideCount =
    precomputedHighTideCount !== undefined ? precomputedHighTideCount : getActiveHighTideCount(state);
  const manaBoardCtx = buildManaBoardContext(state, playerId, boardLayerMap);

  const sourceIds: string[] = [];
  const sortedSources: ManaSourceInfo[] = [];
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const id = bf[i];
    const inst = cards[id];
    if (!inst) continue;
    const info = getManaSourceInfo(state, inst, playerId, boardLayerMap, highTideCount, manaBoardCtx);
    if (info) {
      sourceIds.push(id);
      sortedSources.push(info);
    }
  }
  sortedSources.sort((a, b) => a.priority - b.priority);
  return { sourceIds, sortedSources };
}

export function computeAutoTapPlan(
  state: GameState,
  playerId: string,
  cost: ManaCost,
  additionalGeneric = 0,
  xValue = 0,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null,
  precomputedHighTideCount?: number,
  precomputedSortedSources?: readonly ManaSourceInfo[],
  forSpellCard?: CardData | null,
  forSpellZone?: string | null,
  forAbilityContext?: ManaAbilitySpendContext | null
): AutoTapPlan | null {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return null;

  const workingPool = getSpendableManaPoolForContext(
    state,
    player,
    forSpellCard,
    forSpellZone,
    forAbilityContext
  );
  if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) {
    return { taps: [], resultingPool: workingPool };
  }

  // Gather all currently available mana sources (reuse precomputed sorted sources when supplied!)
  const rawSources: readonly ManaSourceInfo[] =
    precomputedSortedSources !== undefined
      ? precomputedSortedSources
      : collectPlayerManaSources(state, playerId, precomputedLayerMap, precomputedHighTideCount)
          .sortedSources;
  const sources: ManaSourceInfo[] = [];
  for (let i = 0; i < rawSources.length; i++) {
    const s = rawSources[i];
    if (!s.spendRestriction) {
      sources.push(s);
    } else if (manaSourceMatchesSpell(s, forSpellCard, forSpellZone, forAbilityContext)) {
      sources.push(s);
    } else if (s.unrestrictedFallback) {
      sources.push(s.unrestrictedFallback);
    }
  }

  const used = new Set<string>();
  const taps: AutoTapPlan['taps'] = [];

  // Step 1a: Satisfy strict colored/colorless/phyrexian pip needs first
  const strictRequired: ManaPool = { W: cost.W, U: cost.U, B: cost.B, R: cost.R, G: cost.G, C: cost.C };
  const strictNeeded: ManaColor[] = [];
  for (const c of MANA_COLORS) {
    const deficit = Math.max(0, cost[c] - workingPool[c]);
    for (let i = 0; i < deficit; i++) {
      strictNeeded.push(c);
    }
  }
  if (cost.phyrexian) {
    for (const c of cost.phyrexian) {
      strictRequired[c] += 1;
      strictNeeded.push(c);
    }
  }

  // Shared helper for multi-mana "in any combination of colors" sources (e.g. Selvala, Rivaz of the Claw):
  // prioritizes `requestedColor`, then strict colored deficits NOT coverable by unused non-anyCombination sources,
  // then remaining strict colored pips BEFORE Phyrexian pips, then Phyrexian pips, then uncommitted hybrid deficits!
  const allocateAnyCombinationBundle = (s: ManaSourceInfo, requestedColor?: ManaColor): ManaColor[] => {
    const bundle: ManaColor[] = [];
    let remAmt = s.amount;
    const strictOnlyRequired: Record<ManaColor, number> = {
      W: cost.W,
      U: cost.U,
      B: cost.B,
      R: cost.R,
      G: cost.G,
      C: cost.C,
    };
    const requiredWithPhyrexian: Record<ManaColor, number> = { ...strictOnlyRequired };
    if (cost.phyrexian && cost.phyrexian.length > 0) {
      for (const pc of cost.phyrexian) {
        if (WUBRG_COLORS.includes(pc)) requiredWithPhyrexian[pc] += 1;
      }
    }
    // Per-color supply counts from unused non-anyCombination zero-input sources (e.g. Mountain + Forest -> R:1, G:1)
    const otherSupply: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    for (const src of sources) {
      if (used.has(src.instanceId) || src.instanceId === s.instanceId) continue;
      if (src.anyCombination) continue;
      if (src.requiresGenericInput > 0 || (src.requiresColoredInput?.length ?? 0) > 0) continue;
      const supplyAmt = Math.max(1, src.amount);
      if (src.anyColor) {
        for (const wc of WUBRG_COLORS) otherSupply[wc] += supplyAmt;
      } else {
        for (const sc of src.colors) {
          if (WUBRG_COLORS.includes(sc)) otherSupply[sc] += supplyAmt;
        }
      }
    }
    const takeColor = (c: ManaColor, count: number) => {
      const actual = Math.min(remAmt, count);
      for (let k = 0; k < actual; k++) {
        bundle.push(c);
        workingPool[c] += 1;
      }
      remAmt -= actual;
    };

    // 1. Honor explicit requestedColor first if it has a strict colored deficit
    if (
      remAmt > 0 &&
      requestedColor &&
      WUBRG_COLORS.includes(requestedColor) &&
      strictOnlyRequired[requestedColor] > workingPool[requestedColor]
    ) {
      takeColor(requestedColor, 1);
    }
    // 2. Strict colored deficits exceeding per-color supply of other unused sources (e.g. Mountain+Forest+Rivaz -> {U}{R}{G}{G} picks U & G!)
    for (const c of WUBRG_COLORS) {
      if (remAmt <= 0) break;
      const deficit = Math.max(0, strictOnlyRequired[c] - workingPool[c]);
      const uncovered = Math.max(0, deficit - otherSupply[c]);
      if (uncovered > 0) takeColor(c, uncovered);
    }
    // 3. Remaining strict colored deficits (strict colored pips ALWAYS precede optional Phyrexian pips!)
    for (const c of WUBRG_COLORS) {
      if (remAmt <= 0) break;
      const deficit = Math.max(0, strictOnlyRequired[c] - workingPool[c]);
      if (deficit > 0) takeColor(c, deficit);
    }
    // 4. Phyrexian deficits (prioritize requestedColor, then supply-exceeding uncovered deficits, then remaining)
    if (remAmt > 0 && cost.phyrexian && cost.phyrexian.length > 0) {
      if (
        requestedColor &&
        WUBRG_COLORS.includes(requestedColor) &&
        requiredWithPhyrexian[requestedColor] > workingPool[requestedColor]
      ) {
        takeColor(requestedColor, 1);
      }
      for (const c of WUBRG_COLORS) {
        if (remAmt <= 0) break;
        const deficit = Math.max(0, requiredWithPhyrexian[c] - workingPool[c]);
        const uncovered = Math.max(0, deficit - otherSupply[c]);
        if (uncovered > 0) takeColor(c, uncovered);
      }
      for (const c of WUBRG_COLORS) {
        if (remAmt <= 0) break;
        const deficit = Math.max(0, requiredWithPhyrexian[c] - workingPool[c]);
        if (deficit > 0) takeColor(c, deficit);
      }
    }
    // 5. Hybrid deficits (tracking uncommitted surplus properly)
    if (remAmt > 0 && cost.hybrid && cost.hybrid.length > 0) {
      const surplus: Record<ManaColor, number> = {
        W: Math.max(0, workingPool.W - requiredWithPhyrexian.W),
        U: Math.max(0, workingPool.U - requiredWithPhyrexian.U),
        B: Math.max(0, workingPool.B - requiredWithPhyrexian.B),
        R: Math.max(0, workingPool.R - requiredWithPhyrexian.R),
        G: Math.max(0, workingPool.G - requiredWithPhyrexian.G),
        C: Math.max(0, workingPool.C - requiredWithPhyrexian.C),
      };
      for (const h of cost.hybrid) {
        if (remAmt <= 0) break;
        const hCols = h
          .toUpperCase()
          .split('/')
          .filter((p): p is ManaColor => WUBRG_COLORS.includes(p as ManaColor));
        if (hCols.length === 0) continue;
        const coveredCol = hCols.find((hc) => surplus[hc] > 0);
        if (coveredCol) {
          surplus[coveredCol] -= 1;
        } else {
          const pick = hCols.find((hc) => otherSupply[hc] === 0) ?? hCols[0];
          takeColor(pick, 1);
        }
      }
    }
    const fallbackCol =
      (requestedColor && WUBRG_COLORS.includes(requestedColor) ? requestedColor : undefined) ??
      s.baseColors?.[0] ??
      s.colors.find((c) => c !== 'C') ??
      s.colors[0] ??
      'G';
    while (remAmt > 0) {
      takeColor(fallbackCol, 1);
    }
    return bundle;
  };

  const tapSourceForColor = (chosen: ManaSourceInfo, color: ManaColor) => {
    used.add(chosen.instanceId);
    const usesGrantedMode = Boolean(chosen.baseColors && !chosen.baseColors.includes(color));
    const bonusBlue = chosen.highTideBonusBlue && chosen.highTideBonusBlue > 0 ? chosen.highTideBonusBlue : 0;
    const bonusMana = chosen.bonusMana && chosen.bonusMana.length > 0 ? chosen.bonusMana : undefined;
    if (chosen.producesMultiBundle && !usesGrantedMode) {
      for (const c of chosen.producesMultiBundle) {
        workingPool[c] += 1;
      }
      if (bonusBlue > 0) workingPool.U += bonusBlue;
      if (bonusMana) {
        for (const bc of bonusMana) workingPool[bc] += 1;
      }
      taps.push({
        instanceId: chosen.instanceId,
        color,
        amount: chosen.amount,
        bundle: chosen.producesMultiBundle,
        painDamage: getPainForTap(chosen, color),
        bonusBlue: bonusBlue > 0 ? bonusBlue : undefined,
        bonusMana,
        spendRestriction: chosen.spendRestriction,
      });
    } else if (chosen.anyColor && chosen.anyCombination && chosen.amount > 1 && !usesGrantedMode) {
      const bundle = allocateAnyCombinationBundle(chosen, color);
      if (bonusBlue > 0) workingPool.U += bonusBlue;
      if (bonusMana) {
        for (const bc of bonusMana) workingPool[bc] += 1;
      }
      taps.push({
        instanceId: chosen.instanceId,
        color: bundle[0] ?? color,
        amount: bundle.length,
        bundle,
        painDamage: getPainForTap(chosen, color),
        bonusBlue: bonusBlue > 0 ? bonusBlue : undefined,
        bonusMana,
        spendRestriction: chosen.spendRestriction,
      });
    } else {
      const amt = getAmountForTap(chosen, color);
      workingPool[color] += amt;
      if (bonusBlue > 0) workingPool.U += bonusBlue;
      if (bonusMana) {
        for (const bc of bonusMana) workingPool[bc] += 1;
      }
      taps.push({
        instanceId: chosen.instanceId,
        color,
        amount: amt,
        painDamage: getPainForTap(chosen, color),
        bonusBlue: bonusBlue > 0 ? bonusBlue : undefined,
        bonusMana,
        spendRestriction: chosen.spendRestriction,
      });
    }
  };

  const hasExtraInput = (s: ManaSourceInfo): boolean =>
    s.requiresGenericInput > 0 || Boolean(s.requiresColoredInput && s.requiresColoredInput.length > 0);
  const hasExtraInputForColor = (s: ManaSourceInfo, color: ManaColor): boolean => {
    if (s.baseColors && !s.baseColors.includes(color)) return false;
    return hasExtraInput(s);
  };
  const getTotalInputCount = (s: ManaSourceInfo): number =>
    s.requiresGenericInput + (s.requiresColoredInput?.length ?? 0);

  for (const needed of strictNeeded) {
    if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) break;
    // Multi-mana / bonus-mana sources (High Tide Island, Wild Growth Forest, Sol Ring, multi-bundles)
    // can satisfy multiple pips of `needed` in one tap — don't waste dual lands re-satisfying it!
    if (workingPool[needed] >= strictRequired[needed]) continue;

    const candidates = sources
      .filter(
        (s) =>
          !used.has(s.instanceId) &&
          !hasExtraInputForColor(s, needed) &&
          (s.colors.includes(needed) || (s.anyColor && needed !== 'C'))
      )
      .sort(
        (a, b) =>
          getPainForTap(a, needed) - getPainForTap(b, needed) ||
          a.colors.length - b.colors.length ||
          a.priority - b.priority
      );

    const chosen = candidates[0];
    if (chosen) {
      tapSourceForColor(chosen, needed);
    }
  }

  // Step 1b: Satisfy hybrid & twobrid ({W/U}, {2/W}) pip needs by picking ANY satisfiable color in the symbol!
  if (cost.hybrid && cost.hybrid.length > 0 && !canPayManaCost(workingPool, cost, additionalGeneric, xValue)) {
    for (const h of cost.hybrid) {
      if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) break;
      const colorOptions = h
        .split('/')
        .filter(
          (p): p is ManaColor =>
            p === 'W' || p === 'U' || p === 'B' || p === 'R' || p === 'G' || p === 'C'
        );

      // Find the best unused source that can produce ANY of this hybrid's colors
      let bestChoice: { source: ManaSourceInfo; color: ManaColor } | null = null;
      for (const color of colorOptions) {
        const candidates = sources
          .filter(
            (s) =>
              !used.has(s.instanceId) &&
              !hasExtraInputForColor(s, color) &&
              (s.colors.includes(color) || (s.anyColor && color !== 'C'))
          )
          .sort(
            (a, b) =>
              getPainForTap(a, color) - getPainForTap(b, color) ||
              a.colors.length - b.colors.length ||
              a.priority - b.priority
          );
        if (candidates[0]) {
          if (
            !bestChoice ||
            candidates[0].colors.length < bestChoice.source.colors.length ||
            candidates[0].priority < bestChoice.source.priority
          ) {
            bestChoice = { source: candidates[0], color };
          }
        }
      }

      if (bestChoice) {
        tapSourceForColor(bestChoice.source, bestChoice.color);
      }
    }
  }

  // Step 2: Check signets & generic/colored-input multi-mana engines (e.g. Ravnica Signets, Cabal Coffers, Selvala, Three Tree City)
  const pickOutputColorForInputSource = (s: ManaSourceInfo): ManaColor => {
    if (s.anyColor || s.colors.length > 1) {
      const bestDeficit = s.colors
        .filter((c) => cost[c] > workingPool[c])
        .sort((a, b) => cost[b] - workingPool[b] - (cost[a] - workingPool[a]))[0];
      if (bestDeficit) return bestDeficit;
    }
    if (s.baseColors && s.baseColors.length > 0) return s.baseColors[0];
    if (s.anyColor) {
      for (const c of WUBRG_COLORS) {
        if (cost[c] > 0) return c;
      }
      return 'G';
    }
    return s.colors[0] ?? 'C';
  };
  if (!canPayManaCost(workingPool, cost, additionalGeneric, xValue)) {
    const getSurplusCount = (pool: ManaPool): number => {
      let surplus = Math.max(0, pool.C - cost.C);
      for (const c of WUBRG_COLORS) {
        surplus += Math.max(0, pool[c] - cost[c]);
      }
      return surplus;
    };

    const tryActivateInputSource = (s: ManaSourceInfo): boolean => {
      const reqColors = s.requiresColoredInput ?? [];
      const totalReq = getTotalInputCount(s);
      const isBundle = Boolean(s.producesMultiBundle);
      const isNetPositiveSingle = !isBundle && s.amount > totalReq && s.colors.length > 0;
      if (!isBundle && !isNetPositiveSingle) return false;

      // Verify colored input requirements can be met from pool or unused 0-input fuel sources BEFORE mutating pool!
      if (reqColors.length > 0) {
        const availPool = cloneManaPool(workingPool);
        const reservedFuelIds = new Set<string>();
        for (const rc of reqColors) {
          if (availPool[rc] > 0) {
            availPool[rc] -= 1;
            continue;
          }
          const fuel = sources.find(
            (cand) =>
              !used.has(cand.instanceId) &&
              !reservedFuelIds.has(cand.instanceId) &&
              !hasExtraInput(cand) &&
              (cand.colors.includes(rc) || (cand.anyColor && rc !== 'C'))
          );
          if (!fuel) return false;
          reservedFuelIds.add(fuel.instanceId);
        }
      }

      // Ensure we have enough total fuel mana (either already in pool or from unused 0-input sources)
      const unusedFuelCapacity = sources
        .filter((cand) => !used.has(cand.instanceId) && !hasExtraInput(cand))
        .reduce((sum, cand) => sum + Math.max(1, cand.amount), 0);
      const currentPoolSurplus = getSurplusCount(workingPool);
      if (
        currentPoolSurplus + unusedFuelCapacity < totalReq &&
        getTotalMana(workingPool) + unusedFuelCapacity < totalReq
      ) {
        return false;
      }

      // Tap 0-input fuel for any required colored input pips first (e.g. Forest for Selvala's {G}!)
      for (const rc of reqColors) {
        const reqCountForColor = reqColors.filter((x) => x === rc).length;
        while (workingPool[rc] < reqCountForColor) {
          const fuel = sources.find(
            (cand) =>
              !used.has(cand.instanceId) &&
              !hasExtraInput(cand) &&
              (cand.colors.includes(rc) || (cand.anyColor && rc !== 'C'))
          );
          if (!fuel) return false;
          tapSourceForColor(fuel, rc);
        }
      }

      // Tap unused 0-input fuel sources until we have enough surplus (or total) mana to fuel generic input
      while (getSurplusCount(workingPool) < totalReq && getTotalMana(workingPool) < totalReq) {
        const fuel = sources.find(
          (cand) => !used.has(cand.instanceId) && !hasExtraInput(cand)
        );
        if (!fuel) break;
        const preferredFuelColor =
          fuel.baseColors?.[0] ?? fuel.colors.find((c) => getPainForTap(fuel, c) === 0) ?? fuel.colors[0] ?? 'C';
        tapSourceForColor(fuel, preferredFuelColor);
      }
      // Also tap extra fuel if pool has mana reserved for strict colored cost pips
      while (s.requiresGenericInput > 0 && getSurplusCount(workingPool) < s.requiresGenericInput) {
        const fuel = sources.find(
          (cand) => !used.has(cand.instanceId) && !hasExtraInput(cand)
        );
        if (!fuel) break;
        const preferredFuelColor =
          fuel.baseColors?.[0] ?? fuel.colors.find((c) => getPainForTap(fuel, c) === 0) ?? fuel.colors[0] ?? 'C';
        tapSourceForColor(fuel, preferredFuelColor);
      }

      // Spend exact required colored pips first, then generic pips!
      const spentColors: ManaColor[] = [];
      for (const rc of reqColors) {
        if (workingPool[rc] <= 0) {
          for (const prev of spentColors) workingPool[prev] += 1;
          return false;
        }
        workingPool[rc] -= 1;
        spentColors.push(rc);
      }
      if (s.requiresGenericInput > 0) {
        if (getTotalMana(workingPool) < s.requiresGenericInput) {
          for (const prev of spentColors) workingPool[prev] += 1;
          return false;
        }
        const genSpent = spendGenericFromPool(workingPool, cost, s.requiresGenericInput);
        if (!genSpent) {
          for (const prev of spentColors) workingPool[prev] += 1;
          return false;
        }
        spentColors.push(...genSpent);
      }

      used.add(s.instanceId);
      if (s.producesMultiBundle) {
        for (const c of s.producesMultiBundle) {
          workingPool[c] += 1;
        }
        taps.push({
          instanceId: s.instanceId,
          color: s.producesMultiBundle[0],
          amount: s.producesMultiBundle.length,
          bundle: s.producesMultiBundle,
          consumedColors: spentColors,
          spendRestriction: s.spendRestriction,
        });
      } else if (s.anyColor && s.anyCombination && s.amount > 1) {
        const bundle = allocateAnyCombinationBundle(s);
        taps.push({
          instanceId: s.instanceId,
          color: bundle[0],
          amount: bundle.length,
          bundle,
          consumedColors: spentColors,
          spendRestriction: s.spendRestriction,
        });
      } else {
        const outColor = pickOutputColorForInputSource(s);
        workingPool[outColor] += s.amount;
        taps.push({
          instanceId: s.instanceId,
          color: outColor,
          amount: s.amount,
          consumedColors: spentColors,
          spendRestriction: s.spendRestriction,
        });
      }
      return true;
    };

    for (const s of sources) {
      if (used.has(s.instanceId) || !hasExtraInput(s)) continue;
      if (tryActivateInputSource(s)) {
        if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) break;
      }
    }
  }

  // Step 3: Fill remaining generic (or twobrid-as-2-generic) mana needs, preferring high-output / painless colors
  for (const s of sources) {
    if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) break;
    if (used.has(s.instanceId)) continue;
    if (hasExtraInput(s)) {
      const reqColors = s.requiresColoredInput ?? [];
      const totalReq = getTotalInputCount(s);
      if (getTotalMana(workingPool) >= totalReq) {
        const canPayColored = reqColors.every(
          (rc) => workingPool[rc] >= reqColors.filter((x) => x === rc).length
        );
        if (!canPayColored) continue;
        if (s.producesMultiBundle) {
          const spentColors: ManaColor[] = [];
          for (const rc of reqColors) {
            workingPool[rc] -= 1;
            spentColors.push(rc);
          }
          const genSpent = s.requiresGenericInput > 0
            ? spendGenericFromPool(workingPool, cost, s.requiresGenericInput)
            : [];
          if (!genSpent) {
            for (const prev of spentColors) workingPool[prev] += 1;
            continue;
          }
          spentColors.push(...genSpent);
          used.add(s.instanceId);
          for (const c of s.producesMultiBundle) {
            workingPool[c] += 1;
          }
          taps.push({
            instanceId: s.instanceId,
            color: s.producesMultiBundle[0],
            amount: s.producesMultiBundle.length,
            bundle: s.producesMultiBundle,
            consumedColors: spentColors,
            spendRestriction: s.spendRestriction,
          });
        } else if (s.amount > totalReq && s.colors.length > 0) {
          const spentColors: ManaColor[] = [];
          for (const rc of reqColors) {
            workingPool[rc] -= 1;
            spentColors.push(rc);
          }
          const genSpent = s.requiresGenericInput > 0
            ? spendGenericFromPool(workingPool, cost, s.requiresGenericInput)
            : [];
          if (!genSpent) {
            for (const prev of spentColors) workingPool[prev] += 1;
            continue;
          }
          spentColors.push(...genSpent);
          used.add(s.instanceId);
          if (s.anyColor && s.anyCombination && s.amount > 1) {
            const bundle = allocateAnyCombinationBundle(s);
            taps.push({
              instanceId: s.instanceId,
              color: bundle[0],
              amount: bundle.length,
              bundle,
              consumedColors: spentColors,
              spendRestriction: s.spendRestriction,
            });
          } else {
            const outColor = pickOutputColorForInputSource(s);
            workingPool[outColor] += s.amount;
            taps.push({
              instanceId: s.instanceId,
              color: outColor,
              amount: s.amount,
              consumedColors: spentColors,
              spendRestriction: s.spendRestriction,
            });
          }
        }
      }
      continue;
    }

    // Prefer native multi-mana color when amount > 1 (e.g. Ancient Tomb {C}{C}), else painless color on Talismans/Painlands!
    const chosenColor =
      s.amount > 1 && s.baseColors && s.baseColors.length > 0
        ? s.baseColors[0]
        : s.colors.find((c) => getPainForTap(s, c) === 0) ?? s.colors[0] ?? 'C';
    tapSourceForColor(s, chosenColor);
  }

  // Step 3b: Fallback free `{T}: Add {C}` mode for dual-mode lands (e.g. Three Tree City when `{2}` fuel wasn't payable)
  // AND free granted mana modes on input-gated sources (e.g. Magus of the Coffers under Citanul Hierophants tapping for free `{G}`)!
  if (!canPayManaCost(workingPool, cost, additionalGeneric, xValue)) {
    for (const s of sources) {
      if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) break;
      if (used.has(s.instanceId)) continue;
      if (s.fallbackColorlessTap) {
        used.add(s.instanceId);
        workingPool.C += 1;
        const bonusMana = s.bonusMana && s.bonusMana.length > 0 ? [...s.bonusMana] : undefined;
        if (bonusMana) {
          for (const bc of bonusMana) workingPool[bc] += 1;
        }
        taps.push({
          instanceId: s.instanceId,
          color: 'C',
          amount: 1,
          bonusMana,
        });
      } else if (hasExtraInput(s) && s.baseColors) {
        const freeGrantedColor = s.colors.find((c) => !s.baseColors!.includes(c));
        if (freeGrantedColor) {
          tapSourceForColor(s, freeGrantedColor);
        }
      }
    }
  }

  if (!canPayManaCost(workingPool, cost, additionalGeneric, xValue)) {
    return null;
  }

  return { taps, resultingPool: workingPool };
}

function spendGenericFromPool(
  pool: ManaPool,
  cost: ManaCost,
  amount: number
): ManaColor[] | null {
  if (getTotalMana(pool) < amount) return null;
  const spent: ManaColor[] = [];
  for (let i = 0; i < amount; i++) {
    let picked: ManaColor | null = null;
    if (pool.C > cost.C) {
      picked = 'C';
    } else {
      for (const c of WUBRG_COLORS) {
        if (pool[c] > cost[c]) {
          picked = c;
          break;
        }
      }
    }
    if (!picked) {
      for (const c of MANA_COLORS) {
        if (pool[c] > 0) {
          picked = c;
          break;
        }
      }
    }
    if (!picked) return null;
    pool[picked] -= 1;
    spent.push(picked);
  }
  return spent;
}
