import type { AutomationTier, CardData, CompiledCardEffect } from '@/types';
import { isInstant, isLand, isSorcery, registerStaticEffectsResolver } from './cardUtils';
import { compileExtendedCardWithCoverage } from './compilerPatterns';
import { getScriptedStapleEffects } from './staples';
import { getExtraScriptedStapleTier } from './staplesExtra';

const compilationCache = new Map<string, { tier: AutomationTier; effects: CompiledCardEffect[] }>();

interface WeakCompiledEntry {
  name: string;
  typeLine: string;
  oracleText: string | undefined;
  producedMana: readonly string[] | undefined;
  result: { tier: AutomationTier; effects: CompiledCardEffect[] };
}

const weakCompilationCache = new WeakMap<CardData, WeakCompiledEntry>();
const modalClauseCache = new Map<string, CompiledCardEffect[]>();

/**
 * Compile a Scryfall `CardData` into structured `CompiledCardEffect[]` and an `AutomationTier`.
 *
 * Pipeline:
 * 1. Hand-scripted Commander staples & iconic commanders (`staples.ts` + 176-card `staplesExtra.ts`).
 * 2. Vanilla / blank-oracle permanents & basic lands.
 * 3. Hardened Oracle Compiler v2 (`compilerPatterns.ts`: `parseExtendedCardEffects` + `classifyCardCoverage`),
 *    providing full anti-false-positive guardrails (reminder-text stripping, replacement/prohibition/conditional
 *    blocking, non-self subject propagation, strict target & trigger scoping, dynamic X preservation, and
 *    off-battlefield ability isolation) with `manual_fallback` whenever `tier !== 'compiled'`.
 */
export function compileCard(card: CardData): {
  tier: AutomationTier;
  effects: CompiledCardEffect[];
} {
  // Fast-path: O(1) WeakMap identity hit with pointer-equality guard (zero string allocation!)
  const weakHit = weakCompilationCache.get(card);
  if (
    weakHit &&
    weakHit.name === card.name &&
    weakHit.typeLine === card.typeLine &&
    weakHit.oracleText === card.oracleText &&
    weakHit.producedMana === card.producedMana
  ) {
    return weakHit.result;
  }

  const cacheKey = `${card.name}::${card.typeLine}::${card.oracleText}`;
  const cached = compilationCache.get(cacheKey);
  if (cached) {
    weakCompilationCache.set(card, {
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      producedMana: card.producedMana,
      result: cached,
    });
    return cached;
  }

  // 1. Check hand-scripted Commander staples (core staples.ts + expanded 176-card staplesExtra.ts)
  const scripted = getScriptedStapleEffects(card);
  if (scripted) {
    const tier = getExtraScriptedStapleTier(scripted);
    const result = { tier, effects: scripted };
    compilationCache.set(cacheKey, result);
    weakCompilationCache.set(card, {
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      producedMana: card.producedMana,
      result,
    });
    return result;
  }

  const rawOracle = (card.oracleText ?? '').trim();

  // 2. Vanilla / blank-oracle cards & basic lands
  if (!rawOracle) {
    const effects: CompiledCardEffect[] = [];
    if (isLand(card) && card.producedMana && card.producedMana.length > 0) {
      effects.push({
        id: 'land_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: card.producedMana, amount: 1 }],
        description: `{T}: Add ${card.producedMana.map((c) => `{${c}}`).join(' or ')}.`,
        tier: 'compiled',
      });
    }
    const result = { tier: 'compiled' as AutomationTier, effects };
    compilationCache.set(cacheKey, result);
    weakCompilationCache.set(card, {
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      producedMana: card.producedMana,
      result,
    });
    return result;
  }

  // 3. Hardened Oracle Compiler v2 (PRIMARY compiler path for all non-staple cards — single pass!)
  const { effects: extEffects, report } = compileExtendedCardWithCoverage(card);
  const finalEffects = [...extEffects];

  if (report.tier !== 'compiled') {
    const hasFallback = finalEffects.some((e) =>
      e.actions.some((a) => a.type === 'manual_fallback')
    );
    if (!hasFallback) {
      finalEffects.push({
        id: `manual_fallback_${finalEffects.length + 1}`,
        timing: isInstant(card) || isSorcery(card) ? 'spell_resolution' : 'static',
        actions: [{ type: 'manual_fallback', oracleText: rawOracle }],
        description: `Tabletop Assist: ${rawOracle}`,
        tier: report.tier,
      });
    }
  }

  const result = { tier: report.tier, effects: finalEffects };
  compilationCache.set(cacheKey, result);
  weakCompilationCache.set(card, {
    name: card.name,
    typeLine: card.typeLine,
    oracleText: card.oracleText,
    producedMana: card.producedMana,
    result,
  });
  return result;
}

const MODAL_NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
};

const MODAL_COLOR_WORDS: Record<string, string> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

