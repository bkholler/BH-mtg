import type {
  CardInstance,
  CombatAttacker,
  CombatBlocker,
  CombatDamageAssignment,
  CombatDamageBlockerInfo,
  GameState,
  ManaColor,
  PendingAttackerDamageInfo,
  PendingDamageAssignment,
} from '@/types';
import {
  boardMayHaveAbilityRemoval,
  getActiveFaceOracleText,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  isActiveCreature,
  isActivePlaneswalker as isCardActivePlaneswalker,
  isArtifact,
  isCreature,
  isEnchantment,
  isEquipment,
  isLand,
  isPlaneswalker,
} from './cardUtils';
import { hasInstanceSubtype, takeInitiativeForPlayer } from './dynamicRuntime';
import {
  applyNineLivesPreventCounter,
  applyNoMercyAndDissipationField,
  drawCardsForPlayer,
  fireMetropolisReformerDamageTrigger,
  firePreventedPlayerDamageTriggers,
  fireSpiritLinkDamageTriggers,
  fireSunDropletDamageTriggers,
  fireTapOpponentCreatureTriggers,
  fireTriggers,
} from './effects';
import {
  fireF2CreatureDamagedHooks,
  fireF2EmberwildeCaptainTrigger,
  fireF2InterceptorGyAttackTrigger,
  fireF2SurgeToVictoryTrigger,
} from './fdtomlinSpellsCreaturesA';
import { evaluateContinuousEffects, type ComputedCardCharacteristics } from './layers';
import {
  computeAutoTapPlan,
  parseManaCost,
  payManaFromPoolForContext,
} from './mana';
import {
  getGoadConstraints,
  handleMonarchCombatTransfer,
  validateGoadAttackDeclarations,
} from './mechanics';
import { damagePlaneswalker } from './planeswalkers';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  isPhasedOut,
} from './replacements';
import {
  appendLog,
  getInternalTagValue,
  hasInternalTag,
  moveCardToZone,
  recordCreatureDamagedBySource,
  recordPlayerAttackedThisTurn,
  recordTurnLifeChange,
  runStateBasedActions,
  setInternalTag,
  shufflePlayerLibrary,
} from './sba';

/** Count real (non-internal) counters on a permanent (used by Nils, Discipline Enforcer). */
export function countPermanentCounters(inst: CardInstance): number {
  let total = 0;
  for (const [k, v] of Object.entries(inst.counters ?? {})) {
    if (!k.startsWith('__') && v > 0) total += v;
  }
  return total;
}

/**
 * Compute generic mana attack tax for a SPECIFIC attacker attacking `defendingPlayerId`
 * (Ghostly Prison, Propaganda, Windborn Muse, Sphere of Safety + Nils, Discipline Enforcer counter tax!).
 */
export function getAttackTaxForAttacker(
  state: GameState,
  attackerId: string,
  defendingPlayerId: string,
  attackingPlaneswalker = false,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): number {
  let tax = getAttackTaxPerCreature(state, defendingPlayerId, attackingPlaneswalker, precomputedLayerMap);
  const attacker = state.cards[attackerId];
  if (!attacker) return tax;
  const counterCount = countPermanentCounters(attacker);
  if (counterCount <= 0) return tax;
  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== defendingPlayerId) continue;
    if (precomputedLayerMap?.[id]?.abilitiesRemoved) continue;
    const nLow = (precomputedLayerMap?.[id]?.activeName ?? perm.card.name).trim().toLowerCase();
    if (nLow === 'nils, discipline enforcer') {
      tax += counterCount;
    }
  }
  return tax;
}

/** Compute generic mana attack tax per creature attacking `defendingPlayerId` (Ghostly Prison, Propaganda, Windborn Muse, Sphere of Safety). */
export function getAttackTaxPerCreature(
  state: GameState,
  defendingPlayerId: string,
  attackingPlaneswalker = false,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): number {
  let tax = 0;
  let defenderEnchantments = -1;
  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== defendingPlayerId) continue;
    if (precomputedLayerMap?.[id]?.abilitiesRemoved) continue;
    const nLow = perm.card.name.trim().toLowerCase();
    if (
      !attackingPlaneswalker &&
      (nLow === 'ghostly prison' || nLow === 'propaganda' || nLow === 'windborn muse')
    ) {
      tax += 2;
    } else if (nLow === 'sphere of safety') {
      if (defenderEnchantments < 0) {
        defenderEnchantments = state.zones.battlefield.filter((eid) => {
          const e = state.cards[eid];
          if (!e || isPhasedOut(e) || e.controllerId !== defendingPlayerId) return false;
          const isEnch = precomputedLayerMap?.[eid]
            ? precomputedLayerMap[eid].isEnchantment
            : (!e.faceDown && isEnchantment(e.card));
          return isEnch;
        }).length;
      }
      tax += defenderEnchantments;
    }
  }
  return tax;
}

/** Compute max attackers allowed globally (Silent Arbiter) and against a specific defending player (Crawlspace, tapped Mirri). */
export function getCombatAttackerLimits(
  state: GameState,
  defendingPlayerId?: string,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): { globalMax: number | null; perDefenderMax: number | null } {
  let globalMax: number | null = null;
  let perDefenderMax: number | null = null;
  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || isPhasedOut(perm) || perm.faceDown) continue;
    if (precomputedLayerMap?.[id]?.abilitiesRemoved) continue;
    const nLow = perm.card.name.trim().toLowerCase();
    if (nLow === 'silent arbiter') {
      globalMax = globalMax === null ? 1 : Math.min(globalMax, 1);
    }
    if (defendingPlayerId && perm.controllerId === defendingPlayerId) {
      if (nLow === 'crawlspace') {
        perDefenderMax = perDefenderMax === null ? 2 : Math.min(perDefenderMax, 2);
      } else if (nLow === 'mirri, weatherlight duelist' && perm.tapped) {
        perDefenderMax = perDefenderMax === null ? 1 : Math.min(perDefenderMax, 1);
      }
    }
  }
  return { globalMax, perDefenderMax };
}

/** Check whether a battlefield permanent is currently an active Planeswalker (respecting DFC active faces). */
export function isActivePlaneswalker(inst: CardInstance): boolean {
  if (inst.zone !== 'battlefield' || inst.faceDown || isPhasedOut(inst)) return false;
  return isCardActivePlaneswalker(inst);
}

/** Return all opposing Planeswalker instanceIds legally attackable by `playerId` right now. */
export function getAttackablePlaneswalkers(state: GameState, playerId: string): string[] {
  if (state.status !== 'playing') return [];
  const livingOppIds = new Set(
    state.players.filter((p) => p.id !== playerId && !p.eliminated).map((p) => p.id)
  );
  const out: string[] = [];
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || !livingOppIds.has(inst.controllerId)) continue;
    if (isActivePlaneswalker(inst)) {
      out.push(id);
    }
  }
  return out;
}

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

/** Escape regex special characters for exact card-name matching. */
function escapeCombatRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Build an exact self-subject regex pattern for a permanent's active face (`this creature`, `~`, full name, short name before comma). */
function getSelfCombatSubjectPattern(inst: CardInstance): string {
  const activeName = (
    inst.activeFaceIndex !== undefined && inst.card.cardFaces?.[inst.activeFaceIndex]
      ? inst.card.cardFaces[inst.activeFaceIndex].name
      : inst.card.cardFaces?.[0]?.name ?? inst.card.name.split(/\s*\/\/\s*/)[0] ?? inst.card.name
  ).trim();
  const alts = ['~', 'this\\s+creature', escapeCombatRegex(activeName)];
  const shortBeforeComma = activeName.split(',')[0]?.trim();
  if (shortBeforeComma && shortBeforeComma !== activeName) {
    alts.push(escapeCombatRegex(shortBeforeComma));
  }
  return `(?:${alts.join('|')})`;
}

/**
 * Check whether a creature is unconditionally prohibited from attacking (e.g. Pacifism, Arrest,
 * enchanted/equipped "can't attack", or unconditional self "can't attack"), respecting
 * `faceDown`, `isPhasedOut`, and Layer-6 `abilitiesRemoved`!
 */
export function isCreaturePreventedFromAttacking(
  state: GameState,
  inst: CardInstance,
  layerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  // Magus of the Moat: "Creatures without flying can't attack."
  const hasMagusOfTheMoat = state.zones.battlefield.some((bfId) => {
    const p = state.cards[bfId];
    return Boolean(
      p &&
        !p.faceDown &&
        !isPhasedOut(p) &&
        !layerMap?.[bfId]?.abilitiesRemoved &&
        (layerMap?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase() === 'magus of the moat'
    );
  });
  if (hasMagusOfTheMoat) {
    const kws = getEffectiveKeywords(state, inst.instanceId, layerMap);
    if (!hasKeyword(kws, 'flying')) return true;
  }

  // Lovestruck Beast: "This creature can't attack unless you control a 1/1 creature."
  if (!inst.faceDown && !layerMap?.[inst.instanceId]?.abilitiesRemoved) {
    const nLow = (layerMap?.[inst.instanceId]?.activeName ?? inst.card.name).trim().toLowerCase();
    if (nLow === 'lovestruck beast' || nLow === "lovestruck beast // heart's desire") {
      const hasOneOne = state.zones.battlefield.some((bfId) => {
        const p = state.cards[bfId];
        if (!p || isPhasedOut(p) || p.controllerId !== inst.controllerId) return false;
        const isCrea = layerMap?.[bfId] ? layerMap[bfId].isCreature : isActiveCreature(p, state.turnNumber);
        if (!isCrea) return false;
        const pt = getEffectivePowerToughness(state, bfId, layerMap);
        return Boolean(pt && pt.power === 1 && pt.toughness === 1);
      });
      if (!hasOneOne) return true;
    }
  }

  if (!inst.faceDown && !layerMap?.[inst.instanceId]?.abilitiesRemoved) {
    const oracle = getActiveOracleText(inst).replace(/\([^)]*\)/g, '');
    const selfPat = getSelfCombatSubjectPattern(inst);
    const selfCantAttack = new RegExp(`^${selfPat}\\s+can't\\s+attack(?:\\s+or\\s+block)?\\.?$`, 'i');
    for (const rawLine of oracle.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/\bunless\b|\balone\b|\bif\b|\bas\s+long\s+as\b/i.test(line)) continue;
      if (selfCantAttack.test(line)) return true;
    }
  }
  for (const bfId of state.zones.battlefield) {
    const att = state.cards[bfId];
    if (!att || att.faceDown || isPhasedOut(att) || att.attachedTo !== inst.instanceId) continue;
    if (layerMap?.[bfId]?.abilitiesRemoved) continue;
    const attOracle = getActiveOracleText(att).replace(/\([^)]*\)/g, '');
    for (const rawLine of attOracle.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/\bunless\b|\balone\b|\bif\b|\bas\s+long\s+as\b/i.test(line)) continue;
      if (/(?:enchanted|equipped)\s+creature\s+can't\s+attack\b/i.test(line)) return true;
    }
  }
  return false;
}

const KNOWN_ATTACK_TAX_SOURCES = new Set<string>([
  'propaganda',
  'ghostly prison',
  'sphere of safety',
  'baird, steward of argive',
  "norn's annex",
  'windborn muse',
]);

/**
 * CR 508.1d: Determine whether attacking `defendingPlayerId` imposes an attack tax
 * (Propaganda, Ghostly Prison, Sphere of Safety, Baird, Norn's Annex, Windborn Muse, etc.).
 * Respects `faceDown`, `isPhasedOut`, and Layer-6 `abilitiesRemoved`!
 */
export function hasAttackTaxAgainstPlayer(
  state: GameState,
  defendingPlayerId: string,
  layerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  if (getAttackTaxPerCreature(state, defendingPlayerId, false, layerMap) > 0) {
    return true;
  }
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || perm.faceDown || isPhasedOut(perm) || perm.controllerId !== defendingPlayerId) continue;
    if (layerMap?.[bfId]?.abilitiesRemoved) continue;
    const nameLow = perm.card.name.trim().toLowerCase();
    if (KNOWN_ATTACK_TAX_SOURCES.has(nameLow)) return true;
    const oracle = getActiveOracleText(perm).replace(/\([^)]*\)/g, '');
    if (/creatures?\s+can't\s+attack\s+you[^.\n]*\bunless\s+their\s+controller\s+pays\b/i.test(oracle)) {
      return true;
    }
  }
  return false;
}

/**
 * CR 508.1d: Return all eligible attacker instanceIds controlled by `playerId` that MUST
 * attack each combat if able (via own static text or attached Aura/Equipment).
 * Shared by `combat.ts`, `reducer.ts` (`PASS_PRIORITY` / `ADVANCE_STEP`), and `bot.ts`!
 * Skips mandatory-attack enforcement when EVERY living opponent imposes an attack tax (CR 508.1d).
 */
export function getMustAttackEachCombatIds(
  state: GameState,
  playerId: string,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): string[] {
  const livingOpponents = state.players.filter((p) => p.id !== playerId && !p.eliminated);
  if (livingOpponents.length === 0) return [];

  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;

  // CR 508.1d: A player is never required to pay a cost (Propaganda/Ghostly Prison/etc.) to satisfy a must-attack requirement,
  // nor violate Silent Arbiter/Crawlspace/Mirri caps or CR 701.38 Goad restrictions!
  const globalLim = getCombatAttackerLimits(state, undefined, layerMap);
  if (globalLim.globalMax === 0) return [];

  const taxFreeOpenOpponents = livingOpponents.filter(
    (opp) =>
      !hasAttackTaxAgainstPlayer(state, opp.id, layerMap) &&
      getCombatAttackerLimits(state, opp.id, layerMap).perDefenderMax !== 0
  );
  if (taxFreeOpenOpponents.length === 0) return [];

  const eligible = getEligibleAttackers(state, playerId, layerMap);
  if (eligible.length === 0) return [];

  const mustIds: string[] = [];
  for (const eligId of eligible) {
    const eligInst = state.cards[eligId];
    if (!eligInst || isPhasedOut(eligInst)) continue;
    let mustAttack = false;
    if (!eligInst.faceDown && !layerMap?.[eligId]?.abilitiesRemoved) {
      const oracle = getActiveOracleText(eligInst).replace(/\([^)]*\)/g, '');
      const selfPat = getSelfCombatSubjectPattern(eligInst);
      const selfMustRe = new RegExp(`^${selfPat}\\s+attacks\\s+each\\s+combat\\s+if\\s+able\\.?$`, 'i');
      for (const rawLine of oracle.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/^(?:enchanted|equipped)\s+creature\b/i.test(line)) continue;
        if (selfMustRe.test(line)) {
          mustAttack = true;
          break;
        }
      }
    }
    if (!mustAttack) {
      for (const bfId of state.zones.battlefield) {
        const att = state.cards[bfId];
        if (!att || att.faceDown || isPhasedOut(att) || att.attachedTo !== eligId) continue;
        if (layerMap?.[bfId]?.abilitiesRemoved) continue;
        const attOracle = getActiveOracleText(att).replace(/\([^)]*\)/g, '');
        if (/(?:enchanted|equipped)\s+creature[^.\n]*\battacks\s+each\s+combat\s+if\s+able\b/i.test(attOracle)) {
          mustAttack = true;
          break;
        }
      }
    }
    if (mustAttack) {
      // Intersect per-creature CR 701.38 Goad allowed opponents with tax-free open opponents (including Nils counter tax!)
      const freeOppsForCreature = taxFreeOpenOpponents.filter(
        (opp) => getAttackTaxForAttacker(state, eligId, opp.id, false, layerMap) === 0
      );
      const goad = getGoadConstraints(state, eligId, layerMap);
      const hasLegalFreeTarget =
        goad.isGoaded && goad.requiredDefendingPlayerIds.length > 0
          ? freeOppsForCreature.some((opp) => goad.requiredDefendingPlayerIds.includes(opp.id))
          : freeOppsForCreature.length > 0;
      if (hasLegalFreeTarget) {
        mustIds.push(eligId);
      }
    }
  }
  return mustIds;
}

