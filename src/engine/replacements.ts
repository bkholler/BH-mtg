import type { CardData, CardInstance, GameState, ManaColor, PlayerState, ZoneType } from '@/types';
import { hasActiveLayerEffects } from './cardUtils';
import {
  evaluateContinuousEffects,
  parseCardTypeLine,
  type ComputedCardCharacteristics,
} from './layers';

/**
 * Deterministic MTG Comprehensive Rules 614 (Replacement Effects) & 615 (Prevention Effects) Engine.
 *
 * Pure, side-effect-free evaluators with zero React/DOM/Firebase/Math.random dependencies.
 * Integrates with CR 613 `evaluateContinuousEffects` so phased-out permanents and creatures whose
 * abilities were removed (e.g. by Humility / Dress Down) properly cease generating replacement effects.
 */

export interface ExtraTokenSpec {
  controllerId: string;
  name: string;
  count: number;
  power: number;
  toughness: number;
  colors: ManaColor[];
  typeLine: string;
  source: string;
}

export interface TokenReplacementResult {
  finalCount: number;
  appliedSources: string[];
  extraTokens?: ExtraTokenSpec[];
}

export interface CounterReplacementResult {
  finalAmount: number;
  appliedSources: string[];
}

export interface ZoneChangeReplacementResult {
  finalZone: ZoneType;
  appliedSource?: string;
  libraryPosition?: 'top' | 'bottom' | 'shuffle';
  voidCounter?: boolean;
  extraTokens?: ExtraTokenSpec[];
}

export interface DamageReplacementResult {
  finalAmount: number;
  prevented: boolean;
  appliedSources: string[];
  /** If set (e.g. Ancient Adamantoise), damage is redirected to this creature on the battlefield. */
  redirectToCreatureId?: string;
  /** If set (Vigor), prevented damage is converted into this many +1/+1 counters on `vigorTargetId`. */
  vigorTargetId?: string;
  vigorCounterCount?: number;
  /** Populated when Deflecting Palm prevents damage and reflects that much damage to the source's controller. */
  reflectedDamage?: {
    amount: number;
    targetPlayerId: string;
    controllerId: string;
    sourceName: string;
    sourceInstanceId?: string | null;
  };
}

export interface LifeChangeReplacementResult {
  finalDelta: number;
  blocked: boolean;
  appliedSources: string[];
}

export interface EnteredTappedEvaluation {
  entersTapped: boolean;
  appliedSources: string[];
  hasAmuletOfVigor: boolean;
  amuletOfVigorCount: number;
}

const PHASED_OUT_RE = /phased_out/i;

/**
 * Helper to check truthy note flag tokens separated by `|`, `;`, `,`, or whitespace,
 * strictly rejecting explicit falsy values (`:0`, `=0`, `:false`, `=false`, `:no`, `=no`).
 */
function hasTruthyNoteFlag(notes: string | undefined, flagNames: readonly string[]): boolean {
  if (typeof notes !== 'string' || notes.length === 0) return false;
  const lowerNotes = notes.toLowerCase();
  let anyCandidate = false;
  for (let i = 0; i < flagNames.length; i++) {
    if (lowerNotes.includes(flagNames[i])) {
      anyCandidate = true;
      break;
    }
  }
  if (!anyCandidate) return false;
  const tokens = lowerNotes.split(/[|;,\s]+/);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    for (let j = 0; j < flagNames.length; j++) {
      const flag = flagNames[j];
      if (token === flag) return true;
      if (token.startsWith(flag)) {
        const sep = token.charCodeAt(flag.length);
        if (sep === 58 /* : */ || sep === 61 /* = */) {
          const val = token.slice(flag.length + 1);
          if (val !== '0' && val !== 'false' && val !== 'no') return true;
        }
      }
    }
  }
  return false;
}

function getNumericNoteFlag(notes: string | undefined, flagNames: readonly string[]): number | null {
  if (typeof notes !== 'string' || notes.length === 0) return null;
  const lowerNotes = notes.toLowerCase();
  let anyCandidate = false;
  for (let i = 0; i < flagNames.length; i++) {
    if (lowerNotes.includes(flagNames[i])) {
      anyCandidate = true;
      break;
    }
  }
  if (!anyCandidate) return null;
  const tokens = lowerNotes.split(/[|;,\s]+/);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    for (let j = 0; j < flagNames.length; j++) {
      const flag = flagNames[j];
      if (token.startsWith(flag)) {
        const sep = token.charCodeAt(flag.length);
        if (sep === 58 /* : */ || sep === 61 /* = */) {
          const parsed = parseInt(token.slice(flag.length + 1), 10);
          if (!Number.isNaN(parsed)) return parsed;
        }
      }
    }
  }
  return null;
}

const PHASED_OUT_FLAGS = ['__phased_out', 'phased_out'] as const;

/**
 * Helper supporting Teferi's Protection & Phasing (CR 702.26).
 * Compatible with `sba.ts`/`mechanics.ts` internal tags (`__phased_out:direct` / `__phased_out:indirect`),
 * plain notes flags, counters, and boolean `phasedOut` property.
 * Phased-out permanents are treated as though they do not exist without triggering LTB/ETB.
 */
export function isPhasedOut(instance: CardInstance): boolean {
  const extended = instance as CardInstance & { phasedOut?: boolean };
  if (extended.phasedOut === true) return true;
  if (instance.counters) {
    if ((instance.counters['__phased_out'] ?? 0) > 0) return true;
    if ((instance.counters['phased_out'] ?? 0) > 0) return true;
  }
  const notes = instance.notes;
  if (!notes || !PHASED_OUT_RE.test(notes)) return false;
  return hasTruthyNoteFlag(notes, PHASED_OUT_FLAGS);
}

const TEFERIS_PROTECTION_FLAGS = [
  '__teferis_protection',
  '__teferis_protection_active',
  '____teferis_protection',
  'teferis_protection',
] as const;

const FOG_TURN_FLAGS = ['__fog_turn', '__prevent_combat_damage_turn'] as const;
const FOG_BOOL_FLAGS = ['__fog', '__prevent_combat_damage'] as const;

/**
 * Check whether `playerId` currently has Teferi's Protection active
 * ("Until your next turn, your life total can't change and you gain protection from everything.").
 */
