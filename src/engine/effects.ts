import type {
  CardInstance,
  CompiledCardEffect,
  CompiledEffectAction,
  GameState,
  StackItem,
  TargetRef,
  TriggerCondition,
} from '@/types';
import {
  createTokenCardInstance,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  isArtifact,
  isAura,
  isBasicLand,
  isCreature,
  isEnchantment,
  isInstant,
  isLand,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  isSorcery,
  registerDynamicStaticResolvers,
} from './cardUtils';
import { compileCard } from './compiler';
import { parseTriggerHeader } from './compilerPatterns';
import { parseV4TriggerHeader } from './compilerV4';
import {
  evaluateDynamicStaticKeywords,
  evaluateDynamicStaticPTBonus,
  executeDynamicScriptedHandler,
  getPlayerExperience,
  getRequiredTargetForDynamicScriptId,
} from './dynamicRuntime';
import { evaluateCardCharacteristics } from './layers';
import { damagePlaneswalker } from './planeswalkers';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  applyTokenReplacements,
  evaluateEnteredTapped,
  isPhasedOut,
} from './replacements';
import {
  executeExtendedScriptedHandler,
  getRequiredTargetForExtendedScriptId,
} from './runtimeHandlers';
import {
  appendLog,
  canTargetPermanent,
  getInternalTagValue,
  isLegalAuraHost,
  moveCardToZone,
  removePermanentFromCombat,
  runStateBasedActions,
  setInternalTag,
  shufflePlayerLibrary,
} from './sba';

/** Hooks registered by `reducer.ts` to avoid ESM cycle between `effects.ts` <-> `mechanics.ts`. */
let evokeSacrificeHook: ((state: GameState, instanceId: string, events: string[]) => void) | null = null;
let flashbackExileHook: ((state: GameState, instanceId: string, events: string[]) => boolean) | null = null;

export function registerMechanicsEffectHooks(hooks: {
  resolveEvokeSacrifice: (state: GameState, instanceId: string, events: string[]) => void;
  exileIfFlashback: (state: GameState, instanceId: string, events: string[]) => boolean;
}): void {
  evokeSacrificeHook = hooks.resolveEvokeSacrifice;
  flashbackExileHook = hooks.exileIfFlashback;
}

registerDynamicStaticResolvers({
  evaluatePTBonus: evaluateDynamicStaticPTBonus,
  evaluateKeywords: evaluateDynamicStaticKeywords,
});

export interface EffectExecutionResult {
  events: string[];
  manualAssistNeeded?: {
    instanceId?: string;
    cardName: string;
    oracleText: string;
    reason: string;
  };
}

/** Pure deterministic token ID derived solely from `state` (zero module-level mutable counters!). */
function nextDeterministicTokenId(state: GameState, salt = 0): string {
  let n = salt;
  let candidate = `tok_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  while (state.cards[candidate]) {
    n += 1;
    candidate = `tok_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  }
  return candidate;
}

/**
 * Draw `count` cards for `playerId`.
 * CR 704.5b: Attempting to draw from an empty library flags `deck_out` for the next SBA check
 * (rather than terminating mid-resolution), and fires `draw_card` triggers cleanly.
 */
export function drawCardsForPlayer(
  state: GameState,
  playerId: string,
  count: number,
  events: string[],
  skipTriggers = false
): void {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) return;

  for (let i = 0; i < count; i++) {
    const lib = state.zones.libraries[playerId] ?? [];
    if (lib.length === 0) {
      player.eliminatedReason = 'deck_out';
      return;
    }
    const topId = lib[0];
    moveCardToZone(state, topId, 'hand', { events });
    if (!skipTriggers && state.status === 'playing') {
      fireTriggers(state, 'draw_card', { actorPlayerId: playerId }, events);
    }
  }
}