function parseModalSmallNumber(raw: string): number {
  const low = raw.trim().toLowerCase();
  if (MODAL_NUMBER_WORDS[low] !== undefined) return MODAL_NUMBER_WORDS[low];
  const n = parseInt(low, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

const MODAL_MECHANICAL_GATING_WORDS = new Set([
  'threshold',
  'delirium',
  'metalcraft',
  'ferocious',
  'formidable',
  'coven',
  'morbid',
  'revolt',
  'spell mastery',
  'domain',
  'descend',
  'adamant',
  'addendum',
  'raid',
  'undergrowth',
  'landfall',
  'kinship',
  'constellation',
  'heroic',
  'magecraft',
  'valiant',
  'alliance',
  'flurry',
]);

/**
 * Strip D&D / Universe Beyond modal flavor-word prefixes (CR 207.2c), e.g.
 * `"Pray for Protection — Creatures you control gain indestructible until end of turn."` ->
 * `"Creatures you control gain indestructible until end of turn."`.
 * Preserves mechanical gating / ability-word prefixes (Threshold, Delirium, Metalcraft, Choose ..., etc.).
 */
function stripModalFlavorPrefix(clause: string): string {
  const trimmed = clause.trim();
  const m = trimmed.match(/^([A-Z][A-Za-z0-9'\s,-]{0,36})\s+[—\u2014]\s+(.+)$/);
  if (!m) return trimmed;
  const prefixLow = m[1].trim().toLowerCase();
  if (
    MODAL_MECHANICAL_GATING_WORDS.has(prefixLow) ||
    /^choose\b/.test(prefixLow) ||
    /^descend\s+\d+$/i.test(prefixLow)
  ) {
    return trimmed;
  }
  return m[2].trim();
}

/**
 * Compile specialized modal bullet clauses that the generic compiler intentionally blocks
 * (e.g. Fog combat-damage prevention, conditional color hate like Pyroblast, can't-block EOT,
 * non-subtype pumps, X-target artifact/enchantment destruction, 2X life, and self-damage sweeps).
 */
function compileSpecializedModalClause(
  card: CardData,
  rawClause: string,
  clauseIndex: number
): CompiledCardEffect | null {
  const cleaned = rawClause
    .replace(/\([^()]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.$/, '')
    .trim();
  if (!cleaned) return null;

  const timing = isInstant(card) || isSorcery(card) ? 'spell_resolution' : 'static';
  const makeEff = (suffix: string, scriptId: string): CompiledCardEffect => ({
    id: `modal_spec_${suffix}_${clauseIndex}`,
    timing,
    actions: [{ type: 'scripted_handler', scriptId }],
    description: rawClause.trim(),
    tier: 'compiled',
  });

  // 1. "Prevent all combat damage that would be dealt this turn" (Dawn Charm #0)
  if (/^prevent\s+all\s+combat\s+damage\s+that\s+would\s+be\s+dealt\s+this\s+turn$/i.test(cleaned)) {
    return makeEff('fog', 'v4:prevent_damage:combat');
  }

  // 2. "You and target opponent/player each draw N cards" (Your Temple Is Under Attack #1)
  const bothDrawMatch = cleaned.match(
    /^you\s+and\s+target\s+(opponent|player)\s+each\s+draw\s+(a|an|\d+|one|two|three|four|five|six|seven)\s+cards?$/i
  );
  if (bothDrawMatch) {
    const who = bothDrawMatch[1].toLowerCase();
    const amt = parseModalSmallNumber(bothDrawMatch[2]);
    return makeEff('both_draw', `v4:f3_you_and_target_draw:${who}:${amt}`);
  }

  // 3. "One or two target creatures can't block this turn" / "Up to N target creatures..." / "Target creature can't block this turn" (Untimely Malfunction #2)
  const cantBlockMatch = cleaned.match(
    /^(?:(one\s+or\s+two)|(up\s+to\s+(?:one|two|three|four|\d+))\s+target\s+creatures?|(target\s+creature))(?:\s+target\s+creatures?)?\s+can't\s+block\s+this\s+turn$/i
  );
  if (cantBlockMatch) {
    if (cantBlockMatch[1]) {
      return makeEff('cant_block', 'v4:f3_cant_block_eot:target_creature:2');
    }
    if (cantBlockMatch[2]) {
      const nRaw = cantBlockMatch[2].replace(/^up\s+to\s+/i, '');
      const n = parseModalSmallNumber(nRaw);
      return makeEff('cant_block', `v4:f3_cant_block_eot:up_to_target_creature:${n}`);
    }
    return makeEff('cant_block', 'v4:f3_cant_block_eot:target_creature:1');
  }

  // 4. "Non-<Subtype> creatures you control get +P/+T until end of turn" (Return of the Wildspeaker #1)
  const nonSubPumpMatch = cleaned.match(
    /^non-([a-z]+)\s+creatures\s+you\s+control\s+get\s+([+-]\d+)\/([+-]\d+)\s+until\s+end\s+of\s+turn$/i
  );
  if (nonSubPumpMatch) {
    const sub = nonSubPumpMatch[1].toLowerCase();
    const p = nonSubPumpMatch[2];
    const t = nonSubPumpMatch[3];
    return makeEff('non_sub_pump', `v4:f3_grant_eot_non_subtype:${sub}:none:${p}/${t}`);
  }

  // 5. "Counter target spell if it's <color>" (Pyroblast #0 / Hydroblast #0)
  const counterColorMatch = cleaned.match(
    /^counter\s+target\s+spell\s+if\s+it's\s+(white|blue|black|red|green)$/i
  );
  if (counterColorMatch) {
    const col = MODAL_COLOR_WORDS[counterColorMatch[1].toLowerCase()];
    if (col) return makeEff('counter_color', `v4:f3_counter_if_color:${col}`);
  }

  // 6. "Destroy target permanent if it's <color>" (Pyroblast #1 / Hydroblast #1)
  const destroyColorMatch = cleaned.match(
    /^destroy\s+target\s+permanent\s+if\s+it's\s+(white|blue|black|red|green)$/i
  );
  if (destroyColorMatch) {
    const col = MODAL_COLOR_WORDS[destroyColorMatch[1].toLowerCase()];
    if (col) return makeEff('destroy_color', `v4:f3_destroy_perm_if_color:${col}`);
  }

  // 7. "Until end of turn, you gain control of target creature and it gains haste" (Grab the Reins #0)
  if (
    /^until\s+end\s+of\s+turn,\s*you\s+gain\s+control\s+of\s+target\s+creature\s+and\s+it\s+gains\s+haste$/i.test(
      cleaned
    )
  ) {
    return makeEff('steal_eot_haste', 'v4:f3_steal_creature_eot_haste');
  }

  // 8. "Destroy X target artifacts and/or enchantments" (Heliod's Intervention #0)
  if (/^destroy\s+x\s+target\s+artifacts?\s+and\/or\s+enchantments?$/i.test(cleaned)) {
    return makeEff('destroy_x_art_ench', 'v4:f3_destroy_x_art_or_ench');
  }

  // 9. "Target player gains twice X life" (Heliod's Intervention #1)
  if (/^target\s+player\s+gains\s+twice\s+x\s+life$/i.test(cleaned)) {
    return makeEff('gain_2x_life', 'v4:f3_target_player_gain_2x_life');
  }

  // 10. "Each creature deals N damage to its controller" (Rakdos Charm #2)
  const eachCreaDmgMatch = cleaned.match(
    /^each\s+creature\s+deals\s+(\d+|one|two|three|four|five)\s+damage\s+to\s+its\s+controller$/i
  );
  if (eachCreaDmgMatch) {
    const dmg = parseModalSmallNumber(eachCreaDmgMatch[1]);
    return makeEff('each_crea_self_dmg', `v4:f3_each_creature_deals_dmg_to_controller:${dmg}`);
  }

  // 11. "Change the target of target spell [or ability] with a single target" (Untimely Malfunction #1)
  if (/^change\s+the\s+target\s+of\s+target\s+spell(?:\s+or\s+ability)?\s+with\s+a\s+single\s+target$/i.test(cleaned)) {
    return makeEff('redirect_target', 'deflecting_swat');
  }

  return null;
}

/**
 * Compile chosen modal spell clauses while preserving `card.name` for self-references
 * (e.g. "Abrade deals 3 damage to target creature."), bypassing staple-name lookup & cache.
 */
export function compileModalModeClauses(
  card: CardData,
  modeClauses: string[]
): CompiledCardEffect[] {
  const joined = modeClauses.join('\n').trim();
  if (!joined) return [];
  const modalKey = `${card.name}::${card.typeLine}::${joined}`;
  const cachedModal = modalClauseCache.get(modalKey);
  if (cachedModal) return cachedModal;

  const effects: CompiledCardEffect[] = [];
  for (let i = 0; i < modeClauses.length; i++) {
    const rawClause = modeClauses[i]?.trim() ?? '';
    if (!rawClause) continue;
    const deflavored = stripModalFlavorPrefix(rawClause);
    const specialized = compileSpecializedModalClause(card, deflavored, i + 1);
    if (specialized) {
      effects.push(specialized);
      continue;
    }
    const syntheticCard: CardData = { ...card, oracleText: deflavored };
    const { effects: rawEffects, report } = compileExtendedCardWithCoverage(syntheticCard);
    effects.push(...rawEffects);
    if (
      report.tier !== 'compiled' &&
      !rawEffects.some((e) => e.actions.some((a) => a.type === 'manual_fallback'))
    ) {
      effects.push({
        id: `manual_fallback_modal_${effects.length + 1}`,
        timing: isInstant(card) || isSorcery(card) ? 'spell_resolution' : 'static',
        actions: [{ type: 'manual_fallback', oracleText: rawClause }],
        description: `Tabletop Assist: ${rawClause}`,
        tier: report.tier,
      });
    }
  }
  if (modalClauseCache.size > 2000) modalClauseCache.clear();
  modalClauseCache.set(modalKey, effects);
  return effects;
}

/** Return the `AutomationTier` (`scripted` | `compiled` | `partial` | `manual`) for `card`. */
export function getCardAutomationTier(card: CardData): AutomationTier {
  return compileCard(card).tier;
}

registerStaticEffectsResolver(compileCard);