export function hasTeferisProtection(state: GameState, playerId: string): boolean {
  const player = state.players.find((p) => p.id === playerId) as
    | (PlayerState & {
        teferisProtection?: boolean;
        teferisProtectionActive?: boolean;
        protectedFromEverything?: boolean;
        lifeTotalCantChange?: boolean;
      })
    | undefined;

  if (player) {
    if (
      player.teferisProtection === true ||
      player.teferisProtectionActive === true ||
      player.protectedFromEverything === true
    ) {
      return true;
    }
  }

  // Also check exile / battlefield / command markers stamped by Teferi's Protection resolution
  const cards = state.cards;
  for (const id in cards) {
    const inst = cards[id];
    if (inst.ownerId !== playerId && inst.controllerId !== playerId) continue;
    const ctrs = inst.counters;
    if (ctrs) {
      if ((ctrs['__teferis_protection'] ?? 0) > 0 || (ctrs['__teferis_protection_active'] ?? 0) > 0) {
        return true;
      }
      if ((ctrs['__active'] ?? 0) > 0 && inst.card.name.trim().toLowerCase() === "teferi's protection") {
        return true;
      }
    }
    const notes = inst.notes;
    if (notes && notes.toLowerCase().includes('teferis_protection')) {
      if (hasTruthyNoteFlag(notes, TEFERIS_PROTECTION_FLAGS)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Check whether `playerId` currently has Protection from Everything (CR 702.16e) —
 * from either Teferi's Protection or The One Ring ("until your next turn, you have protection from everything").
 * Note: Protection from everything prevents ALL damage (CR 702.16e) and targeting,
 * while ONLY Teferi's Protection additionally prevents life loss/gain (life total can't change).
 */
export function hasProtectionFromEverything(
  state: GameState,
  playerId: string
): { active: boolean; source: string | null } {
  if (hasTeferisProtection(state, playerId)) {
    return { active: true, source: "Teferi's Protection" };
  }

  const targetLower = playerId.toLowerCase();
  const cards = state.cards;
  for (const id in cards) {
    const inst = cards[id];
    const notes = inst.notes;
    if (!notes) continue;
    const lowerNotes = notes.toLowerCase();
    if (!lowerNotes.includes('protection_from_everything_until_next_turn:')) continue;
    const tokens = lowerNotes.split(/[|;,\s]+/);
    for (let ti = 0; ti < tokens.length; ti++) {
      const token = tokens[ti];
      if (!token) continue;
      let val: string | null = null;
      if (token.startsWith('__protection_from_everything_until_next_turn:')) {
        val = token.slice('__protection_from_everything_until_next_turn:'.length);
      } else if (token.startsWith('protection_from_everything_until_next_turn:')) {
        val = token.slice('protection_from_everything_until_next_turn:'.length);
      }
      if (
        val !== null &&
        (val === targetLower || (val === '1' && inst.controllerId.toLowerCase() === targetLower))
      ) {
        return { active: true, source: inst.card.name };
      }
    }
  }

  return { active: false, source: null };
}

/**
 * CR 615: Check and consume an active Deflecting Palm one-shot prevention shield for `targetPlayerId`
 * on `state.turnNumber` matching `sourceInstanceId` (or wildcard `any`).
 * Returns reflection payload if prevented, else `null`.
 */
function consumeDeflectingPalmShield(
  state: GameState,
  sourceInstanceId: string | null,
  targetPlayerId: string,
  amount: number
): DamageReplacementResult | null {
  if (amount <= 0) return null;
  const turnStr = String(state.turnNumber);
  const cards = state.cards;
  for (const id in cards) {
    const inst = cards[id];
    const notes = inst.notes;
    if (!notes || !notes.includes('__deflecting_palm:')) continue;
    // Tag format: `__deflecting_palm:<turn>@<protectedPlayerId>@<chosenSourceIdOrAny>`
    const parts = notes.split(/\s*\|\s*/);
    let matchedIdx = -1;
    for (let i = 0; i < parts.length; i++) {
      const tok = parts[i].trim();
      if (!tok.startsWith('__deflecting_palm:')) continue;
      const payload = tok.slice('__deflecting_palm:'.length);
      const [tStr, protPlayerId, chosenSrcId] = payload.split('@');
      if (tStr !== turnStr || protPlayerId !== targetPlayerId) continue;
      if (chosenSrcId && chosenSrcId !== 'any' && chosenSrcId !== sourceInstanceId) {
        continue;
      }
      matchedIdx = i;
      break;
    }
    if (matchedIdx !== -1) {
      // Consume one-shot shield immediately so only "The next time" is prevented
      parts.splice(matchedIdx, 1);
      inst.notes = parts.filter(Boolean).join(' | ') || undefined;
      const srcInst = sourceInstanceId ? state.cards[sourceInstanceId] : undefined;
      const reflectTargetId =
        srcInst?.controllerId ??
        state.players.find((p) => p.id !== targetPlayerId && !p.eliminated)?.id ??
        targetPlayerId;
      return {
        finalAmount: 0,
        prevented: true,
        appliedSources: [inst.card.name || 'Deflecting Palm'],
        reflectedDamage: {
          amount,
          targetPlayerId: reflectTargetId,
          controllerId: targetPlayerId,
          sourceName: inst.card.name || 'Deflecting Palm',
          sourceInstanceId: inst.instanceId,
        },
      };
    }
  }
  return null;
}

/**
 * Check whether a combat-damage prevention effect (e.g. Fog, Constant Mists) is active this turn.
 */
export function getActiveCombatFogSource(state: GameState): string | null {
  const extended = state as GameState & {
    preventCombatDamageThisTurn?: boolean;
    combatDamagePrevented?: boolean;
    combatDamagePreventedSource?: string;
  };
  if (extended.preventCombatDamageThisTurn === true || extended.combatDamagePrevented === true) {
    return extended.combatDamagePreventedSource ?? 'Fog';
  }

  const cards = state.cards;
  const turn = state.turnNumber;
  for (const id in cards) {
    const inst = cards[id];
    const ctrs = inst.counters;
    if (
      ctrs &&
      (ctrs['__fog_turn'] === turn || ctrs['__prevent_combat_damage_turn'] === turn)
    ) {
      return inst.card.name;
    }
    const notes = inst.notes;
    if (notes) {
      const lowerNotes = notes.toLowerCase();
      if (lowerNotes.includes('__fog') || lowerNotes.includes('__prevent_combat_damage')) {
        const noteFogTurn = getNumericNoteFlag(notes, FOG_TURN_FLAGS);
        if (noteFogTurn === turn || hasTruthyNoteFlag(notes, FOG_BOOL_FLAGS)) {
          return inst.card.name;
        }
      }
    }
  }

  return null;
}

/**
 * Check whether an unpreventable-damage static effect (e.g. Leyline of Punishment, Questing Beast) is active.
 */
function isDamageUnpreventable(
  state: GameState,
  computed: Record<string, ComputedCardCharacteristics>,
  isCombat = false
): boolean {
  const extended = state as GameState & { damageCantBePreventedThisTurn?: boolean };
  if (extended.damageCantBePreventedThisTurn === true) return true;

  for (const bfId of state.zones.battlefield) {
    const inst = state.cards[bfId];
    const c = computed[bfId];
    if (!inst || !c || inst.faceDown || isPhasedOut(inst) || c.abilitiesRemoved) continue;
    const lower = (c.activeName !== undefined ? c.activeName : inst.card.name).trim().toLowerCase();
    if (lower === 'leyline of punishment') return true;
    if (isCombat && (lower === 'frenzied baloth' || lower === 'questing beast')) return true;
  }
  return false;
}

/** Return active battlefield permanents (not phased out, face-up, abilities not removed by Layer 4/6). */
function getActiveBattlefieldPermanents(
  state: GameState,
  computed: Record<string, ComputedCardCharacteristics>
): Array<{ inst: CardInstance; comp: ComputedCardCharacteristics; lowerName: string }> {
  const result: Array<{ inst: CardInstance; comp: ComputedCardCharacteristics; lowerName: string }> =
    [];
  for (const bfId of state.zones.battlefield) {
    const inst = state.cards[bfId];
    const comp = computed[bfId];
    if (!inst || !comp || inst.faceDown || isPhasedOut(inst) || comp.abilitiesRemoved) continue;
    const lowerName = (comp.activeName !== undefined ? comp.activeName : inst.card.name).trim().toLowerCase();
    if (!lowerName) continue;
    result.push({ inst, comp, lowerName });
  }
  return result;
}

/**
 * CR 614 Token Creation Replacements:
 * - Doubling Season (2x, controller)
 * - Parallel Lives (2x, controller)
 * - Anointed Procession (2x, controller)
 * - Mondrak, Glory Dominus (2x, controller)
 * - Ojer Taq, Deepest Foundation (3x creature tokens ONLY, controller)
 * - Primal Vigor (2x, ALL players!)
 * - Chatterfang, Squirrel General (plus that many 1/1 green Squirrel creature tokens, controller)
 *
 * Multipliers stack multiplicatively (two doublers = 4x, doubler + tripler = 6x).
 */
const TOKEN_REPLACEMENT_NAMES = new Set([
  'doubling season',
  'parallel lives',
  'anointed procession',
  'mondrak, glory dominus',
  'primal vigor',
  'ojer taq, deepest foundation',
  'chatterfang, squirrel general',
]);

const COUNTER_REPLACEMENT_NAMES = new Set([
  'doubling season',
  'vorinclex, monstrous raider',
  'hardened scales',
  'branching evolution',
  'corpsejack menace',
  'primal vigor',
  'pir, imaginative rascal',
  'winding constrictor',
  'solemnity',
]);

const SOLEMNITY_ONLY_NAMES = new Set(['solemnity']);
const PLAYER_COUNTER_REPLACEMENT_NAMES = new Set(['solemnity', 'vorinclex, monstrous raider']);

const ZONE_REPLACEMENT_BF_NAMES = new Set([
  'rest in peace',
  'leyline of the void',
  'dauthi voidwalker',
  'kalitas, traitor of ghet',
  'vren, the relentless',
  'wheel of sun and moon',
]);

const DAMAGE_REPLACEMENT_BF_NAMES = new Set([
  'leyline of punishment',
  'frenzied baloth',
  'questing beast',
  'glacial chasm',
  'solitary confinement',
  'fiery emancipation',
  'city on fire',
  'furnace of rath',
  'dictate of the twin gods',
  'gratuitous violence',
  'solphim, mayhem dominus',
  'torbran, thane of red fell',
  'ancient adamantoise',
  'vigor',
]);

const LIFE_REPLACEMENT_BF_NAMES = new Set([
  'platinum emperion',
  'erebos, god of the dead',
  'sulfuric vortex',
  'leyline of punishment',
  'rhox faithmender',
  'boon reflection',
  "alhammarret's archive",
]);

const ENTERED_TAPPED_BF_NAMES = new Set([
  'amulet of vigor',
  'blood moon',
  'magus of the moon',
  'harbinger of the seas',
  'blind obedience',
  'kismet',
  'frozen aether',
  'loxodon gatekeeper',
  'authority of the consuls',
  'thalia, heretic cathar',
  'root maze',
  'mycosynth lattice',
  'ashaya, soul of the wild',
]);

function battlefieldHasAnyNamed(state: GameState, names: ReadonlySet<string>): boolean {
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const inst = cards[bf[i]];
    if (!inst || inst.faceDown || isPhasedOut(inst)) continue;
    const activeName =
      inst.activeFaceIndex !== undefined && inst.card.cardFaces?.[inst.activeFaceIndex]?.name
        ? inst.card.cardFaces[inst.activeFaceIndex].name
        : inst.card.name;
    if (names.has(activeName.trim().toLowerCase())) return true;
  }
  return false;
}

export function applyTokenReplacements(
  state: GameState,
  controllerId: string,
  baseCount: number,
  options?: { isCreatureToken?: boolean }
): TokenReplacementResult {
  if (baseCount <= 0) {
    return { finalCount: 0, appliedSources: [] };
  }
  if (!battlefieldHasAnyNamed(state, TOKEN_REPLACEMENT_NAMES)) {
    return { finalCount: baseCount, appliedSources: [] };
  }

  const isCreatureToken = options?.isCreatureToken ?? true;
  const computed = evaluateContinuousEffects(state, { battlefieldOnly: true });
  const activePerms = getActiveBattlefieldPermanents(state, computed);

  let allTokenMultiplier = 1;
  let creatureTokenMultiplier = 1;
  let chatterfangCount = 0;
  const appliedSources: string[] = [];

  for (const { inst, lowerName } of activePerms) {
    const isOwn = inst.controllerId === controllerId;

    if (
      isOwn &&
      (lowerName === 'doubling season' ||
        lowerName === 'parallel lives' ||
        lowerName === 'anointed procession' ||
        lowerName === 'mondrak, glory dominus')
    ) {
      allTokenMultiplier *= 2;
      appliedSources.push(inst.card.name);
      continue;
    }

    if (lowerName === 'primal vigor') {
      // Primal Vigor affects ALL players!
      allTokenMultiplier *= 2;
      appliedSources.push(inst.card.name);
      continue;
    }

    if (isOwn && lowerName === 'ojer taq, deepest foundation') {
      creatureTokenMultiplier *= 3;
      if (isCreatureToken) {
        appliedSources.push(inst.card.name);
      }
      continue;
    }

    if (isOwn && lowerName === 'chatterfang, squirrel general') {
      chatterfangCount += 1;
      appliedSources.push(inst.card.name);
    }
  }

  // If Chatterfang adds Squirrel creature tokens when creating a noncreature token (e.g. Treasure),
  // optimal CR 616.1 ordering applies Chatterfang BEFORE Ojer Taq so Ojer Taq triples the Squirrels!
  if (!isCreatureToken && chatterfangCount > 0 && creatureTokenMultiplier > 1) {
    for (const { inst, lowerName } of activePerms) {
      if (inst.controllerId === controllerId && lowerName === 'ojer taq, deepest foundation') {
        appliedSources.push(inst.card.name);
      }
    }
  }

  const primaryMultiplier = isCreatureToken
    ? allTokenMultiplier * creatureTokenMultiplier
    : allTokenMultiplier;
  const finalCount = baseCount * primaryMultiplier;

  if (chatterfangCount > 0) {
    // Under optimal CR 616.1 ordering, apply Chatterfang(s) first, then all-token multipliers,
    // then creature-token multipliers (Squirrels are always creature tokens!).
    let squirrelBase = 0;
    for (let i = 0; i < chatterfangCount; i++) {
      squirrelBase += baseCount + squirrelBase;
    }
    const squirrelCount = squirrelBase * allTokenMultiplier * creatureTokenMultiplier;

    return {
      finalCount,
      appliedSources,
      extraTokens: [
        {
          controllerId,
          name: 'Squirrel',
          count: squirrelCount,
          power: 1,
          toughness: 1,
          colors: ['G'],
          typeLine: 'Token Creature — Squirrel',
          source: 'Chatterfang, Squirrel General',
        },
      ],
    };
  }

  return { finalCount, appliedSources };
}

/**
 * CR 101.2: Returns true iff an active (face-up, non-phased-out, abilities-not-removed) Solemnity
 * is currently on the battlefield ("Players can't get counters.").
 */
export function isSolemnityBlockingPlayers(state: GameState): boolean {
  if (!battlefieldHasAnyNamed(state, SOLEMNITY_ONLY_NAMES)) {
    return false;
  }
  const computed = evaluateContinuousEffects(state, { battlefieldOnly: true });
  const activePerms = getActiveBattlefieldPermanents(state, computed);
  for (const { lowerName } of activePerms) {
    if (lowerName === 'solemnity') return true;
  }
  return false;
}

/**
 * CR 614 Player Counter Placement Replacements (poison, energy, experience, rad, ticket, etc.):
 * - Solemnity: "Players can't get counters." (CR 101.2 overrides all placement/doubling effects!)
 * - Vorinclex, Monstrous Raider: 2x when you put counters on a player, floor(N/2) when an opponent does.
 */
export function applyPlayerCounterReplacements(
  state: GameState,
  _targetPlayerId: string,
  _counterType: string,
  baseAmount: number,
  options?: { actingPlayerId?: string }
): CounterReplacementResult {
  if (baseAmount <= 0) {
    return { finalAmount: baseAmount, appliedSources: [] };
  }
  if (!battlefieldHasAnyNamed(state, PLAYER_COUNTER_REPLACEMENT_NAMES)) {
    return { finalAmount: baseAmount, appliedSources: [] };
  }

  const computed = evaluateContinuousEffects(state, { battlefieldOnly: true });
  const activePerms = getActiveBattlefieldPermanents(state, computed);

  for (const { inst, lowerName } of activePerms) {
    if (lowerName === 'solemnity') {
      return { finalAmount: 0, appliedSources: [inst.card.name] };
    }
  }

  const actingPlayerId = options?.actingPlayerId;
  let finalAmount = baseAmount;
  const appliedSources: string[] = [];
  for (const { inst, lowerName } of activePerms) {
    if (lowerName === 'vorinclex, monstrous raider') {
      if (actingPlayerId && inst.controllerId === actingPlayerId) {
        finalAmount *= 2;
        appliedSources.push(inst.card.name);
      } else if (actingPlayerId && inst.controllerId !== actingPlayerId) {
        finalAmount = Math.floor(finalAmount / 2);
        appliedSources.push(inst.card.name);
      }
    }
  }

  return { finalAmount, appliedSources };
}

/**
 * CR 614 Counter Placement Replacements:
 * - Doubling Season: 2x counters placed by an 'effect' or 'etb' on permanents you control.
 *   CRITICAL MTG RULE: NEVER doubles counters paid as an activation 'cost' (e.g. Planeswalker +1)!
 * - Vorinclex, Monstrous Raider: 2x when you put counters (including 'cost', 'etb', 'effect'!),
 *   and Math.floor(amount / 2) when an opponent puts counters!
 * - Hardened Scales: +1 on +1/+1 counters on creatures you control.
 * - Branching Evolution: 2x on +1/+1 counters on creatures you control.
 * - Corpsejack Menace: 2x on +1/+1 counters on creatures you control.
 * - Pir, Imaginative Rascal: +1 on ANY counter type on permanents you control.
 * - Winding Constrictor: +1 on ANY counter type on artifacts or creatures you control.
 * - Primal Vigor: 2x on +1/+1 counters on ANY player's creatures!
 *
 * CR 616.1 Ordering: The affected permanent's controller chooses order (maximize beneficial counters:
 * +1 additives before 2x doublers before opposing halving; minimize harmful -1/-1 counters).
 */
export function applyCounterReplacements(
  state: GameState,
  targetInstanceId: string,
  counterType: string,
  baseAmount: number,
  sourceKind: 'effect' | 'cost' | 'etb',
  options?: { actingPlayerId?: string }
): CounterReplacementResult {
  if (baseAmount <= 0) {
    return { finalAmount: baseAmount, appliedSources: [] };
  }

  const target = state.cards[targetInstanceId];
  if (!target) {
    return { finalAmount: baseAmount, appliedSources: [] };
  }
  if (!battlefieldHasAnyNamed(state, COUNTER_REPLACEMENT_NAMES)) {
    return { finalAmount: baseAmount, appliedSources: [] };
  }

  const computed = evaluateContinuousEffects(state, {
    battlefieldOnly: true,
    includeInstanceIds: [targetInstanceId],
  });
  const targetComp = computed[targetInstanceId];
  const targetControllerId = target.controllerId;
  const actingPlayerId = options?.actingPlayerId ?? targetControllerId;

  const normalizedType = counterType.trim().toLowerCase();
  const isPlusOneCounter = normalizedType === '+1/+1';
  const isMinusOneCounter = normalizedType === '-1/-1';

  const targetIsCreature =
    targetComp?.isCreature ?? parseCardTypeLine(target.card).cardTypes.includes('Creature');
  const targetIsArtifact =
    targetComp?.isArtifact ?? parseCardTypeLine(target.card).cardTypes.includes('Artifact');
  const targetIsEnchantment =
    targetComp?.isEnchantment ?? parseCardTypeLine(target.card).cardTypes.includes('Enchantment');
  const targetIsLand =
    targetComp?.isLand ?? parseCardTypeLine(target.card).cardTypes.includes('Land');

  const activePerms = getActiveBattlefieldPermanents(state, computed);

  // Solemnity: "Counters can't be put on artifacts, creatures, enchantments, or lands."
  // (CR 101.2: "can't" overrides counter placement replacements! Note: Planeswalkers are unaffected.)
  if (targetIsArtifact || targetIsCreature || targetIsEnchantment || targetIsLand) {
    for (const { inst, lowerName } of activePerms) {
      if (lowerName === 'solemnity') {
        return { finalAmount: 0, appliedSources: [inst.card.name] };
      }
    }
  }

  const additives: string[] = [];
  const doublers: string[] = [];
  const halvers: string[] = [];

  for (const { inst, lowerName } of activePerms) {
    const controlsTarget = inst.controllerId === targetControllerId;
    const isActor = inst.controllerId === actingPlayerId;

    // Doubling Season: ONLY 'effect' and 'etb' — NEVER 'cost'!
    if (lowerName === 'doubling season') {
      if (controlsTarget && (sourceKind === 'effect' || sourceKind === 'etb')) {
        doublers.push(inst.card.name);
      }
      continue;
    }

    // Vorinclex, Monstrous Raider: applies to 'effect', 'etb', AND 'cost' (Planeswalker +N!)
    if (lowerName === 'vorinclex, monstrous raider') {
      if (isActor) {
        doublers.push(inst.card.name);
      } else {
        halvers.push(inst.card.name);
      }
      continue;
    }

    // Hardened Scales: +1 on +1/+1 counters on creatures you control
    if (lowerName === 'hardened scales') {
      if (controlsTarget && targetIsCreature && isPlusOneCounter) {
        additives.push(inst.card.name);
      }
      continue;
    }

    // Branching Evolution / Corpsejack Menace: 2x on +1/+1 counters on creatures you control
    if (lowerName === 'branching evolution' || lowerName === 'corpsejack menace') {
      if (controlsTarget && targetIsCreature && isPlusOneCounter) {
        doublers.push(inst.card.name);
      }
      continue;
    }

    // Primal Vigor: 2x on +1/+1 counters on ANY creature (all players!)
    if (lowerName === 'primal vigor') {
      if (targetIsCreature && isPlusOneCounter) {
        doublers.push(inst.card.name);
      }
      continue;
    }

    // Pir, Imaginative Rascal: +1 on ANY counter type on permanents you control
    if (lowerName === 'pir, imaginative rascal') {
      if (controlsTarget) {
        additives.push(inst.card.name);
      }
      continue;
    }

    // Winding Constrictor: +1 on ANY counter type on artifacts or creatures you control
    if (lowerName === 'winding constrictor') {
      if (controlsTarget && (targetIsCreature || targetIsArtifact)) {
        additives.push(inst.card.name);
      }
    }
  }

  // Exact CR 616.1 optimal ordering via polynomial-time dynamic programming over (a, d, h).
  // Since every step (+1, *2, floor(/2), and 0 -> 0 stop) is monotonically non-decreasing in amount,
  // DP over (additivesUsed, doublersUsed, halversUsed) is globally optimal for BOTH maximize (beneficial)
  // and minimize (-1/-1 counters). E.g. base=2 + Hardened Scales + opposing Vorinclex -> floor(2/2)+1 = 2!
  const A = additives.length;
  const D = doublers.length;
  const H = halvers.length;

  if (H === 0) {
    let amount = baseAmount;
    const appliedSources: string[] = [];
    const sequence = isMinusOneCounter
      ? [
          ...doublers.map((src) => ({ kind: 'd' as const, src })),
          ...additives.map((src) => ({ kind: 'a' as const, src })),
        ]
      : [
          ...additives.map((src) => ({ kind: 'a' as const, src })),
          ...doublers.map((src) => ({ kind: 'd' as const, src })),
        ];
    for (const step of sequence) {
      if (amount <= 0) break;
      amount = step.kind === 'a' ? amount + 1 : amount * 2;
      appliedSources.push(step.src);
    }
    return { finalAmount: amount, appliedSources };
  }

  interface DpCell {
    val: number;
    sources: string[];
  }
  const dp: DpCell[][][] = Array.from({ length: A + 1 }, () =>
    Array.from({ length: D + 1 }, () => new Array<DpCell>(H + 1))
  );
  dp[0][0][0] = { val: baseAmount, sources: [] };

  const pickBetter = (incumbent: DpCell | null, candidate: DpCell): DpCell => {
    if (incumbent === null) return candidate;
    const better = isMinusOneCounter
      ? candidate.val < incumbent.val
      : candidate.val > incumbent.val;
    return better ? candidate : incumbent;
  };

  for (let a = 0; a <= A; a++) {
    for (let d = 0; d <= D; d++) {
      for (let h = 0; h <= H; h++) {
        if (a === 0 && d === 0 && h === 0) continue;
        let best: DpCell | null = null;

        if (a > 0) {
          const prev = dp[a - 1][d][h];
          const nextCell: DpCell =
            prev.val > 0
              ? { val: prev.val + 1, sources: [...prev.sources, additives[a - 1]] }
              : { val: 0, sources: prev.sources };
          best = pickBetter(best, nextCell);
        }
        if (d > 0) {
          const prev = dp[a][d - 1][h];
          const nextCell: DpCell =
            prev.val > 0
              ? { val: prev.val * 2, sources: [...prev.sources, doublers[d - 1]] }
              : { val: 0, sources: prev.sources };
          best = pickBetter(best, nextCell);
        }
        if (h > 0) {
          const prev = dp[a][d][h - 1];
          const nextCell: DpCell =
            prev.val > 0
              ? { val: Math.floor(prev.val / 2), sources: [...prev.sources, halvers[h - 1]] }
              : { val: 0, sources: prev.sources };
          best = pickBetter(best, nextCell);
        }

        dp[a][d][h] = best!;
      }
    }
  }

  const optimal = dp[A][D][H];
  return { finalAmount: optimal.val, appliedSources: optimal.sources };
}

const TRUE_SHUFFLE_REPLACEMENT_CARDS = new Set([
  'blightsteel colossus',
  'darksteel colossus',
  'progenitus',
  'nexus of fate',
  'legacy weapon',
]);

const ELDRAZI_GRAVEYARD_SHUFFLERS = new Set([
  'emrakul, the aeons torn',
  'kozilek, butcher of truth',
  'ulamog, the infinite gyre',
  'vigor',
]);

/**
 * CR 614 Zone-Change Replacements (Graveyard redirection / exile replacement):
 * - Rest in Peace: ANY card or token going to ANY graveyard from anywhere -> exile.
 * - Leyline of the Void: Opponents' NONTOKEN cards going to graveyard from anywhere -> exile.
 * - Dauthi Voidwalker: Opponents' NONTOKEN cards going to graveyard from anywhere -> exile with void counter.
 * - Kalitas, Traitor of Ghet: Opponents' NONTOKEN creatures DYING (battlefield -> graveyard) -> exile + 2/2 Zombie metadata.
 * - Wheel of Sun and Moon: Enchanted player's NONTOKEN cards going to graveyard -> bottom of library.
 * - Blightsteel Colossus / Darksteel Colossus / Progenitus / old Eldrazi titans -> shuffle into library.
 */
export function applyZoneChangeReplacements(
  state: GameState,
  instanceId: string,
  fromZone: ZoneType,
  toZone: ZoneType
): ZoneChangeReplacementResult {
  if (toZone !== 'graveyard') {
    return { finalZone: toZone };
  }

  const card = state.cards[instanceId];
  if (!card) {
    return { finalZone: toZone };
  }

  const cardLowerName = card.card.name.trim().toLowerCase();
  const isTrueSelfShuffler = TRUE_SHUFFLE_REPLACEMENT_CARDS.has(cardLowerName);
  const isSelfShuffler = isTrueSelfShuffler || ELDRAZI_GRAVEYARD_SHUFFLERS.has(cardLowerName);
  const hasFinalityCounter = fromZone === 'battlefield' && (card.counters['finality'] ?? 0) > 0;

  // CR 122.1h: Finality counter — if a permanent with a finality counter on it would be put into a graveyard
  // from the battlefield, exile it instead (rule of the counter itself, so Humility does NOT remove it!).
  // Eldrazi graveyard shufflers (Kozilek/Ulamog) are triggered abilities, NOT replacement effects, so finality
  // counters ALWAYS replace them into exile; only active TRUE_SHUFFLE_REPLACEMENT_CARDS (e.g. Blightsteel) compete!
  if (hasFinalityCounter && !isTrueSelfShuffler) {
    return {
      finalZone: 'exile',
      appliedSource: 'Finality counter',
    };
  }

  if (!isSelfShuffler && !hasFinalityCounter && !battlefieldHasAnyNamed(state, ZONE_REPLACEMENT_BF_NAMES)) {
    return { finalZone: toZone };
  }

  const computed = evaluateContinuousEffects(state, {
    battlefieldOnly: true,
    includeInstanceIds: [instanceId],
  });
  const cardComp = computed[instanceId];
  const isDying = fromZone === 'battlefield';
  const cardIsCreature =
    cardComp?.isCreature ?? parseCardTypeLine(card.card).cardTypes.includes('Creature');
  const activePerms = getActiveBattlefieldPermanents(state, computed);

  // 1. True self-shuffle replacement cards (Blightsteel Colossus, Darksteel Colossus, Progenitus, etc.)
  //    On battlefield, Humility/Dress Down removes this ability before the move (CR 614.10a).
  //    From hand/library/stack, Humility does not apply so it ALWAYS replaces into library!
  //    Under CR 616.1, if both Blightsteel and Rest in Peace / Finality counter apply, owner chooses Blightsteel -> library!
  const cardAbilitiesActive = !(fromZone === 'battlefield' && cardComp?.abilitiesRemoved);
  if (cardAbilitiesActive && isTrueSelfShuffler) {
    return {
      finalZone: 'library',
      appliedSource: card.card.name,
      libraryPosition: 'shuffle',
    };
  }

  // 2. Check battlefield graveyard-replacement effects in priority/timestamp order
  //    Check Kalitas first for dying opponent nontoken creatures (grants Zombie + exile),
  //    then Rest in Peace, Leyline of the Void, Dauthi Voidwalker, Wheel of Sun and Moon.
  const candidates: ZoneChangeReplacementResult[] = [];
  if (hasFinalityCounter) {
    // Humility-stripped true self-shuffler (e.g. Blightsteel under Humility) with a finality counter STILL exiles!
    candidates.push({
      finalZone: 'exile',
      appliedSource: 'Finality counter',
    });
  }

  for (const { inst, lowerName } of activePerms) {
    // Rest in Peace: replaces BOTH cards AND tokens for ALL players from ANY zone!
    if (lowerName === 'rest in peace') {
      candidates.push({
        finalZone: 'exile',
        appliedSource: inst.card.name,
      });
      continue;
    }

    // Leyline of the Void: Opponents' cards ONLY (NOT tokens, NOT controller's own cards!)
    if (lowerName === 'leyline of the void') {
      if (!card.isToken && card.ownerId !== inst.controllerId) {
        candidates.push({
          finalZone: 'exile',
          appliedSource: inst.card.name,
        });
      }
      continue;
    }

    // Dauthi Voidwalker: Opponents' cards ONLY (NOT tokens, NOT controller's own cards!)
    if (lowerName === 'dauthi voidwalker') {
      if (!card.isToken && card.ownerId !== inst.controllerId) {
        candidates.push({
          finalZone: 'exile',
          appliedSource: inst.card.name,
          voidCounter: true,
        });
      }
      continue;
    }

    // Kalitas, Traitor of Ghet: Nontoken creature an OPPONENT CONTROLS dying (battlefield -> graveyard)
    if (lowerName === 'kalitas, traitor of ghet') {
      if (isDying && !card.isToken && cardIsCreature && card.controllerId !== inst.controllerId) {
        candidates.push({
          finalZone: 'exile',
          appliedSource: inst.card.name,
          extraTokens: [
            {
              controllerId: inst.controllerId,
              name: 'Zombie',
              count: 1,
              power: 2,
              toughness: 2,
              colors: ['B'],
              typeLine: 'Token Creature — Zombie',
              source: inst.card.name,
            },
          ],
        });
      }
      continue;
    }

    // Vren, the Relentless: If a creature an OPPONENT CONTROLS would die, exile it instead (includes tokens!).
    if (lowerName === 'vren, the relentless') {
      if (isDying && cardIsCreature && card.controllerId !== inst.controllerId) {
        candidates.push({
          finalZone: 'exile',
          appliedSource: inst.card.name,
        });
      }
      continue;
    }

    // Wheel of Sun and Moon: Enchanted player's NONTOKEN cards go to bottom of library instead
    if (lowerName === 'wheel of sun and moon') {
      let enchantedPlayerId: string | null = null;
      if (inst.attachedTo && state.players.some((p) => p.id === inst.attachedTo)) {
        enchantedPlayerId = inst.attachedTo;
      } else if (inst.notes) {
        const match = inst.notes.match(/enchant_player:([^\s;,|]+)/i);
        if (match && state.players.some((p) => p.id === match[1])) {
          enchantedPlayerId = match[1];
        }
      }
      if (!enchantedPlayerId) {
        enchantedPlayerId = inst.controllerId;
      }
      if (!card.isToken && enchantedPlayerId === card.ownerId) {
        candidates.push({
          finalZone: 'library',
          appliedSource: inst.card.name,
          libraryPosition: 'bottom',
        });
      }
    }
  }

  if (candidates.length > 0) {
    // Under CR 616.1, the affected object's controller/owner chooses which replacement effect applies:
    // 1. Prefer library (Wheel of Sun and Moon) over exile.
    const libraryChoice = candidates.find((c) => c.finalZone === 'library');
    if (libraryChoice) return libraryChoice;
    // 2. Among exile replacements, affected player denies opponents bonus triggers/tokens (e.g. choosing
    //    Rest in Peace or Leyline of the Void over opposing Kalitas Zombie or Dauthi void counter).
    const plainExile = candidates.find((c) => !c.extraTokens && !c.voidCounter);
    return plainExile ?? candidates[0];
  }

  // 3. Old Eldrazi titans (Emrakul / Kozilek / Ulamog) — only shuffle when actually reaching GY
  //    (so Rest in Peace / Leyline of the Void exile them first before they ever hit the graveyard!)
  if (ELDRAZI_GRAVEYARD_SHUFFLERS.has(cardLowerName)) {
    return {
      finalZone: 'library',
      appliedSource: card.card.name,
      libraryPosition: 'shuffle',
    };
  }

  return { finalZone: toZone };
}

/**
 * CR 614 & CR 615 Damage Replacement & Prevention Pipeline:
 * - Teferi's Protection: protection from everything prevents all damage to that player!
 * - Fog / Constant Mists / combat prevention flags: prevent all combat damage!
 * - Glacial Chasm / Solitary Confinement: prevent all damage to controller!
 * - Fiery Emancipation (3x, sources you control)
 * - City on Fire (3x, sources you control)
 * - Furnace of Rath / Dictate of the Twin Gods (2x, ALL sources!)
 * - Gratuitous Violence (2x, CREATURES you control ONLY!)
 * - Solphim, Mayhem Dominus (2x, NONCOMBAT damage from your sources to opponents/their permanents!)
 * - Torbran, Thane of Red Fell (+2, RED sources you control to opponents/their permanents!)
 *
 * CRITICAL CR 616.1 RULE: The AFFECTED PLAYER (target player or damaged creature's controller)
 * chooses the order of replacement effects — minimizing damage by applying multipliers BEFORE
 * Torbran's additive +2! E.g. 3 damage + Fiery Emancipation (3x) + Torbran (+2) = (3 * 3) + 2 = 11!
 */
export function applyDamageReplacements(
  state: GameState,
  sourceInstanceId: string | null,
  target: { kind: 'player' | 'creature'; id: string },
  amount: number,
  isCombat: boolean,
  skipDeflectingPalm = false
): DamageReplacementResult {
  if (amount <= 0) {
    return { finalAmount: 0, prevented: false, appliedSources: [] };
  }

  // 0. Phased-out creatures are treated as though they do not exist (CR 702.26b)
  if (target.kind === 'creature') {
    const targetCreature = state.cards[target.id];
    if (targetCreature && isPhasedOut(targetCreature)) {
      return {
        finalAmount: 0,
        prevented: true,
        appliedSources: ['Phased Out'],
      };
    }
  }

  // Fast-path when NO damage-replacement/prevention permanent is on the battlefield (99%+ of damage events!)
  if (!battlefieldHasAnyNamed(state, DAMAGE_REPLACEMENT_BF_NAMES)) {
    const extended = state as GameState & { damageCantBePreventedThisTurn?: boolean };
    if (extended.damageCantBePreventedThisTurn !== true) {
      if (target.kind === 'player') {
        const prot = hasProtectionFromEverything(state, target.id);
        if (prot.active) {
          return {
            finalAmount: 0,
            prevented: true,
            appliedSources: [prot.source ?? 'Protection from everything'],
          };
        }
        if (!skipDeflectingPalm) {
          const palmRes = consumeDeflectingPalmShield(state, sourceInstanceId, target.id, amount);
          if (palmRes) return palmRes;
        }
      }
      if (isCombat) {
        const fogSource = getActiveCombatFogSource(state);
        if (fogSource) {
          return {
            finalAmount: 0,
            prevented: true,
            appliedSources: [fogSource],
          };
        }
      }
    }
    return { finalAmount: amount, prevented: false, appliedSources: [] };
  }

  const computed = evaluateContinuousEffects(state, {
    battlefieldOnly: true,
    includeInstanceIds: sourceInstanceId ? [sourceInstanceId] : undefined,
  });
  const activePerms = getActiveBattlefieldPermanents(state, computed);
  const unpreventable = isDamageUnpreventable(state, computed, isCombat);

  // 1. Prevention effects on original target (CR 615 & CR 616.1: affected player chooses prevention
  //    like Teferi's Protection / The One Ring / Glacial Chasm / Solitary Confinement / Fog BEFORE
  //    redirecting damage onto Ancient Adamantoise!) — skipped only if damage can't be prevented.
  if (!unpreventable) {
    if (target.kind === 'player') {
      const prot = hasProtectionFromEverything(state, target.id);
      if (prot.active) {
        return {
          finalAmount: 0,
          prevented: true,
          appliedSources: [prot.source ?? 'Protection from everything'],
        };
      }
      if (!skipDeflectingPalm) {
        const palmRes = consumeDeflectingPalmShield(state, sourceInstanceId, target.id, amount);
        if (palmRes) return palmRes;
      }
    }

    if (isCombat) {
      const fogSource = getActiveCombatFogSource(state);
      if (fogSource) {
        return {
          finalAmount: 0,
          prevented: true,
          appliedSources: [fogSource],
        };
      }
    }

    if (target.kind === 'player') {
      for (const { inst, lowerName } of activePerms) {
        if (
          inst.controllerId === target.id &&
          (lowerName === 'glacial chasm' || lowerName === 'solitary confinement')
        ) {
          return {
            finalAmount: 0,
            prevented: true,
            appliedSources: [inst.card.name],
          };
        }
      }
    }
  }

  // 1b. Ancient Adamantoise: "All damage that would be dealt to you and other permanents you control is dealt to this creature instead."
  let effectiveTarget = target;
  let redirectToCreatureId: string | undefined;
  const origAffectedPlayerId =
    target.kind === 'player' ? target.id : state.cards[target.id]?.controllerId ?? null;
  if (origAffectedPlayerId) {
    const adamantoise = activePerms.find(
      ({ inst, comp, lowerName }) =>
        lowerName === 'ancient adamantoise' &&
        inst.controllerId === origAffectedPlayerId &&
        comp.isCreature &&
        !(target.kind === 'creature' && target.id === inst.instanceId)
    );
    if (adamantoise) {
      redirectToCreatureId = adamantoise.inst.instanceId;
      effectiveTarget = { kind: 'creature', id: adamantoise.inst.instanceId };
    }
  }

  // 2. Collect applicable damage multipliers and additive modifiers
  const sourceInst = sourceInstanceId ? state.cards[sourceInstanceId] ?? null : null;
  const sourceComp = sourceInstanceId ? computed[sourceInstanceId] ?? null : null;
  const sourceControllerId = sourceInst?.controllerId ?? null;
  const sourceIsRed = sourceComp
    ? sourceComp.colors.includes('R')
    : Boolean(sourceInst?.card.colors.includes('R'));
  const sourceIsCreature = sourceComp
    ? sourceComp.isCreature
    : Boolean(sourceInst && parseCardTypeLine(sourceInst.card).cardTypes.includes('Creature'));

  const affectedPlayerId =
    effectiveTarget.kind === 'player' ? effectiveTarget.id : state.cards[effectiveTarget.id]?.controllerId ?? null;

  const multipliers: Array<{ factor: number; source: string }> = [];
  const additives: Array<{ bonus: number; source: string }> = [];

  for (const { inst, lowerName } of activePerms) {
    const controlsSource = sourceControllerId !== null && inst.controllerId === sourceControllerId;
    const targetIsOpponentSide =
      affectedPlayerId !== null && affectedPlayerId !== inst.controllerId;

    // Fiery Emancipation & City on Fire: 3x for sources you control
    if (lowerName === 'fiery emancipation' || lowerName === 'city on fire') {
      if (controlsSource) {
        multipliers.push({ factor: 3, source: inst.card.name });
      }
      continue;
    }

    // Furnace of Rath & Dictate of the Twin Gods: 2x for ALL sources (symmetric!)
    if (lowerName === 'furnace of rath' || lowerName === 'dictate of the twin gods') {
      multipliers.push({ factor: 2, source: inst.card.name });
      continue;
    }

    // Gratuitous Violence: 2x for CREATURES you control ONLY
    if (lowerName === 'gratuitous violence') {
      if (controlsSource && sourceIsCreature) {
        multipliers.push({ factor: 2, source: inst.card.name });
      }
      continue;
    }

    // Solphim, Mayhem Dominus: 2x NONCOMBAT damage from your sources to opponents / their permanents
    if (lowerName === 'solphim, mayhem dominus') {
      if (!isCombat && controlsSource && targetIsOpponentSide) {
        multipliers.push({ factor: 2, source: inst.card.name });
      }
      continue;
    }

    // Torbran, Thane of Red Fell: +2 from RED sources you control to opponents / their permanents
    if (lowerName === 'torbran, thane of red fell') {
      if (controlsSource && sourceIsRed && targetIsOpponentSide) {
        additives.push({ bonus: 2, source: inst.card.name });
      }
    }
  }

  // CR 616.1: Affected player chooses ordering -> apply multipliers FIRST, then additive bonuses (+2),
  // minimizing total damage taken (e.g. (3 * 3) + 2 = 11, NOT (3 + 2) * 3 = 15!).
  let finalAmount = amount;
  const appliedSources: string[] = [];

  for (const m of multipliers) {
    finalAmount *= m.factor;
    appliedSources.push(m.source);
  }
  for (const a of additives) {
    finalAmount += a.bonus;
    appliedSources.push(a.source);
  }

  if (redirectToCreatureId) {
    appliedSources.push('Ancient Adamantoise');
  }

  // Vigor (CR 615): "If damage would be dealt to another creature you control, prevent that damage.
  // Put a +1/+1 counter on that creature for each 1 damage prevented this way."
  if (!unpreventable && effectiveTarget.kind === 'creature' && finalAmount > 0 && affectedPlayerId) {
    const targetComp = computed[effectiveTarget.id];
    const targetIsActualCreature =
      targetComp ? targetComp.isCreature : Boolean(state.cards[effectiveTarget.id] && parseCardTypeLine(state.cards[effectiveTarget.id].card).cardTypes.includes('Creature'));
    if (targetIsActualCreature) {
      const vigor = activePerms.find(
        ({ inst, lowerName }) =>
          lowerName === 'vigor' &&
          inst.controllerId === affectedPlayerId &&
          inst.instanceId !== effectiveTarget.id
      );
      if (vigor) {
        appliedSources.push(vigor.inst.card.name);
        return {
          finalAmount: 0,
          prevented: true,
          appliedSources,
          redirectToCreatureId,
          vigorTargetId: effectiveTarget.id,
          vigorCounterCount: finalAmount,
        };
      }
    }
  }

  return {
    finalAmount,
    prevented: false,
    appliedSources,
    redirectToCreatureId,
  };
}

/**
 * CR 614 Life Change Replacements:
 * - Teferi's Protection: life total can't change (blocks BOTH gain AND loss!).
 * - Platinum Emperion: controller's life total can't change (blocks BOTH gain AND loss!).
 * - Erebos, God of the Dead: OPPONENTS can't gain life!
 * - Sulfuric Vortex / Leyline of Punishment: ALL players can't gain life!
 * - Rhox Faithmender / Boon Reflection / Alhammarret's Archive: 2x life gain (controller, multiplicative!).
 */
export function applyLifeChangeReplacements(
  state: GameState,
  playerId: string,
  delta: number
): LifeChangeReplacementResult {
  if (delta === 0) {
    return { finalDelta: 0, blocked: false, appliedSources: [] };
  }

  // 1. "Your life total can't change" (blocks BOTH life gain and life loss)
  if (hasTeferisProtection(state, playerId)) {
    return {
      finalDelta: 0,
      blocked: true,
      appliedSources: ["Teferi's Protection"],
    };
  }

  if (!battlefieldHasAnyNamed(state, LIFE_REPLACEMENT_BF_NAMES)) {
    return { finalDelta: delta, blocked: false, appliedSources: [] };
  }

  const computed = evaluateContinuousEffects(state, { battlefieldOnly: true });
  const activePerms = getActiveBattlefieldPermanents(state, computed);

  for (const { inst, lowerName } of activePerms) {
    if (lowerName === 'platinum emperion' && inst.controllerId === playerId) {
      return {
        finalDelta: 0,
        blocked: true,
        appliedSources: [inst.card.name],
      };
    }
  }

  // 2. Life gain blocks & multipliers
  if (delta > 0) {
    // CR 101.2: "Can't gain life" prevents life gain before doublers apply
    for (const { inst, lowerName } of activePerms) {
      if (lowerName === 'erebos, god of the dead' && inst.controllerId !== playerId) {
        return {
          finalDelta: 0,
          blocked: true,
          appliedSources: [inst.card.name],
        };
      }
      if (lowerName === 'sulfuric vortex' || lowerName === 'leyline of punishment') {
        return {
          finalDelta: 0,
          blocked: true,
          appliedSources: [inst.card.name],
        };
      }
    }

    let finalDelta = delta;
    const appliedSources: string[] = [];

    for (const { inst, lowerName } of activePerms) {
      if (
        inst.controllerId === playerId &&
        (lowerName === 'rhox faithmender' ||
          lowerName === 'boon reflection' ||
          lowerName === "alhammarret's archive")
      ) {
        finalDelta *= 2;
        appliedSources.push(inst.card.name);
      }
    }

    return { finalDelta, blocked: false, appliedSources };
  }

  // 3. Life loss (delta < 0) not blocked by Teferi's Protection / Platinum Emperion
  return { finalDelta: delta, blocked: false, appliedSources: [] };
}

type SelfEntersTappedRule =
  | { kind: 'shock' }
  | { kind: 'checkland'; subA: string; subB: string }
  | { kind: 'crowdland' }
  | { kind: 'fastland' }
  | { kind: 'dnd_fastland' }
  | { kind: 'slowland' }
  | { kind: 'tangoland' }
  | { kind: 'revealland'; subA: string; subB: string }
  | { kind: 'single_reveal'; wanted: string }
  | { kind: 'single_type'; wanted: string }
  | { kind: 'opp_lands_gte'; minLands: number }
  | { kind: 'other_subtype_gte'; subtype: string; minCount: number }
  | { kind: 'your_turn' }
  | { kind: 'unconditional' };

interface CachedSelfEntersTapped {
  name: string;
  oracleText: string | undefined;
  cardFaces: CardData['cardFaces'];
  byFace: Map<number, SelfEntersTappedRule | null>;
}

const selfEntersTappedCache = new WeakMap<CardData, CachedSelfEntersTapped>();

const ETB_WORD_NUM: Record<string, number> = {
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

function getSelfEntersTappedRule(card: CardData, activeFaceIndex?: number): SelfEntersTappedRule | null {
  const effectiveFaceIdx =
    activeFaceIndex !== undefined
      ? activeFaceIndex
      : card.cardFaces && card.cardFaces.length > 0 && card.layout !== 'split'
        ? 0
        : -1;
  const faceKey = effectiveFaceIdx;
  let cacheEntry = selfEntersTappedCache.get(card);
  if (
    cacheEntry &&
    cacheEntry.name === card.name &&
    cacheEntry.oracleText === card.oracleText &&
    cacheEntry.cardFaces === card.cardFaces
  ) {
    if (cacheEntry.byFace.has(faceKey)) {
      return cacheEntry.byFace.get(faceKey) ?? null;
    }
  } else {
    cacheEntry = {
      name: card.name,
      oracleText: card.oracleText,
      cardFaces: card.cardFaces,
      byFace: new Map(),
    };
    selfEntersTappedCache.set(card, cacheEntry);
  }

  const activeFace =
    effectiveFaceIdx >= 0 && card.cardFaces?.[effectiveFaceIdx]
      ? card.cardFaces[effectiveFaceIdx]
      : undefined;
  const rawOracle = activeFace?.oracleText ?? card.oracleText ?? '';
  const activeName = activeFace?.name ?? (card.name.split(/\s*\/\/\s*/)[0] ?? card.name).trim();
  let rule: SelfEntersTappedRule | null = null;

  if (rawOracle.length > 0 && rawOracle.toLowerCase().includes('tapped')) {
    const oracle = rawOracle.replace(/\([^)]*\)/g, '');
    if (oracle.trim().length > 0 && oracle.toLowerCase().includes('tapped')) {
      const frontName = activeName;
      const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const nameAlts = [escapeRegex(frontName)];
      const shortBeforeComma = frontName.split(',')[0]?.trim();
      if (shortBeforeComma && shortBeforeComma !== frontName) {
        nameAlts.push(escapeRegex(shortBeforeComma));
      }
      const selfSubject = `(?:~|this\\s+(?:land|permanent|creature|artifact|enchantment|planeswalker|card)|${nameAlts.join('|')})`;

      const shockRegex = new RegExp(
        `^as\\s+${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?,\\s*you\\s+may\\s+pay\\s+(?:2|3)\\s+life\\.\\s*if\\s+you\\s+don't,\\s*(?:it|${selfSubject})\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped`,
        'i'
      );
      const checklandRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+you\\s+control\\s+an?\\s+([a-z]+)\\s+or\\s+(?:an?\\s+)?([a-z]+)`,
        'i'
      );
      const crowdlandRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+you\\s+have\\s+two\\s+or\\s+more\\s+opponents`,
        'i'
      );
      const fastlandRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+you\\s+control\\s+two\\s+or\\s+fewer\\s+other\\s+lands`,
        'i'
      );
      const dndFastlandRegex = new RegExp(
        `^if\\s+you\\s+control\\s+two\\s+or\\s+more\\s+other\\s+lands,\\s*${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped`,
        'i'
      );
      const slowlandRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+you\\s+control\\s+two\\s+or\\s+more\\s+other\\s+lands`,
        'i'
      );
      const tangolandRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+you\\s+control\\s+two\\s+or\\s+more\\s+basic\\s+lands`,
        'i'
      );
      const oppLandsRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+your\\s+opponents\\s+control\\s+(one|two|three|four|five|six|seven|eight|nine|ten|\\d+)\\s+or\\s+more\\s+lands`,
        'i'
      );
      const otherSubtypeGteRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+you\\s+control\\s+(one|two|three|four|five|\\d+)\\s+or\\s+more\\s+other\\s+(plains|islands|swamps|mountains|forests)`,
        'i'
      );
      const yourTurnRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+it's\\s+your\\s+turn`,
        'i'
      );
      const reveallandRegex = new RegExp(
        `^as\\s+${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?,\\s*you\\s+may\\s+reveal\\s+an?\\s+([a-z]+)\\s+or\\s+(?:an?\\s+)?([a-z]+)\\s+card\\s+from\\s+your\\s+hand\\.\\s*if\\s+you\\s+don't,\\s*(?:it|${selfSubject})\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped`,
        'i'
      );
      const singleRevealRegex = new RegExp(
        `^as\\s+${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?,\\s*you\\s+may\\s+reveal\\s+an?\\s+([a-z]+)\\s+card\\s+from\\s+your\\s+hand\\.\\s*if\\s+you\\s+don't,\\s*(?:it|${selfSubject})\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped`,
        'i'
      );
      const singleTypeCheckRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+you\\s+control\\s+an?\\s+(basic\\s+land|legendary\\s+(?:(?:white|blue|black|red|green)\\s+)?creature|plains|island|swamp|mountain|forest|gate|desert|artifact|enchantment|planeswalker|equipment|mount|vehicle|creature)`,
        'i'
      );
      const unconditionalTapRegex = new RegExp(
        `^${selfSubject}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped(?:\\.|,|\\s+with\\b|\\s+and\\b|$)`,
        'i'
      );

      const lines = oracle
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      for (const line of lines) {
        if (/^(?:when|whenever)\b/i.test(line)) continue;
        if (shockRegex.test(line)) {
          rule = { kind: 'shock' };
          break;
        }
        const checkMatch = line.match(checklandRegex);
        if (checkMatch) {
          rule = { kind: 'checkland', subA: checkMatch[1].toLowerCase(), subB: checkMatch[2].toLowerCase() };
          break;
        }
        if (crowdlandRegex.test(line)) {
          rule = { kind: 'crowdland' };
          break;
        }
        if (fastlandRegex.test(line)) {
          rule = { kind: 'fastland' };
          break;
        }
        if (dndFastlandRegex.test(line)) {
          rule = { kind: 'dnd_fastland' };
          break;
        }
        if (slowlandRegex.test(line)) {
          rule = { kind: 'slowland' };
          break;
        }
        if (tangolandRegex.test(line)) {
          rule = { kind: 'tangoland' };
          break;
        }
        const oppLandsMatch = line.match(oppLandsRegex);
        if (oppLandsMatch) {
          const rawN = oppLandsMatch[1].toLowerCase();
          const minLands = ETB_WORD_NUM[rawN] ?? (parseInt(rawN, 10) || 8);
          rule = { kind: 'opp_lands_gte', minLands };
          break;
        }
        const otherSubMatch = line.match(otherSubtypeGteRegex);
        if (otherSubMatch) {
          const rawN = otherSubMatch[1].toLowerCase();
          const minCount = ETB_WORD_NUM[rawN] ?? (parseInt(rawN, 10) || 3);
          const rawSub = otherSubMatch[2].toLowerCase();
          const subtype = rawSub === 'plains' ? 'plains' : rawSub.replace(/s$/, '');
          rule = { kind: 'other_subtype_gte', subtype, minCount };
          break;
        }
        if (yourTurnRegex.test(line)) {
          rule = { kind: 'your_turn' };
          break;
        }
        const revealMatch = line.match(reveallandRegex);
        if (revealMatch) {
          rule = { kind: 'revealland', subA: revealMatch[1].toLowerCase(), subB: revealMatch[2].toLowerCase() };
          break;
        }
        const singleRevealMatch = line.match(singleRevealRegex);
        if (singleRevealMatch) {
          rule = { kind: 'single_reveal', wanted: singleRevealMatch[1].toLowerCase() };
          break;
        }
        const singleCheckMatch = line.match(singleTypeCheckRegex);
        if (singleCheckMatch) {
          rule = { kind: 'single_type', wanted: singleCheckMatch[1].toLowerCase() };
          break;
        }
        if (
          unconditionalTapRegex.test(line) &&
          !/\bunless\b/i.test(line) &&
          !/if you don't/i.test(line)
        ) {
          rule = { kind: 'unconditional' };
          break;
        }
      }
    }
  }

  cacheEntry.byFace.set(faceKey, rule);
  return rule;
}

/**
 * Evaluate whether a permanent enters the battlefield tapped (CR 614.12), returning detailed metadata
 * including whether `Amulet of Vigor`'s untap trigger will fire after it enters tapped.
 */
export function evaluateEnteredTapped(
  state: GameState,
  instanceId: string
): EnteredTappedEvaluation {
  const inst = state.cards[instanceId];
  if (!inst) {
    return { entersTapped: false, appliedSources: [], hasAmuletOfVigor: false, amuletOfVigorCount: 0 };
  }

  const selfRule = getSelfEntersTappedRule(inst.card, inst.activeFaceIndex);
  const hasBfModifier = battlefieldHasAnyNamed(state, ENTERED_TAPPED_BF_NAMES);

  // Ultra-fast O(B) exit when neither the entering card nor any battlefield permanent modifies ETB-tapped!
  if (!hasBfModifier && selfRule === null) {
    return { entersTapped: false, appliedSources: [], hasAmuletOfVigor: false, amuletOfVigorCount: 0 };
  }

  const needsLayersForSelfRule =
    selfRule !== null &&
    (selfRule.kind === 'checkland' ||
      selfRule.kind === 'fastland' ||
      selfRule.kind === 'dnd_fastland' ||
      selfRule.kind === 'slowland' ||
      selfRule.kind === 'tangoland' ||
      selfRule.kind === 'opp_lands_gte' ||
      selfRule.kind === 'other_subtype_gte' ||
      selfRule.kind === 'single_type') &&
    hasActiveLayerEffects(state);

  const computed =
    hasBfModifier || needsLayersForSelfRule
      ? evaluateContinuousEffects(state, {
          battlefieldOnly: true,
          includeInstanceIds: [instanceId],
        })
      : null;
  const targetComp = computed?.[instanceId] ?? null;

  const appliedSources: string[] = [];
  let amuletOfVigorCount = 0;
  let hasBloodMoonEffect = false;
  let isLnd = false;
  let isBasic = false;

  if (hasBfModifier && computed) {
    const activePerms = getActiveBattlefieldPermanents(state, computed);
    let isArt = targetComp?.isArtifact ?? parseCardTypeLine(inst.card).cardTypes.includes('Artifact');
    const isCrea = targetComp?.isCreature ?? parseCardTypeLine(inst.card).cardTypes.includes('Creature');
    isLnd = targetComp?.isLand ?? parseCardTypeLine(inst.card).cardTypes.includes('Land');
    isBasic =
      targetComp?.isBasicLand ??
      (isLnd && parseCardTypeLine(inst.card).supertypes.includes('Basic'));

    // CR 614.12 lookahead when permanent is not yet on the battlefield
    if (inst.zone !== 'battlefield') {
      for (const { inst: perm, lowerName } of activePerms) {
        if (lowerName === 'mycosynth lattice') isArt = true;
        if (
          lowerName === 'ashaya, soul of the wild' &&
          !inst.isToken &&
          isCrea &&
          perm.controllerId === inst.controllerId
        ) {
          isLnd = true;
        }
      }
    }

    for (const { inst: perm, lowerName } of activePerms) {
      if (perm.instanceId === instanceId) continue;

      if (lowerName === 'amulet of vigor' && perm.controllerId === inst.controllerId) {
        amuletOfVigorCount += 1;
        continue;
      }

      if (
        lowerName === 'blood moon' ||
        lowerName === 'magus of the moon' ||
        lowerName === 'harbinger of the seas'
      ) {
        hasBloodMoonEffect = true;
        continue;
      }

      const isOpponent = perm.controllerId !== inst.controllerId;

      if (lowerName === 'blind obedience' && isOpponent && (isArt || isCrea)) {
        appliedSources.push(perm.card.name);
        continue;
      }

      if (
        (lowerName === 'kismet' || lowerName === 'frozen aether' || lowerName === 'loxodon gatekeeper') &&
        isOpponent &&
        (isArt || isCrea || isLnd)
      ) {
        appliedSources.push(perm.card.name);
        continue;
      }

      if (lowerName === 'authority of the consuls' && isOpponent && isCrea) {
        appliedSources.push(perm.card.name);
        continue;
      }

      if (lowerName === 'thalia, heretic cathar' && isOpponent && (isCrea || (isLnd && !isBasic))) {
        appliedSources.push(perm.card.name);
        continue;
      }

      if (lowerName === 'root maze' && (isArt || isLnd)) {
        appliedSources.push(perm.card.name);
      }
    }
  }

  // Self-text enters-tapped check (CR 614.12: Blood Moon blanks nonbasic lands' own ETB-tapped text!)
  const selfTextBlanked = isLnd && !isBasic && hasBloodMoonEffect;

  if (!selfTextBlanked && selfRule !== null) {
    switch (selfRule.kind) {
      case 'shock': {
        const shockPaidByCounter = (inst.counters?.['__shock_paid'] ?? 0) > 0;
        const shockPaidByNote = Boolean(
          inst.notes && inst.notes.toLowerCase().includes('__shock_paid') && hasTruthyNoteFlag(inst.notes, ['__shock_paid'])
        );
        if (!shockPaidByCounter && !shockPaidByNote) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'checkland': {
        const { subA, subB } = selfRule;
        const controlsMatchingLand = state.zones.battlefield.some((bfId) => {
          if (bfId === instanceId) return false;
          const other = state.cards[bfId];
          if (!other || isPhasedOut(other) || other.controllerId !== inst.controllerId) return false;
          if (computed) {
            const otherComp = computed[bfId];
            if (!otherComp) return false;
            return otherComp.subtypes.some((s) => {
              const sl = s.toLowerCase();
              return sl === subA || sl === subB;
            });
          }
          const parsed = parseCardTypeLine(other.card);
          return parsed.subtypes.some((s) => {
            const sl = s.toLowerCase();
            return sl === subA || sl === subB;
          });
        });
        if (!controlsMatchingLand) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'crowdland': {
        const activeOpponents = state.players.filter(
          (p) => p.id !== inst.controllerId && !p.eliminated
        ).length;
        if (activeOpponents < 2) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'fastland': {
        let otherLands = 0;
        for (const bfId of state.zones.battlefield) {
          if (bfId === instanceId) continue;
          const other = state.cards[bfId];
          if (!other || isPhasedOut(other) || other.controllerId !== inst.controllerId) continue;
          const otherIsLand = computed
            ? Boolean(computed[bfId]?.isLand)
            : parseCardTypeLine(other.card).cardTypes.includes('Land');
          if (otherIsLand) otherLands += 1;
        }
        if (otherLands > 2) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'dnd_fastland': {
        let otherLands = 0;
        for (const bfId of state.zones.battlefield) {
          if (bfId === instanceId) continue;
          const other = state.cards[bfId];
          if (!other || isPhasedOut(other) || other.controllerId !== inst.controllerId) continue;
          const otherIsLand = computed
            ? Boolean(computed[bfId]?.isLand)
            : parseCardTypeLine(other.card).cardTypes.includes('Land');
          if (otherIsLand) otherLands += 1;
        }
        if (otherLands >= 2) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'slowland': {
        let otherLands = 0;
        for (const bfId of state.zones.battlefield) {
          if (bfId === instanceId) continue;
          const other = state.cards[bfId];
          if (!other || isPhasedOut(other) || other.controllerId !== inst.controllerId) continue;
          const otherIsLand = computed
            ? Boolean(computed[bfId]?.isLand)
            : parseCardTypeLine(other.card).cardTypes.includes('Land');
          if (otherIsLand) otherLands += 1;
        }
        if (otherLands < 2) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'tangoland': {
        let basicLands = 0;
        for (const bfId of state.zones.battlefield) {
          if (bfId === instanceId) continue;
          const other = state.cards[bfId];
          if (!other || isPhasedOut(other) || other.controllerId !== inst.controllerId) continue;
          let otherIsBasic = false;
          if (computed) {
            otherIsBasic = Boolean(computed[bfId]?.isBasicLand);
          } else {
            const p = parseCardTypeLine(other.card);
            otherIsBasic = p.cardTypes.includes('Land') && p.supertypes.includes('Basic');
          }
          if (otherIsBasic) basicLands += 1;
        }
        if (basicLands < 2) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'revealland': {
        const { subA, subB } = selfRule;
        const hand = state.zones.hands[inst.controllerId] ?? [];
        const hasRevealable = hand.some((hid) => {
          if (hid === instanceId) return false;
          const hc = state.cards[hid];
          if (!hc) return false;
          const p = parseCardTypeLine(hc.card);
          const allTokens = [...p.cardTypes, ...p.subtypes, ...p.supertypes].map((t) => t.toLowerCase());
          return allTokens.includes(subA) || allTokens.includes(subB);
        });
        if (!hasRevealable) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'single_reveal': {
        const { wanted } = selfRule;
        const NON_CREATURE_REVEAL_TYPES = new Set([
          'plains', 'island', 'swamp', 'mountain', 'forest', 'gate', 'desert', 'cave', 'locus', 'town', 'sphere', 'lair', 'urza',
          'artifact', 'creature', 'enchantment', 'instant', 'sorcery', 'land', 'planeswalker', 'battle', 'kindred', 'tribal',
          'aura', 'equipment', 'vehicle', 'food', 'clue', 'treasure', 'blood', 'saga', 'class', 'basic', 'legendary', 'snow',
        ]);
        const wantedIsCreatureSubtype = !NON_CREATURE_REVEAL_TYPES.has(wanted);
        const hand = state.zones.hands[inst.controllerId] ?? [];
        const hasRevealable = hand.some((hid) => {
          if (hid === instanceId) return false;
          const hc = state.cards[hid];
          if (!hc) return false;
          const p = parseCardTypeLine(hc.card);
          const allTokens = [...p.cardTypes, ...p.subtypes, ...p.supertypes].map((t) => t.toLowerCase());
          if (allTokens.includes(wanted)) return true;
          if (
            wantedIsCreatureSubtype &&
            p.cardTypes.includes('Creature') &&
            ((hc.card.keywords ?? []).some((k) => k.toLowerCase() === 'changeling') ||
              /\bchangeling\b/i.test(hc.card.oracleText ?? ''))
          ) {
            return true;
          }
          return false;
        });
        if (!hasRevealable) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'opp_lands_gte': {
        let oppLands = 0;
        for (const bfId of state.zones.battlefield) {
          const other = state.cards[bfId];
          if (!other || isPhasedOut(other) || other.controllerId === inst.controllerId) continue;
          const otherIsLand = computed
            ? Boolean(computed[bfId]?.isLand)
            : parseCardTypeLine(other.card).cardTypes.includes('Land');
          if (otherIsLand) oppLands += 1;
        }
        if (oppLands < selfRule.minLands) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'other_subtype_gte': {
        let matchCount = 0;
        for (const bfId of state.zones.battlefield) {
          if (bfId === instanceId) continue;
          const other = state.cards[bfId];
          if (!other || isPhasedOut(other) || other.controllerId !== inst.controllerId) continue;
          const subs = computed ? computed[bfId]?.subtypes ?? [] : parseCardTypeLine(other.card).subtypes;
          if (subs.some((s) => s.toLowerCase() === selfRule.subtype)) {
            matchCount += 1;
          }
        }
        if (matchCount < selfRule.minCount) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'your_turn': {
        const activePlayerId = state.players[state.activePlayerIndex]?.id;
        if (activePlayerId !== inst.controllerId) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'single_type': {
        const { wanted } = selfRule;
        const colorWordMap: Record<string, ManaColor> = {
          white: 'W',
          blue: 'U',
          black: 'B',
          red: 'R',
          green: 'G',
        };
        const legColMatch = wanted.match(/^legendary\s+(?:(white|blue|black|red|green)\s+)?creature$/);
        const controlsWanted = state.zones.battlefield.some((bfId) => {
          if (bfId === instanceId) return false;
          const other = state.cards[bfId];
          if (!other || isPhasedOut(other) || other.controllerId !== inst.controllerId) return false;
          if (wanted === 'basic land') {
            if (computed) return Boolean(computed[bfId]?.isBasicLand);
            const p = parseCardTypeLine(other.card);
            return p.cardTypes.includes('Land') && p.supertypes.includes('Basic');
          }
          if (legColMatch) {
            const isCreaOther = computed
              ? Boolean(computed[bfId]?.isCreature)
              : parseCardTypeLine(other.card).cardTypes.includes('Creature');
            if (!isCreaOther || !other.card.typeLine.toLowerCase().includes('legendary')) return false;
            const reqColor = legColMatch[1] ? colorWordMap[legColMatch[1]] : null;
            if (!reqColor) return true;
            const cols = computed ? computed[bfId]?.colors ?? other.card.colors : other.card.colors;
            return cols.includes(reqColor);
          }
          const comp = computed?.[bfId];
          if (comp) {
            if (wanted === 'artifact') return comp.isArtifact;
            if (wanted === 'enchantment') return comp.isEnchantment;
            if (wanted === 'creature') return comp.isCreature;
            if (wanted === 'planeswalker') return comp.isPlaneswalker;
            if (wanted === 'land') return comp.isLand;
            return comp.subtypes.some((s) => s.toLowerCase() === wanted);
          }
          const parsedOther = parseCardTypeLine(other.card);
          return (
            parsedOther.cardTypes.some((t) => t.toLowerCase() === wanted) ||
            parsedOther.subtypes.some((s) => s.toLowerCase() === wanted)
          );
        });
        if (!controlsWanted) {
          appliedSources.push(inst.card.name);
        }
        break;
      }
      case 'unconditional': {
        appliedSources.push(inst.card.name);
        break;
      }
    }
  }

  const entersTapped = appliedSources.length > 0;
  return {
    entersTapped,
    appliedSources,
    hasAmuletOfVigor: entersTapped && amuletOfVigorCount > 0,
    amuletOfVigorCount,
  };
}

/**
 * Determine whether permanent `instanceId` should enter the battlefield tapped.
 * Note: `Amulet of Vigor` is a triggered ability (not a replacement effect), so the permanent still
 * enters tapped (`true`) and `evaluateEnteredTapped(...).hasAmuletOfVigor` flags the untap trigger.
 */
export function shouldPermanentEnterTapped(state: GameState, instanceId: string): boolean {
  return evaluateEnteredTapped(state, instanceId).entersTapped;
}