function extractTriggerHeaderPart(description: string, cardName: string): string {
  const escaped = cardName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let normalized = cardName.includes(',')
    ? description.replace(new RegExp(escaped, 'gi'), '~')
    : description;
  // Also handle short legendary names before comma if full name wasn't repeated
  if (cardName.includes(',')) {
    const shortName = cardName.split(',')[0].trim();
    if (shortName.length >= 3) {
      normalized = normalized.replace(
        new RegExp(`\\b${shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'),
        '~'
      );
    }
  }
  // If prefixed by keywords (e.g. "Deathtouch. Whenever a nontoken creature..."), jump to trigger keyword
  const leadMatch = normalized.match(
    /(?:^|[.\n]\s*)((?:[A-Za-z0-9'\s-]{2,28}\s+—\s+)?(?:when|whenever|at\s+the\s+beginning\s+of)[^,]+)/i
  );
  if (leadMatch) {
    return leadMatch[1].trim();
  }
  return normalized.split(',')[0] ?? '';
}

function cardHasSubtypeOrChangeling(state: GameState, inst: CardInstance, rawTribe: string): boolean {
  const tribe = rawTribe.trim().toLowerCase().replace(/_/g, ' ');
  if (!tribe) return false;
  const tl = inst.card.typeLine.toLowerCase();
  if (tl.includes(tribe)) return true;
  if (isCreature(inst.card)) {
    const kws = getEffectiveKeywords(state, inst.instanceId);
    if (hasKeyword(kws, 'changeling')) return true;
  }
  return false;
}

/**
 * Exhaustive, fail-closed matcher for Compiler v2/v4 trigger kinds (`ext_trig:<kind>:` and parsed v4 headers).
 * Strictly honors `actorScope` (`'you' | 'self' | 'opponent' | 'any'`), `excludeSelf`, `nontokenOnly`,
 * and exact spell/permanent card types — returns `false` on any unrecognized kind so triggers NEVER leak!
 */
function matchesTriggerByKind(
  state: GameState,
  perm: CardInstance,
  kind: string,
  hdr: {
    actorScope?: 'self' | 'you' | 'opponent' | 'any';
    subjectFilter?: string;
    excludeSelf?: boolean;
    nontokenOnly?: boolean;
    rawHeader?: string;
  } | null,
  effDescription: string,
  condition: TriggerCondition,
  context: {
    sourceInstanceId?: string;
    actorPlayerId?: string;
    targetPlayerId?: string;
    spellCard?: CardInstance;
  }
): boolean {
  if (kind === 'cast_self' || kind === 'v4_cast_self') return false; // Handled directly on CAST_SPELL (Storm/Cascade)

  const scopeIsOwn = hdr?.actorScope === 'you' || hdr?.actorScope === 'self';
  const scopeIsOpp = hdr?.actorScope === 'opponent';
  const excludeSelf = Boolean(hdr?.excludeSelf);
  const nontokenOnly = Boolean(hdr?.nontokenOnly);
  const filterStr = (hdr?.subjectFilter ?? '').toLowerCase();
  const rawHdrLower = (hdr?.rawHeader ?? effDescription).toLowerCase();

  switch (condition) {
    case 'etb': {
      const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!entered) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;
      if (nontokenOnly && entered.isToken) return false;

      if (kind.startsWith('v4_tribe_etb_')) {
        const tribe = kind.slice('v4_tribe_etb_'.length);
        if (excludeSelf && isSelf) return false;
        if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
        if (scopeIsOpp && entered.controllerId === perm.controllerId) return false;
        return cardHasSubtypeOrChangeling(state, entered, tribe);
      }

      switch (kind) {
        case 'self_etb':
        case 'self_etb_or_attacks':
          return isSelf;
        case 'v4_commander_etb':
          return entered.isCommander && entered.controllerId === perm.controllerId;
        case 'v4_token_etb':
          return entered.isToken && entered.controllerId === perm.controllerId;
        case 'v4_own_typed_etb': {
          if (entered.controllerId !== perm.controllerId) return false;
          if (excludeSelf && isSelf) return false;
          if (filterStr.includes('legendary') && !isLegendary(entered.card)) return false;
          if (
            filterStr.includes('historic') &&
            !isArtifact(entered.card) &&
            !isLegendary(entered.card) &&
            !entered.card.typeLine.toLowerCase().includes('saga')
          ) {
            return false;
          }
          if (filterStr.includes('equipment') && !entered.card.typeLine.toLowerCase().includes('equipment')) {
            return false;
          }
          if (filterStr.includes('aura') && !isAura(entered.card)) return false;
          if (filterStr.includes('artifact_creature') && (!isArtifact(entered.card) || !isCreature(entered.card))) {
            return false;
          }
          if (
            filterStr.includes('enchantment_creature') &&
            (!isEnchantment(entered.card) || !isCreature(entered.card))
          ) {
            return false;
          }
          if (filterStr.includes('nonland') && isLand(entered.card)) return false;
          if (filterStr.includes('creature') && !isCreature(entered.card)) return false;
          const powGte = rawHdrLower.match(/power\s+(\d+)\s+or\s+greater/);
          if (powGte && (getEffectivePowerToughness(state, entered.instanceId)?.power ?? 0) < parseInt(powGte[1], 10)) {
            return false;
          }
          const powLte = rawHdrLower.match(/power\s+(\d+)\s+or\s+less/);
          if (powLte && (getEffectivePowerToughness(state, entered.instanceId)?.power ?? 99) > parseInt(powLte[1], 10)) {
            return false;
          }
          return true;
        }
        case 'v4_zone_creature_etb':
          if (!isCreature(entered.card)) return false;
          if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
          return true;
        case 'creature_power_4_enters': {
          if (!isCreature(entered.card) || entered.controllerId !== perm.controllerId) return false;
          const pt = getEffectivePowerToughness(state, entered.instanceId);
          const powGte = rawHdrLower.match(/power\s+(\d+)\s+or\s+greater/);
          const powLte = rawHdrLower.match(/power\s+(\d+)\s+or\s+less/);
          if (powLte) return (pt?.power ?? 99) <= parseInt(powLte[1], 10);
          const threshold = powGte ? parseInt(powGte[1], 10) : 4;
          return (pt?.power ?? 0) >= threshold;
        }
        case 'other_creature_etb':
          if (isSelf || !isCreature(entered.card)) return false;
          if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
          if (scopeIsOpp && entered.controllerId === perm.controllerId) return false;
          return true;
        case 'own_creature_etb':
          if (!isCreature(entered.card) || entered.controllerId !== perm.controllerId) return false;
          if (excludeSelf && isSelf) return false;
          return true;
        case 'opponent_creature_etb':
          return isCreature(entered.card) && entered.controllerId !== perm.controllerId;
        case 'any_creature_etb':
          if (!isCreature(entered.card)) return false;
          if (excludeSelf && isSelf) return false;
          return true;
        case 'artifact_etb':
          if (!isArtifact(entered.card)) return false;
          if (excludeSelf && isSelf) return false;
          if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
          if (scopeIsOpp && entered.controllerId === perm.controllerId) return false;
          return true;
        case 'enchantment_etb':
          if (!isEnchantment(entered.card)) return false;
          if (excludeSelf && isSelf) return false;
          if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
          if (scopeIsOpp && entered.controllerId === perm.controllerId) return false;
          return true;
        default:
          return false;
      }
    }

    case 'landfall': {
      const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!entered || !isLand(entered.card)) return false;
      if (kind === 'v4_opp_landfall') return entered.controllerId !== perm.controllerId;
      return kind === 'landfall' && entered.controllerId === perm.controllerId;
    }

    case 'dies': {
      const dead = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!dead) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;
      if (nontokenOnly && dead.isToken) return false;

      if (kind.startsWith('v4_tribe_dies_')) {
        const tribe = kind.slice('v4_tribe_dies_'.length);
        if (excludeSelf && isSelf) return false;
        if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
        if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
        return cardHasSubtypeOrChangeling(state, dead, tribe);
      }

      switch (kind) {
        case 'self_dies':
          return isSelf;
        case 'v4_put_into_gy':
          if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
          if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
          return true;
        case 'equipped_creature_dies':
        case 'enchanted_creature_dies': {
          const detached = getInternalTagValue(perm, 'just_detached_from');
          return (
            perm.attachedTo === dead.instanceId ||
            detached === `${dead.instanceId}@${state.actionSequence}`
          );
        }
        case 'other_own_creature_dies':
          return !isSelf && isCreature(dead.card) && context.actorPlayerId === perm.controllerId;
        case 'own_creature_dies':
          if (!isCreature(dead.card) || context.actorPlayerId !== perm.controllerId) return false;
          if (excludeSelf && isSelf) return false;
          return true;
        case 'opponent_creature_dies':
          return !isSelf && isCreature(dead.card) && context.actorPlayerId !== perm.controllerId;
        case 'any_creature_dies':
          if (!isCreature(dead.card)) return false;
          if (excludeSelf && isSelf) return false;
          return true;
        default:
          return false;
      }
    }

    case 'leaves_battlefield':
      return kind === 'leaves_battlefield' && context.sourceInstanceId === perm.instanceId;

    case 'attacks': {
      const attacker = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!attacker) return false;
      if (kind.startsWith('v4_tribe_attacks_')) {
        const tribe = kind.slice('v4_tribe_attacks_'.length);
        return (
          isCreature(attacker.card) &&
          attacker.controllerId === perm.controllerId &&
          cardHasSubtypeOrChangeling(state, attacker, tribe)
        );
      }
      if (kind === 'self_attacks' || kind === 'self_etb_or_attacks') {
        return context.sourceInstanceId === perm.instanceId;
      }
      if (kind === 'equipped_creature_attacks' || kind === 'enchanted_creature_attacks') {
        return perm.attachedTo === attacker.instanceId;
      }
      if (kind === 'own_creatures_attack' || kind === 'v4_you_attack' || kind === 'v4_you_attack_with') {
        return isCreature(attacker.card) && attacker.controllerId === perm.controllerId;
      }
      if (kind === 'v4_opp_attacks') {
        return isCreature(attacker.card) && attacker.controllerId !== perm.controllerId;
      }
      return false;
    }

    case 'deals_combat_damage_to_player': {
      const source = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!source) return false;
      if (perm.card.name.toLowerCase() === 'edric, spymaster of trest') {
        return (
          isCreature(source.card) &&
          Boolean(context.targetPlayerId && context.targetPlayerId !== perm.controllerId)
        );
      }
      if (kind === 'self_combat_damage_player') {
        return context.sourceInstanceId === perm.instanceId;
      }
      if (kind === 'equipped_creature_combat_damage' || kind === 'enchanted_creature_combat_damage') {
        return perm.attachedTo === source.instanceId;
      }
      if (kind === 'own_creatures_combat_damage_player') {
        return isCreature(source.card) && source.controllerId === perm.controllerId;
      }
      return false;
    }

    case 'upkeep': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (kind === 'your_upkeep') return isOwnTurn;
      if (kind === 'each_upkeep') return true;
      if (kind === 'each_opponent_upkeep') return !isOwnTurn;
      return false;
    }

    case 'end_step': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (kind === 'your_end_step') return isOwnTurn;
      if (kind === 'each_end_step') return true;
      if (kind === 'each_opponent_end_step') return !isOwnTurn;
      return false;
    }

    case 'cast_spell': {
      const spell = context.spellCard;
      if (!spell) return false;
      const isOwnCast = context.actorPlayerId === perm.controllerId;
      const isInstOrSorc = isInstant(spell.card) || isSorcery(spell.card);
      const isHistoric =
        isArtifact(spell.card) ||
        isLegendary(spell.card) ||
        spell.card.typeLine.toLowerCase().includes('saga');

      if (kind.startsWith('v4_cast_tribe_')) {
        const tribe = kind.slice('v4_cast_tribe_'.length);
        if (scopeIsOwn && !isOwnCast) return false;
        if (scopeIsOpp && isOwnCast) return false;
        return cardHasSubtypeOrChangeling(state, spell, tribe);
      }

      if (kind.endsWith('_cast_first_spell') || kind.endsWith('_cast_second_spell')) {
        if (scopeIsOwn && !isOwnCast) return false;
        if (scopeIsOpp && isOwnCast) return false;
        const caster = state.players.find((p) => p.id === context.actorPlayerId);
        const expectedCount = kind.endsWith('_cast_first_spell') ? 1 : 2;
        if ((caster?.cardsCastThisTurn ?? 0) !== expectedCount) return false;
        if (filterStr.includes('noncreature') && isCreature(spell.card)) return false;
        if (filterStr === 'creature' && !isCreature(spell.card)) return false;
        if (filterStr.includes('instant') && !isInstOrSorc) return false;
        return true;
      }

      if (kind.endsWith('_cast_qualified')) {
        if (scopeIsOwn && !isOwnCast) return false;
        if (scopeIsOpp && isOwnCast) return false;
        if (filterStr.includes('colorless')) return spell.card.colors.length === 0;
        if (filterStr.includes('multicolored')) return spell.card.colors.length >= 2;
        if (filterStr.includes('legendary')) return isLegendary(spell.card);
        if (filterStr.includes('white')) return spell.card.colors.includes('W');
        if (filterStr.includes('blue')) return spell.card.colors.includes('U');
        if (filterStr.includes('black')) return spell.card.colors.includes('B');
        if (filterStr.includes('red')) return spell.card.colors.includes('R');
        if (filterStr.includes('green')) return spell.card.colors.includes('G');
        if (filterStr.includes('artifact_or_enchantment')) return isArtifact(spell.card) || isEnchantment(spell.card);
        if (filterStr.includes('aura_or_equipment')) {
          return isAura(spell.card) || spell.card.typeLine.toLowerCase().includes('equipment');
        }
        if (filterStr.includes('aura')) return isAura(spell.card);
        if (filterStr.includes('equipment')) return spell.card.typeLine.toLowerCase().includes('equipment');
        if (filterStr.includes('planeswalker')) return isPlaneswalker(spell.card);
        if (filterStr.includes('saga')) return spell.card.typeLine.toLowerCase().includes('saga');
        if (filterStr.includes('instant') && !filterStr.includes('sorcery')) return isInstant(spell.card);
        if (filterStr.includes('sorcery') && !filterStr.includes('instant')) return isSorcery(spell.card);
        if (filterStr.includes('with_x')) return (spell.card.manaCost ?? '').toUpperCase().includes('{X}');
        const mvGte = filterStr.match(/mana_value_(\d+)_or_greater/);
        if (mvGte) return spell.card.cmc >= parseInt(mvGte[1], 10);
        const mvLte = filterStr.match(/mana_value_(\d+)_or_less/);
        if (mvLte) return spell.card.cmc <= parseInt(mvLte[1], 10);
        return true;
      }

      if (kind === 'v4_cast_special') {
        if (scopeIsOwn && !isOwnCast) return false;
        if (scopeIsOpp && isOwnCast) return false;
        if (rawHdrLower.includes('commander')) return spell.isCommander;
        return true;
      }

      switch (kind) {
        case 'you_cast_spell':
          return isOwnCast;
        case 'opponent_casts_spell':
          return !isOwnCast;
        case 'any_casts_spell':
          return true;
        case 'you_cast_instant_or_sorcery':
          return isOwnCast && isInstOrSorc;
        case 'opponent_casts_instant_or_sorcery':
          return !isOwnCast && isInstOrSorc;
        case 'any_casts_instant_or_sorcery':
          return isInstOrSorc;
        case 'you_cast_noncreature':
          return isOwnCast && !isCreature(spell.card);
        case 'opponent_casts_noncreature':
          return !isOwnCast && !isCreature(spell.card);
        case 'any_casts_noncreature':
          return !isCreature(spell.card);
        case 'you_cast_creature':
          return isOwnCast && isCreature(spell.card);
        case 'opponent_casts_creature':
          return !isOwnCast && isCreature(spell.card);
        case 'any_casts_creature':
          return isCreature(spell.card);
        case 'you_cast_artifact':
          return isOwnCast && isArtifact(spell.card);
        case 'you_cast_enchantment':
          return isOwnCast && isEnchantment(spell.card);
        case 'you_cast_historic':
          return isOwnCast && isHistoric;
        default:
          return false;
      }
    }

    case 'draw_card': {
      const isOwnDraw = context.actorPlayerId === perm.controllerId;
      if (kind === 'you_draw_card') return isOwnDraw;
      if (kind === 'opponent_draws_card') return !isOwnDraw;
      if (kind === 'any_draws_card') return true;
      if (
        kind === 'you_draw_second_card' ||
        kind === 'v4_you_draw_second' ||
        kind === 'v4_opponent_draw_second' ||
        kind === 'v4_any_draw_second' ||
        kind === 'v4_opp_extra_draw'
      ) {
        const wantOwn = kind === 'you_draw_second_card' || kind === 'v4_you_draw_second';
        const wantOpp = kind === 'v4_opponent_draw_second' || kind === 'v4_opp_extra_draw';
        if (wantOwn && !isOwnDraw) return false;
        if (wantOpp && isOwnDraw) return false;
        const drawKey = `seen_draws_${context.actorPlayerId ?? 'any'}_t${state.turnNumber}`;
        const nextCount = (parseInt(getInternalTagValue(perm, drawKey) ?? '0', 10) || 0) + 1;
        setInternalTag(perm, drawKey, String(nextCount));
        return kind === 'v4_opp_extra_draw' ? nextCount >= 2 : nextCount === 2;
      }
      return false;
    }

    case 'gain_life':
      return kind === 'you_gain_life' && context.actorPlayerId === perm.controllerId;

    default:
      return false;
  }
}

function matchesExtendedTrigger(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  condition: TriggerCondition,
  context: {
    sourceInstanceId?: string;
    actorPlayerId?: string;
    targetPlayerId?: string;
    spellCard?: CardInstance;
  }
): boolean {
  const kind = eff.id.split(':')[1] ?? '';
  const headerPart = extractTriggerHeaderPart(eff.description, perm.card.name);
  const hdr = parseTriggerHeader(headerPart, perm.card) ?? parseV4TriggerHeader(headerPart, perm.card);
  return matchesTriggerByKind(state, perm, kind, hdr, eff.description, condition, context);
}

/**
 * Smart trigger matcher for `t2k_*`, `c1k_*`, and `c2k_*` scripted triggers.
 * Uses `parseTriggerHeader` / `parseV4TriggerHeader` on the effect description first,
 * then falls back to deterministic phrasing checks so tribal/opponent/other-creature triggers fire accurately.
 */
function matchesScriptedV4Trigger(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  condition: TriggerCondition,
  context: {
    sourceInstanceId?: string;
    actorPlayerId?: string;
    targetPlayerId?: string;
    spellCard?: CardInstance;
  }
): boolean {
  const headerPart = extractTriggerHeaderPart(eff.description, perm.card.name);
  const hdr = parseTriggerHeader(headerPart, perm.card) ?? parseV4TriggerHeader(headerPart, perm.card);
  if (hdr && (!hdr.baseTrigger || hdr.baseTrigger === condition)) {
    return matchesTriggerByKind(state, perm, hdr.kind, hdr, eff.description, condition, context);
  }

  const desc = eff.description.toLowerCase();
  const isSelf = context.sourceInstanceId === perm.instanceId;

  switch (condition) {
    case 'etb': {
      const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!entered) return false;
      if (/\bnontoken\b/.test(desc) && entered.isToken) return false;
      if (/\bwhenever\s+another\b/.test(desc)) {
        if (isSelf) return false;
        if (/\bopponent\b/.test(desc)) return entered.controllerId !== perm.controllerId;
        if (/\byou\s+control\b|\bunder\s+your\s+control\b/.test(desc)) {
          if (entered.controllerId !== perm.controllerId) return false;
        }
        if (/\bcreature\b/.test(desc) && !isCreature(entered.card)) return false;
        if (/\bartifact\b/.test(desc) && !/\bcreature\b/.test(desc) && !isArtifact(entered.card)) return false;
        if (/\benchantment\b/.test(desc) && !/\bcreature\b/.test(desc) && !isEnchantment(entered.card)) return false;
        return true;
      }
      if (/\bwhenever\s+(?:a|an|one\s+or\s+more)\s+/.test(desc)) {
        if (/\bopponent/.test(desc) && entered.controllerId === perm.controllerId) return false;
        if (/\byou\s+control\b|\bunder\s+your\s+control\b/.test(desc) && entered.controllerId !== perm.controllerId) {
          return false;
        }
        if (/\btoken\b/.test(desc) && !entered.isToken) return false;
        if (/\bcreature\b/.test(desc) && !isCreature(entered.card)) return false;
        if (/\bartifact\b/.test(desc) && !/\bcreature\b/.test(desc) && !isArtifact(entered.card)) return false;
        if (/\benchantment\b/.test(desc) && !/\bcreature\b/.test(desc) && !isEnchantment(entered.card)) return false;
        return true;
      }
      // Compact summarized ETB descriptions (e.g. Dragon Tempest: "Flying creatures entering gain haste; entering Dragons deal damage...")
      if (/\bentering\b/.test(desc) && !isSelf) {
        if (/\bopponent/.test(desc) && entered.controllerId === perm.controllerId) return false;
        if (!/\bopponent/.test(desc) && entered.controllerId !== perm.controllerId) return false;
        if (/\bdragons?\b/.test(desc) && cardHasSubtypeOrChangeling(state, entered, 'dragon')) return true;
        if (/\bflying\b/.test(desc) && hasKeyword(getEffectiveKeywords(state, entered.instanceId), 'flying')) {
          return true;
        }
        if (/\bcreatures?\s+entering\b/.test(desc) && isCreature(entered.card)) return true;
        if (/\bartifacts?\s+entering\b/.test(desc) && isArtifact(entered.card)) return true;
        if (/\benchantments?\s+entering\b/.test(desc) && isEnchantment(entered.card)) return true;
        if (/\bpermanents?\s+entering\b/.test(desc)) return true;
        return false;
      }
      return isSelf;
    }

    case 'landfall': {
      const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!entered || !isLand(entered.card)) return false;
      if (/\bopponent/.test(desc)) return entered.controllerId !== perm.controllerId;
      return entered.controllerId === perm.controllerId;
    }

    case 'dies': {
      const dead = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!dead) return false;
      if (/\bnontoken\b/.test(desc) && dead.isToken) return false;
      if (/\b(?:an\s+opponent\s+controls|opponent's)\b/.test(desc)) {
        return !isSelf && isCreature(dead.card) && context.actorPlayerId !== perm.controllerId;
      }
      if (/\banother\s+(?:nontoken\s+)?creature\b/.test(desc)) {
        if (isSelf || !isCreature(dead.card)) return false;
        if (/\byou\s+control\b/.test(desc)) return context.actorPlayerId === perm.controllerId;
        return true;
      }
      if (/\bwhenever\s+(?:a|one\s+or\s+more)\s+(?:nontoken\s+)?creatures?\b/.test(desc)) {
        if (!isCreature(dead.card)) return false;
        if (/\byou\s+control\b/.test(desc)) return context.actorPlayerId === perm.controllerId;
        return true;
      }
      if (/\bequipped\b|\benchanted\b/.test(desc)) {
        const detached = getInternalTagValue(perm, 'just_detached_from');
        return perm.attachedTo === dead.instanceId || detached === `${dead.instanceId}@${state.actionSequence}`;
      }
      return isSelf;
    }

    case 'leaves_battlefield':
      return isSelf;

    case 'attacks': {
      const attacker = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!attacker) return false;
      if (/\bequipped\b|\benchanted\b/.test(desc)) return perm.attachedTo === attacker.instanceId;
      if (/\bwhenever\s+(?:you\s+attack|one\s+or\s+more|a\s+|an\s+|another\s+)/.test(desc)) {
        if (/\bopponent/.test(desc) && !/\battack(?:s|ing)?\s+an\s+opponent/.test(desc)) {
          return isCreature(attacker.card) && attacker.controllerId !== perm.controllerId;
        }
        return isCreature(attacker.card) && attacker.controllerId === perm.controllerId;
      }
      return isSelf;
    }

    case 'deals_combat_damage_to_player': {
      const src = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!src) return false;
      // Edric, Spymaster of Trest: triggers whenever ANY creature deals combat damage to one of your opponents
      if (perm.card.name.toLowerCase() === 'edric, spymaster of trest') {
        return (
          isCreature(src.card) &&
          Boolean(context.targetPlayerId && context.targetPlayerId !== perm.controllerId)
        );
      }
      if (/\bequipped\b|\benchanted\b/.test(desc)) return perm.attachedTo === src.instanceId;
      if (/\bwhenever\s+(?:one\s+or\s+more|a\s+|an\s+|another\s+)/.test(desc)) {
        return isCreature(src.card) && src.controllerId === perm.controllerId;
      }
      return isSelf;
    }

    case 'upkeep':
    case 'end_step': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (/\beach\s+opponent's\b/.test(desc)) return !isOwnTurn;
      if (/\beach\s+(?:player's\s+)?(?:upkeep|end\s+step)\b|\beach\s+end\s+step\b|\beach\s+upkeep\b/.test(desc)) {
        return true;
      }
      return isOwnTurn;
    }

    case 'cast_spell': {
      const spell = context.spellCard;
      if (!spell) return false;
      const isOwnCast = context.actorPlayerId === perm.controllerId;
      if (/\bwhenever\s+an\s+opponent\s+casts\b/.test(desc)) {
        if (isOwnCast) return false;
      } else if (!/\bwhenever\s+a\s+player\s+casts\b/.test(desc)) {
        if (!isOwnCast) return false;
      }
      if (/\binstant\s+or\s+sorcery\b/.test(desc)) {
        if (!isInstant(spell.card) && !isSorcery(spell.card)) return false;
      }
      if (/\bmana\s+value\s+greater\s+than\s+the\s+number\s+of\s+experience\s+counters\b/.test(desc)) {
        if (spell.card.cmc <= getPlayerExperience(state, perm.controllerId)) return false;
      }
      if (/\bnoncreature\b/.test(desc)) return !isCreature(spell.card);
      if (/\bcreature\s+spell\b/.test(desc)) return isCreature(spell.card);
      if (/\bartifact\s+spell\b/.test(desc)) return isArtifact(spell.card);
      if (/\benchantment\s+spell\b/.test(desc)) return isEnchantment(spell.card);
      if (/\bhistoric\s+spell\b/.test(desc)) {
        return isArtifact(spell.card) || isLegendary(spell.card) || spell.card.typeLine.toLowerCase().includes('saga');
      }
      if (/\blegendary\s+spell\b/.test(desc)) return isLegendary(spell.card);
      return true;
    }

    case 'draw_card': {
      const isOwnDraw = context.actorPlayerId === perm.controllerId;
      if (/\bwhenever\s+an\s+opponent\s+draws\b/.test(desc)) return !isOwnDraw;
      if (/\bwhenever\s+a\s+player\s+draws\b/.test(desc)) return true;
      return isOwnDraw;
    }

    case 'gain_life':
      return context.actorPlayerId === perm.controllerId;

    default:
      return false;
  }
}

/**
 * Compute CR 603.2d trigger multiplier and suppression across all iconic Commander trigger doublers:
 * Panharmonicon, Yarok, Elesh Norn Mother of Machines, Isshin, Wulfgar, Teysa Karlov, Drivnod,
 * Veyran, Harmonic Prodigy, Roaming Throne, Delney, Annie Joins Up, Gandalf the White.
 */
function computeTriggerCopies(
  state: GameState,
  perm: CardInstance,
  condition: TriggerCondition,
  context: {
    sourceInstanceId?: string;
    actorPlayerId?: string;
    spellCard?: CardInstance;
  },
  isSelfDiesPath = false
): number {
  const srcCard = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
  let copies = 1;

  for (const bid of state.zones.battlefield) {
    const b = state.cards[bid];
    if (!b || isPhasedOut(b) || b.faceDown) continue;
    const bName = b.card.name.toLowerCase();

    // Elesh Norn, Mother of Machines: suppresses opponents' ETB/landfall triggers!
    if (
      bName === 'elesh norn, mother of machines' &&
      b.controllerId !== perm.controllerId &&
      (condition === 'etb' || condition === 'landfall') &&
      srcCard
    ) {
      return 0;
    }

    if (b.controllerId !== perm.controllerId) continue;

    if (bName === 'panharmonicon' && condition === 'etb' && srcCard) {
      if (isCreature(srcCard.card) || isArtifact(srcCard.card)) copies += 1;
    } else if (
      (bName === 'yarok, the desecrated' || bName === 'elesh norn, mother of machines') &&
      (condition === 'etb' || condition === 'landfall') &&
      srcCard
    ) {
      copies += 1;
    } else if (
      bName === 'isshin, two heavens as one' &&
      condition === 'attacks' &&
      srcCard
    ) {
      copies += 1;
    } else if (
      bName === 'wulfgar of icewind dale' &&
      condition === 'attacks' &&
      srcCard &&
      srcCard.controllerId === perm.controllerId
    ) {
      copies += 1;
    } else if (
      (bName === 'teysa karlov' || bName === 'drivnod, carnage dominus') &&
      condition === 'dies'
    ) {
      copies += 1;
    } else if (
      bName === 'veyran, voice of duality' &&
      condition === 'cast_spell' &&
      context.spellCard &&
      (isInstant(context.spellCard.card) || isSorcery(context.spellCard.card))
    ) {
      copies += 1;
    } else if (
      bName === 'harmonic prodigy' &&
      !isSelfDiesPath &&
      b.instanceId !== perm.instanceId &&
      (cardHasSubtypeOrChangeling(state, perm, 'shaman') || cardHasSubtypeOrChangeling(state, perm, 'wizard'))
    ) {
      copies += 1;
    } else if (
      bName === 'roaming throne' &&
      !isSelfDiesPath &&
      b.instanceId !== perm.instanceId &&
      isCreature(perm.card)
    ) {
      const chosenType = getInternalTagValue(b, 'chosen_type');
      if (!chosenType || cardHasSubtypeOrChangeling(state, perm, chosenType)) {
        copies += 1;
      }
    } else if (
      bName === 'delney, streetwise lookout' &&
      !isSelfDiesPath &&
      isCreature(perm.card) &&
      (getEffectivePowerToughness(state, perm.instanceId)?.power ?? 99) <= 2
    ) {
      copies += 1;
    } else if (
      bName === 'annie joins up' &&
      isLegendary(perm.card) &&
      isCreature(perm.card)
    ) {
      copies += 1;
    } else if (
      bName === 'gandalf the white' &&
      (condition === 'etb' || condition === 'dies' || condition === 'leaves_battlefield') &&
      srcCard &&
      (isLegendary(srcCard.card) || isArtifact(srcCard.card))
    ) {
      copies += 1;
    }
  }

  return Math.min(copies, 6);
}

/**
 * Fire triggered abilities across battlefield permanents in APNAP order,
 * pushing matching `StackItem`s onto `state.stack`.
 */
export function fireTriggers(
  state: GameState,
  condition: TriggerCondition,
  context: {
    sourceInstanceId?: string;
    actorPlayerId?: string;
    targetPlayerId?: string;
    damageAmount?: number;
    attackingPlaneswalker?: boolean;
    batchedTriggerKeys?: Set<string>;
    spellCard?: CardInstance;
    spellTargets?: TargetRef[];
  },
  events: string[]
): void {
  if (state.status !== 'playing') return;

  const playerCount = state.players.length;
  for (let offset = 0; offset < playerCount; offset++) {
    const pIdx = (state.activePlayerIndex + offset) % playerCount;
    const player = state.players[pIdx];
    if (!player || player.eliminated) continue;

    const boardHasLayers = hasActiveLayerEffects(state);
    for (const bfId of [...state.zones.battlefield]) {
      const perm = state.cards[bfId];
      if (!perm || perm.controllerId !== player.id || isPhasedOut(perm)) continue;
      if (boardHasLayers) {
        const permChars = evaluateCardCharacteristics(state, bfId);
        if (permChars?.abilitiesRemoved) continue;
      }

      const compiled = compileCard(perm.card);
      for (const eff of compiled.effects) {
        if (eff.timing !== 'triggered' || eff.trigger !== condition) continue;

        if (eff.id.startsWith('ext_trig:')) {
          if (!matchesExtendedTrigger(state, perm, eff, condition, context)) continue;
        } else if (
          eff.id.startsWith('t2k_') ||
          eff.id.startsWith('c1k_') ||
          eff.id.startsWith('c2k_')
        ) {
          if (!matchesScriptedV4Trigger(state, perm, eff, condition, context)) continue;
        } else {
          // Scripted staple triggers (staples.ts, staplesExtra.ts & staplesTop500.ts)
          const nameLower = perm.card.name.toLowerCase();
          if (condition === 'etb') {
            const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
            const isSelfEtb = context.sourceInstanceId === perm.instanceId;
            if (
              nameLower === 'impact tremors' ||
              nameLower === 'purphoros, god of the forge' ||
              nameLower === "cathars' crusade"
            ) {
              if (isSelfEtb || !entered || !isCreature(entered.card) || entered.controllerId !== perm.controllerId) {
                continue;
              }
            } else if (nameLower === 'the great henge') {
              if (
                isSelfEtb ||
                !entered ||
                !isCreature(entered.card) ||
                entered.isToken ||
                entered.controllerId !== perm.controllerId
              ) {
                continue;
              }
            } else if (nameLower === "garruk's uprising" || nameLower === 'elemental bond') {
              if (eff.id.includes('_self_etb')) {
                if (!isSelfEtb) continue;
              } else {
                if (isSelfEtb || !entered || !isCreature(entered.card) || entered.controllerId !== perm.controllerId) {
                  continue;
                }
                const pt = getEffectivePowerToughness(state, entered.instanceId);
                const minP = nameLower === 'elemental bond' ? 3 : 4;
                if ((pt?.power ?? 0) < minP) continue;
              }
            } else if (nameLower === 'soul warden' || nameLower === "soul's attendant") {
              if (isSelfEtb || !entered || !isCreature(entered.card)) continue;
            } else if (nameLower === 'welcoming vampire') {
              if (isSelfEtb || !entered || !isCreature(entered.card) || entered.controllerId !== perm.controllerId) {
                continue;
              }
              if ((getEffectivePowerToughness(state, entered.instanceId)?.power ?? 0) > 2) continue;
            } else if (!isSelfEtb) {
              continue;
            }
          }
          if (condition === 'attacks') {
            if (nameLower === 'sword of the animist') {
              if (perm.attachedTo !== context.sourceInstanceId) continue;
            } else if (context.sourceInstanceId !== perm.instanceId) {
              continue;
            }
          }
          if (condition === 'deals_combat_damage_to_player') {
            if (
              nameLower === 'curiosity' ||
              nameLower === 'keen sense' ||
              nameLower === 'ophidian eye' ||
              nameLower === 'sword of feast and famine' ||
              nameLower === 'sword of fire and ice'
            ) {
              if (perm.attachedTo !== context.sourceInstanceId) continue;
            } else if (nameLower === 'edric, spymaster of trest') {
              const src = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
              if (!src || !isCreature(src.card) || !context.targetPlayerId || context.targetPlayerId === perm.controllerId) {
                continue;
              }
            } else if (nameLower === 'toski, bearer of secrets' || nameLower === 'ohran frostfang') {
              const src = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
              if (!src || !isCreature(src.card) || src.controllerId !== perm.controllerId) continue;
            } else if (context.sourceInstanceId !== perm.instanceId) {
              continue;
            }
          }
          if (condition === 'upkeep' && context.actorPlayerId !== perm.controllerId) continue;
          if (condition === 'end_step' && context.actorPlayerId !== perm.controllerId) continue;
          if (condition === 'landfall') {
            if (!context.sourceInstanceId) continue;
            const entered = state.cards[context.sourceInstanceId];
            if (!entered || !isLand(entered.card) || entered.controllerId !== perm.controllerId) continue;
          }
          if (condition === 'dies') {
            const isSelfDies = context.sourceInstanceId === perm.instanceId;
            const deadInst = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
            if (nameLower === 'skullclamp') {
              const detached = getInternalTagValue(perm, 'just_detached_from');
              const wasEquipped =
                Boolean(deadInst) &&
                (perm.attachedTo === deadInst!.instanceId ||
                  detached === `${deadInst!.instanceId}@${state.actionSequence}`);
              if (!wasEquipped) continue;
            } else if (nameLower === 'meren of clan nel toth') {
              if (isSelfDies || context.actorPlayerId !== perm.controllerId || !deadInst || !isCreature(deadInst.card)) {
                continue;
              }
            } else if (nameLower === 'blood artist' || nameLower === 'morbid opportunist') {
              if (!deadInst || !isCreature(deadInst.card)) continue;
            } else if (nameLower === 'zulaport cutthroat' || nameLower === 'bastion of remembrance' || nameLower === 'the meathook massacre' || nameLower === 'pitiless plunderer') {
              if (!deadInst || !isCreature(deadInst.card) || context.actorPlayerId !== perm.controllerId) continue;
            } else if (nameLower === 'syr konrad, the grim' || nameLower === 'falkenrath noble' || nameLower === 'cruel celebrant') {
              if (isSelfDies || !deadInst || !isCreature(deadInst.card)) continue;
            } else if (nameLower === 'wilhelt, the rotcleaver' || nameLower === 'midnight reaper' || nameLower === 'grim haruspex') {
              if (isSelfDies || !deadInst || !isCreature(deadInst.card) || context.actorPlayerId !== perm.controllerId) continue;
            } else if (!isSelfDies) {
              continue;
            }
          }
          if (condition === 'cast_spell') {
            if (nameLower === 'rhystic study' || nameLower === 'mystic remora' || nameLower === 'esper sentinel') {
              if (context.actorPlayerId === perm.controllerId) continue;
              if (
                (nameLower === 'mystic remora' || nameLower === 'esper sentinel') &&
                context.spellCard &&
                isCreature(context.spellCard.card)
              ) {
                continue;
              }
            } else if (nameLower === 'niv-mizzet, parun') {
              if (
                !context.spellCard ||
                (!isInstant(context.spellCard.card) && !isSorcery(context.spellCard.card))
              ) {
                continue;
              }
            } else if (
              nameLower === 'archmage emeritus' ||
              nameLower === 'storm-kiln artist' ||
              nameLower === 'guttersnipe' ||
              nameLower === 'talrand, sky summoner' ||
              nameLower === 'young pyromancer' ||
              nameLower === 'veyran, voice of duality'
            ) {
              if (
                context.actorPlayerId !== perm.controllerId ||
                !context.spellCard ||
                (!isInstant(context.spellCard.card) && !isSorcery(context.spellCard.card))
              ) {
                continue;
              }
            } else if (nameLower === 'whirlwind of thought' || nameLower === 'jeskai ascendancy') {
              if (context.actorPlayerId !== perm.controllerId || !context.spellCard || isCreature(context.spellCard.card)) {
                continue;
              }
            } else if (nameLower === 'beast whisperer' || nameLower === 'guardian project' || nameLower === 'zendikar resurgent') {
              if (context.actorPlayerId !== perm.controllerId || !context.spellCard || !isCreature(context.spellCard.card)) {
                continue;
              }
            } else if (nameLower === 'sythis, harvest\'s hand' || nameLower === 'enchantress\'s presence' || nameLower === 'mesa enchantress' || nameLower === 'satyr enchanter') {
              if (context.actorPlayerId !== perm.controllerId || !context.spellCard || !isEnchantment(context.spellCard.card)) {
                continue;
              }
            } else if (nameLower === 'jhoira, weatherlight captain') {
              if (
                context.actorPlayerId !== perm.controllerId ||
                !context.spellCard ||
                (!isArtifact(context.spellCard.card) && !isLegendary(context.spellCard.card))
              ) {
                continue;
              }
            } else if (context.actorPlayerId !== perm.controllerId) {
              continue;
            }
          }
          if (condition === 'draw_card') {
            if (
              nameLower === 'smothering tithe' ||
              nameLower === 'consecrated sphinx' ||
              nameLower === 'nekusar, the mindrazer' ||
              nameLower === 'orcish bowmasters' ||
              nameLower === 'sheoldred, the apocalypse' ||
              nameLower === 'faerie mastermind'
            ) {
              if (context.actorPlayerId === perm.controllerId) {
                if (nameLower !== 'sheoldred, the apocalypse') continue;
              }
            } else if (context.actorPlayerId !== perm.controllerId) {
              continue;
            }
          }
          if (condition === 'gain_life' && context.actorPlayerId !== perm.controllerId) continue;
        }

        // Aurelia, the Warleader: "attacks for the first time each turn" — checked at trigger time so Isshin doubles
        // the first combat's trigger into 2 extra combats while blocking re-triggering in Combat 2+!
        if (
          condition === 'attacks' &&
          eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'aurelia_attacks')
        ) {
          if (getInternalTagValue(perm, 'aurelia_triggered_turn') === String(state.turnNumber)) {
            continue;
          }
          setInternalTag(perm, 'aurelia_triggered_turn', String(state.turnNumber));
        }

        // Kaalia of the Vast: "Whenever Kaalia of the Vast attacks an opponent" — does not trigger when attacking a Planeswalker
        const isKaaliaAttackTrigger =
          condition === 'attacks' &&
          eff.actions.some(
            (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:static:ability:kaalia_cheat_hand'
          );
        if (isKaaliaAttackTrigger && context.attackingPlaneswalker) {
          continue;
        }

        // Enforce "This ability triggers only once each turn." guard cleanly
        if (/triggers?\s+only\s+once\s+each\s+turn/i.test(eff.description)) {
          const onceKey = `trig_once_${eff.id.replace(/[^a-z0-9_]/gi, '').slice(0, 24)}`;
          if (getInternalTagValue(perm, onceKey) === String(state.turnNumber)) {
            continue;
          }
          setInternalTag(perm, onceKey, String(state.turnNumber));
        }

        if (state.stack.length > 40) continue;

        // Batch "Whenever one or more ..." combat triggers per damaged player (or per attack event)
        if (
          context.batchedTriggerKeys &&
          (condition === 'deals_combat_damage_to_player' || condition === 'attacks')
        ) {
          const descForBatch = `${eff.description || ''} ${perm.card.oracleText || ''}`.toLowerCase();
          if (
            condition === 'deals_combat_damage_to_player' &&
            /\bwhenever\s+(?:one\s+or\s+more\b|modified\s+creatures\b)/.test(descForBatch)
          ) {
            const perStepOnly = /\bto\s+one\s+or\s+more\s+(?:players|opponents)\b/.test(descForBatch);
            const batchKey = `${perm.instanceId}::${eff.id}::${perStepOnly ? 'any' : (context.targetPlayerId ?? 'any')}`;
            if (context.batchedTriggerKeys.has(batchKey)) {
              continue;
            }
            context.batchedTriggerKeys.add(batchKey);
          } else if (condition === 'attacks' && /\bwhenever\s+one\s+or\s+more\b/.test(descForBatch)) {
            const perDefendingPlayer =
              /\battack(?:s|ing)?\s+(?:a\s+player|an\s+opponent|that\s+player|the\s+same\s+player)\b/.test(
                descForBatch
              );
            const batchKey = `${perm.instanceId}::${eff.id}::${perDefendingPlayer ? (context.targetPlayerId ?? 'any') : 'any'}`;
            if (context.batchedTriggerKeys.has(batchKey)) {
              continue;
            }
            context.batchedTriggerKeys.add(batchKey);
          }
        }

        // Check CR 603.2d trigger doublers & Elesh Norn suppression
        const triggerCopies = computeTriggerCopies(state, perm, condition, context, false);
        if (triggerCopies <= 0) continue;
        const isEdricTrigger =
          condition === 'deals_combat_damage_to_player' &&
          perm.card.name.toLowerCase() === 'edric, spymaster of trest';
        const edricDrawerId = isEdricTrigger
          ? state.cards[context.sourceInstanceId ?? '']?.controllerId ?? perm.controllerId
          : null;

        for (let tc = 0; tc < triggerCopies; tc++) {
          if (state.stack.length > 40) break;

          let inheritedTargets: TargetRef[] =
            condition === 'etb' && context.spellTargets && context.spellTargets.length > 0
              ? context.spellTargets.map((t) => ({ ...t }))
              : [];
          if (isKaaliaAttackTrigger && context.targetPlayerId) {
            inheritedTargets = [{ type: 'player', playerId: context.targetPlayerId }];
          } else if (isEdricTrigger && edricDrawerId) {
            inheritedTargets = [{ type: 'player', playerId: edricDrawerId }];
          }

          const effectiveCompiled = isEdricTrigger
            ? [{ ...eff, actions: [{ type: 'draw' as const, amount: 1, target: 'target_player' as const }] }]
            : [eff];

          const stackItem: StackItem = {
            id: `stk_${state.actionSequence}_${state.stack.length + 1}_${perm.instanceId}${tc > 0 ? `_d${tc}` : ''}`,
            kind: 'triggered_ability',
            sourceInstanceId: perm.instanceId,
            controllerId: perm.controllerId,
            cardName: perm.card.name,
            card: perm.card,
            abilityText: eff.description,
            targets: inheritedTargets,
            xValue:
              condition === 'deals_combat_damage_to_player' && context.damageAmount !== undefined
                ? context.damageAmount
                : undefined,
            automationTier: eff.tier,
            compiledEffects: effectiveCompiled,
            createdAtTurn: state.turnNumber,
          };
          state.stack.push(stackItem);
          const msg = `${perm.card.name}'s triggered ability goes on the stack.`;
          events.push(msg);
          appendLog(state, 'ability', msg, {
            actorPlayerId: perm.controllerId,
            cardName: perm.card.name,
            instanceId: perm.instanceId,
          });

          // If an ETB steal trigger (e.g. Agent of Treachery) was cast without explicit targets,
          // open a targeting PendingChoice so the player selects which permanent to steal.
          if (
            tc === 0 &&
            condition === 'etb' &&
            inheritedTargets.length === 0 &&
            !state.pendingChoice &&
            eff.actions.some(
              (a) =>
                a.type === 'scripted_handler' &&
                (a.scriptId === 'agent_of_treachery' ||
                  a.scriptId === 'gain_control_permanent' ||
                  a.scriptId === 'gain_control_creature' ||
                  a.scriptId === 'gain_control_nonland_permanent')
            )
          ) {
            const isCreatureOnly = eff.actions.some(
              (a) => a.type === 'scripted_handler' && a.scriptId === 'gain_control_creature'
            );
            const isNonland = eff.actions.some(
              (a) => a.type === 'scripted_handler' && a.scriptId === 'gain_control_nonland_permanent'
            );
            const legalIds = state.zones.battlefield.filter((id) => {
              const c = state.cards[id];
              if (!c || id === perm.instanceId || !canTargetPermanent(state, id, perm.controllerId)) {
                return false;
              }
              if (isCreatureOnly && !isCreature(c.card)) return false;
              if (isNonland && isLand(c.card)) return false;
              return true;
            });
            if (legalIds.length > 0) {
              state.pendingChoice = {
                id: `choice_target_${state.actionSequence}_${state.stack.length}`,
                kind: 'targeting',
                playerId: perm.controllerId,
                prompt: `Choose target ${isCreatureOnly ? 'creature' : 'permanent'} to gain control of (${perm.card.name})`,
                sourceInstanceId: perm.instanceId,
                stackItemId: stackItem.id,
                cardName: perm.card.name,
                minSelections: 1,
                maxSelections: 1,
                options: legalIds.map((id, idx) => ({
                  id: `tgt_${idx}`,
                  label: state.cards[id]?.card.name ?? id,
                  description: state.cards[id]?.card.typeLine,
                  target: { type: 'card', instanceId: id },
                  instanceId: id,
                })),
              };
            }
          }
        }
      }
    }
  }

  // Self-dies trigger for the permanent (including tokens!) that just died — strictly exclude non-self dies triggers!
  if (condition === 'dies' && context.sourceInstanceId) {
    const deadCard = state.cards[context.sourceInstanceId];
    if (deadCard && deadCard.zone !== 'battlefield') {
      const compiled = compileCard(deadCard.card);
      const controllerId = context.actorPlayerId ?? deadCard.ownerId;
      for (const eff of compiled.effects) {
        if (eff.timing !== 'triggered' || eff.trigger !== 'dies') continue;
        const deadNameLower = deadCard.card.name.toLowerCase();
        if (
          deadNameLower === 'meren of clan nel toth' ||
          deadNameLower === 'syr konrad, the grim' ||
          deadNameLower === 'wilhelt, the rotcleaver'
        ) {
          continue;
        }
        if (eff.id.startsWith('ext_trig:')) {
          const kind = eff.id.split(':')[1] ?? '';
          if (kind === 'opponent_creature_dies' || kind === 'other_own_creature_dies') continue;
          const hdrPart = extractTriggerHeaderPart(eff.description, deadCard.card.name);
          const hdr =
            parseTriggerHeader(hdrPart, deadCard.card) ?? parseV4TriggerHeader(hdrPart, deadCard.card);
          if (hdr?.excludeSelf || hdr?.actorScope === 'opponent') continue;
        } else if (eff.id.startsWith('t2k_') || eff.id.startsWith('c1k_') || eff.id.startsWith('c2k_')) {
          const dLow = eff.description.toLowerCase();
          if (
            /\b(?:an\s+opponent\s+controls|opponent's)\b/.test(dLow) ||
            /\bwhenever\s+another\b/.test(dLow)
          ) {
            continue;
          }
        }
        const selfDiesCopies = computeTriggerCopies(
          state,
          { ...deadCard, controllerId },
          'dies',
          context,
          true
        );
        for (let sdc = 0; sdc < selfDiesCopies; sdc++) {
          if (state.stack.length > 40) break;
          const stackItem: StackItem = {
            id: `stk_${state.actionSequence}_${state.stack.length + 1}_${deadCard.instanceId}${sdc > 0 ? `_d${sdc}` : ''}`,
            kind: 'triggered_ability',
            sourceInstanceId: deadCard.instanceId,
            controllerId,
            cardName: deadCard.card.name,
            card: deadCard.card,
            abilityText: eff.description,
            targets: [],
            automationTier: eff.tier,
            compiledEffects: [eff],
            createdAtTurn: state.turnNumber,
          };
          state.stack.push(stackItem);
          const msg = `${deadCard.card.name}'s dies trigger goes on the stack.`;
          events.push(msg);
          appendLog(state, 'ability', msg, {
            actorPlayerId: controllerId,
            cardName: deadCard.card.name,
            instanceId: deadCard.instanceId,
          });
        }
      }
    }
  }
}

function getTargetPermanentFromRefs(
  state: GameState,
  targets: TargetRef[],
  controllerId: string,
  predicate?: (card: CardInstance) => boolean
): CardInstance | null {
  for (const ref of targets) {
    if (ref.type === 'card') {
      const card = state.cards[ref.instanceId];
      if (card && canTargetPermanent(state, card.instanceId, controllerId)) {
        if (!predicate || predicate(card)) return card;
      }
    }
  }
  return null;
}

function getTargetPlayerIdFromRefs(state: GameState, targets: TargetRef[]): string | null {
  for (const ref of targets) {
    if (ref.type === 'player') {
      const p = state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated);
      if (p) return p.id;
    }
  }
  return null;
}

