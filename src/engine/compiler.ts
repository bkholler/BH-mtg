import type { AutomationTier, CardData, CompiledCardEffect } from '@/types';
import { isInstant, isLand, isSorcery, registerStaticEffectsResolver } from './cardUtils';
import { classifyCardCoverage, parseExtendedCardEffects } from './compilerPatterns';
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

  // 3. Hardened Oracle Compiler v2 (PRIMARY compiler path for all non-staple cards)
  const extEffects = parseExtendedCardEffects(card);
  const report = classifyCardCoverage(card, extEffects);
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

  const syntheticCard: CardData = { ...card, oracleText: joined };
  const effects = parseExtendedCardEffects(syntheticCard);
  const report = classifyCardCoverage(syntheticCard, effects);
  if (report.tier !== 'compiled' && !effects.some((e) => e.actions.some((a) => a.type === 'manual_fallback'))) {
    effects.push({
      id: `manual_fallback_modal_${effects.length + 1}`,
      timing: isInstant(card) || isSorcery(card) ? 'spell_resolution' : 'static',
      actions: [{ type: 'manual_fallback', oracleText: joined }],
      description: `Tabletop Assist: ${joined}`,
      tier: report.tier,
    });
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
