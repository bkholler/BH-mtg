import type {
  CardData,
  CardInstance,
  GameState,
  StackItem,
  TargetRef,
} from '@/types';
import { getActiveFaceLoyalty, isActivePlaneswalker } from './cardUtils';
import { compileCard } from './compiler';
import { applyCounterReplacements } from './replacements';
import {
  appendLog,
  getInternalTagValue,
  hasInternalTag,
  moveCardToZone,
  removeInternalTag,
  setInternalTag,
} from './sba';

/** Internal tag key (stored via sba.ts tag metadata in `card.notes`) tracking the turn a loyalty ability was activated. */
export const LOYALTY_ACTIVATED_TURN_KEY = 'loyalty_activated_turn';

function isCardPhasedOut(card: CardInstance): boolean {
  return hasInternalTag(card, 'phased_out');
}

export function isActiveFacePlaneswalker(inst: CardInstance): boolean {
  return isActivePlaneswalker(inst);
}

function getLoyaltyActivatedTurn(card: CardInstance): number | null {
  const tagVal = getInternalTagValue(card, LOYALTY_ACTIVATED_TURN_KEY);
  if (tagVal !== null) {
    const parsed = parseInt(tagVal, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  // Backward-compatible fallback if legacy counter key was set externally
  if (card.counters[LOYALTY_ACTIVATED_TURN_KEY] !== undefined) {
    return card.counters[LOYALTY_ACTIVATED_TURN_KEY];
  }
  return null;
}

export interface LoyaltyAbility {
  /** 0-based index among this Planeswalker's loyalty abilities. */
  index: number;
  /** Normalized cost string such as "+1", "0", "-3", "-X", "+X". */
  rawCost: string;
  /** Numeric loyalty change for fixed costs (+N, 0, -N). For X abilities, delta is 0. */
  delta: number;
  /** True when the loyalty cost involves X (e.g. "-X" or "+X"). */
  isX: boolean;
  /** Sign for X loyalty costs (-1 for "-X", +1 for "+X"). */
  xSign?: 1 | -1;
  /** Ability effect text after the colon. */
  text: string;
  /** Original trimmed line from Oracle text. */
  fullLine: string;
}

export interface InitPlaneswalkerOptions {
  /** Value of X for Planeswalkers with starting loyalty "X" (e.g., Nissa, Steward of Elements). */
  xValue?: number;
  /** Optional replacement multiplier (e.g. 2 for Doubling Season, 0.5 for opponent's Vorinclex). */
  multiplier?: number;
  /** Optional flat counter modifier from ETB replacement effects (e.g. +1 from Oath of Gideon / Pir). */
  flatModifier?: number;
  /** Optional replacement callback hook (for integration with replacements.ts). */
  applyCounterReplacement?: (baseAmount: number, card: CardInstance) => number;
}

export interface LoyaltyValidationResult {
  ok: boolean;
  error?: string;
  ability?: LoyaltyAbility;
  loyaltyDelta?: number;
}

export interface LoyaltyActivationResult {
  ok: boolean;
  error?: string;
  stackItem?: StackItem;
  newLoyalty?: number;
  events: string[];
}

export interface DamagePlaneswalkerResult {
  damaged: boolean;
  previousLoyalty: number;
  newLoyalty: number;
  removed: number;
  sentToGraveyard: boolean;
  events: string[];
}

/**
 * Fallback starting loyalties for iconic transforming Creature // Planeswalker DFCs
 * when synthetic/partial card data omits `cardFaces[1].loyalty`.
 */
const DFC_PLANESWALKER_FALLBACK_LOYALTY: Record<string, number> = {
  'nicol bolas, the ravager': 7,
  'nicol bolas, the arisen': 7,
  'liliana, heretical healer': 3,
  'liliana, defiant necromancer': 3,
  'tamiyo, inquisitive student': 2,
  'tamiyo, seasoned scholar': 2,
  'ral, monsoon mage': 2,
  'ral, leyline prodigy': 2,
  'sorin of house markov': 3,
  'sorin, ravenous neonate': 3,
  'ajani, nacatl pariah': 3,
  'ajani, nacatl avenger': 3,
  'grist, voracious larva': 3,
  'grist, the plague swarm': 3,
  'chandra, fire of kaladesh': 4,
  'chandra, roaring flame': 4,
  'jace, vryn\'s prodigy': 5,
  'jace, telepath unbound': 5,
  'kytheon, hero of akros': 3,
  'gideon, battle-forged': 3,
  'nissa, vastwood seer': 3,
  'nissa, sage animist': 3,
  'valki, god of lies': 5,
  'tibalt, cosmic impostor': 5,
};

/**
 * Resolve the effective Oracle text for a card (scoping strictly to `activeFaceIndex` when provided).
 */
function getPlaneswalkerOracleText(card: CardData, activeFaceIndex?: number): string {
  if (activeFaceIndex !== undefined && card.cardFaces && card.cardFaces.length > 0) {
    const face = card.cardFaces[activeFaceIndex];
    if (face) {
      if (!face.typeLine.toLowerCase().includes('planeswalker')) return '';
      return face.oracleText ?? '';
    }
  }
  if (activeFaceIndex === 0 && card.typeLine.includes('//')) {
    const frontType = card.typeLine.split('//')[0].toLowerCase();
    if (!frontType.includes('planeswalker')) return '';
  }
  if (card.cardFaces && card.cardFaces.length > 0) {
    const pwFace = card.cardFaces.find((f) => f.typeLine.toLowerCase().includes('planeswalker'));
    if (pwFace?.oracleText) {
      return pwFace.oracleText;
    }
  }
  if (card.oracleText && card.oracleText.trim().length > 0) {
    return card.oracleText;
  }
  return '';
}

/**
 * Parse loyalty abilities (+N:, 0:, -N:, -X:, +X:) from a Planeswalker's Oracle text.
 * Supports ASCII hyphen `-`, Unicode minus sign `−` (\u2212), en-dash `–` (\u2013),
 * and optional square brackets `[+1]:`.
 */
export function parseLoyaltyAbilities(card: CardData, activeFaceIndex?: number): LoyaltyAbility[] {
  const oracle = getPlaneswalkerOracleText(card, activeFaceIndex);
  if (!oracle) return [];

  const abilities: LoyaltyAbility[] = [];
  const lines = oracle.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Match optional brackets, optional sign (+, -, −, –), number or X, colon, and ability text.
    const match = line.match(/^\[?\s*([+\-\u2212\u2013])?\s*(\d+|X)\s*\]?\s*:\s*(.+)$/i);
    if (!match) continue;

    const rawSign = match[1];
    const rawValue = match[2].toUpperCase();
    const effectText = match[3].trim();
    if (!effectText) continue;

    // Without an explicit sign, ONLY "0:" is a valid MTG loyalty cost.
    if (!rawSign && rawValue !== '0') {
      continue;
    }

    const normalizedSign: '+' | '-' | '' =
      rawSign === '+'
        ? '+'
        : rawSign === '-' || rawSign === '\u2212' || rawSign === '\u2013'
          ? '-'
          : '';

    if (rawValue === 'X') {
      const xSign: 1 | -1 = normalizedSign === '+' ? 1 : -1;
      abilities.push({
        index: abilities.length,
        rawCost: xSign === 1 ? '+X' : '-X',
        delta: 0,
        isX: true,
        xSign,
        text: effectText,
        fullLine: line,
      });
      continue;
    }

    const magnitude = parseInt(rawValue, 10);
    if (!Number.isFinite(magnitude) || magnitude < 0) continue;

    let delta = 0;
    let rawCost = '0';
    if (magnitude === 0) {
      delta = 0;
      rawCost = '0';
    } else if (normalizedSign === '+') {
      delta = magnitude;
      rawCost = `+${magnitude}`;
    } else if (normalizedSign === '-') {
      delta = -magnitude;
      rawCost = `-${magnitude}`;
    } else {
      continue;
    }

    abilities.push({
      index: abilities.length,
      rawCost,
      delta,
      isX: false,
      text: effectText,
      fullLine: line,
    });
  }

  return abilities;
}

/**
 * Parse a Planeswalker's printed starting loyalty (CR 306.5b).
 * Honors `activeFaceIndex` on transforming/modal DFC Planeswalkers and falls back to
 * canonical starting loyalty if a DFC back face omitted `loyalty` on synthetic test cards.
 * Returns 0 for non-numeric / "X" / missing loyalty values.
 */
export function getStartingLoyalty(card: CardData, activeFaceIndex?: number): number {
  let raw: string | undefined;
  if (activeFaceIndex !== undefined && card.cardFaces && card.cardFaces[activeFaceIndex]) {
    const face = card.cardFaces[activeFaceIndex];
    if (!face.typeLine.toLowerCase().includes('planeswalker')) return 0;
    raw = face.loyalty;
  } else {
    raw = card.loyalty;
    if ((raw === undefined || raw.trim() === '') && card.cardFaces) {
      const pwFace = card.cardFaces.find((f) => f.typeLine.toLowerCase().includes('planeswalker'));
      raw = pwFace?.loyalty;
    }
  }
  if (!raw && activeFaceIndex === 1 && card.loyalty) {
    raw = card.loyalty;
  }
  if (raw) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = parseInt(trimmed, 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  // Fallback lookup for canonical Creature // Planeswalker DFCs when loyalty metadata wasn't hydrated
  const parts = card.name.split(' // ').map((s) => s.trim().toLowerCase());
  for (const part of parts) {
    if (DFC_PLANESWALKER_FALLBACK_LOYALTY[part] !== undefined) {
      return DFC_PLANESWALKER_FALLBACK_LOYALTY[part];
    }
  }
  return 0;
}

/** Return the current loyalty counter count on a Planeswalker permanent. */
export function getCurrentLoyalty(card: CardInstance): number {
  return Math.max(0, card.counters['loyalty'] ?? 0);
}

/**
 * Initialize a Planeswalker's starting loyalty counters upon entering the battlefield (CR 306.5b).
 * Entering with loyalty counters IS a counter-placement event affected by replacement effects
 * such as Doubling Season (2x) or Vorinclex, Monstrous Raider (2x / floor(0.5x)).
 * Returns a new CardInstance without mutating the input.
 */
export function initPlaneswalkerCounters(
  card: CardInstance,
  options?: InitPlaneswalkerOptions
): CardInstance {
  const nextCounters = { ...card.counters };
  const isPw = isActivePlaneswalker(card);
  if (!isPw) {
    return { ...card, counters: nextCounters };
  }

  const faceIdx = card.activeFaceIndex ?? 0;
  const rawLoyalty = (getActiveFaceLoyalty(card) ?? card.card.loyalty)?.trim().toUpperCase();
  let baseLoyalty =
    rawLoyalty === 'X'
      ? Math.max(0, Math.floor(options?.xValue ?? 0))
      : getStartingLoyalty(card.card, faceIdx);

  if (options?.applyCounterReplacement) {
    baseLoyalty = Math.max(0, Math.floor(options.applyCounterReplacement(baseLoyalty, card)));
  } else {
    if (options?.flatModifier !== undefined) {
      baseLoyalty = Math.max(0, baseLoyalty + Math.floor(options.flatModifier));
    }
    if (options?.multiplier !== undefined && Number.isFinite(options.multiplier)) {
      baseLoyalty = Math.max(0, Math.floor(baseLoyalty * options.multiplier));
    }
  }

  delete nextCounters[LOYALTY_ACTIVATED_TURN_KEY];

  if (baseLoyalty > 0) {
    nextCounters['loyalty'] = baseLoyalty;
  } else {
    delete nextCounters['loyalty'];
  }

  const nextCard: CardInstance = {
    ...card,
    counters: nextCounters,
  };
  // CR 400.7: A Planeswalker entering the battlefield is a new game object; clear any stale activation tag.
  removeInternalTag(nextCard, LOYALTY_ACTIVATED_TURN_KEY);

  return nextCard;
}

/**
 * Validate whether `playerId` can legally activate loyalty ability `abilityIndex`
 * of Planeswalker `instanceId` right now under CR 306.5d & CR 606.3 / 606.6.
 */
export function validateLoyaltyActivation(
  state: GameState,
  playerId: string,
  instanceId: string,
  abilityIndex: number,
  xValue?: number
): LoyaltyValidationResult {
  if (state.status !== 'playing') {
    return { ok: false, error: 'Loyalty abilities can only be activated during active gameplay.' };
  }

  const inst = state.cards[instanceId];
  if (!inst || inst.zone !== 'battlefield') {
    return { ok: false, error: 'Planeswalker is not on the battlefield.' };
  }
  if (!isActivePlaneswalker(inst)) {
    return { ok: false, error: `${inst.card.name} is not a Planeswalker.` };
  }
  if (isCardPhasedOut(inst)) {
    return { ok: false, error: `${inst.card.name} is phased out.` };
  }
  if (inst.controllerId !== playerId) {
    return { ok: false, error: `You do not control ${inst.card.name}.` };
  }

  const activePlayer = state.players[state.activePlayerIndex];
  if (!activePlayer || activePlayer.eliminated || activePlayer.id !== playerId) {
    return { ok: false, error: 'Loyalty abilities can only be activated on your turn (sorcery speed).' };
  }

  const priorityPlayer = state.players[state.priorityPlayerIndex];
  if (!priorityPlayer || priorityPlayer.id !== playerId) {
    return { ok: false, error: 'You do not have priority.' };
  }

  const isMainPhase = state.step === 'precombat_main' || state.step === 'postcombat_main';
  if (!isMainPhase) {
    return { ok: false, error: 'Loyalty abilities can only be activated during a main phase.' };
  }

  if (state.stack.length > 0) {
    return { ok: false, error: 'Loyalty abilities can only be activated when the stack is empty.' };
  }

  if (state.pendingChoice !== null) {
    return { ok: false, error: 'Cannot activate a loyalty ability while a pending choice is open.' };
  }

  // CR 606.3: Once per turn per Planeswalker (no player has activated a loyalty ability of this permanent this turn).
  const activatedTurn = getLoyaltyActivatedTurn(inst);
  if (activatedTurn !== null && activatedTurn === state.turnNumber) {
    return {
      ok: false,
      error: `A loyalty ability of ${inst.card.name} has already been activated this turn.`,
    };
  }

  const abilities = parseLoyaltyAbilities(inst.card, inst.activeFaceIndex ?? 0);
  if (
    !Number.isInteger(abilityIndex) ||
    abilityIndex < 0 ||
    abilityIndex >= abilities.length
  ) {
    return { ok: false, error: `Invalid loyalty ability index (${abilityIndex}) for ${inst.card.name}.` };
  }

  const ability = abilities[abilityIndex];
  const currentLoyalty = getCurrentLoyalty(inst);
  let loyaltyDelta = ability.delta;

  if (ability.isX) {
    const resolvedX = xValue ?? 0;
    if (!Number.isInteger(resolvedX) || resolvedX < 0) {
      return { ok: false, error: 'X for a loyalty ability must be a non-negative integer.' };
    }
    loyaltyDelta = (ability.xSign ?? -1) * resolvedX;
  }

  // CR 606.6: A loyalty ability with a negative loyalty cost can't be activated unless the permanent has at least that many loyalty counters.
  if (loyaltyDelta < 0 && currentLoyalty < Math.abs(loyaltyDelta)) {
    return {
      ok: false,
      error: `${inst.card.name} only has ${currentLoyalty} loyalty and cannot pay ${loyaltyDelta}.`,
    };
  }

  return { ok: true, ability, loyaltyDelta };
}

/**
 * Boolean check for CR 306.5d & CR 606.3 / 606.6 legality of activating a Planeswalker loyalty ability.
 */
export function canActivateLoyaltyAbility(
  state: GameState,
  playerId: string,
  instanceId: string,
  abilityIndex: number,
  xValue?: number
): boolean {
  return validateLoyaltyActivation(state, playerId, instanceId, abilityIndex, xValue).ok;
}

/**
 * Activate a Planeswalker loyalty ability on mutable draft `state` (CR 306.5d & CR 606).
 *
 * CRITICAL CR 606.4 / Doubling Season Rule:
 * Adding or removing loyalty counters to activate a loyalty ability is a **cost**, NOT an effect.
 * Therefore, replacement effects like Doubling Season NEVER double `+N` loyalty costs!
 *
 * If paying a `-N` or `-X` loyalty cost reduces the Planeswalker to 0 loyalty, `checkPlaneswalkerSBA`
 * moves the Planeswalker to its owner's graveyard (or Command Zone if Commander) while the
 * activated ability remains on the stack (CR 113.7a).
 */
export function activateLoyaltyAbility(
  state: GameState,
  playerId: string,
  instanceId: string,
  abilityIndex: number,
  xValue?: number,
  options?: {
    targets?: TargetRef[];
    events?: string[];
    onDied?: (instanceId: string, controllerId: string, previousActiveFaceIndex?: number) => void;
  }
): LoyaltyActivationResult {
  const events: string[] = options?.events ?? [];
  const validation = validateLoyaltyActivation(state, playerId, instanceId, abilityIndex, xValue);
  if (!validation.ok || !validation.ability || validation.loyaltyDelta === undefined) {
    return { ok: false, error: validation.error, events };
  }

  const inst = state.cards[instanceId];
  const ability = validation.ability;
  const loyaltyDelta = validation.loyaltyDelta;
  const currentLoyalty = getCurrentLoyalty(inst);

  // CR 606.4 / 122.6: Paying +N loyalty is a cost (Doubling Season ignores 'cost',
  // while Vorinclex, Monstrous Raider replaces ALL counters placed by a player including costs!).
  const effectiveDelta =
    loyaltyDelta > 0
      ? applyCounterReplacements(state, instanceId, 'loyalty', loyaltyDelta, 'cost', {
          actingPlayerId: playerId,
        }).finalAmount
      : loyaltyDelta;
  const newLoyalty = currentLoyalty + effectiveDelta;
  if (newLoyalty > 0) {
    inst.counters['loyalty'] = newLoyalty;
  } else {
    delete inst.counters['loyalty'];
  }

  // Mark once-per-turn activation in internal tag metadata (never pollutes card.counters!).
  setInternalTag(inst, LOYALTY_ACTIVATED_TURN_KEY, String(state.turnNumber));

  // Attempt to compile the loyalty ability's text cleanly if it matches standard patterns.
  // Clear `name`, `cardFaces`, and `layout` so compileCard compiles `ability.text` directly
  // instead of colliding with DFC/Planeswalker staple tables or dual-face cardFaces.
  const syntheticAbilityCard: CardData = {
    ...inst.card,
    name: 'Loyalty Ability',
    typeLine: 'Sorcery',
    oracleText: ability.text,
    keywords: [],
    cardFaces: undefined,
    layout: 'normal',
  };
  const compiled = compileCard(syntheticAbilityCard);
  let compiledEffects = compiled.effects.filter((e) => e.timing === 'spell_resolution');
  // Dedicated Planeswalker loyalty ability handlers for complex replacement/multi-target/emblem/modal text
  const abLower = ability.text.toLowerCase();
  const pwNameLower = inst.card.name.trim().toLowerCase();
  const makeScriptedLoyalty = (id: string, scriptId: string) => [
    {
      id,
      timing: 'spell_resolution' as const,
      tier: 'scripted' as const,
      description: ability.text,
      actions: [{ type: 'scripted_handler' as const, scriptId }],
    },
  ];
  let forcedScripted = false;
  if (/deals\s+triple\s+that\s+damage\s+to\s+that\s+player\s+instead/.test(abLower)) {
    compiledEffects = makeScriptedLoyalty('pw_jeska_triple_combat', 'v4:jeska_triple_combat_damage');
    forcedScripted = true;
  } else if (/deals\s+x\s+damage\s+to\s+each\s+of\s+up\s+to\s+three\s+targets/.test(abLower)) {
    compiledEffects = makeScriptedLoyalty('pw_jeska_minus_x_damage', 'v4:jeska_minus_x_damage');
    forcedScripted = true;
  } else if (pwNameLower === 'ashiok, wicked manipulator') {
    if (abilityIndex === 0) {
      compiledEffects = makeScriptedLoyalty('pw_ashiok_p1', 'v4:f1_ashiok_p1');
      forcedScripted = true;
    } else if (abilityIndex === 1) {
      compiledEffects = makeScriptedLoyalty('pw_ashiok_m2', 'v4:f1_ashiok_m2');
      forcedScripted = true;
    } else if (abilityIndex === 2) {
      compiledEffects = makeScriptedLoyalty('pw_ashiok_m7', 'v4:f1_ashiok_m7');
      forcedScripted = true;
    }
  } else if (pwNameLower === 'jace, wielder of mysteries') {
    if (abilityIndex === 0) {
      compiledEffects = makeScriptedLoyalty('pw_jace_wielder_p1', 'v4:f1_jace_wielder_p1');
      forcedScripted = true;
    } else if (abilityIndex === 1) {
      compiledEffects = makeScriptedLoyalty('pw_jace_wielder_m8', 'v4:f1_jace_wielder_m8');
      forcedScripted = true;
    }
  } else if (pwNameLower === 'karn, scion of urza') {
    if (abilityIndex === 0) {
      compiledEffects = makeScriptedLoyalty('pw_karn_p1', 'v4:f1_karn_p1');
      forcedScripted = true;
    } else if (abilityIndex === 1) {
      compiledEffects = makeScriptedLoyalty('pw_karn_m1', 'v4:f1_karn_m1');
      forcedScripted = true;
    } else if (abilityIndex === 2) {
      compiledEffects = makeScriptedLoyalty('pw_karn_m2', 'v4:f1_karn_m2');
      forcedScripted = true;
    }
  } else if (pwNameLower === 'oko, thief of crowns') {
    if (abilityIndex === 0) {
      compiledEffects = makeScriptedLoyalty('pw_oko_p2', 'v4:f1_oko_p2');
      forcedScripted = true;
    } else if (abilityIndex === 1) {
      compiledEffects = makeScriptedLoyalty('pw_oko_p1', 'v4:f1_oko_p1');
      forcedScripted = true;
    } else if (abilityIndex === 2) {
      compiledEffects = makeScriptedLoyalty('pw_oko_m5', 'v4:f1_oko_m5');
      forcedScripted = true;
    }
  } else if (pwNameLower === 'tamiyo, the moon sage') {
    if (abilityIndex === 0) {
      compiledEffects = makeScriptedLoyalty('pw_tamiyo_p1', 'v4:f1_tamiyo_p1');
      forcedScripted = true;
    } else if (abilityIndex === 1) {
      compiledEffects = makeScriptedLoyalty('pw_tamiyo_m2', 'v4:f1_tamiyo_m2');
      forcedScripted = true;
    } else if (abilityIndex === 2) {
      compiledEffects = makeScriptedLoyalty('pw_tamiyo_m8', 'v4:f1_tamiyo_m8');
      forcedScripted = true;
    }
  } else if (pwNameLower === 'tasha, the witch queen') {
    if (abilityIndex === 0) {
      compiledEffects = makeScriptedLoyalty('pw_tasha_p1', 'v4:f1_tasha_p1');
      forcedScripted = true;
    } else if (abilityIndex === 1) {
      compiledEffects = makeScriptedLoyalty('pw_tasha_m3', 'v4:f1_tasha_m3');
      forcedScripted = true;
    }
  } else if (pwNameLower === 'dihada, binder of wills') {
    if (abilityIndex === 0) {
      compiledEffects = makeScriptedLoyalty('pw_dihada_p2', 'v4:f3_dihada_p2');
      forcedScripted = true;
    } else if (abilityIndex === 1) {
      compiledEffects = makeScriptedLoyalty('pw_dihada_m3', 'v4:f3_dihada_m3');
      forcedScripted = true;
    } else if (abilityIndex === 2) {
      compiledEffects = makeScriptedLoyalty('pw_dihada_m11', 'v4:f3_dihada_m11');
      forcedScripted = true;
    }
  } else if (pwNameLower === "elspeth, sun's champion") {
    if (abilityIndex === 0) {
      compiledEffects = makeScriptedLoyalty('pw_elspeth_suns_p1', 'v4:f3_elspeth_suns_p1');
      forcedScripted = true;
    } else if (abilityIndex === 1) {
      compiledEffects = makeScriptedLoyalty('pw_elspeth_suns_m3', 'v4:elspeth_m3_wipe4');
      forcedScripted = true;
    } else if (abilityIndex === 2) {
      compiledEffects = makeScriptedLoyalty('pw_elspeth_suns_m7', 'v4:f3_elspeth_suns_m7');
      forcedScripted = true;
    }
  }
  const hasAutomatedEffects =
    compiledEffects.length > 0 &&
    !compiledEffects.every((e) => e.actions.every((a) => a.type === 'manual_fallback'));

  const resolvedCostLabel = ability.isX
    ? `${(ability.xSign ?? -1) === 1 ? '+' : '-'}${xValue ?? 0}`
    : ability.rawCost;

  const stackItem: StackItem = {
    id: `stk_${state.actionSequence}_${state.stack.length + 1}_${inst.instanceId}_loyalty_${abilityIndex}`,
    kind: 'activated_ability',
    sourceInstanceId: inst.instanceId,
    controllerId: playerId,
    cardName: inst.card.name,
    card: inst.card,
    abilityText: `${resolvedCostLabel}: ${ability.text}`,
    targets: options?.targets ? options.targets.map((t) => ({ ...t })) : [],
    xValue: ability.isX ? (xValue ?? 0) : undefined,
    automationTier: forcedScripted ? 'scripted' : hasAutomatedEffects ? compiled.tier : 'manual',
    compiledEffects: hasAutomatedEffects ? compiledEffects : undefined,
    requiresManualResolution: !hasAutomatedEffects,
    createdAtTurn: state.turnNumber,
  };

  state.stack.push(stackItem);
  state.passedPriorityPlayerIds = [];

  const player = state.players.find((p) => p.id === playerId);
  const msg = `${player?.name ?? playerId} activates ${inst.card.name}'s ${resolvedCostLabel} loyalty ability (loyalty: ${newLoyalty}).`;
  events.push(msg);
  appendLog(state, 'ability', msg, {
    actorPlayerId: playerId,
    cardName: inst.card.name,
    instanceId: inst.instanceId,
  });

  // CR 704.3 & 704.5i: If paying a -N/-X cost brought loyalty to 0, SBA immediately moves
  // the Planeswalker to its owner's graveyard while the ability remains on the stack (CR 113.7a).
  checkPlaneswalkerSBA(state, events, options?.onDied);

  return {
    ok: true,
    stackItem,
    newLoyalty,
    events,
  };
}

/**
 * State-Based Action check for Planeswalkers (CR 704.5i):
 * Any phased-in Planeswalker on the battlefield with 0 loyalty is put into its owner's graveyard
 * (or Command Zone if it is a Commander). Indestructible does NOT prevent this SBA.
 * Returns the list of Planeswalker instanceIds removed from the battlefield.
 */
export function checkPlaneswalkerSBA(
  state: GameState,
  events?: string[],
  onDied?: (instanceId: string, controllerId: string, previousActiveFaceIndex?: number) => void
): string[] {
  const removedIds: string[] = [];
  const bfSnapshot = [...state.zones.battlefield];

  for (const id of bfSnapshot) {
    const inst = state.cards[id];
    if (!inst || inst.zone !== 'battlefield') continue;
    if (!isActivePlaneswalker(inst)) continue;
    if (isCardPhasedOut(inst)) continue;

    if (getCurrentLoyalty(inst) <= 0) {
      const msg = `${inst.card.name} is put into its owner's graveyard (0 loyalty).`;
      events?.push(msg);
      appendLog(state, 'zone', msg, {
        actorPlayerId: inst.ownerId,
        cardName: inst.card.name,
        instanceId: id,
      });
      moveCardToZone(state, id, 'graveyard', { events, onDied });
      removedIds.push(id);
    }
  }

  return removedIds;
}

/**
 * Deal `amount` damage to a Planeswalker on the battlefield (CR 120.3c):
 * Removes `amount` loyalty counters (clamped to 0) and runs `checkPlaneswalkerSBA`.
 */
export function damagePlaneswalker(
  state: GameState,
  instanceId: string,
  amount: number,
  events?: string[],
  onDied?: (instanceId: string, controllerId: string, previousActiveFaceIndex?: number) => void
): DamagePlaneswalkerResult {
  const outEvents = events ?? [];
  const inst = state.cards[instanceId];
  if (!inst || inst.zone !== 'battlefield' || !isActivePlaneswalker(inst) || isCardPhasedOut(inst)) {
    return {
      damaged: false,
      previousLoyalty: inst ? getCurrentLoyalty(inst) : 0,
      newLoyalty: inst ? getCurrentLoyalty(inst) : 0,
      removed: 0,
      sentToGraveyard: false,
      events: outEvents,
    };
  }

  const dmg = Math.floor(amount);
  const previousLoyalty = getCurrentLoyalty(inst);
  if (!Number.isFinite(dmg) || dmg <= 0) {
    return {
      damaged: false,
      previousLoyalty,
      newLoyalty: previousLoyalty,
      removed: 0,
      sentToGraveyard: false,
      events: outEvents,
    };
  }

  const newLoyalty = Math.max(0, previousLoyalty - dmg);
  const removed = previousLoyalty - newLoyalty;

  if (newLoyalty > 0) {
    inst.counters['loyalty'] = newLoyalty;
  } else {
    delete inst.counters['loyalty'];
  }

  const msg = `${inst.card.name} takes ${dmg} damage and loses ${removed} loyalty counter(s) (loyalty: ${newLoyalty}).`;
  outEvents.push(msg);
  appendLog(state, 'damage', msg, {
    actorPlayerId: inst.controllerId,
    cardName: inst.card.name,
    instanceId,
  });

  const sbaRemoved = checkPlaneswalkerSBA(state, outEvents, onDied);

  return {
    damaged: true,
    previousLoyalty,
    newLoyalty,
    removed,
    sentToGraveyard: sbaRemoved.includes(instanceId),
    events: outEvents,
  };
}