function rampBasicLandForPlayer(
  state: GameState,
  playerId: string,
  count: number,
  tapped: boolean,
  toZone: 'battlefield' | 'hand',
  events: string[],
  filterFn?: (c: CardInstance) => boolean
): number {
  const lib = state.zones.libraries[playerId] ?? [];
  let moved = 0;
  for (let i = 0; i < count; i++) {
    const foundId = lib.find((id) => {
      const inst = state.cards[id];
      if (!inst) return false;
      return filterFn ? filterFn(inst) : isBasicLand(inst.card);
    });
    if (!foundId) break;
    const found = state.cards[foundId];
    moveCardToZone(state, foundId, toZone, {
      toOwnerId: playerId,
      tapped,
      events,
      onEnteredBattlefield: (enteredId) => {
        fireTriggers(state, 'etb', { sourceInstanceId: enteredId }, events);
        fireTriggers(state, 'landfall', { sourceInstanceId: enteredId }, events);
      },
    });
    moved++;
    const msg = `${state.players.find((p) => p.id === playerId)?.name ?? playerId} searches for ${found.card.name} (${toZone === 'battlefield' ? (tapped ? 'battlefield tapped' : 'battlefield') : 'hand'}).`;
    events.push(msg);
    appendLog(state, 'zone', msg, {
      actorPlayerId: playerId,
      cardName: found.card.name,
      instanceId: foundId,
    });
  }
  shufflePlayerLibrary(state, playerId);
  return moved;
}

