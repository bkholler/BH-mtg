import type { CardInstance, GameState, ManaColor, ManaCost, ManaPool } from '@/types';
import { getEffectiveKeywords, hasActiveLayerEffects, hasKeyword } from './cardUtils';
import { evaluateCardCharacteristics } from './layers';
import { isPhasedOut } from './replacements';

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

/**
 * Parse an MTG mana cost string like "{2}{W}{W}", "{X}{U}{R}", "{W/U}", "{2/B}", "{G/P}", "{C}".
 */
export function parseManaCost(manaCost: string): ManaCost {
  const raw = (manaCost ?? '').trim();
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
  requiresGenericInput: number;
  producesMultiBundle?: ManaColor[];
  /** Optional life loss / damage dealt to controller when tapping (e.g. Talismans, Painlands, City of Brass, Ancient Tomb). */
  painDamage?: number;
  /** If set, painDamage applies only when tapping for one of these colors (e.g. colored modes of Talismans / Painlands). */
  painColors?: ManaColor[];
  priority: number; // Lower = tap first (basic lands before multi-lands before rocks before pain sources)
}

/**
 * Inspect whether a battlefield permanent can currently be tapped for mana by `playerId`,
 * and what mana it produces. Uses `getEffectiveKeywords` so Equipment Haste (Greaves/Boots) works!
 */
export function getManaSourceInfo(
  state: GameState,
  instance: CardInstance,
  playerId: string
): ManaSourceInfo | null {
  if (instance.zone !== 'battlefield') return null;
  if (instance.controllerId !== playerId) return null;
  if (instance.tapped) return null;
  if (isPhasedOut(instance)) return null;

  // Helper: union CR 613 Layer 4/6 granted mana (Urborg -> B, Yavimaya -> G, Dryad -> WUBRG, Chromatic Lantern, Ashaya -> G)
  const withLayerMana = (info: ManaSourceInfo | null): ManaSourceInfo | null => {
    if (!layerChars || layerChars.producedMana.length === 0) return info;
    if (!info) {
      const unique = Array.from(new Set(layerChars.producedMana));
      return {
        instanceId: instance.instanceId,
        colors: unique,
        amount: 1,
        anyColor: unique.filter((c) => c !== 'C').length >= 5,
        requiresGenericInput: 0,
        priority: 15,
      };
    }
    const mergedColors = Array.from(new Set([...info.colors, ...layerChars.producedMana]));
    return {
      ...info,
      colors: mergedColors,
      anyColor: info.anyColor || mergedColors.filter((c) => c !== 'C').length >= 5,
    };
  };

  // Evaluate CR 613 Layer 4/6 effects only when global/local layer effects are present
  const layerChars = hasActiveLayerEffects(state, instance.instanceId)
    ? evaluateCardCharacteristics(state, instance.instanceId)
    : null;
  const isCreatureCard = layerChars
    ? layerChars.isCreature
    : instance.card.typeLine.toLowerCase().includes('creature');
  const effectiveKeywords = layerChars ? layerChars.keywords : getEffectiveKeywords(state, instance.instanceId);
  const hasHaste = hasKeyword(effectiveKeywords, 'haste');

  if (isCreatureCard && instance.summoningSick && !hasHaste) {
    return null;
  }

  // If Layer 4/6 stripped abilities (e.g. Blood Moon on nonbasic lands, Humility on Llanowar Elves):
  // ONLY intrinsic basic-land-subtype mana from `layerChars.producedMana` remains!
  if (layerChars?.abilitiesRemoved) {
    if (layerChars.producedMana.length > 0) {
      const unique = Array.from(new Set(layerChars.producedMana));
      return {
        instanceId: instance.instanceId,
        colors: unique,
        amount: 1,
        anyColor: unique.filter((c) => c !== 'C').length >= 5,
        requiresGenericInput: 0,
        priority: 12,
      };
    }
    return null;
  }

  const baseInfo = getPrintedManaSourceInfo(state, instance, playerId, layerChars);
  return withLayerMana(baseInfo);
}