/** Return all creature instanceIds controlled by `playerId` legally able to attack right now. */
export function getEligibleAttackers(
  state: GameState,
  playerId: string,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): string[] {
  if (state.status !== 'playing') return [];
  const activePlayer = state.players[state.activePlayerIndex];
  if (!activePlayer || activePlayer.id !== playerId || activePlayer.eliminated) return [];
  if (state.step !== 'declare_attackers') return [];
  if (state.combat.attackers.length > 0) return [];

  const hasOpponent = state.players.some((p) => p.id !== playerId && !p.eliminated);
  if (!hasOpponent) return [];

  let layerMap: Record<string, ComputedCardCharacteristics> | null | undefined = precomputedLayerMap;
  if (layerMap === undefined) {
    layerMap =
      hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  }
  const defendersCanAttack = state.zones.battlefield.some((bid) => {
    const p = state.cards[bid];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== playerId) return false;
    if (layerMap?.[bid]?.abilitiesRemoved) return false;
    const nLow = p.card.name.trim().toLowerCase();
    if (nLow === 'high alert' || nLow === 'arcades, the strategist') return true;
    const oLow = getActiveFaceOracleText(p).toLowerCase();
    return /creatures?\s+you\s+control\s+with\s+defender\s+can\s+attack\s+as\s+though\s+they\s+didn't\s+have\s+defender/.test(oLow);
  });

  const eligible: string[] = [];
  const atkBatchKey = {};
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.controllerId !== playerId) continue;
    const isCrea = layerMap?.[id] ? layerMap[id].isCreature : isActiveCreature(inst, state.turnNumber);
    if (!isCrea) continue;
    if (inst.tapped) continue;

    const kws = getEffectiveKeywords(state, id, layerMap, atkBatchKey);
    if (hasKeyword(kws, 'defender') && !defendersCanAttack) continue;
    if (inst.summoningSick && !hasKeyword(kws, 'haste')) continue;
    if (isCreaturePreventedFromAttacking(state, inst, layerMap)) continue;

    eligible.push(id);
  }
  return eligible;
}

/** Check whether `defenderId` controls an active Masako the Humorless (tapped creatures may block). */
function hasMasakoTheHumorless(
  state: GameState,
  defenderId: string,
  layerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  for (const bfId of state.zones.battlefield) {
    const p = state.cards[bfId];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== defenderId) continue;
    if (layerMap?.[bfId]?.abilitiesRemoved) continue;
    if ((layerMap?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase() === 'masako the humorless') return true;
  }
  return false;
}

/** Check whether an attacker cannot be blocked by more than one creature (e.g. Hungering Hydra, Alpha Authority). */
function isSingleBlockerOnlyAttacker(
  state: GameState,
  attackerId: string,
  layerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  const atk = state.cards[attackerId];
  if (!atk || atk.faceDown || isPhasedOut(atk)) return false;
  if (!layerMap?.[attackerId]?.abilitiesRemoved) {
    const nLow = atk.card.name.trim().toLowerCase();
    if (nLow === 'hungering hydra') return true;
    const oracle = getActiveFaceOracleText(atk).toLowerCase();
    if (/can't be blocked by more than one creature/.test(oracle)) return true;
  }
  return state.zones.battlefield.some((id) => {
    const att = state.cards[id];
    if (!att || att.faceDown || isPhasedOut(att) || att.attachedTo !== attackerId) return false;
    if (layerMap?.[id]?.abilitiesRemoved) return false;
    const nLow = att.card.name.trim().toLowerCase();
    return (
      nLow === 'alpha authority' ||
      /(?:enchanted|equipped)\s+creature[^.\n]*\bcan't\s+be\s+blocked\s+by\s+more\s+than\s+one\s+creature\b/i.test(
        getActiveOracleText(att)
      )
    );
  });
}

/** Return all creature instanceIds controlled by `playerId` legally able to block an incoming attacker. */
export function getEligibleBlockers(
  state: GameState,
  playerId: string,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null,
  precomputedCtx?: CombatBlockContext
): string[] {
  if (state.status !== 'playing') return [];
  if (state.step !== 'declare_blockers') return [];
  if (hasDefenderDeclaredBlockers(state, playerId)) return [];

  const incomingAttackers = state.combat.attackers.filter(
    (a) => a.defendingPlayerId === playerId
  );
  if (incomingAttackers.length === 0) return [];

  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const masakoActive = hasMasakoTheHumorless(state, playerId, layerMap);
  const candidateBlockers: string[] = [];
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.controllerId !== playerId) continue;
    const isCrea = layerMap?.[id] ? layerMap[id].isCreature : isActiveCreature(inst, state.turnNumber);
    if (!isCrea) continue;
    if (inst.tapped && !masakoActive) continue;
    candidateBlockers.push(id);
  }
  if (candidateBlockers.length === 0) return [];

  const ctx = precomputedCtx ?? createCombatBlockContext(state, layerMap);
  const filteredBlockers = ctx.layerMap
    ? candidateBlockers.filter((bid) => {
        const lc = ctx.layerMap![bid];
        return !lc || lc.isCreature;
      })
    : candidateBlockers;
  if (filteredBlockers.length === 0) return [];

  // Respect Menace (CR 702.110): a lone blocker cannot legally block a Menace attacker alone.
  // Compute legal (blocker, attacker) pairs ONCE instead of re-evaluating O(A * B) twice!
  const eligibleBlockerSet = new Set<string>();
  for (const atk of incomingAttackers) {
    const legalForAtk: string[] = [];
    for (const bid of filteredBlockers) {
      if (getBlockIneligibilityReason(state, bid, atk.attackerId, ctx.layerMap, ctx) === null) {
        legalForAtk.push(bid);
      }
    }
    const atkKws = ctx.getKeywords(atk.attackerId);
    const minRequired = hasKeyword(atkKws, 'menace') ? 2 : 1;
    if (legalForAtk.length >= minRequired) {
      for (const bid of legalForAtk) {
        eligibleBlockerSet.add(bid);
      }
    }
  }

  if (eligibleBlockerSet.size === 0) return [];
  // Preserve exact battlefield ordering of candidateBlockers
  return candidateBlockers.filter((id) => eligibleBlockerSet.has(id));
}

const LANDWALK_SUBTYPES: Array<{ keyword: string; subtype: string; label: string }> = [
  { keyword: 'plainswalk', subtype: 'plains', label: 'Plainswalk' },
  { keyword: 'islandwalk', subtype: 'island', label: 'Islandwalk' },
  { keyword: 'swampwalk', subtype: 'swamp', label: 'Swampwalk' },
  { keyword: 'mountainwalk', subtype: 'mountain', label: 'Mountainwalk' },
  { keyword: 'forestwalk', subtype: 'forest', label: 'Forestwalk' },
];

const PROTECTION_COLOR_MAP: Array<{ keyword: string; color: ManaColor; label: string }> = [
  { keyword: 'protection from white', color: 'W', label: 'Protection from white' },
  { keyword: 'protection from blue', color: 'U', label: 'Protection from blue' },
  { keyword: 'protection from black', color: 'B', label: 'Protection from black' },
  { keyword: 'protection from red', color: 'R', label: 'Protection from red' },
  { keyword: 'protection from green', color: 'G', label: 'Protection from green' },
];

const COLOR_WORD_TO_CODE: Record<string, ManaColor> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