function getSourceDamageKeywords(state: GameState, stackItem: StackItem): {
  deathtouch: boolean;
  lifelink: boolean;
} {
  const sourceInst = state.cards[stackItem.sourceInstanceId];
  const kws = sourceInst
    ? getEffectiveKeywords(state, sourceInst.instanceId)
    : stackItem.card?.keywords ?? [];
  return {
    deathtouch: hasKeyword(kws, 'deathtouch'),
    lifelink: hasKeyword(kws, 'lifelink'),
  };
}

function executeScriptedHandler(
  state: GameState,
  scriptId: string,
  stackItem: StackItem,
  events: string[]
): void {
  const controllerId = stackItem.controllerId;
  const controller = state.players.find((p) => p.id === controllerId);
  if (!controller) return;

  switch (scriptId) {
    case 'swords_to_plowshares': {
      const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
        isCreature(c.card)
      );
      if (!target) return;
      const pt = getEffectivePowerToughness(state, target.instanceId);
      const gain = Math.max(0, pt?.power ?? 0);
      const targetController = state.players.find((p) => p.id === target.controllerId);
      moveCardToZone(state, target.instanceId, 'exile', { events });
      if (targetController && gain > 0) {
        const lifeRep = applyLifeChangeReplacements(state, targetController.id, gain);
        if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
          targetController.life += lifeRep.finalDelta;
          const msg = `Swords to Plowshares exiles ${target.card.name}; ${targetController.name} gains ${lifeRep.finalDelta} life.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: target.card.name });
          fireTriggers(state, 'gain_life', { actorPlayerId: targetController.id }, events);
        }
      }
      break;
    }

    case 'path_to_exile': {
      const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
        isCreature(c.card)
      );
      if (!target) return;
      const targetControllerId = target.controllerId;
      moveCardToZone(state, target.instanceId, 'exile', { events });
      const msg = `Path to Exile exiles ${target.card.name}.`;
      events.push(msg);
      appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: target.card.name });
      rampBasicLandForPlayer(state, targetControllerId, 1, true, 'battlefield', events);
      break;
    }

    case 'cultivate': {
      rampBasicLandForPlayer(state, controllerId, 1, true, 'battlefield', events);
      rampBasicLandForPlayer(state, controllerId, 1, false, 'hand', events);
      break;
    }

    case 'farseek': {
      rampBasicLandForPlayer(state, controllerId, 1, true, 'battlefield', events, (c) => {
        const tl = c.card.typeLine.toLowerCase();
        return (
          tl.includes('plains') ||
          tl.includes('island') ||
          tl.includes('swamp') ||
          tl.includes('mountain')
        );
      });
      break;
    }

    case 'beast_within':
    case 'generous_gift': {
      const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId);
      if (!target) return;
      const targetControllerId = target.controllerId;
      const kws = getEffectiveKeywords(state, target.instanceId);
      if (!hasKeyword(kws, 'indestructible')) {
        moveCardToZone(state, target.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
      }
      const tokenName = scriptId === 'beast_within' ? 'Beast' : 'Elephant';
      const tokRep = applyTokenReplacements(state, targetControllerId, 1, { isCreatureToken: true });
      for (let ti = 0; ti < tokRep.finalCount; ti++) {
        const tokenId = nextDeterministicTokenId(state, ti);
        state.cards[tokenId] = createTokenCardInstance({
          instanceId: tokenId,
          controllerId: targetControllerId,
          name: tokenName,
          power: 3,
          toughness: 3,
          colors: ['G'],
          typeLine: `Token Creature — ${tokenName}`,
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(tokenId);
      }
      if (tokRep.extraTokens) {
        for (const extra of tokRep.extraTokens) {
          for (let ei = 0; ei < extra.count; ei++) {
            const extraId = nextDeterministicTokenId(state, tokRep.finalCount + ei + 1);
            state.cards[extraId] = createTokenCardInstance({
              instanceId: extraId,
              controllerId: extra.controllerId,
              name: extra.name,
              power: extra.power,
              toughness: extra.toughness,
              colors: extra.colors,
              typeLine: extra.typeLine,
              turnNumber: state.turnNumber,
            });
            state.zones.battlefield.push(extraId);
          }
        }
      }
      const msg = `${stackItem.cardName} destroys ${target.card.name}; creates ${tokRep.finalCount} 3/3 green ${tokenName} token(s).`;
      events.push(msg);
      appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
      break;
    }

    case 'destroy_artifact_or_enchantment': {
      const target = getTargetPermanentFromRefs(
        state,
        stackItem.targets,
        controllerId,
        (c) => isArtifact(c.card) || isEnchantment(c.card)
      );
      if (!target) return;
      const kws = getEffectiveKeywords(state, target.instanceId);
      if (!hasKeyword(kws, 'indestructible')) {
        moveCardToZone(state, target.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        events.push(`${target.card.name} is destroyed.`);
      }
      break;
    }

    case 'chaos_warp': {
      const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId);
      if (!target) return;
      const ownerId = target.ownerId;
      // CR 903.9b: Commanders tucked into library may return to Command Zone
      moveCardToZone(state, target.instanceId, 'library', {
        position: 'top',
        skipCommanderReplacement: false,
        events,
      });
      shufflePlayerLibrary(state, ownerId);
      const lib = state.zones.libraries[ownerId] ?? [];
      if (lib.length > 0) {
        const topId = lib[0];
        const topCard = state.cards[topId];
        if (topCard && isPermanentCard(topCard.card)) {
          moveCardToZone(state, topId, 'battlefield', {
            toOwnerId: ownerId,
            events,
            onEnteredBattlefield: (enteredId) => {
              fireTriggers(state, 'etb', { sourceInstanceId: enteredId }, events);
              if (isLand(topCard.card)) {
                fireTriggers(state, 'landfall', { sourceInstanceId: enteredId }, events);
              }
            },
          });
          const msg = `Chaos Warp reveals ${topCard.card.name} and puts it onto the battlefield.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: ownerId, cardName: topCard.card.name });
        }
      }
      break;
    }

    case 'cyclonic_rift': {
      const explicitTarget = getTargetPermanentFromRefs(
        state,
        stackItem.targets,
        controllerId,
        (c) => !isLand(c.card) && c.controllerId !== controllerId
      );
      if (explicitTarget) {
        moveCardToZone(state, explicitTarget.instanceId, 'hand', { events });
        const msg = `Cyclonic Rift returns ${explicitTarget.card.name} to its owner's hand.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: explicitTarget.card.name });
      } else {
        const toBounce = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return c && !isPhasedOut(c) && c.controllerId !== controllerId && !isLand(c.card);
        });
        for (const id of toBounce) {
          const c = state.cards[id];
          if (c) moveCardToZone(state, id, 'hand', { events });
        }
        const msg = `Overloaded Cyclonic Rift returns ${toBounce.length} opposing nonland permanent(s) to their owners' hands.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Cyclonic Rift' });
      }
      break;
    }

    case 'brainstorm': {
      drawCardsForPlayer(state, controllerId, 3, events);
      const hand = state.zones.hands[controllerId] ?? [];
      const putBackCount = Math.min(2, hand.length);
      if (putBackCount > 0 && !state.pendingChoice) {
        state.pendingChoice = {
          id: `choice_brainstorm_top_${state.actionSequence}_${state.log.length}`,
          kind: 'mulligan_bottom',
          playerId: controllerId,
          prompt: `Brainstorm: Put ${putBackCount} card(s) from your hand on top of your library.`,
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: 'Brainstorm',
          minSelections: putBackCount,
          maxSelections: putBackCount,
          options: hand.map((id) => ({
            id,
            label: state.cards[id]?.card.name ?? 'Card',
            description: state.cards[id]?.card.typeLine,
            instanceId: id,
          })),
          candidateInstanceIds: [...hand],
        };
      }
      break;
    }

    case 'rhystic_study': {
      drawCardsForPlayer(state, controllerId, 1, events);
      const msg = `${controller.name} draws a card from Rhystic Study.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Rhystic Study' });
      break;
    }

    case 'smothering_tithe': {
      const tokRep = applyTokenReplacements(state, controllerId, 1, { isCreatureToken: false });
      for (let ti = 0; ti < tokRep.finalCount; ti++) {
        const tokenId = nextDeterministicTokenId(state, ti);
        state.cards[tokenId] = createTokenCardInstance({
          instanceId: tokenId,
          controllerId,
          name: 'Treasure',
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: 'Token Artifact — Treasure',
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(tokenId);
      }
      if (tokRep.extraTokens) {
        for (const extra of tokRep.extraTokens) {
          for (let ei = 0; ei < extra.count; ei++) {
            const extraId = nextDeterministicTokenId(state, tokRep.finalCount + ei + 1);
            state.cards[extraId] = createTokenCardInstance({
              instanceId: extraId,
              controllerId: extra.controllerId,
              name: extra.name,
              power: extra.power,
              toughness: extra.toughness,
              colors: extra.colors,
              typeLine: extra.typeLine,
              turnNumber: state.turnNumber,
            });
            state.zones.battlefield.push(extraId);
          }
        }
      }
      const msg = `${controller.name} creates ${tokRep.finalCount} Treasure token(s) from Smothering Tithe.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Smothering Tithe' });
      break;
    }

    case 'eternal_witness': {
      const gy = state.zones.graveyards[controllerId] ?? [];
      if (gy.length === 0) break;
      const chosenRef = stackItem.targets.find((t) => t.type === 'card');
      const targetId =
        chosenRef && chosenRef.type === 'card' && gy.includes(chosenRef.instanceId)
          ? chosenRef.instanceId
          : gy[gy.length - 1];
      const targetCard = state.cards[targetId];
      if (targetCard) {
        moveCardToZone(state, targetId, 'hand', { events });
        const msg = `Eternal Witness returns ${targetCard.card.name} from graveyard to ${controller.name}'s hand.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: targetCard.card.name });
      }
      break;
    }

    case 'aurelia_attacks': {
      const aurelia = state.cards[stackItem.sourceInstanceId];
      if (aurelia) {
        setInternalTag(aurelia, 'aurelia_triggered_turn', String(state.turnNumber));
        const prevRaw = getInternalTagValue(aurelia, 'aurelia_extra_combat');
        const turnPrefix = `${state.turnNumber}:`;
        const prevCount =
          prevRaw === String(state.turnNumber)
            ? 1
            : prevRaw && prevRaw.startsWith(turnPrefix)
              ? parseInt(prevRaw.slice(turnPrefix.length), 10) || 0
              : 0;
        setInternalTag(aurelia, 'aurelia_extra_combat', `${state.turnNumber}:${prevCount + 1}`);
      }
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (perm && !isPhasedOut(perm) && perm.controllerId === controllerId && isCreature(perm.card)) {
          perm.tapped = false;
        }
      }
      const msg = `Aurelia, the Warleader untaps all creatures controlled by ${controller.name} and adds an additional combat phase.`;
      events.push(msg);
      appendLog(state, 'ability', msg, {
        actorPlayerId: controllerId,
        cardName: 'Aurelia, the Warleader',
      });
      break;
    }

    case 'meren_experience': {
      // Experience counters belong to the PLAYER (stored persistently via internal tag on Meren so zone changes never wipe them!)
      const meren = state.cards[stackItem.sourceInstanceId];
      if (meren) {
        const prevExp = parseInt(getInternalTagValue(meren, 'player_experience') ?? '0', 10) || 0;
        const nextExp = prevExp + 1;
        setInternalTag(meren, 'player_experience', String(nextExp));
        const msg = `${controller.name} gets an experience counter (total: ${nextExp}).`;
        events.push(msg);
        appendLog(state, 'ability', msg, {
          actorPlayerId: controllerId,
          cardName: 'Meren of Clan Nel Toth',
        });
      }
      break;
    }

    case 'meren_end_step': {
      const meren = state.cards[stackItem.sourceInstanceId];
      const exp = meren ? parseInt(getInternalTagValue(meren, 'player_experience') ?? '0', 10) || 0 : 0;
      const gy = state.zones.graveyards[controllerId] ?? [];
      const creaturesInGy = gy
        .map((id) => state.cards[id])
        .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)));
      if (creaturesInGy.length === 0) break;

      const reanimatable = creaturesInGy
        .filter((c) => c.card.cmc <= exp)
        .sort((a, b) => b.card.cmc - a.card.cmc)[0];
      if (reanimatable) {
        moveCardToZone(state, reanimatable.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          events,
          onEnteredBattlefield: (enteredId) =>
            fireTriggers(state, 'etb', { sourceInstanceId: enteredId }, events),
        });
        const msg = `Meren returns ${reanimatable.card.name} from graveyard to the battlefield.`;
        events.push(msg);
        appendLog(state, 'zone', msg, {
          actorPlayerId: controllerId,
          cardName: reanimatable.card.name,
        });
      } else {
        const highest = creaturesInGy.sort((a, b) => b.card.cmc - a.card.cmc)[0];
        moveCardToZone(state, highest.instanceId, 'hand', { events });
        const msg = `Meren returns ${highest.card.name} from graveyard to ${controller.name}'s hand.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: highest.card.name });
      }
      break;
    }

    case 'niv_mizzet_ping': {
      const targetPlayer =
        getTargetPlayerIdFromRefs(state, stackItem.targets) ??
        state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id;
      if (targetPlayer) {
        const opp = state.players.find((p) => p.id === targetPlayer);
        if (opp) {
          const dmgRep = applyDamageReplacements(
            state,
            stackItem.sourceInstanceId,
            { kind: 'player', id: opp.id },
            1,
            false
          );
          if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
            const lifeRep = applyLifeChangeReplacements(state, opp.id, -dmgRep.finalAmount);
            if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
              opp.life += lifeRep.finalDelta;
            }
            const msg = `Niv-Mizzet, Parun deals ${dmgRep.finalAmount} damage to ${opp.name} (life: ${opp.life}).`;
            events.push(msg);
            appendLog(state, 'damage', msg, {
              actorPlayerId: controllerId,
              cardName: 'Niv-Mizzet, Parun',
            });
          }
        }
      }
      break;
    }

    case 'niv_mizzet_spell_draw': {
      drawCardsForPlayer(state, controllerId, 1, events);
      break;
    }

    case 'act_of_treason':
    case 'gain_control_creature_eot':
    case 'gain_control_creature':
    case 'gain_control_permanent':
    case 'gain_control_nonland_permanent':
    case 'agent_of_treachery': {
      const predicate = (c: CardInstance) => {
        if (
          scriptId === 'act_of_treason' ||
          scriptId === 'gain_control_creature_eot' ||
          scriptId === 'gain_control_creature'
        ) {
          return isCreature(c.card);
        }
        if (scriptId === 'gain_control_nonland_permanent') {
          return !isLand(c.card);
        }
        return true;
      };

      const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, predicate);
      if (!target) break;

      const prevControllerId = target.controllerId;
      const isTemporary =
        scriptId === 'act_of_treason' || scriptId === 'gain_control_creature_eot';
      const grantsUntapAndHaste = scriptId === 'act_of_treason';

      target.controllerId = controllerId;
      if (isCreature(target.card)) {
        target.summoningSick = true;
      }
      if (prevControllerId !== controllerId) {
        removePermanentFromCombat(state, target.instanceId);
      }

      if (grantsUntapAndHaste) {
        target.tapped = false;
        target.tempGrantedKeywords = [...(target.tempGrantedKeywords ?? []), 'Haste'];
      }
      if (isTemporary && prevControllerId !== controllerId) {
        setInternalTag(target, 'return_control_eot', prevControllerId);
      }

      const msg = `${controller.name} gained control of ${target.card.name}${
        isTemporary ? ' until end of turn' : ''
      }.`;
      events.push(msg);
      appendLog(state, 'ability', msg, {
        actorPlayerId: controllerId,
        cardName: target.card.name,
        instanceId: target.instanceId,
      });
      break;
    }

    case 'control_magic':
      break;

    case 'evoke_sacrifice': {
      if (evokeSacrificeHook) {
        evokeSacrificeHook(state, stackItem.sourceInstanceId, events);
      }
      break;
    }

    default: {
      const cb = {
        drawCards: drawCardsForPlayer,
        fireTrigger: (
          st: GameState,
          cond: 'etb' | 'dies' | 'landfall' | 'gain_life',
          ctx: { sourceInstanceId?: string; actorPlayerId?: string },
          evs: string[]
        ) => fireTriggers(st, cond, ctx, evs),
      };
      const handledExt = executeExtendedScriptedHandler(state, scriptId, stackItem, events, cb);
      if (!handledExt) {
        executeDynamicScriptedHandler(state, scriptId, stackItem, events, cb);
      }
      break;
    }
  }
}