function getPrintedManaSourceInfo(
  state: GameState,
  instance: CardInstance,
  playerId: string,
  layerChars: ReturnType<typeof evaluateCardCharacteristics> | null
): ManaSourceInfo | null {
  const typeLine = (layerChars?.typeLine ?? instance.card.typeLine).toLowerCase();
  const nameLower = instance.card.name.toLowerCase();
  const oracle = instance.card.oracleText ?? '';
  const oracleLower = oracle.toLowerCase();
  const isLandCard = layerChars ? layerChars.isLand : typeLine.includes('land');

  // Check if player controls an active non-phased Chromatic Lantern (lands gain "{T}: Add one mana of any color")
  const hasChromaticLantern = state.zones.battlefield.some((id) => {
    const c = state.cards[id];
    return (
      c &&
      !isPhasedOut(c) &&
      c.controllerId === playerId &&
      c.card.name.toLowerCase() === 'chromatic lantern'
    );
  });

  if (isLandCard && hasChromaticLantern) {
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 1,
      anyColor: true,
      requiresGenericInput: 0,
      priority: 25,
    };
  }

  // Known staples with exact mana output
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

  if (nameLower === 'cabal coffers') {
    let swamps = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== playerId) continue;
      const chars = hasActiveLayerEffects(state, id) ? evaluateCardCharacteristics(state, id) : null;
      const tl = (chars?.typeLine ?? c.card.typeLine).toLowerCase();
      if (tl.includes('swamp')) swamps++;
    }
    if (swamps < 3) return null;
    return {
      instanceId: instance.instanceId,
      colors: ['B'],
      amount: swamps,
      anyColor: false,
      requiresGenericInput: 2,
      priority: 46,
    };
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

  // Oracle text parsing across ALL lines (fixes Talismans & Painlands with both "{T}: Add {C}" and "{T}: Add {X} or {Y}. Deals 1 damage.")
  if (/\{T\}[^.\n]*:\s*Add\s+one mana of any color/i.test(oracle) && !oracleLower.includes('sacrifice')) {
    const dealsPain = /deals?\s+1\s+damage\s+to\s+you|pay\s+1\s+life/i.test(oracle);
    return {
      instanceId: instance.instanceId,
      colors: ['W', 'U', 'B', 'R', 'G'],
      amount: 1,
      anyColor: true,
      requiresGenericInput: 0,
      painDamage: dealsPain ? 1 : undefined,
      priority: isLandCard ? (dealsPain ? 39 : 22) : 36,
    };
  }

  // Multi-mana single-tap line like "{T}: Add {C}{C}" or "{T}: Add {G}{G}"
  const multiSameMatch = oracle.match(/\{T\}:\s*Add\s+(\{[WUBRGC]\}(?:\{[WUBRGC]\})+)/i);
  if (multiSameMatch && !oracleLower.includes('sacrifice')) {
    const syms = Array.from(multiSameMatch[1].matchAll(/\{([WUBRGC])\}/gi)).map(
      (m) => m[1].toUpperCase() as ManaColor
    );
    const unique = Array.from(new Set(syms));
    const painMatch = oracle.match(/deals?\s+(\d+)\s+damage\s+to\s+you/i);
    const painDamage = painMatch ? parseInt(painMatch[1], 10) : undefined;
    if (unique.length === 1) {
      return {
        instanceId: instance.instanceId,
        colors: unique,
        amount: syms.length,
        anyColor: false,
        requiresGenericInput: 0,
        painDamage,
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
      priority: isLandCard ? 18 : 32,
    };
  }

  // Global scan over ALL "{T} ...: Add ..." lines (catches Talismans & Painlands completely!)
  const tapManaLines = oracle.split(/\r?\n/).filter((line) => {
    const l = line.toLowerCase();
    return /\{t\}[^:]*:\s*add\s+/i.test(line) && !l.includes('sacrifice');
  });

  if (tapManaLines.length > 0) {
    const allColors = new Set<ManaColor>();
    const painColors = new Set<ManaColor>();
    let painDamage: number | undefined;

    for (const line of tapManaLines) {
      const m = line.match(/\{T\}[^:]*:\s*Add\s+((?:\{[WUBRGC]\}(?:,\s*|\s+or\s+|,\s*or\s+)?)+)/i);
      if (!m) continue;
      const syms = Array.from(m[1].matchAll(/\{([WUBRGC])\}/gi)).map(
        (x) => x[1].toUpperCase() as ManaColor
      );
      const linePainMatch = line.match(/deals?\s+(\d+)\s+damage\s+to\s+you|pay\s+(\d+)\s+life/i);
      const linePain = linePainMatch
        ? parseInt(linePainMatch[1] ?? linePainMatch[2], 10)
        : 0;
      for (const s of syms) {
        allColors.add(s);
        if (linePain > 0) {
          painColors.add(s);
          painDamage = Math.max(painDamage ?? 0, linePain);
        }
      }
    }

    const colorList = Array.from(allColors);
    if (colorList.length > 0) {
      return {
        instanceId: instance.instanceId,
        colors: colorList,
        amount: 1,
        anyColor: colorList.filter((c) => c !== 'C').length >= 5,
        requiresGenericInput: 0,
        painDamage,
        painColors: painColors.size > 0 ? Array.from(painColors) : undefined,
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

  if (
    instance.card.producedMana &&
    instance.card.producedMana.length > 0 &&
    !oracleLower.includes('sacrifice')
  ) {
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
  }>;
  resultingPool: ManaPool;
}

function getPainForTap(info: ManaSourceInfo, chosenColor: ManaColor): number {
  if (!info.painDamage) return 0;
  if (!info.painColors) return info.painDamage;
  return info.painColors.includes(chosenColor) ? info.painDamage : 0;
}

export function computeAutoTapPlan(
  state: GameState,
  playerId: string,
  cost: ManaCost,
  additionalGeneric = 0,
  xValue = 0
): AutoTapPlan | null {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return null;

  const workingPool = cloneManaPool(player.manaPool);
  if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) {
    return { taps: [], resultingPool: workingPool };
  }

  // Gather all currently available mana sources
  const sources: ManaSourceInfo[] = [];
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst) continue;
    const info = getManaSourceInfo(state, inst, playerId);
    if (info) sources.push(info);
  }

  // Sort by priority ascending (basics -> duals -> multi -> rocks -> pain -> signets)
  sources.sort((a, b) => a.priority - b.priority);

  const used = new Set<string>();
  const taps: AutoTapPlan['taps'] = [];

  // Step 1a: Satisfy strict colored/colorless/phyrexian pip needs first
  const strictNeeded: ManaColor[] = [];
  for (const c of MANA_COLORS) {
    const deficit = Math.max(0, cost[c] - workingPool[c]);
    for (let i = 0; i < deficit; i++) {
      strictNeeded.push(c);
    }
  }
  if (cost.phyrexian) {
    for (const c of cost.phyrexian) {
      strictNeeded.push(c);
    }
  }

  const tapSourceForColor = (chosen: ManaSourceInfo, color: ManaColor) => {
    used.add(chosen.instanceId);
    if (chosen.producesMultiBundle) {
      for (const c of chosen.producesMultiBundle) {
        workingPool[c] += 1;
      }
      taps.push({
        instanceId: chosen.instanceId,
        color,
        amount: chosen.amount,
        bundle: chosen.producesMultiBundle,
        painDamage: getPainForTap(chosen, color),
      });
    } else {
      workingPool[color] += chosen.amount;
      taps.push({
        instanceId: chosen.instanceId,
        color,
        amount: chosen.amount,
        painDamage: getPainForTap(chosen, color),
      });
    }
  };

  for (const needed of strictNeeded) {
    if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) break;

    const candidates = sources
      .filter(
        (s) =>
          !used.has(s.instanceId) &&
          s.requiresGenericInput === 0 &&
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
              s.requiresGenericInput === 0 &&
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

  // Step 2: Check signets (requiresGenericInput === 1) if we still need colored pips or mana
  if (!canPayManaCost(workingPool, cost, additionalGeneric, xValue)) {
    const hasSurplusMana = (pool: ManaPool): boolean =>
      pool.C > cost.C || WUBRG_COLORS.some((c) => pool[c] > cost[c]);

    for (const s of sources) {
      if (used.has(s.instanceId) || s.requiresGenericInput === 0) continue;
      if (!s.producesMultiBundle) continue;

      // If current pool lacks surplus (non-needed) mana to fuel the Signet, tap an unused 0-input source first
      while (!hasSurplusMana(workingPool)) {
        const fuel = sources.find(
          (cand) => !used.has(cand.instanceId) && cand.requiresGenericInput === 0
        );
        if (!fuel) break;
        const painlessFuelColor = fuel.colors.find((c) => getPainForTap(fuel, c) === 0);
        tapSourceForColor(fuel, painlessFuelColor ?? fuel.colors[0] ?? 'C');
      }

      if (getTotalMana(workingPool) >= s.requiresGenericInput) {
        const spentColors = spendGenericFromPool(workingPool, cost, s.requiresGenericInput);
        if (spentColors) {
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
          });
          if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) break;
        }
      }
    }
  }

  // Step 3: Fill remaining generic (or twobrid-as-2-generic) mana needs, preferring painless colors
  for (const s of sources) {
    if (canPayManaCost(workingPool, cost, additionalGeneric, xValue)) break;
    if (used.has(s.instanceId)) continue;
    if (s.requiresGenericInput > 0) {
      if (getTotalMana(workingPool) >= s.requiresGenericInput && s.producesMultiBundle) {
        const spentColors = spendGenericFromPool(workingPool, cost, s.requiresGenericInput);
        if (!spentColors) continue;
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
        });
      }
      continue;
    }

    // Prefer painless color on Talismans/Painlands when paying generic!
    const painlessColor = s.colors.find((c) => getPainForTap(s, c) === 0);
    const chosenColor = painlessColor ?? s.colors[0] ?? 'C';
    tapSourceForColor(s, chosenColor);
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