function getActiveOracleText(inst: CardInstance): string {
  if (inst.activeFaceIndex !== undefined && inst.card.cardFaces?.[inst.activeFaceIndex]?.oracleText) {
    return inst.card.cardFaces[inst.activeFaceIndex].oracleText ?? '';
  }
  return inst.card.oracleText ?? '';
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface ProtectionClauseMeta {
  everythingOrCreatures: boolean;
  allColors: boolean;
  multicolored: boolean;
  monocolored: boolean;
  artifacts: boolean;
  colorPairs: Array<{ code: ManaColor; word: string }>;
}

function parseProtectionClauseMeta(text: string): ProtectionClauseMeta | null {
  if (!text.includes('protection from ')) return null;
  const everythingOrCreatures = /\bprotection from (?:everything|creatures)\b/.test(text);
  const allColors = /\bprotection from all colors\b/.test(text);
  const multicolored = /\bprotection from multicolored\b/.test(text);
  const monocolored = /\bprotection from monocolored\b/.test(text);
  const artifacts = /\bprotection from artifacts\b/.test(text);
  const colorPairs: Array<{ code: ManaColor; word: string }> = [];
  const colorProtRegex =
    /\bprotection from (white|blue|black|red|green)(?:\s+and\s+(?:from\s+)?(white|blue|black|red|green))?/g;
  let m: RegExpExecArray | null;
  while ((m = colorProtRegex.exec(text)) !== null) {
    const c1 = COLOR_WORD_TO_CODE[m[1]];
    if (c1) colorPairs.push({ code: c1, word: m[1] });
    if (m[2]) {
      const c2 = COLOR_WORD_TO_CODE[m[2]];
      if (c2) colorPairs.push({ code: c2, word: m[2] });
    }
  }
  if (
    !everythingOrCreatures &&
    !allColors &&
    !multicolored &&
    !monocolored &&
    !artifacts &&
    colorPairs.length === 0
  ) {
    return null;
  }
  return { everythingOrCreatures, allColors, multicolored, monocolored, artifacts, colorPairs };
}

function evalProtectionMeta(
  meta: ProtectionClauseMeta | null,
  blkColors: readonly ManaColor[],
  blkIsArtifact: boolean
): string | null {
  if (!meta) return null;
  if (meta.everythingOrCreatures) return 'Protection';
  if (meta.allColors && blkColors.length > 0) return 'Protection from all colors';
  if (meta.multicolored && blkColors.length >= 2) return 'Protection from multicolored';
  if (meta.monocolored && blkColors.length === 1) return 'Protection from monocolored';
  if (meta.artifacts && blkIsArtifact) return 'Protection from artifacts';
  for (let i = 0; i < meta.colorPairs.length; i++) {
    const cp = meta.colorPairs[i];
    if (blkColors.includes(cp.code)) {
      return `Protection from ${cp.word}`;
    }
  }
  return null;
}

interface CombatCardEvasionMeta {
  cannotBlockByOracle: boolean;
  unblockableByOracle: boolean;
  powerLteMax: number | null;
  powerGteMin: number | null;
  oracleProtection: ProtectionClauseMeta | null;
  isAttachedUnblockable: boolean;
  attachedProtection: ProtectionClauseMeta | null;
}

interface CachedCombatEvasionFaces {
  name: string;
  oracleText: string | undefined;
  cardFaces: CardInstance['card']['cardFaces'];
  defaultFace: CombatCardEvasionMeta | null;
  extraFaces?: Map<number, CombatCardEvasionMeta>;
}

const combatEvasionMetaCache = new WeakMap<CardInstance['card'], CachedCombatEvasionFaces>();

function buildCombatCardEvasionMeta(inst: CardInstance): CombatCardEvasionMeta {
  const oracleLower = getActiveOracleText(inst).toLowerCase();
  const nameLower = inst.card.name.toLowerCase();
  let cannotBlockByOracle = false;
  let unblockableByOracle = false;
  let powerLteMax: number | null = null;
  let powerGteMin: number | null = null;

  if (oracleLower.includes("can't block") || oracleLower.includes("can't be blocked")) {
    const fullEsc = escapeRegexLiteral(nameLower);
    const shortName = inst.card.name.includes(',')
      ? inst.card.name.split(',')[0].trim().toLowerCase()
      : '';
    const shortEsc = shortName.length >= 3 ? `|${escapeRegexLiteral(shortName)}` : '';

    if (oracleLower.includes("can't block")) {
      cannotBlockByOracle = new RegExp(
        `(?:^|\\n)(?:(?:${fullEsc}${shortEsc}|this creature)\\s+)?can't block(?:\\s+and\\s+can't\\s+be\\s+blocked)?\\.?$`,
        'm'
      ).test(oracleLower);
    }
    if (oracleLower.includes("can't be blocked")) {
      unblockableByOracle = new RegExp(
        `(?:^|\\n)(?:(?:${fullEsc}${shortEsc}|this creature)(?:\\s+can't block and)?\\s+)?can't be blocked\\.?$`,
        'm'
      ).test(oracleLower);
      const lteMatch = oracleLower.match(/can't be blocked by creatures with power (\d+) or less/);
      if (lteMatch) powerLteMax = parseInt(lteMatch[1], 10);
      const gteMatch = oracleLower.match(/can't be blocked by creatures with power (\d+) or greater/);
      if (gteMatch) powerGteMin = parseInt(gteMatch[1], 10);
    }
  }

  const oracleProtection = parseProtectionClauseMeta(oracleLower);
  const isAttachedUnblockable =
    nameLower === 'whispersilk cloak' ||
    nameLower === 'aether tunnel' ||
    (oracleLower.includes("can't be blocked") &&
      /(?:equipped|enchanted)\s+creature(?:\s+[^.\n]*?\band)?\s+can't\s+be\s+blocked(?:\s*\.|\s*,|\s*$)/.test(
        oracleLower
      ));

  let attachedProtection: ProtectionClauseMeta | null = null;
  if (oracleLower.includes('protection from ')) {
    const grantedMatch = oracleLower.match(
      /(?:equipped|enchanted) creature[^.\n]*\b(protection from [^.\n]+)/
    );
    if (grantedMatch) {
      attachedProtection = parseProtectionClauseMeta(grantedMatch[1]);
    }
  }

  return {
    cannotBlockByOracle,
    unblockableByOracle,
    powerLteMax,
    powerGteMin,
    oracleProtection,
    isAttachedUnblockable,
    attachedProtection,
  };
}

function getCombatCardEvasionMeta(inst: CardInstance): CombatCardEvasionMeta {
  const card = inst.card;
  const faceIdx = inst.activeFaceIndex;
  let cached = combatEvasionMetaCache.get(card);
  if (
    !cached ||
    cached.name !== card.name ||
    cached.oracleText !== card.oracleText ||
    cached.cardFaces !== card.cardFaces
  ) {
    cached = {
      name: card.name,
      oracleText: card.oracleText,
      cardFaces: card.cardFaces,
      defaultFace: null,
    };
    combatEvasionMetaCache.set(card, cached);
  }
  if (faceIdx === undefined) {
    if (!cached.defaultFace) {
      cached.defaultFace = buildCombatCardEvasionMeta(inst);
    }
    return cached.defaultFace;
  }
  let extra = cached.extraFaces;
  if (!extra) {
    extra = new Map();
    cached.extraFaces = extra;
  }
  let faceMeta = extra.get(faceIdx);
  if (!faceMeta) {
    faceMeta = buildCombatCardEvasionMeta(inst);
    extra.set(faceIdx, faceMeta);
  }
  return faceMeta;
}

/**
 * Reusable single-combat-step context that hoists layer evaluation, battlefield attachments,
 * per-creature keywords/PT, and defender land subtypes ONCE instead of O(A × B × BF)!
 */
export interface CombatBlockContext {
  readonly layerMap: Record<string, ComputedCardCharacteristics> | null;
  getKeywords: (instanceId: string) => string[];
  getPT: (instanceId: string) => ReturnType<typeof getEffectivePowerToughness>;
  getAttachments: (hostId: string) => readonly CardInstance[];
  defenderHasLandSubtype: (defenderId: string, subtype: string) => boolean;
  getChampionOfLambholtMinPower: (attackerControllerId: string) => number;
  hasTetsukoForController: (attackerControllerId: string) => boolean;
  hasDelneyForController: (attackerControllerId: string) => boolean;
  hasMasakoForController: (defenderId: string) => boolean;
  isNonFlyingCantBlockThisTurn: () => boolean;
}

const EMPTY_ATTACHMENTS: readonly CardInstance[] = [];

export function createCombatBlockContext(
  state: GameState,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): CombatBlockContext {
  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;

  const keywordsCache = new Map<string, string[]>();
  const ptCache = new Map<string, ReturnType<typeof getEffectivePowerToughness>>();
  let attachmentsByHost: Map<string, CardInstance[]> | null = null;
  const defenderLandsCache = new Map<string, Set<string>>();

  const getAttachments = (hostId: string): readonly CardInstance[] => {
    if (attachmentsByHost === null) {
      attachmentsByHost = new Map<string, CardInstance[]>();
      for (const bfId of state.zones.battlefield) {
        const att = state.cards[bfId];
        if (!att || att.faceDown || !att.attachedTo || isPhasedOut(att)) continue;
        if (layerMap?.[bfId]?.abilitiesRemoved) continue;
        const list = attachmentsByHost.get(att.attachedTo);
        if (list) list.push(att);
        else attachmentsByHost.set(att.attachedTo, [att]);
      }
    }
    return attachmentsByHost.get(hostId) ?? EMPTY_ATTACHMENTS;
  };

  const defenderHasLandSubtype = (defenderId: string, subtype: string): boolean => {
    let subs = defenderLandsCache.get(defenderId);
    if (!subs) {
      subs = new Set<string>();
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (!perm || isPhasedOut(perm) || perm.controllerId !== defenderId) continue;
        if (layerMap) {
          const chars = layerMap[bfId];
          if (!chars || !chars.isLand) continue;
          for (const s of chars.subtypes) subs.add(s.toLowerCase());
        } else if (isLand(perm.card)) {
          const tl = perm.card.typeLine.toLowerCase();
          for (const lw of LANDWALK_SUBTYPES) {
            if (tl.includes(lw.subtype)) subs.add(lw.subtype);
          }
        }
      }
      defenderLandsCache.set(defenderId, subs);
    }
    return subs.has(subtype);
  };

  const blockReadBatch = {};
  let championMinPowerByController: Map<string, number> | null = null;
  let tetsukoControllers: Set<string> | null = null;
  let delneyControllers: Set<string> | null = null;
  let masakoControllers: Set<string> | null = null;
  let nonFlyingCantBlockCached: boolean | null = null;

  const getPTCached = (instanceId: string) => {
    let pt = ptCache.get(instanceId);
    if (pt === undefined) {
      pt = getEffectivePowerToughness(state, instanceId, layerMap, blockReadBatch);
      ptCache.set(instanceId, pt);
    }
    return pt;
  };

  const initGlobalEvasionScans = (): void => {
    championMinPowerByController = new Map<string, number>();
    tetsukoControllers = new Set<string>();
    delneyControllers = new Set<string>();
    masakoControllers = new Set<string>();
    for (let i = 0; i < state.zones.battlefield.length; i++) {
      const bfId = state.zones.battlefield[i];
      const perm = state.cards[bfId];
      if (!perm || isPhasedOut(perm) || perm.faceDown) continue;
      if (layerMap?.[bfId]?.abilitiesRemoved) continue;
      const n = (layerMap?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase();
      if (n === 'champion of lambholt') {
        const pt = getPTCached(bfId);
        if (pt) {
          const prev = championMinPowerByController.get(perm.controllerId) ?? -Infinity;
          if (pt.power > prev) championMinPowerByController.set(perm.controllerId, pt.power);
        }
      } else if (n === 'tetsuko umezawa, fugitive') {
        tetsukoControllers.add(perm.controllerId);
      } else if (n === 'delney, streetwise lookout') {
        delneyControllers.add(perm.controllerId);
      } else if (n === 'masako the humorless') {
        masakoControllers.add(perm.controllerId);
      }
    }
  };

  return {
    layerMap,
    getKeywords(instanceId: string): string[] {
      let kws = keywordsCache.get(instanceId);
      if (kws === undefined) {
        kws = getEffectiveKeywords(state, instanceId, layerMap, blockReadBatch);
        keywordsCache.set(instanceId, kws);
      }
      return kws;
    },
    getPT: getPTCached,
    getAttachments,
    defenderHasLandSubtype,
    getChampionOfLambholtMinPower(attackerControllerId: string): number {
      if (championMinPowerByController === null) initGlobalEvasionScans();
      return championMinPowerByController!.get(attackerControllerId) ?? -Infinity;
    },
    hasTetsukoForController(attackerControllerId: string): boolean {
      if (tetsukoControllers === null) initGlobalEvasionScans();
      return tetsukoControllers!.has(attackerControllerId);
    },
    hasDelneyForController(attackerControllerId: string): boolean {
      if (delneyControllers === null) initGlobalEvasionScans();
      return delneyControllers!.has(attackerControllerId);
    },
    hasMasakoForController(defenderId: string): boolean {
      if (masakoControllers === null) initGlobalEvasionScans();
      return masakoControllers!.has(defenderId);
    },
    isNonFlyingCantBlockThisTurn(): boolean {
      if (nonFlyingCantBlockCached === null) {
        const turnStr = String(state.turnNumber);
        nonFlyingCantBlockCached = false;
        for (const cid in state.cards) {
          const c = state.cards[cid];
          if (c?.notes && getInternalTagValue(c, 'nonflying_cant_block_turn') === turnStr) {
            nonFlyingCantBlockCached = true;
            break;
          }
        }
      }
      return nonFlyingCantBlockCached;
    },
  };
}

/**
 * Pure CR blocking legality evaluator returning `null` if `blockerId` can legally block
 * `attackerId`, or a concise human-readable reason string if blocking is prohibited.
 * Enforces: Phasing, Tapped, Decayed / Can't block, Unblockable, Power-gated evasion,
 * Flying / Reach, Shadow, Horsemanship, Skulk, Fear, Intimidate, Landwalk, and Protection.
 */
export function getBlockIneligibilityReason(
  state: GameState,
  blockerId: string,
  attackerId: string,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null,
  ctx?: CombatBlockContext
): string | null {
  const blocker = state.cards[blockerId];
  const attacker = state.cards[attackerId];
  if (!blocker || !attacker) return 'Invalid creature';
  if (blocker.zone !== 'battlefield' || attacker.zone !== 'battlefield') return 'Not on battlefield';
  if (isPhasedOut(blocker) || isPhasedOut(attacker)) return 'Phased out';

  const layerMap = ctx
    ? ctx.layerMap
    : precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  if (blocker.tapped) {
    const masakoActive = ctx
      ? ctx.hasMasakoForController(blocker.controllerId)
      : hasMasakoTheHumorless(state, blocker.controllerId, layerMap);
    if (!masakoActive) return 'Tapped';
  }
  const atkChars = layerMap?.[attackerId] ?? null;
  const blkChars = layerMap?.[blockerId] ?? null;
  if ((blkChars && !blkChars.isCreature) || (atkChars && !atkChars.isCreature)) {
    return 'Not a creature';
  }

  const blkIsCreature = blkChars ? blkChars.isCreature : isActiveCreature(blocker, state.turnNumber);
  const atkIsCreature = atkChars ? atkChars.isCreature : isActiveCreature(attacker, state.turnNumber);
  if (!blkIsCreature || !atkIsCreature) {
    return 'Not a creature';
  }

  const atkKws = ctx ? ctx.getKeywords(attackerId) : getEffectiveKeywords(state, attackerId, layerMap);
  const blkKws = ctx ? ctx.getKeywords(blockerId) : getEffectiveKeywords(state, blockerId, layerMap);
  const atkColors: ManaColor[] = atkChars ? atkChars.colors : attacker.card.colors;
  const blkColors: ManaColor[] = blkChars ? blkChars.colors : blocker.card.colors;
  const blkIsArtifact = blkChars ? blkChars.isArtifact : isArtifact(blocker.card);

  // Blocker "can't block" rules (Decayed CR 702.147a, EOT tags, intrinsic oracle text)
  if (hasKeyword(blkKws, 'decayed')) {
    return 'Decayed (cannot block)';
  }
  if (blocker.notes && hasInternalTag(blocker, 'cant_block_eot')) {
    return 'Cannot block this turn';
  }
  if (blocker.notes && hasInternalTag(blocker, 'cant_block')) {
    return 'Cannot block';
  }
  const blkEvasion = !blocker.faceDown && !blkChars?.abilitiesRemoved ? getCombatCardEvasionMeta(blocker) : null;
  if (blkEvasion?.cannotBlockByOracle) {
    return 'Cannot block';
  }
  if (!blkChars?.abilitiesRemoved) {
    const blkOracle = getActiveOracleText(blocker).toLowerCase();
    if (/can block only creatures with flying/i.test(blkOracle) && !hasKeyword(atkKws, 'flying')) {
      return 'Can block only creatures with flying';
    }
  }

  // Attached Aura/Equipment blocking prohibitions (e.g. Dreadful Apathy, Pacifism, Arrest: "Enchanted creature can't attack or block.")
  const blkAttachments = ctx ? ctx.getAttachments(blockerId) : null;
  if (blkAttachments) {
    for (let i = 0; i < blkAttachments.length; i++) {
      const attOracle = getActiveOracleText(blkAttachments[i]).replace(/\([^)]*\)/g, '');
      if (/(?:enchanted|equipped)\s+creature\s+can't\s+(?:attack\s+or\s+)?block\b/i.test(attOracle)) {
        return `Cannot block (${blkAttachments[i].card.name})`;
      }
    }
  } else {
    for (const bfId of state.zones.battlefield) {
      const att = state.cards[bfId];
      if (!att || att.faceDown || isPhasedOut(att) || att.attachedTo !== blockerId) continue;
      if (layerMap?.[bfId]?.abilitiesRemoved) continue;
      const attOracle = getActiveOracleText(att).replace(/\([^)]*\)/g, '');
      if (/(?:enchanted|equipped)\s+creature\s+can't\s+(?:attack\s+or\s+)?block\b/i.test(attOracle)) {
        return `Cannot block (${att.card.name})`;
      }
    }
  }

  // Champion of Lambholt: "Creatures with power less than Champion of Lambholt's power can't block creatures you control."
  if (ctx) {
    const champMinPower = ctx.getChampionOfLambholtMinPower(attacker.controllerId);
    if (champMinPower > -Infinity) {
      const blkPt = ctx.getPT(blockerId);
      if (blkPt && blkPt.power < champMinPower) {
        return `Champion of Lambholt (power < ${champMinPower})`;
      }
    }
  } else {
    for (const bfId of state.zones.battlefield) {
      const perm = state.cards[bfId];
      if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== attacker.controllerId) continue;
      if (perm.card.name.trim().toLowerCase() !== 'champion of lambholt') continue;
      if (layerMap?.[bfId]?.abilitiesRemoved) continue;
      const champPt = getEffectivePowerToughness(state, bfId, layerMap);
      const blkPt = getEffectivePowerToughness(state, blockerId, layerMap);
      if (champPt && blkPt && blkPt.power < champPt.power) {
        return `Champion of Lambholt (power < ${champPt.power})`;
      }
    }
  }

  // Unblockable checks: keyword (`Unblockable`), EOT tags, intrinsic oracle text, power-gated evasion, attached unblockable
  if ((attacker.notes && hasInternalTag(attacker, 'unblockable_eot')) || hasKeyword(atkKws, 'unblockable')) {
    return 'Unblockable';
  }

  // Tetsuko Umezawa, Fugitive: "Creatures you control with power or toughness 1 or less can't be blocked."
  const hasTetsuko = ctx
    ? ctx.hasTetsukoForController(attacker.controllerId)
    : state.zones.battlefield.some((id) => {
        const p = state.cards[id];
        return Boolean(
          p &&
            !isPhasedOut(p) &&
            !p.faceDown &&
            p.controllerId === attacker.controllerId &&
            !layerMap?.[id]?.abilitiesRemoved &&
            p.card.name.trim().toLowerCase() === 'tetsuko umezawa, fugitive'
        );
      });
  if (hasTetsuko) {
    const atkPt = ctx ? ctx.getPT(attackerId) : getEffectivePowerToughness(state, attackerId, layerMap);
    if (atkPt && (atkPt.power <= 1 || atkPt.toughness <= 1)) {
      return 'Unblockable (Tetsuko Umezawa)';
    }
  }

  // Delney, Streetwise Lookout: "Creatures you control with power 2 or less can't be blocked by creatures with power 3 or greater."
  const hasDelney = ctx
    ? ctx.hasDelneyForController(attacker.controllerId)
    : state.zones.battlefield.some((id) => {
        const p = state.cards[id];
        return Boolean(
          p &&
            !isPhasedOut(p) &&
            !p.faceDown &&
            p.controllerId === attacker.controllerId &&
            !layerMap?.[id]?.abilitiesRemoved &&
            (layerMap?.[id]?.activeName ?? p.card.name).trim().toLowerCase() === 'delney, streetwise lookout'
        );
      });
  if (hasDelney) {
    const atkPt = ctx ? ctx.getPT(attackerId) : getEffectivePowerToughness(state, attackerId, layerMap);
    const blkPt = ctx ? ctx.getPT(blockerId) : getEffectivePowerToughness(state, blockerId, layerMap);
    if (atkPt && blkPt && atkPt.power <= 2 && blkPt.power >= 3) {
      return 'Delney, Streetwise Lookout (power ≤ 2 cannot be blocked by power ≥ 3)';
    }
  }

  // Elusive Otter & Locke, Treasure Hunter power-comparison evasion
  if (!attacker.faceDown && !atkChars?.abilitiesRemoved) {
    const atkNameLow = (atkChars?.activeName ?? attacker.card.name).trim().toLowerCase();
    if (atkNameLow === 'elusive otter' || atkNameLow === "elusive otter // grove's bounty") {
      const atkPt = ctx ? ctx.getPT(attackerId) : getEffectivePowerToughness(state, attackerId, layerMap);
      const blkPt = ctx ? ctx.getPT(blockerId) : getEffectivePowerToughness(state, blockerId, layerMap);
      if (atkPt && blkPt && blkPt.power < atkPt.power) {
        return 'Elusive Otter (lesser power cannot block)';
      }
    } else if (atkNameLow === 'locke, treasure hunter') {
      const atkPt = ctx ? ctx.getPT(attackerId) : getEffectivePowerToughness(state, attackerId, layerMap);
      const blkPt = ctx ? ctx.getPT(blockerId) : getEffectivePowerToughness(state, blockerId, layerMap);
      if (atkPt && blkPt && blkPt.power > atkPt.power) {
        return 'Locke, Treasure Hunter (greater power cannot block)';
      }
    }
  }

  // Sundering Eruption: "Creatures without flying can't block this turn."
  if (!hasKeyword(blkKws, 'flying')) {
    let nonFlyingCantBlock = false;
    if (ctx) {
      nonFlyingCantBlock = ctx.isNonFlyingCantBlockThisTurn();
    } else {
      const turnStr = String(state.turnNumber);
      for (const cid in state.cards) {
        const c = state.cards[cid];
        if (c?.notes && getInternalTagValue(c, 'nonflying_cant_block_turn') === turnStr) {
          nonFlyingCantBlock = true;
          break;
        }
      }
    }
    if (nonFlyingCantBlock) {
      return 'Creatures without flying cannot block this turn';
    }
  }

  const atkEvasion = !attacker.faceDown && !atkChars?.abilitiesRemoved ? getCombatCardEvasionMeta(attacker) : null;
  if (atkEvasion) {
    if (atkEvasion.unblockableByOracle) {
      return 'Unblockable';
    }
    if ((atkChars?.activeName ?? attacker.card.name).trim().toLowerCase() === 'shoreline looter') {
      return 'Unblockable';
    }
    if (atkEvasion.powerLteMax !== null) {
      const blkPt = ctx ? ctx.getPT(blockerId) : getEffectivePowerToughness(state, blockerId, layerMap);
      if (blkPt && blkPt.power <= atkEvasion.powerLteMax) {
        return `Unblockable (power ≤ ${atkEvasion.powerLteMax})`;
      }
    }
    if (atkEvasion.powerGteMin !== null) {
      const blkPt = ctx ? ctx.getPT(blockerId) : getEffectivePowerToughness(state, blockerId, layerMap);
      if (blkPt && blkPt.power >= atkEvasion.powerGteMin) {
        return `Unblockable (power ≥ ${atkEvasion.powerGteMin})`;
      }
    }
  }

  const atkAttachments = ctx ? ctx.getAttachments(attackerId) : null;
  if (atkAttachments) {
    for (let i = 0; i < atkAttachments.length; i++) {
      const att = atkAttachments[i];
      if (getCombatCardEvasionMeta(att).isAttachedUnblockable) {
        return 'Unblockable';
      }
      const attNameLow = att.card.name.trim().toLowerCase();
      if (
        attNameLow === 'invisibility' ||
        /(?:enchanted|equipped)\s+creature\s+can't\s+be\s+blocked\s+except\s+by\s+walls\b/i.test(
          getActiveOracleText(att)
        )
      ) {
        const blkIsWall = layerMap?.[blockerId]
          ? layerMap[blockerId].subtypes.some((s) => s.toLowerCase() === 'wall') ||
            hasKeyword(layerMap[blockerId].keywords, 'changeling')
          : hasInstanceSubtype(state, blocker, 'wall');
        if (!blkIsWall) {
          return 'Invisibility (can only be blocked by Walls)';
        }
      }
    }
  } else {
    for (const bfId of state.zones.battlefield) {
      const att = state.cards[bfId];
      if (att && !att.faceDown && !isPhasedOut(att) && att.attachedTo === attackerId) {
        if (layerMap?.[bfId]?.abilitiesRemoved) continue;
        if (getCombatCardEvasionMeta(att).isAttachedUnblockable) {
          return 'Unblockable';
        }
        const attNameLow = att.card.name.trim().toLowerCase();
        if (
          attNameLow === 'invisibility' ||
          /(?:enchanted|equipped)\s+creature\s+can't\s+be\s+blocked\s+except\s+by\s+walls\b/i.test(
            getActiveOracleText(att)
          )
        ) {
          const blkIsWall = layerMap?.[blockerId]
            ? layerMap[blockerId].subtypes.some((s) => s.toLowerCase() === 'wall') ||
              hasKeyword(layerMap[blockerId].keywords, 'changeling')
            : hasInstanceSubtype(state, blocker, 'wall');
          if (!blkIsWall) {
            return 'Invisibility (can only be blocked by Walls)';
          }
        }
      }
    }
  }

  // Flying / Reach (CR 702.9 / 702.17)
  if (hasKeyword(atkKws, 'flying')) {
    if (!hasKeyword(blkKws, 'flying') && !hasKeyword(blkKws, 'reach')) {
      return 'Flying';
    }
  }

  // Shadow (CR 702.28): creatures with shadow can only block or be blocked by creatures with shadow
  const atkHasShadow = hasKeyword(atkKws, 'shadow');
  const blkHasShadow = hasKeyword(blkKws, 'shadow');
  if (atkHasShadow && !blkHasShadow) {
    return 'Shadow';
  }
  if (!atkHasShadow && blkHasShadow) {
    return 'Shadow (blocker only blocks shadow)';
  }

  // Horsemanship (CR 702.31)
  if (hasKeyword(atkKws, 'horsemanship') && !hasKeyword(blkKws, 'horsemanship')) {
    return 'Horsemanship';
  }

  // Skulk (CR 702.118): can't be blocked by creatures with greater power
  if (hasKeyword(atkKws, 'skulk')) {
    const atkPt = ctx ? ctx.getPT(attackerId) : getEffectivePowerToughness(state, attackerId, layerMap);
    const blkPt = ctx ? ctx.getPT(blockerId) : getEffectivePowerToughness(state, blockerId, layerMap);
    if (atkPt && blkPt && blkPt.power > atkPt.power) {
      return 'Skulk';
    }
  }

  // Fear (CR 702.36): can't be blocked except by artifact creatures and/or black creatures
  if (hasKeyword(atkKws, 'fear') && !blkIsArtifact && !blkColors.includes('B')) {
    return 'Fear';
  }

  // Intimidate (CR 702.13): can't be blocked except by artifact creatures and/or creatures sharing a color
  if (
    hasKeyword(atkKws, 'intimidate') &&
    !blkIsArtifact &&
    !blkColors.some((c) => atkColors.includes(c))
  ) {
    return 'Intimidate';
  }

  // Landwalk (CR 702.14)
  for (const lw of LANDWALK_SUBTYPES) {
    if (!hasKeyword(atkKws, lw.keyword)) continue;
    const defenderControlsMatchingLand = ctx
      ? ctx.defenderHasLandSubtype(blocker.controllerId, lw.subtype)
      : state.zones.battlefield.some((bfId) => {
          const perm = state.cards[bfId];
          if (!perm || isPhasedOut(perm) || perm.controllerId !== blocker.controllerId) return false;
          if (layerMap) {
            const chars = layerMap[bfId];
            if (!chars || !chars.isLand) return false;
            return chars.subtypes.some((s) => s.toLowerCase() === lw.subtype);
          }
          return isLand(perm.card) && perm.card.typeLine.toLowerCase().includes(lw.subtype);
        });
    if (defenderControlsMatchingLand) {
      return lw.label;
    }
  }

  // Protection (CR 702.16e — DEBT: cannot be blocked by creatures matching the protected quality)
  for (const prot of PROTECTION_COLOR_MAP) {
    if (hasKeyword(atkKws, prot.keyword) && blkColors.includes(prot.color)) {
      return prot.label;
    }
  }
  if (hasKeyword(atkKws, 'protection from creatures') || hasKeyword(atkKws, 'protection from everything')) {
    return 'Protection from creatures';
  }
  if (hasKeyword(atkKws, 'protection from multicolored') && blkColors.filter((c) => c !== 'C').length >= 2) {
    return 'Protection from multicolored';
  }
  if (hasKeyword(atkKws, 'protection from monocolored') && blkColors.filter((c) => c !== 'C').length === 1) {
    return 'Protection from monocolored';
  }
  if (hasKeyword(atkKws, 'protection from all colors') && blkColors.filter((c) => c !== 'C').length > 0) {
    return 'Protection from all colors';
  }
  if (hasKeyword(atkKws, 'protection from artifacts') && blkIsArtifact) {
    return 'Protection from artifacts';
  }
  if (atkEvasion?.oracleProtection) {
    const oracleProt = evalProtectionMeta(atkEvasion.oracleProtection, blkColors, blkIsArtifact);
    if (oracleProt) return oracleProt;
  }
  if (atkAttachments) {
    for (let i = 0; i < atkAttachments.length; i++) {
      const attProt = evalProtectionMeta(
        getCombatCardEvasionMeta(atkAttachments[i]).attachedProtection,
        blkColors,
        blkIsArtifact
      );
      if (attProt) return attProt;
    }
  } else {
    for (const bfId of state.zones.battlefield) {
      const att = state.cards[bfId];
      if (att && !att.faceDown && !isPhasedOut(att) && att.attachedTo === attackerId) {
        if (layerMap?.[bfId]?.abilitiesRemoved) continue;
        const attProt = evalProtectionMeta(
          getCombatCardEvasionMeta(att).attachedProtection,
          blkColors,
          blkIsArtifact
        );
        if (attProt) return attProt;
      }
    }
  }

  return null;
}