function executeAction(
  state: GameState,
  act: CompiledEffectAction,
  stackItem: StackItem,
  events: string[],
  deferredDrawAmount = 0
): EffectExecutionResult['manualAssistNeeded'] {
  const controllerId = stackItem.controllerId;
  const controller = state.players.find((p) => p.id === controllerId);
  if (!controller) return undefined;

  switch (act.type) {
    case 'scripted_handler': {
      executeScriptedHandler(state, act.scriptId, stackItem, events);
      return undefined;
    }

    case 'draw': {
      if (act.target === 'each_player') {
        for (const p of state.players) {
          if (!p.eliminated) drawCardsForPlayer(state, p.id, act.amount, events);
        }
      } else if (act.target === 'target_player') {
        const pid = getTargetPlayerIdFromRefs(state, stackItem.targets) ?? controllerId;
        drawCardsForPlayer(state, pid, act.amount, events);
      } else {
        drawCardsForPlayer(state, controllerId, act.amount, events);
      }
      return undefined;
    }

    case 'gain_life': {
      const recipients =
        act.target === 'each_player'
          ? state.players.filter((p) => !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? controllerId)
            )
          : [controller];
      for (const p of recipients) {
        const rep = applyLifeChangeReplacements(state, p.id, act.amount);
        if (!rep.blocked && rep.finalDelta > 0) {
          p.life += rep.finalDelta;
          events.push(`${p.name} gains ${rep.finalDelta} life (now ${p.life}).`);
          fireTriggers(state, 'gain_life', { actorPlayerId: p.id }, events);
        }
      }
      return undefined;
    }

    case 'lose_life': {
      const targets =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'each_player'
          ? state.players.filter((p) => !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) =>
                p.id ===
                (getTargetPlayerIdFromRefs(state, stackItem.targets) ??
                  state.players.find((o) => o.id !== controllerId && !o.eliminated)?.id)
            )
          : [controller];
      for (const p of targets) {
        const rep = applyLifeChangeReplacements(state, p.id, -act.amount);
        if (!rep.blocked && rep.finalDelta !== 0) {
          p.life += rep.finalDelta;
          events.push(`${p.name} loses ${Math.abs(rep.finalDelta)} life (now ${p.life}).`);
        }
      }
      return undefined;
    }

    case 'deal_damage': {
      const { deathtouch, lifelink } = getSourceDamageKeywords(state, stackItem);
      let totalDealt = 0;

      const applyNonCombatCreatureDmg = (c: CardInstance) => {
        const rep = applyDamageReplacements(
          state,
          stackItem.sourceInstanceId,
          { kind: 'creature', id: c.instanceId },
          act.amount,
          false
        );
        if (rep.prevented || rep.finalAmount <= 0) return;
        c.damageMarked += rep.finalAmount;
        if (deathtouch) setInternalTag(c, 'deathtouch_damaged', '1');
        totalDealt += rep.finalAmount;
      };

      const applyNonCombatPlayerDmg = (p: (typeof state.players)[number]) => {
        const rep = applyDamageReplacements(
          state,
          stackItem.sourceInstanceId,
          { kind: 'player', id: p.id },
          act.amount,
          false
        );
        if (rep.prevented || rep.finalAmount <= 0) return;
        const lifeRep = applyLifeChangeReplacements(state, p.id, -rep.finalAmount);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          p.life += lifeRep.finalDelta;
        }
        totalDealt += rep.finalAmount;
        events.push(`${stackItem.cardName} deals ${rep.finalAmount} damage to ${p.name}.`);
      };

      if (act.target === 'each_creature') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && isCreature(c.card)) {
            applyNonCombatCreatureDmg(c);
          }
        }
        events.push(`${stackItem.cardName} deals ${act.amount} damage to each creature.`);
      } else if (act.target === 'each_opponent') {
        for (const p of state.players) {
          if (p.id !== controllerId && !p.eliminated) applyNonCombatPlayerDmg(p);
        }
      } else if (act.target === 'each_player') {
        for (const p of state.players) {
          if (!p.eliminated) applyNonCombatPlayerDmg(p);
        }
      } else {
        const targetCard = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
          act.target === 'any' ? isCreature(c.card) || isPlaneswalker(c.card) : isCreature(c.card)
        );
        const targetPlayerId = getTargetPlayerIdFromRefs(state, stackItem.targets);
        if (targetCard && act.target !== 'player') {
          if (isPlaneswalker(targetCard.card)) {
            const rep = applyDamageReplacements(
              state,
              stackItem.sourceInstanceId,
              { kind: 'creature', id: targetCard.instanceId },
              act.amount,
              false
            );
            if (!rep.prevented && rep.finalAmount > 0) {
              const pwRes = damagePlaneswalker(state, targetCard.instanceId, rep.finalAmount);
              events.push(...pwRes.events);
              totalDealt += rep.finalAmount;
            }
          } else {
            applyNonCombatCreatureDmg(targetCard);
            events.push(`${stackItem.cardName} deals ${act.amount} damage to ${targetCard.card.name}.`);
          }
        } else if (targetPlayerId && act.target !== 'creature') {
          const p = state.players.find((pl) => pl.id === targetPlayerId);
          if (p) applyNonCombatPlayerDmg(p);
        }
      }

      if (lifelink && totalDealt > 0) {
        const lifeRep = applyLifeChangeReplacements(state, controller.id, totalDealt);
        if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
          controller.life += lifeRep.finalDelta;
          events.push(`${controller.name} gains ${lifeRep.finalDelta} life from Lifelink.`);
          fireTriggers(state, 'gain_life', { actorPlayerId: controller.id }, events);
        }
      }
      return undefined;
    }

    case 'destroy': {
      const destroyPerm = (perm: CardInstance) => {
        const kws = getEffectiveKeywords(state, perm.instanceId);
        if (hasKeyword(kws, 'indestructible')) {
          events.push(`${perm.card.name} is indestructible and cannot be destroyed.`);
          return;
        }
        moveCardToZone(state, perm.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        events.push(`${perm.card.name} is destroyed.`);
      };

      if (act.target === 'all_creatures') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && isCreature(c.card)) destroyPerm(c);
        }
      } else if (act.target === 'all_artifacts') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && isArtifact(c.card)) destroyPerm(c);
        }
      } else if (act.target === 'all_enchantments') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && isEnchantment(c.card)) destroyPerm(c);
        }
      } else if (act.target === 'all_nonland_permanents') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && !isLand(c.card)) destroyPerm(c);
        }
      } else {
        const pred = (c: CardInstance) => {
          if (act.target === 'target_creature') return isCreature(c.card);
          if (act.target === 'target_artifact') return isArtifact(c.card);
          if (act.target === 'target_enchantment') return isEnchantment(c.card);
          if (act.target === 'target_nonland_permanent') return !isLand(c.card);
          return true;
        };
        const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, pred);
        if (target) destroyPerm(target);
      }
      return undefined;
    }

    case 'exile': {
      if (act.target === 'all_creatures') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && isCreature(c.card)) moveCardToZone(state, id, 'exile', { events });
        }
      } else if (act.target === 'target_graveyard_card') {
        const ref = stackItem.targets.find((t) => t.type === 'card');
        if (ref && ref.type === 'card') {
          const c = state.cards[ref.instanceId];
          if (c && c.zone === 'graveyard') {
            moveCardToZone(state, c.instanceId, 'exile', { events });
          }
        }
      } else {
        const pred = (c: CardInstance) => {
          if (act.target === 'target_creature') return isCreature(c.card);
          if (act.target === 'target_nonland_permanent') return !isLand(c.card);
          return true;
        };
        const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, pred);
        if (target) {
          moveCardToZone(state, target.instanceId, 'exile', { events });
          events.push(`${target.card.name} is exiled.`);
        }
      }
      return undefined;
    }

    case 'bounce': {
      if (act.target === 'all_nonland_permanents_opponents') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId !== controllerId && !isLand(c.card)) {
            moveCardToZone(state, id, 'hand', { events });
          }
        }
      } else {
        const pred = (c: CardInstance) => {
          if (act.target === 'target_creature') return isCreature(c.card);
          if (act.target === 'target_nonland_permanent') return !isLand(c.card);
          return true;
        };
        const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, pred);
        if (target) {
          moveCardToZone(state, target.instanceId, 'hand', { events });
          events.push(`${target.card.name} returned to owner's hand.`);
        }
      }
      return undefined;
    }

    case 'counter_spell': {
      const stackRef = stackItem.targets.find((t) => t.type === 'stack');
      let targetIdx = -1;
      if (stackRef && stackRef.type === 'stack') {
        targetIdx = state.stack.findIndex((s) => s.id === stackRef.stackItemId);
      } else {
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const item = state.stack[i];
          if (item.kind !== 'spell') continue;
          if (act.target === 'target_noncreature_spell' && item.card && isCreature(item.card)) {
            continue;
          }
          targetIdx = i;
          break;
        }
      }

      if (targetIdx !== -1) {
        const countered = state.stack[targetIdx];
        if (
          act.target === 'target_noncreature_spell' &&
          countered.card &&
          isCreature(countered.card)
        ) {
          return undefined;
        }
        state.stack.splice(targetIdx, 1);
        if (countered.kind === 'spell' && state.cards[countered.sourceInstanceId]) {
          moveCardToZone(state, countered.sourceInstanceId, 'graveyard', { events });
        }
        const msg = `${countered.cardName} is countered by ${stackItem.cardName}.`;
        events.push(msg);
        appendLog(state, 'cast', msg, { actorPlayerId: controllerId, cardName: countered.cardName });
      }
      return undefined;
    }

    case 'add_mana': {
      const color = act.colors[0] ?? 'C';
      controller.manaPool[color] += act.amount;
      events.push(`${controller.name} adds ${act.amount} {${color}}.`);
      return undefined;
    }

    case 'ramp_basic_land': {
      rampBasicLandForPlayer(state, controllerId, act.count, act.tapped, act.toZone, events);
      return undefined;
    }

    case 'search_library': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const matches = lib.filter((id) => {
        const inst = state.cards[id];
        if (!inst) return false;
        switch (act.filter) {
          case 'basic_land':
            return isBasicLand(inst.card);
          case 'land':
            return isLand(inst.card);
          case 'creature':
            return isCreature(inst.card);
          case 'instant_or_sorcery':
            return isInstant(inst.card) || isSorcery(inst.card);
          case 'artifact':
            return isArtifact(inst.card);
          case 'enchantment':
            return isEnchantment(inst.card);
          default:
            return true;
        }
      });

      if (matches.length === 0) {
        shufflePlayerLibrary(state, controllerId);
        return undefined;
      }

      const options = matches.slice(0, 60).map((id) => {
        const c = state.cards[id];
        return {
          id,
          label: c.card.name,
          description: c.card.typeLine,
          instanceId: id,
        };
      });

      state.pendingChoice = {
        id: `choice_tutor_${state.actionSequence}_${state.log.length}`,
        kind: 'tutor',
        playerId: controllerId,
        prompt: `${stackItem.cardName}: Choose a card from your library (${act.toZone}).`,
        sourceInstanceId: stackItem.sourceInstanceId,
        cardName: stackItem.cardName,
        minSelections: 0,
        maxSelections: 1,
        options,
        candidateInstanceIds: matches.slice(0, 60),
      };
      return undefined;
    }

    case 'create_token': {
      const isCreatureToken = act.typeLine.toLowerCase().includes('creature');
      const tokRep = applyTokenReplacements(state, controllerId, act.count, { isCreatureToken });
      for (let i = 0; i < tokRep.finalCount; i++) {
        const tokenId = nextDeterministicTokenId(state, i);
        state.cards[tokenId] = createTokenCardInstance({
          instanceId: tokenId,
          controllerId,
          name: act.name,
          power: act.power,
          toughness: act.toughness,
          colors: act.colors,
          typeLine: act.typeLine,
          keywords: act.keywords,
          tapped: act.tapped,
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(tokenId);
      }
      if (tokRep.extraTokens && tokRep.extraTokens.length > 0) {
        for (const extra of tokRep.extraTokens) {
          for (let j = 0; j < extra.count; j++) {
            const extraId = nextDeterministicTokenId(state, tokRep.finalCount + j + 1);
            state.cards[extraId] = createTokenCardInstance({
              instanceId: extraId,
              controllerId: extra.controllerId,
              name: extra.name,
              power: extra.power,
              toughness: extra.toughness,
              colors: extra.colors,
              typeLine: extra.typeLine,
              turnNumber: state.turnNumber,
            });
            state.zones.battlefield.push(extraId);
          }
        }
      }
      events.push(`${controller.name} creates ${tokRep.finalCount} ${act.name} token(s).`);
      return undefined;
    }

    case 'add_counters': {
      const applyCountersToTarget = (c: CardInstance) => {
        const rep = applyCounterReplacements(
          state,
          c.instanceId,
          act.counterType,
          act.amount,
          'effect',
          { actingPlayerId: controllerId }
        );
        if (rep.finalAmount > 0) {
          c.counters[act.counterType] = (c.counters[act.counterType] ?? 0) + rep.finalAmount;
        }
      };
      if (act.target === 'all_own_creatures') {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
            applyCountersToTarget(c);
          }
        }
      } else if (act.target === 'target_creature') {
        const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
          isCreature(c.card)
        );
        if (target) {
          applyCountersToTarget(target);
        }
      } else {
        const self = state.cards[stackItem.sourceInstanceId];
        if (self && self.zone === 'battlefield') {
          applyCountersToTarget(self);
        }
      }
      return undefined;
    }

    case 'pump_until_eot': {
      const applyPump = (c: CardInstance) => {
        c.tempPowerMod += act.power;
        c.tempToughnessMod += act.toughness;
        if (act.keywords) {
          c.tempGrantedKeywords = [...(c.tempGrantedKeywords ?? []), ...act.keywords];
        }
      };
      if (act.target === 'all_own_creatures') {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) applyPump(c);
        }
      } else if (act.target === 'target_creature') {
        const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
          isCreature(c.card)
        );
        if (target) applyPump(target);
      } else {
        const self = state.cards[stackItem.sourceInstanceId];
        if (self && self.zone === 'battlefield') applyPump(self);
      }
      return undefined;
    }

    case 'scry': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const topCards = lib.slice(0, Math.min(act.amount, lib.length));
      if (topCards.length > 0 && !state.pendingChoice) {
        const suffix = deferredDrawAmount > 0 ? `_draw${deferredDrawAmount}` : '';
        state.pendingChoice = {
          id: `choice_scry${suffix}_${state.actionSequence}_${state.log.length}`,
          kind: 'scry',
          playerId: controllerId,
          prompt: `Scry ${topCards.length}: Choose cards to put on the bottom of your library.`,
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: stackItem.cardName,
          minSelections: 0,
          maxSelections: topCards.length,
          options: topCards.map((id) => ({
            id,
            label: state.cards[id]?.card.name ?? 'Card',
            description: state.cards[id]?.card.typeLine,
            instanceId: id,
          })),
          candidateInstanceIds: topCards,
        };
      } else if (deferredDrawAmount > 0) {
        drawCardsForPlayer(state, controllerId, deferredDrawAmount, events);
      }
      return undefined;
    }

    case 'surveil': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const topCards = lib.slice(0, Math.min(act.amount, lib.length));
      if (topCards.length > 0 && !state.pendingChoice) {
        const suffix = deferredDrawAmount > 0 ? `_draw${deferredDrawAmount}` : '';
        state.pendingChoice = {
          id: `choice_surveil${suffix}_${state.actionSequence}_${state.log.length}`,
          kind: 'scry',
          playerId: controllerId,
          prompt: `Surveil ${topCards.length}: Choose cards to put into your graveyard.`,
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: stackItem.cardName,
          minSelections: 0,
          maxSelections: topCards.length,
          options: topCards.map((id) => ({
            id,
            label: state.cards[id]?.card.name ?? 'Card',
            description: state.cards[id]?.card.typeLine,
            instanceId: id,
          })),
          candidateInstanceIds: topCards,
        };
      } else if (deferredDrawAmount > 0) {
        drawCardsForPlayer(state, controllerId, deferredDrawAmount, events);
      }
      return undefined;
    }

    case 'mill': {
      const targetPlayers =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? controllerId)
            )
          : [controller];
      for (const p of targetPlayers) {
        const lib = state.zones.libraries[p.id] ?? [];
        const n = Math.min(act.amount, lib.length);
        for (let i = 0; i < n; i++) {
          const topId = state.zones.libraries[p.id][0];
          if (topId) moveCardToZone(state, topId, 'graveyard', { events });
        }
        events.push(`${p.name} mills ${n} card(s).`);
      }
      return undefined;
    }

    case 'discard': {
      const targetPlayers =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? controllerId)
            )
          : [controller];
      for (const p of targetPlayers) {
        const hand = state.zones.hands[p.id] ?? [];
        const n = Math.min(act.amount, hand.length);
        for (let i = 0; i < n; i++) {
          const discardId = hand[hand.length - 1];
          if (discardId) moveCardToZone(state, discardId, 'graveyard', { events });
        }
        if (n > 0) events.push(`${p.name} discards ${n} card(s).`);
      }
      return undefined;
    }

    case 'reanimate': {
      const pools =
        act.target === 'own_graveyard_creature'
          ? [controllerId]
          : state.players.map((p) => p.id);
      let chosenId: string | undefined;
      const explicitRef = stackItem.targets.find((t) => t.type === 'card');
      if (explicitRef && explicitRef.type === 'card') {
        const c = state.cards[explicitRef.instanceId];
        if (
          c &&
          c.zone === 'graveyard' &&
          isCreature(c.card) &&
          (act.target !== 'own_graveyard_creature' || c.ownerId === controllerId)
        ) {
          chosenId = c.instanceId;
        }
      }
      if (!chosenId) {
        for (const pid of pools) {
          const gy = state.zones.graveyards[pid] ?? [];
          const found = [...gy].reverse().find((id) => {
            const c = state.cards[id];
            return c && isCreature(c.card);
          });
          if (found) {
            chosenId = found;
            break;
          }
        }
      }
      if (chosenId) {
        moveCardToZone(state, chosenId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: act.tapped,
          events,
          onEnteredBattlefield: (enteredId) =>
            fireTriggers(state, 'etb', { sourceInstanceId: enteredId }, events),
        });
      }
      return undefined;
    }

    case 'tap_or_untap': {
      const target =
        act.target === 'self'
          ? state.cards[stackItem.sourceInstanceId]
          : getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
              act.target === 'target_creature' ? isCreature(c.card) : true
            );
      if (target && target.zone === 'battlefield') {
        target.tapped = act.mode === 'tap';
      }
      return undefined;
    }

    case 'sacrifice': {
      const targetPlayers =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? controllerId)
            )
          : [controller];
      for (const p of targetPlayers) {
        let sacCount = 0;
        for (const id of [...state.zones.battlefield]) {
          if (sacCount >= act.count) break;
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== p.id) continue;
          const matches =
            act.cardType === 'permanent' ||
            (act.cardType === 'creature' && isCreature(c.card)) ||
            (act.cardType === 'artifact' && isArtifact(c.card)) ||
            (act.cardType === 'land' && isLand(c.card));
          if (matches) {
            moveCardToZone(state, id, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl) =>
                fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
            });
            sacCount++;
          }
        }
      }
      return undefined;
    }

    case 'equip': {
      const equipment = state.cards[stackItem.sourceInstanceId];
      if (!equipment || equipment.zone !== 'battlefield') return undefined;
      const targetCreature = getTargetPermanentFromRefs(
        state,
        stackItem.targets,
        controllerId,
        (c) => isCreature(c.card) && c.controllerId === controllerId
      );
      if (targetCreature) {
        equipment.attachedTo = targetCreature.instanceId;
        events.push(`${equipment.card.name} attaches to ${targetCreature.card.name}.`);
      }
      return undefined;
    }

    case 'manual_fallback': {
      return {
        instanceId: stackItem.sourceInstanceId,
        cardName: stackItem.cardName,
        oracleText: act.oracleText,
        reason: `Manual Tabletop Assist suggested for ${stackItem.cardName}.`,
      };
    }

    case 'static_anthem':
    case 'extra_land_drop':
      return undefined;
  }
}

/** Check whether at least one explicit target on `stackItem` is still legal on resolution (CR 608.2b). */
function hasAnyLegalTargetOnResolution(
  state: GameState,
  stackItem: StackItem,
  effects: CompiledCardEffect[]
): boolean {
  if (stackItem.targets.length === 0) return true;
  const reqKind = getRequiredTargetKind(effects, stackItem.kind === 'triggered_ability');
  for (const ref of stackItem.targets) {
    if (ref.type === 'player') {
      if (state.players.some((p) => p.id === ref.playerId && !p.eliminated)) return true;
    } else if (ref.type === 'stack') {
      const sItem = state.stack.find((s) => s.id === ref.stackItemId);
      if (sItem) {
        if (reqKind === 'noncreature_spell' && sItem.card && isCreature(sItem.card)) continue;
        return true;
      }
    } else if (ref.type === 'card') {
      const card = state.cards[ref.instanceId];
      if (!card) continue;
      if (
        reqKind === 'graveyard_card' ||
        reqKind === 'own_graveyard_creature' ||
        reqKind === 'any_graveyard_creature'
      ) {
        if (card.zone !== 'graveyard') continue;
        if (reqKind === 'own_graveyard_creature' && (card.ownerId !== stackItem.controllerId || !isCreature(card.card))) {
          continue;
        }
        if (reqKind === 'any_graveyard_creature' && !isCreature(card.card)) continue;
        return true;
      }
      if (!canTargetPermanent(state, ref.instanceId, stackItem.controllerId)) continue;
      if (reqKind === 'creature' && !isCreature(card.card)) continue;
      if (reqKind === 'own_creature' && (!isCreature(card.card) || card.controllerId !== stackItem.controllerId)) continue;
      if (reqKind === 'artifact' && !isArtifact(card.card)) continue;
      if (reqKind === 'enchantment' && !isEnchantment(card.card)) continue;
      if (reqKind === 'artifact_or_enchantment' && !isArtifact(card.card) && !isEnchantment(card.card)) continue;
      if (reqKind === 'nonland_permanent' && isLand(card.card)) continue;
      if (reqKind === 'any' && !isCreature(card.card) && !isPlaneswalker(card.card)) continue;
      return true;
    }
  }
  return false;
}