/** Check all evasion & blocking legality rules for a single blocker -> attacker pair. */
export function canCreatureBlockAttacker(
  state: GameState,
  blockerId: string,
  attackerId: string,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null,
  ctx?: CombatBlockContext
): boolean {
  return getBlockIneligibilityReason(state, blockerId, attackerId, precomputedLayerMap, ctx) === null;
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

  const atkLayerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  const eligibleSet = new Set(getEligibleAttackers(state, playerId, atkLayerMap));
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
      if (!pw || !isActivePlaneswalker(pw) || pw.controllerId !== defender.id) {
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

  // Enforce Silent Arbiter (max 1 attacker), Crawlspace (max 2 attackers at defender), tapped Mirri (max 1 attacker at defender)
  const limits = getCombatAttackerLimits(state, undefined, atkLayerMap);
  if (limits.globalMax !== null && combatAttackers.length > limits.globalMax) {
    return {
      ok: false,
      error: `No more than ${limits.globalMax} creature(s) can attack each combat (Silent Arbiter).`,
    };
  }
  const perDefenderAttackCounts = new Map<string, number>();
  let totalAttackTax = 0;
  for (const ca of combatAttackers) {
    // Crawlspace & tapped Mirri restrict creatures attacking YOU (NOT Planeswalkers you control!)
    if (!ca.defendingPlaneswalkerId) {
      perDefenderAttackCounts.set(
        ca.defendingPlayerId,
        (perDefenderAttackCounts.get(ca.defendingPlayerId) ?? 0) + 1
      );
    }
    totalAttackTax += getAttackTaxForAttacker(
      state,
      ca.attackerId,
      ca.defendingPlayerId,
      Boolean(ca.defendingPlaneswalkerId),
      atkLayerMap
    );
  }
  for (const [defId, cnt] of perDefenderAttackCounts) {
    const defLim = getCombatAttackerLimits(state, defId, atkLayerMap);
    if (defLim.perDefenderMax !== null && cnt > defLim.perDefenderMax) {
      return {
        ok: false,
        error: `No more than ${defLim.perDefenderMax} creature(s) can attack that player each combat.`,
      };
    }
  }

  // Enforce CR 701.38 Goad attack constraints BEFORE tapping attackers or paying taxes!
  const goadCheck = validateGoadAttackDeclarations(state, playerId, declarations);
  if (!goadCheck.ok) {
    return { ok: false, error: goadCheck.error ?? 'Goaded creature must attack a legal opponent.' };
  }

  // Enforce CR 508.1d "attacks each combat if able" requirement maximization (respecting taxes, Goad restrictions,
  // Silent Arbiter/Crawlspace/Mirri caps, Pacifism, summoning sickness, defender, tapped, faceDown, abilitiesRemoved!)
  const mustAttackIds = getMustAttackEachCombatIds(state, playerId, atkLayerMap);
  if (mustAttackIds.length > 0) {
    const mustAttackSet = new Set(mustAttackIds);
    const livingOpps = state.players.filter((p) => p.id !== playerId && !p.eliminated);
    const isMandatoryDeclared = (attackerId: string): boolean =>
      mustAttackSet.has(attackerId) || getGoadConstraints(state, attackerId, atkLayerMap).mustAttack;
    const voluntaryDeclared = combatAttackers.filter((ca) => !isMandatoryDeclared(ca.attackerId));
    const globalCapReached = limits.globalMax !== null && combatAttackers.length >= limits.globalMax;

    for (const mustId of mustAttackIds) {
      if (seenAttackers.has(mustId)) continue;
      const goad = getGoadConstraints(state, mustId, atkLayerMap);
      const validTaxFreeOpps = livingOpps.filter((opp) => {
        if (getAttackTaxForAttacker(state, mustId, opp.id, false, atkLayerMap) > 0) return false;
        if (getCombatAttackerLimits(state, opp.id, atkLayerMap).perDefenderMax === 0) return false;
        if (goad.isGoaded && goad.requiredDefendingPlayerIds.length > 0) {
          return goad.requiredDefendingPlayerIds.includes(opp.id);
        }
        return true;
      });
      if (validTaxFreeOpps.length === 0) continue;

      let canSatisfyMoreRequirements = false;
      if (globalCapReached) {
        // Under Silent Arbiter (globalMax = 1), declaring a voluntary Bear instead of Juggernaut violates CR 508.1d!
        canSatisfyMoreRequirements = voluntaryDeclared.some((vol) =>
          validTaxFreeOpps.some((opp) => {
            const defMax = getCombatAttackerLimits(state, opp.id, atkLayerMap).perDefenderMax;
            if (defMax === null) return true;
            const curCnt = perDefenderAttackCounts.get(opp.id) ?? 0;
            const freed = !vol.defendingPlaneswalkerId && vol.defendingPlayerId === opp.id ? 1 : 0;
            return curCnt - freed < defMax;
          })
        );
      } else {
        canSatisfyMoreRequirements = validTaxFreeOpps.some((opp) => {
          const defMax = getCombatAttackerLimits(state, opp.id, atkLayerMap).perDefenderMax;
          if (defMax === null) return true;
          const curCnt = perDefenderAttackCounts.get(opp.id) ?? 0;
          if (curCnt < defMax) return true;
          // At Crawlspace/Mirri cap on `opp`: still illegal if a voluntary attacker took `opp`'s slot over `mustId`!
          return voluntaryDeclared.some((vol) => !vol.defendingPlaneswalkerId && vol.defendingPlayerId === opp.id);
        });
      }

      if (canSatisfyMoreRequirements) {
        const mustInst = state.cards[mustId];
        return {
          ok: false,
          error: `${mustInst?.card.name ?? mustId} must attack each combat if able.`,
        };
      }
    }
  }

  // CR 508.1f -> 508.1i: Tap declared attackers without Vigilance BEFORE paying attack costs
  // so attacking mana dorks (e.g. Llanowar Elves) CANNOT tap themselves to pay Ghostly Prison / Propaganda!
  const prevCombat = state.combat;
  state.combat = {
    active: combatAttackers.length > 0,
    attackers: combatAttackers,
    blockers: [],
    damageAssigned: false,
  };
  const postDeclareLayerMap =
    combatAttackers.length > 0 && hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
  const preTappedAttackers: CardInstance[] = [];
  for (const atk of combatAttackers) {
    const inst = state.cards[atk.attackerId];
    if (!inst) continue;
    const kws = getEffectiveKeywords(state, atk.attackerId, postDeclareLayerMap);
    if (!hasKeyword(kws, 'vigilance') && !inst.tapped) {
      inst.tapped = true;
      preTappedAttackers.push(inst);
    }
  }

  if (totalAttackTax > 0) {
    const taxCost = parseManaCost(`{${totalAttackTax}}`);
    const plan = computeAutoTapPlan(state, playerId, taxCost, 0, 0, postDeclareLayerMap ?? atkLayerMap);
    if (!plan) {
      for (const a of preTappedAttackers) a.tapped = false;
      state.combat = prevCombat;
      return {
        ok: false,
        error: `Must pay {${totalAttackTax}} to attack into Ghostly Prison / Propaganda / Sphere of Safety.`,
      };
    }
    for (const tap of plan.taps) {
      const src = state.cards[tap.instanceId];
      if (src) src.tapped = true;
      if (tap.consumedColors) {
        for (const col of tap.consumedColors) {
          activePlayer.manaPool[col] = Math.max(0, (activePlayer.manaPool[col] ?? 0) - 1);
        }
      }
      if (tap.bundle) {
        for (const col of tap.bundle) {
          activePlayer.manaPool[col] = (activePlayer.manaPool[col] ?? 0) + 1;
        }
      } else {
        activePlayer.manaPool[tap.color] = (activePlayer.manaPool[tap.color] ?? 0) + tap.amount;
      }
      if (tap.bonusBlue && tap.bonusBlue > 0) {
        activePlayer.manaPool.U += tap.bonusBlue;
      }
      if (tap.bonusMana && tap.bonusMana.length > 0) {
        for (const bc of tap.bonusMana) {
          activePlayer.manaPool[bc] = (activePlayer.manaPool[bc] ?? 0) + 1;
        }
      }
      if (tap.painDamage && tap.painDamage > 0) {
        const pRep = applyDamageReplacements(
          state,
          tap.instanceId,
          { kind: 'player', id: playerId },
          tap.painDamage,
          false
        );
        if (!pRep.prevented && pRep.finalAmount > 0) {
          const lRep = applyLifeChangeReplacements(state, playerId, -pRep.finalAmount);
          if (!lRep.blocked && lRep.finalDelta !== 0) {
            activePlayer.life += lRep.finalDelta;
            recordTurnLifeChange(state, playerId, lRep.finalDelta);
          }
        }
      }
      fireTriggers(
        state,
        'tap_for_mana',
        { sourceInstanceId: tap.instanceId, actorPlayerId: playerId, producedColor: tap.color },
        events
      );
    }
    const rem = payManaFromPoolForContext(state, activePlayer, taxCost, 0, 0, null, null, null);
    if (!rem) {
      for (const a of preTappedAttackers) a.tapped = false;
      state.combat = prevCombat;
      return { ok: false, error: `Failed to pay {${totalAttackTax}} attack tax.` };
    }
    activePlayer.manaPool = rem;
    events.push(`${activePlayer.name} pays {${totalAttackTax}} in attack taxes.`);
  }

  if (combatAttackers.length > 0) {
    recordPlayerAttackedThisTurn(state, playerId);
    for (const atk of combatAttackers) {
      const inst = state.cards[atk.attackerId];
      if (inst) setInternalTag(inst, 'attacked_this_turn', String(state.turnNumber));
    }
    // Gideon's Avenger triggers when an opponent's creature becomes tapped to attack (excludes Rhoda/Hylda/Sharae).
    for (const tappedAtk of preTappedAttackers) {
      fireTapOpponentCreatureTriggers(state, playerId, tappedAtk.instanceId, events, { fromAttacking: true });
    }
  }

  // CR 508.1m: Fire attack triggers after attackers are declared and tapped
  const attackBatchKeys = new Set<string>();
  const defendingPlayersAttackedDirectly = new Set<string>();
  let attackingLegendaryCount = 0;
  for (const atk of combatAttackers) {
    const atkInst = state.cards[atk.attackerId];
    if (!atkInst) continue;
    if (!atk.defendingPlaneswalkerId) {
      defendingPlayersAttackedDirectly.add(atk.defendingPlayerId);
    }
    const isLegAtk =
      !atkInst.faceDown &&
      (postDeclareLayerMap?.[atk.attackerId]?.supertypes?.includes('Legendary') ??
        atkInst.card.typeLine.toLowerCase().includes('legendary'));
    if (isLegAtk) attackingLegendaryCount++;
    fireTriggers(
      state,
      'attacks',
      {
        sourceInstanceId: atk.attackerId,
        actorPlayerId: playerId,
        targetPlayerId: atk.defendingPlayerId,
        attackingPlaneswalker: Boolean(atk.defendingPlaneswalkerId),
        batchedTriggerKeys: attackBatchKeys,
      },
      events
    );
  }
  if (combatAttackers.length > 0) {
    fireF2EmberwildeCaptainTrigger(state, playerId, defendingPlayersAttackedDirectly, events);
    fireF2InterceptorGyAttackTrigger(
      state,
      playerId,
      attackingLegendaryCount,
      combatAttackers[0]?.defendingPlayerId,
      events
    );
  }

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
  const blockerBlockCount = new Map<string, number>();
  const blockersPerAttacker = new Map<string, string[]>();
  const blockCtx = incomingForPlayer.length > 0 ? createCombatBlockContext(state) : null;

  // Enforce Silent Arbiter (max 1 blocker) & attacking Mirri, Weatherlight Duelist (max 1 blocker per opponent)
  const activeAtkId = state.players[state.activePlayerIndex]?.id;
  const hasSilentArbiter = state.zones.battlefield.some((id) => {
    const p = state.cards[id];
    return Boolean(
      p &&
        !isPhasedOut(p) &&
        !p.faceDown &&
        !blockCtx?.layerMap?.[id]?.abilitiesRemoved &&
        p.card.name.trim().toLowerCase() === 'silent arbiter'
    );
  });
  const mirriAttacking =
    Boolean(activeAtkId && activeAtkId !== playerId) &&
    Object.values(state.cards).some((c) => {
      const v = getInternalTagValue(c, 'mirri_single_blocker_turn');
      return v === `${state.turnNumber}:${activeAtkId}` || (v === String(state.turnNumber) && c.controllerId === activeAtkId);
    });
  if (declarations.length > 0) {
    const uniqueBlockers = new Set(declarations.map((d) => d.blockerId));
    if ((hasSilentArbiter || mirriAttacking) && uniqueBlockers.size > 1) {
      return {
        ok: false,
        error: hasSilentArbiter
          ? 'No more than one creature can block each combat (Silent Arbiter).'
          : 'You cannot block with more than one creature while Mirri, Weatherlight Duelist is attacking.',
      };
    }
  }

  const braveTheSandsCount = state.zones.battlefield.filter((id) => {
    const p = state.cards[id];
    return Boolean(
      p &&
        !isPhasedOut(p) &&
        !p.faceDown &&
        p.controllerId === playerId &&
        !blockCtx?.layerMap?.[id]?.abilitiesRemoved &&
        p.card.name.trim().toLowerCase() === 'brave the sands'
    );
  }).length;
  const maxBlocksPerCreature = 1 + braveTheSandsCount;

  for (const decl of declarations) {
    const curBlocks = blockerBlockCount.get(decl.blockerId) ?? 0;
    if (curBlocks >= maxBlocksPerCreature) {
      return { ok: false, error: `A creature can only block ${maxBlocksPerCreature} attacker(s).` };
    }
    blockerBlockCount.set(decl.blockerId, curBlocks + 1);
    const blocker = state.cards[decl.blockerId];
    if (!blocker || blocker.controllerId !== playerId || blocker.zone !== 'battlefield') {
      return { ok: false, error: 'You do not control that blocker on the battlefield.' };
    }

    const attackerEntry = incomingForPlayer.find((a) => a.attackerId === decl.blockingAttackerId);
    if (!attackerEntry) {
      return { ok: false, error: 'Target attacker is not attacking you.' };
    }

    const blockReason = getBlockIneligibilityReason(
      state,
      decl.blockerId,
      decl.blockingAttackerId,
      blockCtx?.layerMap,
      blockCtx ?? undefined
    );
    if (blockReason !== null) {
      const bName = blocker.card.name;
      const aName = state.cards[decl.blockingAttackerId]?.card.name ?? decl.blockingAttackerId;
      return { ok: false, error: `${bName} cannot legally block ${aName} (${blockReason}).` };
    }

    seenBlockers.add(decl.blockerId);
    const arr = blockersPerAttacker.get(decl.blockingAttackerId) ?? [];
    arr.push(decl.blockerId);
    blockersPerAttacker.set(decl.blockingAttackerId, arr);
  }

  // Enforce Menace (0 or >=2 blockers) AND single-blocker cap (Alpha Authority / Hungering Hydra / "can't be blocked by more than one creature")!
  for (const [attackerId, blkIds] of blockersPerAttacker) {
    if (blkIds.length > 1) {
      const hasMaxOneBlocker = state.zones.battlefield.some((id) => {
        const att = state.cards[id];
        if (!att || att.faceDown || isPhasedOut(att) || att.attachedTo !== attackerId) return false;
        if (blockCtx?.layerMap?.[id]?.abilitiesRemoved) return false;
        const nLow = att.card.name.trim().toLowerCase();
        return (
          nLow === 'alpha authority' ||
          /(?:enchanted|equipped)\s+creature[^.\n]*\bcan't\s+be\s+blocked\s+by\s+more\s+than\s+one\s+creature\b/i.test(
            getActiveOracleText(att)
          )
        );
      });
      if (hasMaxOneBlocker) {
        const atkName = state.cards[attackerId]?.card.name ?? attackerId;
        return {
          ok: false,
          error: `${atkName} can't be blocked by more than one creature.`,
        };
      }
    }
    const atkKws = blockCtx ? blockCtx.getKeywords(attackerId) : getEffectiveKeywords(state, attackerId);
    if (hasKeyword(atkKws, 'menace') && blkIds.length === 1) {
      const aName = state.cards[attackerId]?.card.name ?? attackerId;
      return {
        ok: false,
        error: `${aName} has Menace and cannot be blocked by fewer than two creatures.`,
      };
    }
    if (blkIds.length > 1 && isSingleBlockerOnlyAttacker(state, attackerId, blockCtx?.layerMap)) {
      const aName = state.cards[attackerId]?.card.name ?? attackerId;
      return {
        ok: false,
        error: `${aName} cannot be blocked by more than one creature.`,
      };
    }
  }

  // Enforce Brutal Hordechief ("Creatures your opponents control block this turn if able.")
  const oppsMustBlock =
    Boolean(activeAtkId && activeAtkId !== playerId && incomingForPlayer.length > 0) &&
    Object.values(state.cards).some(
      (c) => getInternalTagValue(c, 'opps_must_block_turn') === `${activeAtkId}@${state.turnNumber}`
    );
  if (oppsMustBlock && blockCtx) {
    const eligibleBlks = getEligibleBlockers(state, playerId, blockCtx.layerMap, blockCtx);
    const unusedElig = eligibleBlks.filter((bid) => !seenBlockers.has(bid));
    if (hasSilentArbiter || mirriAttacking) {
      if (seenBlockers.size === 0 && unusedElig.length > 0) {
        const hasSingleLegal = incomingForPlayer.some((atk) => {
          const atkKws = blockCtx.getKeywords(atk.attackerId);
          if (hasKeyword(atkKws, 'menace')) return false;
          return unusedElig.some(
            (bid) => getBlockIneligibilityReason(state, bid, atk.attackerId, blockCtx.layerMap, blockCtx) === null
          );
        });
        if (hasSingleLegal) {
          return {
            ok: false,
            error: 'At least one creature able to block must block this turn (Brutal Hordechief).',
          };
        }
      }
    } else if (unusedElig.length > 0) {
      for (const bid of unusedElig) {
        const canAssignLegally = incomingForPlayer.some((atk) => {
          if (getBlockIneligibilityReason(state, bid, atk.attackerId, blockCtx.layerMap, blockCtx) !== null) {
            return false;
          }
          const curAssigned = blockersPerAttacker.get(atk.attackerId)?.length ?? 0;
          if (curAssigned >= 1 && isSingleBlockerOnlyAttacker(state, atk.attackerId, blockCtx.layerMap)) {
            return false;
          }
          const atkKws = blockCtx.getKeywords(atk.attackerId);
          if (hasKeyword(atkKws, 'menace') && curAssigned === 0) {
            if (isSingleBlockerOnlyAttacker(state, atk.attackerId, blockCtx.layerMap)) return false;
            return unusedElig.some(
              (otherBid) =>
                otherBid !== bid &&
                getBlockIneligibilityReason(state, otherBid, atk.attackerId, blockCtx.layerMap, blockCtx) === null
            );
          }
          return true;
        });
        if (canAssignLegally) {
          return {
            ok: false,
            error: 'All creatures able to block must block this turn (Brutal Hordechief).',
          };
        }
      }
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
  const msg =
    declarations.length > 0
      ? `${defender?.name ?? playerId} declares blockers: ${declarations
          .map((d) => {
            const bName = state.cards[d.blockerId]?.card.name ?? d.blockerId;
            const aName = state.cards[d.blockingAttackerId]?.card.name ?? d.blockingAttackerId;
            return `${bName} blocks ${aName}`;
          })
          .join(', ')}.`
      : `${defender?.name ?? playerId} declares no blockers.`;
  events.push(msg);
  appendLog(state, 'combat', msg, { actorPlayerId: playerId });

  // Fire block trigger ONLY for Elder Gargaroth directly (NEVER global fireTriggers('attacks'), which would
  // falsely trigger Beastmaster Ascension or other attack triggers on block!)
  for (const decl of declarations) {
    const blk = state.cards[decl.blockerId];
    if (
      blk &&
      !blk.faceDown &&
      !blockCtx?.layerMap?.[blk.instanceId]?.abilitiesRemoved &&
      blk.card.name.trim().toLowerCase() === 'elder gargaroth' &&
      state.stack.length <= 40
    ) {
      state.stack.push({
        id: `stk_block_${state.actionSequence}_${state.stack.length + 1}_${blk.instanceId}`,
        kind: 'triggered_ability',
        sourceInstanceId: blk.instanceId,
        controllerId: blk.controllerId,
        cardName: blk.card.name,
        card: blk.card,
        abilityText:
          'Whenever Elder Gargaroth attacks or blocks, choose one — Create a 3/3 green Beast creature token; or you gain 3 life; or draw a card.',
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [
          {
            id: 'elder_gargaroth_block',
            timing: 'triggered',
            trigger: 'attacks',
            actions: [{ type: 'scripted_handler', scriptId: 'v4:elder_gargaroth_choice' }],
            description: 'Whenever Elder Gargaroth attacks or blocks, choose one — Create a 3/3 Beast; gain 3 life; or draw a card.',
            tier: 'scripted',
          },
        ],
        createdAtTurn: state.turnNumber,
      });
      const blkTrigMsg = `${blk.card.name}'s blocking trigger goes on the stack.`;
      events.push(blkTrigMsg);
      appendLog(state, 'ability', blkTrigMsg, {
        actorPlayerId: blk.controllerId,
        cardName: blk.card.name,
        instanceId: blk.instanceId,
      });
    }
  }

  return { ok: true };
}

/** Check if any creature currently in combat has First Strike or Double Strike. */
export function hasFirstStrikeDamageStep(
  state: GameState,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  if (!state.combat.active || state.combat.attackers.length === 0) return false;
  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  for (const atk of state.combat.attackers) {
    const atkCard = state.cards[atk.attackerId];
    if (atkCard && atkCard.zone === 'battlefield') {
      const kws = getEffectiveKeywords(state, atk.attackerId, layerMap);
      if (hasKeyword(kws, 'first strike') || hasKeyword(kws, 'double strike')) {
        return true;
      }
    }
    for (const blkId of atk.blockerIds) {
      const blkCard = state.cards[blkId];
      if (blkCard && blkCard.zone === 'battlefield') {
        const kws = getEffectiveKeywords(state, blkId, layerMap);
        if (hasKeyword(kws, 'first strike') || hasKeyword(kws, 'double strike')) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Compute whether an attacker deals combat damage in the given step (CR 510.4). */
function attackerDealsDamageInStep(
  state: GameState,
  attackerId: string,
  isFirstStrikeStep: boolean,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  const atkCard = state.cards[attackerId];
  if (!atkCard || atkCard.zone !== 'battlefield' || isPhasedOut(atkCard)) return false;
  const atkKws = getEffectiveKeywords(state, attackerId, precomputedLayerMap);
  const atkHasFS = hasKeyword(atkKws, 'first strike');
  const atkHasDS = hasKeyword(atkKws, 'double strike');
  const atkDealtFS = hasInternalTag(atkCard, 'dealt_first_strike_damage');
  return isFirstStrikeStep
    ? atkHasFS || atkHasDS
    : state.combat.damageAssigned
      ? !atkDealtFS || atkHasDS
      : !atkHasFS || atkHasDS;
}

/** Compute minimum lethal damage needed for `blockerId` given attacker's Deathtouch & pre-existing marked damage (CR 510.1c / 702.2c). */
function computeBlockerLethalNeeded(
  state: GameState,
  blockerId: string,
  attackerHasDeathtouch: boolean,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): number {
  const blkPt = getEffectivePowerToughness(state, blockerId, precomputedLayerMap);
  if (!blkPt || blkPt.remainingToughness <= 0) return 0;
  return attackerHasDeathtouch ? 1 : blkPt.remainingToughness;
}

/**
 * Pure engine helper computing a legal MTG CR 510.1c / 702.2 / 702.19 default combat damage
 * assignment for `attackerId` (optionally using a custom `blockerOrder` permutation).
 */
/** CR 510.1a: Determine whether `inst` assigns combat damage equal to its toughness instead of its power
 * (Assault Formation, High Alert, Huatli the Sun's Heart, Doran the Siege Tower, Arcades the Strategist). */
function getCreatureCombatDamageValue(
  state: GameState,
  inst: CardInstance,
  pt: { power: number; toughness: number } | null,
  kws: readonly string[],
  layerMap?: Record<string, ComputedCardCharacteristics> | null
): number {
  if (!pt) return 0;
  let usesToughness = false;
  for (const bid of state.zones.battlefield) {
    const p = state.cards[bid];
    if (!p || isPhasedOut(p) || p.faceDown) continue;
    if (layerMap?.[bid]?.abilitiesRemoved) continue;
    const nLow = p.card.name.trim().toLowerCase();
    if (nLow === 'doran, the siege tower') {
      usesToughness = true;
      break;
    }
    if (p.controllerId !== inst.controllerId) continue;
    if (nLow === 'assault formation' || nLow === 'high alert' || nLow === "huatli, the sun's heart") {
      usesToughness = true;
      break;
    }
    if (nLow === 'arcades, the strategist' && hasKeyword([...kws], 'defender')) {
      usesToughness = true;
      break;
    }
    const oLow = getActiveFaceOracleText(p).toLowerCase();
    if (/each\s+creature\s+you\s+control\s+assigns\s+combat\s+damage\s+equal\s+to\s+its\s+toughness/.test(oLow)) {
      usesToughness = true;
      break;
    }
    if (
      hasKeyword([...kws], 'defender') &&
      /each\s+creature\s+you\s+control\s+with\s+defender\s+assigns\s+combat\s+damage\s+equal\s+to\s+its\s+toughness/.test(oLow)
    ) {
      usesToughness = true;
      break;
    }
  }
  return Math.max(0, usesToughness ? pt.toughness : pt.power);
}

/** CR 702.112a: Renown N — When this creature deals combat damage to a player, if it isn't renowned,
 * put N +1/+1 counters on it and it becomes renowned. Also fires renowned triggers (Relic Seeker, Valeron Wardens). */
function applyRenownOnPlayerCombatDamage(
  state: GameState,
  sourceInstanceId: string,
  events: string[],
  layerMap?: Record<string, ComputedCardCharacteristics> | null
): void {
  const src = state.cards[sourceInstanceId];
  if (!src || src.zone !== 'battlefield' || isPhasedOut(src) || src.faceDown) return;
  if (layerMap?.[sourceInstanceId]?.abilitiesRemoved) return;
  if (hasInternalTag(src, 'renowned')) return;

  let renownN = 0;
  const oracle = getActiveFaceOracleText(src);
  const renownMatch = oracle.match(/(?:^|\n|,)\s*renown\s+(\d+)\b/i);
  if (renownMatch) {
    renownN = Math.max(renownN, parseInt(renownMatch[1], 10) || 0);
  }
  // Aragorn, Hornburg Hero: "Attacking creatures you control have first strike and renown 1."
  for (const bid of state.zones.battlefield) {
    const p = state.cards[bid];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== src.controllerId) continue;
    if (layerMap?.[bid]?.abilitiesRemoved) continue;
    if (p.card.name.trim().toLowerCase() === 'aragorn, hornburg hero') {
      renownN = Math.max(renownN, 1);
    }
  }
  if (renownN <= 0) return;

  setInternalTag(src, 'renowned', '1');
  const rep = applyCounterReplacements(state, src.instanceId, '+1/+1', renownN, 'effect', {
    actingPlayerId: src.controllerId,
  });
  if (rep.finalAmount > 0) {
    src.counters['+1/+1'] = (src.counters['+1/+1'] ?? 0) + rep.finalAmount;
    const msg = `${src.card.name} becomes renowned (+${rep.finalAmount} +1/+1 counter${rep.finalAmount === 1 ? '' : 's'}).`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: src.controllerId, cardName: src.card.name, instanceId: src.instanceId });
    fireTriggers(
      state,
      'counters_put',
      {
        sourceInstanceId: src.instanceId,
        actorPlayerId: src.controllerId,
        counterType: '+1/+1',
        counterAmount: rep.finalAmount,
        xValue: rep.finalAmount,
      },
      events
    );
  }

  // Relic Seeker: "When this creature becomes renowned, you may search your library for an Equipment card, reveal it, put it into your hand, then shuffle."
  if (src.card.name.trim().toLowerCase() === 'relic seeker') {
    const lib = state.zones.libraries[src.controllerId] ?? [];
    const equipId = lib.find((cid) => {
      const c = state.cards[cid];
      return Boolean(c && isEquipment(c.card));
    });
    if (equipId) {
      const equipCard = state.cards[equipId];
      moveCardToZone(state, equipId, 'hand', { toOwnerId: src.controllerId, events });
      const msg = `Relic Seeker becomes renowned and tutors ${equipCard.card.name} to hand.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: src.controllerId, cardName: src.card.name });
    }
  }

  // Valeron Wardens: "Whenever a creature you control becomes renowned, draw a card."
  for (const bid of state.zones.battlefield) {
    const p = state.cards[bid];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== src.controllerId) continue;
    if (layerMap?.[bid]?.abilitiesRemoved) continue;
    if (p.card.name.trim().toLowerCase() === 'valeron wardens') {
      drawCardsForPlayer(state, src.controllerId, 1, events);
      const msg = `Valeron Wardens triggers as ${src.card.name} becomes renowned (draw 1).`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: src.controllerId, cardName: p.card.name });
    }
  }
}

export function computeDefaultDamageAssignment(
  state: GameState,
  attackerId: string,
  customBlockerOrder?: string[],
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): CombatDamageAssignment | null {
  const atk = state.combat.attackers.find((a) => a.attackerId === attackerId);
  if (!atk) return null;
  const atkCard = state.cards[attackerId];
  if (!atkCard || atkCard.zone !== 'battlefield' || isPhasedOut(atkCard)) return null;

  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const atkPt = getEffectivePowerToughness(state, attackerId, layerMap);
  const atkKws = getEffectiveKeywords(state, attackerId, layerMap);
  const atkHasTrample = hasKeyword(atkKws, 'trample');
  const atkHasDeathtouch = hasKeyword(atkKws, 'deathtouch');

  const activeBlockerIds = atk.blockerIds.filter((id) => {
    const b = state.cards[id];
    return Boolean(b && b.zone === 'battlefield' && !isPhasedOut(b));
  });

  // Use customBlockerOrder only if it is an exact permutation of activeBlockerIds
  let blockerOrder = [...activeBlockerIds];
  if (customBlockerOrder && customBlockerOrder.length === activeBlockerIds.length) {
    const activeSet = new Set(activeBlockerIds);
    const seen = new Set<string>();
    const validCustom = customBlockerOrder.every((id) => {
      if (!activeSet.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (validCustom) {
      blockerOrder = [...customBlockerOrder];
    }
  }

  let remainingPower = getCreatureCombatDamageValue(state, atkCard, atkPt, atkKws, layerMap);
  const blockerDamage: Record<string, number> = {};
  for (const bid of blockerOrder) {
    blockerDamage[bid] = 0;
  }

  for (let i = 0; i < blockerOrder.length; i++) {
    const bid = blockerOrder[i];
    if (remainingPower <= 0) {
      blockerDamage[bid] = 0;
      continue;
    }
    const neededLethal = computeBlockerLethalNeeded(state, bid, atkHasDeathtouch, layerMap);
    const isLastBlocker = i === blockerOrder.length - 1;
    const assigned =
      isLastBlocker && !atkHasTrample
        ? remainingPower
        : Math.min(remainingPower, neededLethal);
    blockerDamage[bid] = assigned;
    remainingPower -= assigned;
  }

  const trampleOverflow = atkHasTrample ? remainingPower : 0;
  return {
    attackerId,
    blockerOrder,
    blockerDamage,
    ...(atkHasTrample ? { trampleOverflow } : {}),
  };
}

/**
 * Inspect active combat attackers when entering `first_strike_damage` or `combat_damage`.
 * Returns a `PendingDamageAssignment` ONLY if the active attacking player has opted in via
 * `manualCombatDamageAssignment === true` (human, non-eliminated) AND at least one attacker
 * dealing combat damage in this step is blocked by 2+ active creatures.
 */
export function buildPendingDamageAssignment(
  state: GameState,
  isFirstStrikeStep: boolean
): PendingDamageAssignment | null {
  if (!state.combat.active || state.combat.attackers.length === 0) return null;
  const activePlayer = state.players[state.activePlayerIndex];
  if (
    !activePlayer ||
    activePlayer.eliminated ||
    activePlayer.isBot ||
    !activePlayer.manualCombatDamageAssignment
  ) {
    return null;
  }

  const pendingAttackers: PendingAttackerDamageInfo[] = [];
  const damageLayerMap =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;

  for (const atk of state.combat.attackers) {
    const atkCard = state.cards[atk.attackerId];
    if (!atkCard || atkCard.zone !== 'battlefield' || isPhasedOut(atkCard)) continue;
    if (atkCard.controllerId !== activePlayer.id) continue;
    if (!attackerDealsDamageInStep(state, atk.attackerId, isFirstStrikeStep, damageLayerMap)) continue;

    const atkPt = getEffectivePowerToughness(state, atk.attackerId, damageLayerMap);
    const atkKwsForCheck = getEffectiveKeywords(state, atk.attackerId, damageLayerMap);
    const atkDmgPower = getCreatureCombatDamageValue(state, atkCard, atkPt, atkKwsForCheck, damageLayerMap);
    if (!atkPt || atkDmgPower <= 0) continue;

    const activeBlockerIds = atk.blockerIds.filter((id) => {
      const b = state.cards[id];
      return Boolean(b && b.zone === 'battlefield' && !isPhasedOut(b));
    });
    if (activeBlockerIds.length < 2) continue;

    const atkKws = getEffectiveKeywords(state, atk.attackerId, damageLayerMap);
    const hasTrample = hasKeyword(atkKws, 'trample');
    const hasDeathtouch = hasKeyword(atkKws, 'deathtouch');
    const hasFirstStrike = hasKeyword(atkKws, 'first strike');
    const hasDoubleStrike = hasKeyword(atkKws, 'double strike');
    const hasLifelink = hasKeyword(atkKws, 'lifelink');

    const blockers: CombatDamageBlockerInfo[] = activeBlockerIds.map((bid) => {
      const bCard = state.cards[bid];
      const bPt = getEffectivePowerToughness(state, bid, damageLayerMap);
      const bKws = getEffectiveKeywords(state, bid, damageLayerMap);
      return {
        blockerId: bid,
        cardName: bCard?.card.name ?? bid,
        power: bPt?.power ?? 0,
        toughness: bPt?.toughness ?? 0,
        damageMarked: bCard?.damageMarked ?? 0,
        remainingToughness: bPt?.remainingToughness ?? 0,
        lethalNeeded: computeBlockerLethalNeeded(state, bid, hasDeathtouch, damageLayerMap),
        keywords: bKws,
      };
    });

    const defaultAssignment = computeDefaultDamageAssignment(state, atk.attackerId, undefined, damageLayerMap);
    if (!defaultAssignment) continue;

    const defendingPlayer = state.players.find((p) => p.id === atk.defendingPlayerId);
    const defendingPw =
      atk.defendingPlaneswalkerId &&
      state.cards[atk.defendingPlaneswalkerId]?.zone === 'battlefield' &&
      !isPhasedOut(state.cards[atk.defendingPlaneswalkerId])
        ? state.cards[atk.defendingPlaneswalkerId]
        : undefined;

    pendingAttackers.push({
      attackerId: atk.attackerId,
      cardName: atkCard.card.name,
      power: atkDmgPower,
      toughness: atkPt.toughness,
      hasTrample,
      hasDeathtouch,
      hasFirstStrike,
      hasDoubleStrike,
      hasLifelink,
      defendingPlayerId: atk.defendingPlayerId,
      defendingPlayerName: defendingPlayer?.name ?? atk.defendingPlayerId,
      defendingPlaneswalkerId: defendingPw?.instanceId,
      defendingPlaneswalkerName: defendingPw?.card.name,
      blockers,
      defaultAssignment,
    });
  }

  if (pendingAttackers.length === 0) return null;

  return {
    id: `dmg_assign_${state.actionSequence}_${state.turnNumber}_${isFirstStrikeStep ? 'fs' : 'reg'}`,
    playerId: activePlayer.id,
    isFirstStrikeStep,
    attackers: pendingAttackers,
  };
}

/**
 * Strictly validate an `ASSIGN_COMBAT_DAMAGE` payload against MTG CR 510.1c / 702.2 / 702.19:
 * - Covers every multi-blocked attacker in `pending.attackers` with no duplicates or extras
 * - Each `blockerOrder` is an exact permutation of that attacker's active blockers
 * - Total damage assigned (blockers + trampleOverflow) equals attacker's combat power
 * - Every blocker earlier in `blockerOrder` receives at least `lethalNeeded` damage before
 *   any damage is assigned to subsequent blockers or trample overflow
 * - `trampleOverflow > 0` is only legal if the attacker has Trample
 */
export function validateCombatDamageAssignment(
  _state: GameState,
  pending: PendingDamageAssignment,
  assignments: CombatDamageAssignment[]
): { ok: boolean; error?: string; perAttackerErrors: Record<string, string> } {
  const perAttackerErrors: Record<string, string> = {};
  if (!Array.isArray(assignments)) {
    return { ok: false, error: 'Combat damage assignments must be an array.', perAttackerErrors };
  }

  const expectedByAttacker = new Map<string, PendingAttackerDamageInfo>();
  for (const atkInfo of pending.attackers) {
    expectedByAttacker.set(atkInfo.attackerId, atkInfo);
  }

  const seenAttackers = new Set<string>();
  for (const asgn of assignments) {
    if (!asgn || typeof asgn.attackerId !== 'string') {
      return { ok: false, error: 'Malformed combat damage assignment entry.', perAttackerErrors };
    }
    if (seenAttackers.has(asgn.attackerId)) {
      return {
        ok: false,
        error: `Duplicate combat damage assignment for attacker ${asgn.attackerId}.`,
        perAttackerErrors,
      };
    }
    const atkInfo = expectedByAttacker.get(asgn.attackerId);
    if (!atkInfo) {
      return {
        ok: false,
        error: `Unexpected attacker in combat damage assignment: ${asgn.attackerId}.`,
        perAttackerErrors,
      };
    }
    seenAttackers.add(asgn.attackerId);

    const blockerMap = new Map<string, CombatDamageBlockerInfo>();
    for (const b of atkInfo.blockers) {
      blockerMap.set(b.blockerId, b);
    }

    if (!Array.isArray(asgn.blockerOrder) || asgn.blockerOrder.length !== atkInfo.blockers.length) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} must order all ${atkInfo.blockers.length} blockers.`;
      continue;
    }

    const seenBlockers = new Set<string>();
    let orderValid = true;
    for (const bid of asgn.blockerOrder) {
      if (!blockerMap.has(bid) || seenBlockers.has(bid)) {
        orderValid = false;
        break;
      }
      seenBlockers.add(bid);
    }
    if (!orderValid) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} has an invalid or duplicate blocker order.`;
      continue;
    }

    if (
      !asgn.blockerDamage ||
      typeof asgn.blockerDamage !== 'object' ||
      Array.isArray(asgn.blockerDamage)
    ) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} must provide a valid blockerDamage map.`;
      continue;
    }

    const damageRecord = asgn.blockerDamage;
    let damageValuesValid = true;
    for (const [k, v] of Object.entries(damageRecord)) {
      if (!blockerMap.has(k)) {
        damageValuesValid = false;
        break;
      }
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
        damageValuesValid = false;
        break;
      }
    }
    if (!damageValuesValid) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} has invalid blocker damage amounts (must be non-negative integers).`;
      continue;
    }

    const overflow = asgn.trampleOverflow ?? 0;
    if (typeof overflow !== 'number' || !Number.isInteger(overflow) || overflow < 0) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} has an invalid trample overflow amount.`;
      continue;
    }
    if (overflow > 0 && !atkInfo.hasTrample) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} does not have Trample and cannot assign overflow damage.`;
      continue;
    }

    const expectedPower = Math.max(0, atkInfo.power);
    let totalAssigned = overflow;
    for (const bid of asgn.blockerOrder) {
      totalAssigned += damageRecord[bid] ?? 0;
    }
    if (totalAssigned !== expectedPower) {
      perAttackerErrors[atkInfo.attackerId] =
        `${atkInfo.cardName} must assign exactly ${expectedPower} combat damage (currently ${totalAssigned}).`;
      continue;
    }

    // CR 510.1c / 702.2 / 702.19: Each blocker in order must receive at least lethal damage
    // before any damage can be assigned to a subsequent blocker or trample overflow.
    for (let i = 0; i < asgn.blockerOrder.length; i++) {
      const bid = asgn.blockerOrder[i];
      const bInfo = blockerMap.get(bid)!;
      const dmg = damageRecord[bid] ?? 0;
      let laterDamage = overflow;
      for (let j = i + 1; j < asgn.blockerOrder.length; j++) {
        laterDamage += damageRecord[asgn.blockerOrder[j]] ?? 0;
      }
      if (laterDamage > 0 && dmg < bInfo.lethalNeeded) {
        perAttackerErrors[atkInfo.attackerId] =
          `${atkInfo.cardName} must assign at least ${bInfo.lethalNeeded} lethal damage to ${bInfo.cardName} before assigning damage to later blockers${atkInfo.hasTrample ? ' or trample overflow' : ''}.`;
        break;
      }
    }
  }

  for (const atkInfo of pending.attackers) {
    if (!seenAttackers.has(atkInfo.attackerId)) {
      perAttackerErrors[atkInfo.attackerId] =
        `Missing combat damage assignment for ${atkInfo.cardName}.`;
    }
  }

  const firstError = Object.values(perAttackerErrors)[0];
  return firstError
    ? { ok: false, error: firstError, perAttackerErrors }
    : { ok: true, perAttackerErrors };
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
  events: string[],
  customAssignments?: Map<string, CombatDamageAssignment>
): void {
  if (!state.combat.active || state.combat.attackers.length === 0) return;

  const damageToCreatures = new Map<
    string,
    { amount: number; deathtouch: boolean; sourceId: string; sourceIds: string[]; spiderControllerId?: string }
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
  const reflectedDamages: Array<{
    amount: number;
    targetPlayerId?: string;
    targetCreatureId?: string;
    controllerId: string;
    sourceName: string;
    sourceInstanceId?: string | null;
  }> = [];
  const lifeGainedByPlayer = new Map<string, number>();

  const vigorCountersToAdd = new Map<string, number>();

  const recordVigorCounters = (targetId: string, count: number) => {
    if (count <= 0) return;
    vigorCountersToAdd.set(targetId, (vigorCountersToAdd.get(targetId) ?? 0) + count);
  };

  const weepingAngelShuffleIds = new Set<string>();
  const preventedPlayerDamages: Array<{ playerId: string; amount: number }> = [];

  const addCreatureDamage = (
    id: string,
    amount: number,
    deathtouch: boolean,
    sourceId: string
  ): number => {
    if (amount <= 0) return 0;
    const tgt = state.cards[id];
    if (!tgt || tgt.zone !== 'battlefield' || isPhasedOut(tgt)) return 0;
    const rep = applyDamageReplacements(state, sourceId, { kind: 'creature', id }, amount, true);
    if (rep.shuffleTargetCreatureId) {
      weepingAngelShuffleIds.add(rep.shuffleTargetCreatureId);
      return 0;
    }
    if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
      recordVigorCounters(rep.vigorTargetId, rep.vigorCounterCount);
      return 0;
    }
    if (rep.prevented || rep.finalAmount <= 0) return 0;
    const actualTargetId = rep.redirectToCreatureId ?? id;
    const prev = damageToCreatures.get(actualTargetId) ?? { amount: 0, deathtouch: false, sourceId, sourceIds: [] };
    prev.amount += rep.finalAmount;
    prev.deathtouch = prev.deathtouch || deathtouch;
    if (sourceId && !prev.sourceIds.includes(sourceId)) prev.sourceIds.push(sourceId);
    const srcInst = state.cards[sourceId];
    if (srcInst && !srcInst.faceDown) {
      const lChars = combatLayerMap?.[sourceId];
      const srcIsCrea = lChars ? lChars.isCreature : isCreature(srcInst.card);
      const srcTypeLine = (lChars?.typeLine ?? srcInst.card.typeLine).toLowerCase();
      const srcKws = lChars?.keywords ?? srcInst.card.keywords ?? [];
      const layerHasSpider =
        (lChars?.subtypes ?? []).some((s) => s.toLowerCase() === 'spider') ||
        /\bspider\b/.test(srcTypeLine) ||
        (srcIsCrea && !lChars?.abilitiesRemoved && hasKeyword(srcKws, 'changeling'));
      if (layerHasSpider || (srcIsCrea && hasInstanceSubtype(state, srcInst, 'spider'))) {
        prev.spiderControllerId = srcInst.controllerId;
      }
    }
    damageToCreatures.set(actualTargetId, prev);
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
    if (rep.reflectedDamage) {
      reflectedDamages.push(rep.reflectedDamage);
    }
    if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
      recordVigorCounters(rep.vigorTargetId, rep.vigorCounterCount);
      return 0;
    }
    if (rep.prevented || rep.finalAmount <= 0) return 0;
    if (rep.redirectToCreatureId) {
      const prev = damageToCreatures.get(rep.redirectToCreatureId) ?? { amount: 0, deathtouch: false, sourceId, sourceIds: [] };
      prev.amount += rep.finalAmount;
      if (sourceId && !prev.sourceIds.includes(sourceId)) prev.sourceIds.push(sourceId);
      damageToCreatures.set(rep.redirectToCreatureId, prev);
      return rep.finalAmount;
    }
    const prev = damageToPlaneswalkers.get(id) ?? { amount: 0, sourceName, sourceId };
    prev.amount += rep.finalAmount;
    damageToPlaneswalkers.set(id, prev);
    return rep.finalAmount;
  };

  const addLifelink = (controllerId: string, amount: number) => {
    if (amount <= 0) return;
    lifeGainedByPlayer.set(controllerId, (lifeGainedByPlayer.get(controllerId) ?? 0) + amount);
  };
  const nineLivesPreventedIds: string[] = [];
  const creatureCombatDamageDealt = new Map<string, number>();
  const recordCreatureDamageDealt = (srcId: string, amount: number) => {
    if (amount <= 0) return;
    creatureCombatDamageDealt.set(srcId, (creatureCombatDamageDealt.get(srcId) ?? 0) + amount);
  };

  const combatLayerMap =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;

  for (const atk of state.combat.attackers) {
    const atkCard = state.cards[atk.attackerId];
    if (!atkCard || atkCard.zone !== 'battlefield' || isPhasedOut(atkCard)) continue;

    const atkPt = getEffectivePowerToughness(state, atk.attackerId, combatLayerMap);
    const atkKws = getEffectiveKeywords(state, atk.attackerId, combatLayerMap);
    const atkHasFS = hasKeyword(atkKws, 'first strike');
    const atkHasDS = hasKeyword(atkKws, 'double strike');
    const atkDealtFS = hasInternalTag(atkCard, 'dealt_first_strike_damage');
    // CR 510.4: In the second combat damage step, creatures that didn't deal first-strike damage OR have Double Strike deal damage
    const atkDealsNow = isFirstStrikeStep
      ? atkHasFS || atkHasDS
      : state.combat.damageAssigned
        ? !atkDealtFS || atkHasDS
        : !atkHasFS || atkHasDS;
    if (isFirstStrikeStep && atkDealsNow) {
      setInternalTag(atkCard, 'dealt_first_strike_damage', '1');
    }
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
      // Mirror Strike: unblocked creature's combat damage that would be dealt to the caster is dealt to its controller instead!
      const mirrorStrikeTag = getInternalTagValue(atkCard, 'mirror_strike_turn');
      const mirrorStrikeRedirect =
        !atk.blocked &&
        mirrorStrikeTag !== null &&
        (mirrorStrikeTag === `${atk.defendingPlayerId}@${state.turnNumber}` ||
          mirrorStrikeTag === String(state.turnNumber));
      const targetPlayerForDmg = mirrorStrikeRedirect ? atkCard.controllerId : atk.defendingPlayerId;
      // CR 702.19d: If attacking a planeswalker that left the battlefield, only Trample carries excess damage over to the defending player
      if (!atk.defendingPlaneswalkerId || atkHasTrample) {
        const rep = applyDamageReplacements(
          state,
          atk.attackerId,
          { kind: 'player', id: targetPlayerForDmg },
          amount,
          true
        );
        if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
          recordVigorCounters(rep.vigorTargetId, rep.vigorCounterCount);
          return 0;
        }
        if (rep.nineLivesId) {
          nineLivesPreventedIds.push(rep.nineLivesId);
          preventedPlayerDamages.push({ playerId: targetPlayerForDmg, amount });
          return 0;
        }
        if (rep.reflectedDamage) {
          reflectedDamages.push(rep.reflectedDamage);
        }
        if (rep.prevented || rep.finalAmount <= 0) {
          if (rep.prevented && amount > 0) {
            preventedPlayerDamages.push({ playerId: targetPlayerForDmg, amount });
          }
          return 0;
        }
        if (rep.redirectToCreatureId) {
          const prev = damageToCreatures.get(rep.redirectToCreatureId) ?? {
            amount: 0,
            deathtouch: atkHasDeathtouch,
            sourceId: atk.attackerId,
            sourceIds: [],
          };
          prev.amount += rep.finalAmount;
          prev.deathtouch = prev.deathtouch || atkHasDeathtouch;
          if (atk.attackerId && !prev.sourceIds.includes(atk.attackerId)) prev.sourceIds.push(atk.attackerId);
          damageToCreatures.set(rep.redirectToCreatureId, prev);
          return rep.finalAmount;
        }
        damageToPlayers.push({
          playerId: targetPlayerForDmg,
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
    const atkCombatDmg = getCreatureCombatDamageValue(state, atkCard, atkPt, atkKws, combatLayerMap);
    if (atkDealsNow && atkPt && atkCombatDmg > 0) {
      let remainingPower = atkCombatDmg;
      let totalDealtByAtk = 0;

      if (!atk.blocked) {
        totalDealtByAtk += dealToDefender(remainingPower);
      } else if (activeBlockerIds.length === 0) {
        if (atkHasTrample) {
          totalDealtByAtk += dealToDefender(remainingPower);
        }
      } else {
        const customAsgn = customAssignments?.get(atk.attackerId);
        if (customAsgn) {
          atk.blockerIds = [...customAsgn.blockerOrder];
          for (const blkId of customAsgn.blockerOrder) {
            const assigned = Math.max(0, Math.trunc(customAsgn.blockerDamage[blkId] ?? 0));
            if (assigned > 0) {
              const actualDealt = addCreatureDamage(blkId, assigned, atkHasDeathtouch, atk.attackerId);
              remainingPower -= assigned;
              totalDealtByAtk += actualDealt;
            }
          }
          const overflow = Math.max(0, Math.trunc(customAsgn.trampleOverflow ?? 0));
          if (overflow > 0 && atkHasTrample) {
            totalDealtByAtk += dealToDefender(overflow);
            remainingPower -= overflow;
          }
        } else {
          for (let i = 0; i < activeBlockerIds.length && remainingPower > 0; i++) {
            const blkId = activeBlockerIds[i];
            const blkCard = state.cards[blkId];
            const blkPt = getEffectivePowerToughness(state, blkId, combatLayerMap);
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
      }

      if (atkHasLifelink && totalDealtByAtk > 0) {
        addLifelink(atkCard.controllerId, totalDealtByAtk);
      }
      if (totalDealtByAtk > 0) {
        recordCreatureDamageDealt(atk.attackerId, totalDealtByAtk);
      }
    }

    // Blockers deal damage back to attacker simultaneously
    for (const blkId of activeBlockerIds) {
      const blkCard = state.cards[blkId];
      if (!blkCard || blkCard.zone !== 'battlefield') continue;

      const blkPt = getEffectivePowerToughness(state, blkId, combatLayerMap);
      const blkKws = getEffectiveKeywords(state, blkId, combatLayerMap);
      const blkHasFS = hasKeyword(blkKws, 'first strike');
      const blkHasDS = hasKeyword(blkKws, 'double strike');
      const blkDealtFS = hasInternalTag(blkCard, 'dealt_first_strike_damage');
      const blkDealsNow = isFirstStrikeStep
        ? blkHasFS || blkHasDS
        : state.combat.damageAssigned
          ? !blkDealtFS || blkHasDS
          : !blkHasFS || blkHasDS;
      if (isFirstStrikeStep && blkDealsNow) {
        setInternalTag(blkCard, 'dealt_first_strike_damage', '1');
      }

      const blkCombatDmg = getCreatureCombatDamageValue(state, blkCard, blkPt, blkKws, combatLayerMap);
      if (blkDealsNow && blkPt && blkCombatDmg > 0) {
        const blkHasDeathtouch = hasKeyword(blkKws, 'deathtouch');
        const blkHasLifelink = hasKeyword(blkKws, 'lifelink');
        const actualDealt = addCreatureDamage(atk.attackerId, blkCombatDmg, blkHasDeathtouch, blkId);
        if (blkHasLifelink && actualDealt > 0) {
          addLifelink(blkCard.controllerId, actualDealt);
        }
        if (actualDealt > 0) {
          recordCreatureDamageDealt(blkId, actualDealt);
        }
      }
    }
  }

  // 1. Apply ALL combat damage, Vigor & Nine Lives prevention counters, AND Lifelink simultaneously (CR 510.2)
  for (const nlId of nineLivesPreventedIds) {
    applyNineLivesPreventCounter(state, nlId, events);
  }
  for (const [id, count] of vigorCountersToAdd) {
    const inst = state.cards[id];
    if (!inst || inst.zone !== 'battlefield') continue;
    const cRep = applyCounterReplacements(state, id, '+1/+1', count, 'effect');
    if (cRep.finalAmount > 0) {
      inst.counters['+1/+1'] = (inst.counters['+1/+1'] ?? 0) + cRep.finalAmount;
      const vMsg = `Vigor prevents ${count} combat damage to ${inst.card.name} and puts ${cRep.finalAmount} +1/+1 counter(s) on it.`;
      events.push(vMsg);
      appendLog(state, 'ability', vMsg, { actorPlayerId: inst.controllerId, cardName: inst.card.name, instanceId: id });
      fireTriggers(state, 'counters_put', { sourceInstanceId: id, actorPlayerId: inst.controllerId, counterType: '+1/+1' }, events);
    }
  }

  for (const [id, dmg] of damageToCreatures) {
    const inst = state.cards[id];
    if (!inst || inst.zone !== 'battlefield') continue;
    inst.damageMarked += dmg.amount;
    if (dmg.amount > 0) {
      for (const srcId of dmg.sourceIds) {
        recordCreatureDamagedBySource(state, inst, srcId);
      }
    }
    if (dmg.deathtouch) {
      setInternalTag(inst, 'deathtouch_damaged', '1');
    }
    if (dmg.spiderControllerId) {
      setInternalTag(inst, `damaged_by_spider_t${state.turnNumber}`, dmg.spiderControllerId);
    }
    if (hasInternalTag(inst, 'strength_of_will_turn') && dmg.amount > 0) {
      inst.counters['+1/+1'] = (inst.counters['+1/+1'] ?? 0) + dmg.amount;
      events.push(`${inst.card.name} gets ${dmg.amount} +1/+1 counter(s) (Strength of Will).`);
    }
    const msg = `${inst.card.name} takes ${dmg.amount} combat damage.`;
    events.push(msg);
    appendLog(state, 'damage', msg, { cardName: inst.card.name, instanceId: id });

    // Stuffy Doll, Apex Altisaur & Metropolis Reformer combat damage hooks (respect faceDown + CR 613 Layer 6 ability removal!)
    const hookBlocked = Boolean(inst.faceDown || combatLayerMap?.[id]?.abilitiesRemoved);
    const instLow = (combatLayerMap?.[id]?.activeName ?? inst.card.name).trim().toLowerCase();
    if (!hookBlocked && instLow === 'metropolis reformer' && dmg.amount > 0) {
      fireMetropolisReformerDamageTrigger(state, inst, dmg.amount, events, combatLayerMap);
    }
    if (!hookBlocked && instLow === 'stuffy doll' && dmg.amount > 0) {
      const chosenPid =
        getInternalTagValue(inst, 'chosen_player') ??
        state.players.find((p) => p.id !== inst.controllerId && !p.eliminated)?.id;
      const chosenPlayer = chosenPid ? state.players.find((p) => p.id === chosenPid && !p.eliminated) : null;
      if (chosenPlayer) {
        const sdRep = applyDamageReplacements(state, id, { kind: 'player', id: chosenPlayer.id }, dmg.amount, false);
        if (sdRep.vigorTargetId && sdRep.vigorCounterCount && sdRep.vigorCounterCount > 0) {
          const vt = state.cards[sdRep.vigorTargetId];
          if (vt && vt.zone === 'battlefield') {
            const cRep = applyCounterReplacements(state, vt.instanceId, '+1/+1', sdRep.vigorCounterCount, 'effect');
            if (cRep.finalAmount > 0) {
              vt.counters['+1/+1'] = (vt.counters['+1/+1'] ?? 0) + cRep.finalAmount;
              fireTriggers(
                state,
                'counters_put',
                { sourceInstanceId: vt.instanceId, actorPlayerId: vt.controllerId, counterType: '+1/+1' },
                events
              );
            }
          }
        } else if (!sdRep.prevented && sdRep.finalAmount > 0) {
          if (sdRep.redirectToCreatureId && state.cards[sdRep.redirectToCreatureId]?.zone === 'battlefield') {
            const redir = state.cards[sdRep.redirectToCreatureId];
            redir.damageMarked += sdRep.finalAmount;
            recordCreatureDamagedBySource(state, redir, id);
            const sdKws = getEffectiveKeywords(state, id, combatLayerMap);
            if (hasKeyword(sdKws, 'deathtouch')) {
              setInternalTag(redir, 'deathtouch_damaged', '1');
            }
            const sdMsg = `Stuffy Doll's ${sdRep.finalAmount} damage to ${chosenPlayer.name} is redirected to ${redir.card.name}.`;
            events.push(sdMsg);
            appendLog(state, 'damage', sdMsg, { actorPlayerId: inst.controllerId, cardName: 'Stuffy Doll', instanceId: id });
          } else {
            const lr = applyLifeChangeReplacements(state, chosenPlayer.id, -sdRep.finalAmount);
            if (!lr.blocked && lr.finalDelta !== 0) {
              chosenPlayer.life += lr.finalDelta;
              recordTurnLifeChange(state, chosenPlayer.id, lr.finalDelta);
            }
            const sdMsg = `Stuffy Doll deals ${sdRep.finalAmount} damage to ${chosenPlayer.name} (life: ${chosenPlayer.life}).`;
            events.push(sdMsg);
            appendLog(state, 'damage', sdMsg, { actorPlayerId: inst.controllerId, cardName: 'Stuffy Doll', instanceId: id });
          }
        }
      }
    }

    // Apex Altisaur Enrage: Whenever dealt damage, fights up to one target opposing creature (capped at 3/turn)
    if (!hookBlocked && instLow === 'apex altisaur' && dmg.amount > 0) {
      const enrageKey = `enrage_t${state.turnNumber}`;
      const used = parseInt(getInternalTagValue(inst, enrageKey) ?? '0', 10) || 0;
      if (used < 3 && state.stack.length <= 40) {
        setInternalTag(inst, enrageKey, String(used + 1));
        state.stack.push({
          id: `stk_enrage_${state.actionSequence}_${state.stack.length + 1}_${id}`,
          kind: 'triggered_ability',
          sourceInstanceId: id,
          controllerId: inst.controllerId,
          cardName: inst.card.name,
          card: inst.card,
          abilityText: 'Enrage — Whenever Apex Altisaur is dealt damage, it fights up to one target creature you don\'t control.',
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [
            {
              id: 'enrage_apex_fight',
              timing: 'triggered',
              actions: [{ type: 'scripted_handler', scriptId: 'v4:fight' }],
              description: 'Enrage — Apex Altisaur fights up to one target opposing creature.',
              tier: 'scripted',
            },
          ],
          createdAtTurn: state.turnNumber,
        });
      }
    }

    // Wave F2 damaged creature hooks (Body of Knowledge, Flumph, Hungering Hydra)
    if (!hookBlocked && dmg.amount > 0) {
      fireF2CreatureDamagedHooks(state, inst, dmg.amount, events);
    }
  }

  for (const [pwId, dmg] of damageToPlaneswalkers) {
    const pw = state.cards[pwId];
    if (!pw || pw.zone !== 'battlefield') continue;
    const pwRes = damagePlaneswalker(state, pwId, dmg.amount);
    events.push(...pwRes.events);
  }

  const actuallyDamagedPlayers: typeof damageToPlayers = [];
  const lifeLostByPlayer = new Map<string, number>();
  for (const pd of damageToPlayers) {
    const player = state.players.find((p) => p.id === pd.playerId);
    if (!player || player.eliminated) continue;
    const lifeRep = applyLifeChangeReplacements(state, player.id, -pd.amount);
    if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
      player.life += lifeRep.finalDelta;
      recordTurnLifeChange(state, player.id, lifeRep.finalDelta);
      if (lifeRep.finalDelta < 0) {
        lifeLostByPlayer.set(
          player.id,
          (lifeLostByPlayer.get(player.id) ?? 0) + Math.abs(lifeRep.finalDelta)
        );
      }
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

  // Apply Deflecting Palm / Comeuppance reflected damage (noncombat damage to the prevented source's controller or creature)
  // Route through CR 614/615 `applyDamageReplacements(..., false)` with loop guard so Protection/Furnaces/etc. apply!
  for (const initialRefl of reflectedDamages) {
    let curRefl: typeof initialRefl | undefined = initialRefl;
    for (let depth = 0; curRefl && depth < 4; depth++) {
      if (curRefl.amount <= 0) break;
      if (curRefl.targetCreatureId) {
        const reflCrea = state.cards[curRefl.targetCreatureId];
        if (!reflCrea || reflCrea.zone !== 'battlefield' || isPhasedOut(reflCrea)) break;
        const dmgRep = applyDamageReplacements(
          state,
          curRefl.sourceInstanceId ?? null,
          { kind: 'creature', id: reflCrea.instanceId },
          curRefl.amount,
          false,
          true
        );
        if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
          reflCrea.damageMarked += dmgRep.finalAmount;
          const msg = `${curRefl.sourceName} prevents ${curRefl.amount} damage and deals ${dmgRep.finalAmount} damage to ${reflCrea.card.name}.`;
          events.push(msg);
          appendLog(state, 'damage', msg, { actorPlayerId: curRefl.controllerId, cardName: curRefl.sourceName });
        }
        break;
      }
      if (!curRefl.targetPlayerId) break;
      const targetP = state.players.find((p) => p.id === curRefl!.targetPlayerId && !p.eliminated);
      if (!targetP) break;
      const dmgRep = applyDamageReplacements(
        state,
        curRefl.sourceInstanceId ?? null,
        { kind: 'player', id: targetP.id },
        curRefl.amount,
        false,
        depth >= 3
      );
      if (dmgRep.reflectedDamage) {
        const nextRefl = dmgRep.reflectedDamage;
        const msg = `${nextRefl.sourceName} prevents ${nextRefl.amount} damage from ${curRefl.sourceName} and reflects it.`;
        events.push(msg);
        appendLog(state, 'damage', msg, { actorPlayerId: nextRefl.controllerId, cardName: nextRefl.sourceName });
        curRefl = nextRefl;
        continue;
      }
      if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
        const lifeRep = applyLifeChangeReplacements(state, targetP.id, -dmgRep.finalAmount);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          targetP.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, targetP.id, lifeRep.finalDelta);
          if (lifeRep.finalDelta < 0) {
            lifeLostByPlayer.set(
              targetP.id,
              (lifeLostByPlayer.get(targetP.id) ?? 0) + Math.abs(lifeRep.finalDelta)
            );
          }
        }
        const msg = `${curRefl.sourceName} prevents ${curRefl.amount} damage and deals ${dmgRep.finalAmount} damage to ${targetP.name} (life: ${targetP.life}).`;
        events.push(msg);
        appendLog(state, 'damage', msg, { actorPlayerId: curRefl.controllerId, cardName: curRefl.sourceName });
      } else {
        const msg = `${curRefl.sourceName}'s reflected damage (${curRefl.amount}) to ${targetP.name} was prevented.`;
        events.push(msg);
        appendLog(state, 'damage', msg, { actorPlayerId: curRefl.controllerId, cardName: curRefl.sourceName });
      }
      break;
    }
  }
  const actuallyGainedLifePlayers: Array<{ controllerId: string; amount: number }> = [];
  for (const [controllerId, gain] of lifeGainedByPlayer) {
    const player = state.players.find((p) => p.id === controllerId);
    if (!player || player.eliminated) continue;
    const lifeRep = applyLifeChangeReplacements(state, controllerId, gain);
    if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
      player.life += lifeRep.finalDelta;
      recordTurnLifeChange(state, controllerId, lifeRep.finalDelta);
      actuallyGainedLifePlayers.push({ controllerId, amount: lifeRep.finalDelta });
      const msg = `${player.name} gains ${lifeRep.finalDelta} life from Lifelink (life: ${player.life}).`;
      events.push(msg);
      appendLog(state, 'damage', msg, { actorPlayerId: controllerId });
    }
  }

  state.combat.damageAssigned = true;

  // 2. Capture & fire combat-damage / lose_life / lifelink triggers and Monarch transfer BEFORE lethal combat SBAs
  // remove dying creatures from the battlefield (CR 510.3a / CR 603.2 / CR 722.2).
  // Use a per-step `batchedTriggerKeys` set so "one or more creatures..." triggers fire once per
  // damaged player while per-creature triggers (e.g. Toski, Edric, Coastal Piracy) still fire per hit.
  const combatDamageBatchKeys = new Set<string>();
  const combatDamageBatchedItems = new Map<string, GameState['stack'][number][]>();
  for (const pd of actuallyDamagedPlayers) {
    handleMonarchCombatTransfer(state, pd.sourceControllerId, pd.playerId, events);
    takeInitiativeForPlayer(state, pd.sourceControllerId, events, {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    }, { onlyIfVictimHoldsInitiative: pd.playerId });
    fireSunDropletDamageTriggers(state, pd.playerId, pd.amount, events);
    fireF2SurgeToVictoryTrigger(state, pd.sourceControllerId, events);
    fireTriggers(
      state,
      'deals_combat_damage_to_player',
      {
        sourceInstanceId: pd.sourceInstanceId,
        targetPlayerId: pd.playerId,
        damageAmount: pd.amount,
        batchedTriggerKeys: combatDamageBatchKeys,
        batchedStackItemByKey: combatDamageBatchedItems,
      },
      events
    );
  }
  // Weeping Angel combat damage replacement: shuffle prevented-damage creatures into their owners' libraries
  if (weepingAngelShuffleIds.size > 0) {
    const ownersToShuffle = new Set<string>();
    for (const shufId of weepingAngelShuffleIds) {
      const shufCard = state.cards[shufId];
      if (!shufCard || shufCard.zone !== 'battlefield') continue;
      const ownerId = shufCard.ownerId;
      moveCardToZone(state, shufId, 'library', { events });
      ownersToShuffle.add(ownerId);
      const wMsg = `Weeping Angel prevents combat damage to ${shufCard.card.name} and shuffles it into its owner's library.`;
      events.push(wMsg);
      appendLog(state, 'zone', wMsg, { cardName: 'Weeping Angel', instanceId: shufId });
    }
    for (const oid of ownersToShuffle) {
      shufflePlayerLibrary(state, oid);
    }
  }
  for (const prevDmg of preventedPlayerDamages) {
    firePreventedPlayerDamageTriggers(state, prevDmg.playerId, prevDmg.amount, events);
  }
  for (const [srcId, dealtAmt] of creatureCombatDamageDealt) {
    fireSpiritLinkDamageTriggers(state, srcId, dealtAmt, events);
  }
  for (const [lostPlayerId, lostAmt] of lifeLostByPlayer) {
    if (lostAmt > 0) {
      fireTriggers(state, 'lose_life', { actorPlayerId: lostPlayerId, xValue: lostAmt }, events);
    }
  }
  for (const gainEntry of actuallyGainedLifePlayers) {
    fireTriggers(
      state,
      'gain_life',
      { actorPlayerId: gainEntry.controllerId, xValue: gainEntry.amount },
      events
    );
  }

  // 3. Run State-Based Actions IMMEDIATELY after combat damage & trigger capture (CR 704.3 / CR 704.5g):
  // kills lethally damaged creatures (firing 'dies' triggers), destroys 0-loyalty planeswalkers,
  // and eliminates players at <=0 life / >=21 commander damage (cleaning up eliminated players' stack items).
  runStateBasedActions(state, events, (deadId, deadCtrl, prevFace) => {
    fireTriggers(
      state,
      'dies',
      { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
      events
    );
  });

  // 3b. CR 702.112a / CR 704.5g: Renown is a triggered ability that resolves AFTER lethal combat damage SBAs!
  // A lethally damaged Trample+Renown creature (e.g. Rhox Maulers) dies to SBA before Renown +1/+1 counters can save it.
  for (const pd of actuallyDamagedPlayers) {
    applyRenownOnPlayerCombatDamage(state, pd.sourceInstanceId, events, combatLayerMap);
  }

  // 4. Resolve No Mercy & Dissipation Field AFTER combat damage SBAs (CR 704.3 -> triggers resolve after SBA!)
  // so lethal-damaged attackers (e.g. a trampler killed by blockers) die to SBA instead of bouncing to hand,
  // and No Mercy + Dissipation Field evaluate independently (Indestructible still bounces to Dissipation Field!).
  let triggeredNoMercyOrDissipation = false;
  for (const pd of actuallyDamagedPlayers) {
    if (applyNoMercyAndDissipationField(state, pd.sourceInstanceId, pd.playerId, events)) {
      triggeredNoMercyOrDissipation = true;
    }
  }
  if (triggeredNoMercyOrDissipation) {
    runStateBasedActions(state, events, (deadId, deadCtrl, prevFace) => {
      fireTriggers(
        state,
        'dies',
        { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
        events
      );
    });
  }
}