/**
 * Resolve the top item of `state.stack` (LIFO), executing permanent entry or spell/ability effects,
 * moving instants/sorceries to graveyard, and running State-Based Actions.
 */
export function resolveTopOfStack(state: GameState): EffectExecutionResult {
  const events: string[] = [];
  let manualAssistNeeded: EffectExecutionResult['manualAssistNeeded'];

  const item = state.stack.pop();
  if (!item) return { events };

  const cardInst = state.cards[item.sourceInstanceId];

  if (item.kind === 'spell' && cardInst) {
    if (isPermanentCard(cardInst.card)) {
      // CR 303.4g / 608.2b: Aura spells with an illegal or missing target fizzle straight to graveyard WITHOUT entering battlefield or firing ETB!
      // Graveyard-reanimation Auras ("Enchant creature card in a graveyard": Animate Dead / Dance of the Dead / Necromancy)
      // target a graveyard creature card and attach via their ETB trigger rather than a battlefield host.
      let auraTarget: CardInstance | null = null;
      const auraNameLower = cardInst.card.name.trim().toLowerCase();
      const isGraveyardReanimationAura =
        isAura(cardInst.card) &&
        (auraNameLower === 'animate dead' ||
          auraNameLower === 'dance of the dead' ||
          auraNameLower === 'necromancy' ||
          /enchant\s+creature\s+card\s+in\s+a\s+graveyard/i.test(cardInst.card.oracleText ?? ''));
      if (isAura(cardInst.card) && !isGraveyardReanimationAura) {
        auraTarget = getTargetPermanentFromRefs(state, item.targets, item.controllerId, (host) =>
          isLegalAuraHost(cardInst, host)
        );
        if (!auraTarget) {
          moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
          const msg = `${cardInst.card.name} fizzles (no legal target) and is put into its owner's graveyard.`;
          events.push(msg);
          appendLog(state, 'cast', msg, {
            actorPlayerId: item.controllerId,
            cardName: cardInst.card.name,
            instanceId: cardInst.instanceId,
          });
          runStateBasedActions(state, events, (deadId, deadCtrl) =>
            fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
          );
          return { events };
        }
        // CR 303.4f: Attach Aura BEFORE entering battlefield / firing ETB triggers!
        cardInst.attachedTo = auraTarget.instanceId;
      } else if (isGraveyardReanimationAura && item.targets.length > 0) {
        // CR 608.2b: If an explicit graveyard creature target left the graveyard before resolution, fizzle cleanly
        const hasLegalGyTarget = item.targets.some((ref) => {
          if (ref.type !== 'card') return false;
          const targetCard = state.cards[ref.instanceId];
          return Boolean(targetCard && targetCard.zone === 'graveyard' && isCreature(targetCard.card));
        });
        if (!hasLegalGyTarget) {
          moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
          const msg = `${cardInst.card.name} fizzles (target left graveyard) and is put into its owner's graveyard.`;
          events.push(msg);
          appendLog(state, 'cast', msg, {
            actorPlayerId: item.controllerId,
            cardName: cardInst.card.name,
            instanceId: cardInst.instanceId,
          });
          runStateBasedActions(state, events, (deadId, deadCtrl) =>
            fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
          );
          return { events };
        }
      }

      const oracleText = cardInst.card.oracleText ?? '';
      // Set controller BEFORE evaluating CR 614.12 enters-tapped replacements (Blind Obedience, Kismet, Blood Moon)
      cardInst.controllerId = item.controllerId;
      const tappedEval = evaluateEnteredTapped(state, cardInst.instanceId);
      const entersTapped = tappedEval.entersTapped && !tappedEval.hasAmuletOfVigor;

      // Apply Control Magic / "You control enchanted creature/permanent" as Aura enters
      if (auraTarget) {
        const isControlAura =
          cardInst.card.name.toLowerCase() === 'control magic' ||
          /you control enchanted (?:creature|permanent)/i.test(oracleText);
        if (isControlAura) {
          const prevCtrl = auraTarget.controllerId;
          auraTarget.controllerId = item.controllerId;
          if (isCreature(auraTarget.card)) {
            auraTarget.summoningSick = true;
          }
          if (prevCtrl !== item.controllerId) {
            removePermanentFromCombat(state, auraTarget.instanceId);
          }
          const controllerName =
            state.players.find((p) => p.id === item.controllerId)?.name ?? item.controllerId;
          const stealMsg = `${controllerName} gained control of ${auraTarget.card.name}.`;
          events.push(stealMsg);
          appendLog(state, 'ability', stealMsg, {
            actorPlayerId: item.controllerId,
            cardName: auraTarget.card.name,
            instanceId: auraTarget.instanceId,
          });
        }
      }

      moveCardToZone(state, cardInst.instanceId, 'battlefield', {
        toOwnerId: item.controllerId,
        tapped: entersTapped,
        events,
        onEnteredBattlefield: (enteredId) => {
          // CR 714.3a: Sagas enter with a lore counter and trigger Chapter I immediately
          if (cardInst.card.typeLine.toLowerCase().includes('saga')) {
            const rep = applyCounterReplacements(state, enteredId, 'lore', 1, 'etb');
            cardInst.counters['lore'] = (cardInst.counters['lore'] ?? 0) + rep.finalAmount;
            const sagaCompiled = compileCard(cardInst.card);
            for (const se of sagaCompiled.effects) {
              if (se.id.startsWith('saga_ch_1') || se.id.includes('_ch1_')) {
                state.stack.push({
                  id: `stk_saga_etb_${state.actionSequence}_${state.stack.length + 1}_${enteredId}`,
                  kind: 'triggered_ability',
                  sourceInstanceId: enteredId,
                  controllerId: item.controllerId,
                  cardName: cardInst.card.name,
                  card: cardInst.card,
                  abilityText: se.description,
                  targets: [],
                  automationTier: se.tier,
                  compiledEffects: [se],
                  createdAtTurn: state.turnNumber,
                });
              }
            }
          }
          fireTriggers(
            state,
            'etb',
            { sourceInstanceId: enteredId, spellTargets: item.targets },
            events
          );
          if (isLand(cardInst.card)) {
            fireTriggers(state, 'landfall', { sourceInstanceId: enteredId }, events);
          }
        },
      });

      const activePlayer = state.players[state.activePlayerIndex];
      if (activePlayer && activePlayer.id === item.controllerId) {
        const permEffects = compileCard(cardInst.card).effects;
        for (const eff of permEffects) {
          if (eff.timing !== 'static') continue;
          for (const act of eff.actions) {
            if (act.type === 'extra_land_drop') {
              activePlayer.landPlaysRemaining += act.amount;
              activePlayer.landPlaysPerTurn = (activePlayer.landPlaysPerTurn ?? 1) + act.amount;
            }
          }
        }
      }

      const msg = `${cardInst.card.name} enters the battlefield.`;
      events.push(msg);
      appendLog(state, 'zone', msg, {
        actorPlayerId: item.controllerId,
        cardName: cardInst.card.name,
        instanceId: cardInst.instanceId,
      });

      if (item.automationTier === 'manual') {
        manualAssistNeeded = {
          instanceId: cardInst.instanceId,
          cardName: cardInst.card.name,
          oracleText: cardInst.card.oracleText,
          reason: `${cardInst.card.name} has complex rules text — use Tabletop Assist as needed.`,
        };
      }
    } else {
      // Instant or Sorcery spell resolution
      const effects = item.compiledEffects ?? compileCard(cardInst.card).effects;

      // CR 608.2b: If spell had explicit targets and ALL targets became illegal, the entire spell fizzles!
      if (!hasAnyLegalTargetOnResolution(state, item, effects)) {
        if (state.cards[cardInst.instanceId]?.zone === 'stack') {
          const exiledByFlashback = flashbackExileHook
            ? flashbackExileHook(state, cardInst.instanceId, events)
            : false;
          if (!exiledByFlashback) {
            moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
          }
        }
        const msg = `${cardInst.card.name} fizzles (all targets illegal).`;
        events.push(msg);
        appendLog(state, 'cast', msg, {
          actorPlayerId: item.controllerId,
          cardName: cardInst.card.name,
          instanceId: cardInst.instanceId,
        });
      } else {
        // Flatten spell_resolution actions so "Scry N, then draw M" defers the draw until Scry resolves (NO card duplication!)
        const allActions: CompiledEffectAction[] = [];
        for (const eff of effects) {
          if (eff.timing === 'spell_resolution') {
            allActions.push(...eff.actions);
          }
        }

        for (let i = 0; i < allActions.length; i++) {
          const act = allActions[i];
          if ((act.type === 'scry' || act.type === 'surveil') && i + 1 < allActions.length) {
            const nextAct = allActions[i + 1];
            if (nextAct.type === 'draw' && (!nextAct.target || nextAct.target === 'self')) {
              const assist = executeAction(state, act, item, events, nextAct.amount);
              if (assist) manualAssistNeeded = assist;
              i += 1; // Consumed deferred draw cleanly
              continue;
            }
          }
          const assist = executeAction(state, act, item, events);
          if (assist) manualAssistNeeded = assist;
        }

        if (state.cards[cardInst.instanceId]?.zone === 'stack') {
          const exiledByFlashback = flashbackExileHook
            ? flashbackExileHook(state, cardInst.instanceId, events)
            : false;
          if (!exiledByFlashback) {
            moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
          }
        }
        const msg = `${cardInst.card.name} resolves.`;
        events.push(msg);
        appendLog(state, 'cast', msg, {
          actorPlayerId: item.controllerId,
          cardName: cardInst.card.name,
          instanceId: cardInst.instanceId,
        });
      }
    }
  } else {
    // Activated or Triggered ability
    const effects = item.compiledEffects ?? [];
    if (hasAnyLegalTargetOnResolution(state, item, effects)) {
      const allActions: CompiledEffectAction[] = effects.flatMap((e) => e.actions);
      for (let i = 0; i < allActions.length; i++) {
        const act = allActions[i];
        if ((act.type === 'scry' || act.type === 'surveil') && i + 1 < allActions.length) {
          const nextAct = allActions[i + 1];
          if (nextAct.type === 'draw' && (!nextAct.target || nextAct.target === 'self')) {
            const assist = executeAction(state, act, item, events, nextAct.amount);
            if (assist) manualAssistNeeded = assist;
            i += 1;
            continue;
          }
        }
        const assist = executeAction(state, act, item, events);
        if (assist) manualAssistNeeded = assist;
      }
      const msg = `${item.cardName}'s ability resolves.`;
      events.push(msg);
      appendLog(state, 'ability', msg, {
        actorPlayerId: item.controllerId,
        cardName: item.cardName,
        instanceId: item.sourceInstanceId,
      });
    } else {
      const msg = `${item.cardName}'s ability fizzles (all targets illegal).`;
      events.push(msg);
      appendLog(state, 'ability', msg, {
        actorPlayerId: item.controllerId,
        cardName: item.cardName,
        instanceId: item.sourceInstanceId,
      });
    }
  }

  runStateBasedActions(state, events, (deadId, deadCtrl) => {
    fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events);
  });

  return { events, manualAssistNeeded };
}

export type RequiredTargetKind =
  | 'creature'
  | 'artifact'
  | 'enchantment'
  | 'artifact_or_enchantment'
  | 'permanent'
  | 'nonland_permanent'
  | 'spell'
  | 'noncreature_spell'
  | 'graveyard_card'
  | 'own_graveyard_creature'
  | 'any_graveyard_creature'
  | 'any'
  | 'own_creature';

/** Check whether a compiled spell/ability requires a target before casting/activating. */
export function getRequiredTargetKind(
  effects: CompiledCardEffect[],
  includeTriggered = false
): RequiredTargetKind | null {
  for (const eff of effects) {
    if (eff.timing === 'static') {
      for (const act of eff.actions) {
        if (act.type === 'scripted_handler' && act.scriptId === 'control_magic') {
          return 'creature';
        }
      }
      continue;
    }
    if (
      eff.timing !== 'spell_resolution' &&
      eff.timing !== 'activated' &&
      !(includeTriggered && eff.timing === 'triggered')
    ) {
      continue;
    }
    for (const act of eff.actions) {
      if (act.type === 'scripted_handler') {
        if (
          act.scriptId === 'swords_to_plowshares' ||
          act.scriptId === 'path_to_exile' ||
          act.scriptId === 'act_of_treason' ||
          act.scriptId === 'gain_control_creature' ||
          act.scriptId === 'gain_control_creature_eot'
        ) {
          return 'creature';
        }
        if (act.scriptId === 'destroy_artifact_or_enchantment') {
          return 'artifact_or_enchantment';
        }
        if (act.scriptId === 'gain_control_nonland_permanent') {
          return 'nonland_permanent';
        }
        if (
          act.scriptId === 'beast_within' ||
          act.scriptId === 'generous_gift' ||
          act.scriptId === 'chaos_warp' ||
          act.scriptId === 'gain_control_permanent'
        ) {
          return 'permanent';
        }
        const extTarget = getRequiredTargetForExtendedScriptId(act.scriptId);
        if (extTarget) return extTarget;
        const dynTarget = getRequiredTargetForDynamicScriptId(act.scriptId);
        if (dynTarget) return dynTarget;
      }
      if (act.type === 'destroy' || act.type === 'exile' || act.type === 'bounce') {
        if (act.target === 'target_creature') return 'creature';
        if (act.target === 'target_artifact') return 'artifact';
        if (act.target === 'target_enchantment') return 'enchantment';
        if (act.target === 'target_nonland_permanent') return 'nonland_permanent';
        if (act.target === 'target_permanent') return 'permanent';
        if (act.target === 'target_graveyard_card') return 'graveyard_card';
      }
      if (act.type === 'reanimate') {
        return act.target;
      }
      if (act.type === 'counter_spell') {
        return act.target === 'target_noncreature_spell' ? 'noncreature_spell' : 'spell';
      }
      if (act.type === 'deal_damage') {
        if (act.target === 'any') return 'any';
        if (act.target === 'creature') return 'creature';
      }
      if (act.type === 'pump_until_eot' && act.target === 'target_creature') {
        return 'creature';
      }
      if (act.type === 'add_counters' && act.target === 'target_creature') {
        return 'creature';
      }
      if (act.type === 'tap_or_untap') {
        if (act.target === 'target_creature') return 'creature';
        if (act.target === 'target_permanent') return 'permanent';
      }
      if (act.type === 'equip') return 'own_creature';
    }
  }
  return null;
}
